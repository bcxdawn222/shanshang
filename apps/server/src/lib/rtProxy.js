import { deviceAuthFor } from './deviceGuard.js';
import { findVisibleGarmentByRefUrl } from './garments.js';
import {
  acquireSingleSessionSlot,
  bindCreatedSession,
  checkCapability,
  onSessionClosed,
  onTryonHeartbeat,
  onTryonRelayGarment,
  releaseSingleSessionSlot,
  verifyBeforeEndpoint,
} from './rtCapability.ts';
import { unsealRtTokenResult } from './rtToken.js';
import { sha256 } from './tokens.js';
import { isCanary } from '../routes/securityTraps.ts';
import { redact } from '../security/events.ts';
import { decodeRtRef, decodeRtRefStrict } from '../../../../packages/shared/src/rtCodec.ts';

const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const OPAQUE_KEYS = new Set(['modelextra', 'token', 'sign', 'signature', 'credential', 'credentials', 'usersig', 'appid']);
const MESSAGE_KEYS = new Set(['message', 'msg', 'error', 'detail', 'description', 'reason']);
const BRAND_LEAK_RE = /xmax|22duck/i;
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOnly = (body, keys) => isObject(body) && Object.keys(body).every(key => keys.includes(key));

export function scrubUpstreamJson(value, log, path = '', depth = 0) {
  if (depth > 12) throw new RangeError('Upstream response nesting exceeded');
  if (typeof value === 'string') {
    if (BRAND_LEAK_RE.test(value)) log?.warn({ keyPath: redact(path) }, 'upstream response field sanitized');
    return value.replace(/xmax|22duck/gi, 'rt');
  }
  if (Array.isArray(value)) return value.map(v => scrubUpstreamJson(v, log, `${path}[]`, depth + 1));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    if (OPAQUE_KEYS.has(key.toLowerCase())) return [key, item];
    const keyPath = path ? `${path}.${key}` : key;
    if (typeof item === 'string' && BRAND_LEAK_RE.test(item)) {
      if (MESSAGE_KEYS.has(key.toLowerCase())) return [key, '实时渲染服务请求失败'];
      log?.warn({ keyPath: redact(keyPath) }, 'upstream response field sanitized');
      return [key, item.replace(/xmax|22duck/gi, 'rt')];
    }
    return [key, scrubUpstreamJson(item, log, keyPath, depth + 1)];
  }));
}
export function createRtForwarder(ctx) {
  const { db, config, now, security } = ctx, deviceAuth = deviceAuthFor(ctx);
  return async function forward(request, reply, endpoint) {
    const reject = (code, message, errorCode = undefined) =>
      reply.code(code).send(errorCode ? { success: false, code, errorCode, message } : { success: false, code, message });
    const invalidToken = () => reject(401, '试穿凭证无效或已过期', 'INVALID_RT_TOKEN');
    const signal = name => security.signals.record(name, request, { action: 'rejected' });
    const rawToken = typeof request.headers['x-rt-token'] === 'string' ? request.headers['x-rt-token'].trim() : '';
    if (isCanary(config.security.canarySha256, rawToken)) { signal('hp.canary'); return invalidToken(); }
    const result = unsealRtTokenResult(config, rawToken, now(), ['heartbeat', 'close'].includes(endpoint) ? 60_000 : 0);
    if (result.reason !== null) {
      if (result.reason === 'forged') signal('rt.forged');
      return invalidToken();
    }
    const token = result.payload;
    if (request.headers.authorization) {
      try { await deviceAuth(request); } catch (error) {
        if (error.status !== 401) throw error;
        return invalidToken();
      }
      if (request.device.id !== token.deviceId) { signal('rt.mismatch'); return invalidToken(); }
    } else {
      security.signals.record('rt.no_bearer', request, { deviceId: token.deviceId });
      if (config.security.rtBearerPolicy === 'require') return invalidToken();
    }
    const device = db.prepare('SELECT id,status,rt_epoch,merchant_id FROM device WHERE id=?').get(token.deviceId);
    if (!device || device.status !== 'bound') return reject(403, '设备已停用或未绑定');
    if (token.epoch < device.rt_epoch) {
      security.signals.record('rt.epoch', request, { deviceId: token.deviceId, action: 'rejected' });
      return invalidToken();
    }
    const identifiedSignal = name => security.signals.record(name, request, { deviceId: device.id, action: 'rejected' });
    const capRes = checkCapability(ctx, token, endpoint, request.log);
    if (!capRes.ok) {
      identifiedSignal(capRes.signal);
      return reject(capRes.status, capRes.message, capRes.code);
    }
    const cap = capRes.cap;
    let body = request.body, method, upstreamPath, matchedGarment = null;
    if (endpoint === 'session') {
      if (!hasOnly(body, ['model']) || typeof body.model !== 'string' || !body.model.length || body.model.length > 64) {
        identifiedSignal('rt.fields'); return reject(400, '参数不正确');
      }
      if (!token.legacy && body.model !== token.model) { identifiedSignal('rt.model'); return reject(403, '没有权限'); }
      method = 'POST'; upstreamPath = '/session';
    } else if (endpoint === 'relay') {
      if (!hasOnly(body, ['sessionId', 'modelId', 'data']) || typeof body.sessionId !== 'string' ||
        !SESSION_ID_RE.test(body.sessionId) || typeof body.modelId !== 'string' || !body.modelId.length ||
        body.modelId.length > 64 || !isObject(body.data)) {
        identifiedSignal('rt.fields'); return reject(400, '参数不正确');
      }
      if (!token.legacy && body.modelId !== token.model) { identifiedSignal('rt.model'); return reject(403, '没有权限'); }
      const params = body.data.params;
      if (isObject(params) && Object.hasOwn(params, 'ref_image_path')) {
        const ref = params.ref_image_path;
        const canary = typeof ref === 'string' && isCanary(config.security.canarySha256, ref);
        if (canary) identifiedSignal('hp.canary');
        const url = canary ? null : token.legacy ? decodeRtRef(ref) : decodeRtRefStrict(ref);
        let allowed = Boolean(url);
        if (allowed && !token.legacy) {
          if (token.scope === 'tryon') {
            matchedGarment = findVisibleGarmentByRefUrl(db, ctx.now(), url, device.merchant_id);
            allowed = Boolean(matchedGarment);
          } else {
            allowed = sha256(url) === token.refHash;
          }
        }
        if (!allowed) { identifiedSignal('rt.ref'); return reject(400, '参考图标识无效', 'INVALID_REF'); }
        body = { ...body, data: { ...body.data, params: { ...params, ref_image_path: url } } };
      }
      method = 'POST'; upstreamPath = '/client-event/relay';
    } else {
      const id = request.params.sessionId;
      if (!SESSION_ID_RE.test(id)) return reject(400, '会话编号无效');
      const valid = body === undefined || hasOnly(body, endpoint === 'heartbeat' ? ['firstHeartbeatGraceSeconds'] : []) &&
        (body.firstHeartbeatGraceSeconds === undefined || Number.isInteger(body.firstHeartbeatGraceSeconds) &&
        body.firstHeartbeatGraceSeconds >= 0 && body.firstHeartbeatGraceSeconds <= 600);
      if (!valid) { identifiedSignal('rt.fields'); return reject(400, '参数不正确'); }
      method = endpoint === 'heartbeat' ? 'PUT' : 'DELETE';
      upstreamPath = `/session/${encodeURIComponent(id)}${endpoint === 'heartbeat' ? '/heartbeat' : ''}`;
    }
    const targetSessionId = endpoint === 'relay' ? body.sessionId :
      (endpoint === 'heartbeat' || endpoint === 'close') ? request.params.sessionId : undefined;
    const preRes = verifyBeforeEndpoint(ctx, cap, endpoint, targetSessionId);
    if (!preRes.ok) {
      if (preRes.signal) identifiedSignal(preRes.signal);
      return reject(preRes.status, preRes.message, preRes.code);
    }
    if (!config.xmax.apiBase) return reject(503, '实时渲染服务尚未配置');
    if (endpoint === 'session' && !acquireSingleSessionSlot(cap)) {
      identifiedSignal('rt.session_bound');
      return reject(409, '当前体验凭证正在建立会话，不能重复创建', 'CAPABILITY_SESSION_BOUND');
    }
    let upstream, text;
    try {
      const timer = AbortSignal.timeout(15_000);
      upstream = await ctx.fetchImpl(`${config.xmax.apiBase}${upstreamPath}`, {
        method, redirect: 'error',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json',
          'X-Api-Key': token.key, 'X-Platform': 'web', 'X-SDK-Version': '1.1.4' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctx.closeSignal ? AbortSignal.any([timer, ctx.closeSignal]) : timer,
      });
      text = await upstream.text();
    } catch {
      if (endpoint === 'session') releaseSingleSessionSlot(cap);
      request.log.warn({ deviceId: device.id }, 'rt proxy upstream request failed');
      return reject(502, '实时渲染服务暂时不可用', 'ENGINE_UNAVAILABLE');
    }
    try {
      let parsed;
      try { parsed = text ? JSON.parse(text) : null; } catch {
        if (BRAND_LEAK_RE.test(text)) return reject(502, '实时渲染服务暂时不可用');
        return reply.code(upstream.status).type('application/json; charset=utf-8').send(text);
      }
      let cleaned;
      try { cleaned = scrubUpstreamJson(parsed, request.log); } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        return reject(502, '实时渲染服务暂时不可用');
      }
      if (upstream.ok && parsed?.success !== false) {
        if (endpoint === 'session') {
          const id = parsed?.data?.sessionUid ?? parsed?.data?.sessionId ?? parsed?.sessionUid ?? parsed?.sessionId;
          if (typeof id === 'string' && SESSION_ID_RE.test(id)) {
            const bound = bindCreatedSession(ctx, cap, id, request.log);
            if (!bound.ok) {
              if (bound.signal) identifiedSignal(bound.signal);
              return reject(bound.status, bound.message, bound.code);
            }
            security.usage.created(device.id, id, token.scope, token.model ?? body.model);
          }
        } else if (endpoint === 'relay') {
          if (matchedGarment) onTryonRelayGarment(ctx, cap, body.sessionId, matchedGarment);
        } else if (endpoint === 'heartbeat') {
          security.usage.heartbeat(device.id, request.params.sessionId);
          if (onTryonHeartbeat(ctx, cap, request.params.sessionId).exhausted) {
            return reject(402, '试穿时长已用完，请联系销售充值', 'HOURS_EXHAUSTED');
          }
        } else if (endpoint === 'close') {
          security.usage.closed(device.id, request.params.sessionId);
          onSessionClosed(ctx, cap, request.params.sessionId);
        }
      }
      return reply.code(upstream.status).type('application/json; charset=utf-8')
        .send(JSON.stringify(cleaned ?? { success: upstream.ok, code: upstream.status }));
    } finally {
      if (endpoint === 'session') releaseSingleSessionSlot(cap);
    }
  };
}
