import { randomUUID } from 'node:crypto';
import { deviceAuthFor, requireBound } from '../lib/deviceGuard.js';
import { findVisibleDeviceGarment, retryXmaxUpload } from '../lib/garments.js';
import { HttpError } from '../lib/http.js';
import { issueCapability } from '../lib/rtCapability.ts';
import { createRtForwarder } from '../lib/rtProxy.js';
import { issueTemporaryKey } from '../lib/xmax.js';
import { encodeRtRef } from '../../../../packages/shared/src/rtCodec.ts';

/**
 * 实时渲染引擎同源代理与令牌签发路由：
 * - 所有浏览器端实时引擎 HTTP 交互统一走本站 `/api/device/rt/*`，不直连上游域名；
 * - 签发站内 AES-256-GCM 封装票据（rt1.*），浏览器不可见上游临时密钥；
 * - 每次会话创建/心跳/中继均实时校验设备仍处于已绑定启用态，管理员关开关可即时生效。
 */
export default async function engineProxyRoutes(app, { ctx }) {
  const { db, config, now, limiters } = ctx;
  const deviceAuth = deviceAuthFor(ctx);
  const forward = createRtForwarder(ctx);
  const tryonTokens = new Map();

  // 上游 SDK 的 DELETE / PUT 心跳可能带 Content-Type: application/json 但空请求体，仅在本插件作用域放行空体。
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    if (!body || !body.trim()) return done(null, undefined);
    try {
      return done(null, JSON.parse(body));
    } catch (error) {
      error.statusCode = 400;
      error.message = '参数不正确';
      return done(error, undefined);
    }
  });

  app.post('/device/rt-token', {
    preValidation: async (request) => {
      await deviceAuth(request);
      if (request.body === undefined) request.body = {};
    },
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        dependencies: { replaceKeyId: ['reuse'] },
        properties: {
          reuse: { const: true },
          replaceKeyId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (request, reply) => {
    requireBound(request);
    reply.header('Cache-Control', 'no-store');
    const device = request.device;
    if (!config.xmax.apiKey || !config.xmax.apiBase) {
      throw new HttpError(503, 'ENGINE_NOT_CONFIGURED', '服务端未配置实时渲染密钥');
    }
    const limiterKey = String(device.id);
    const reserve = () => {
      if (!limiters.xmaxKey.hit(limiterKey)) {
        const retryAfter = limiters.xmaxKey.retryAfterSeconds(limiterKey);
        reply.header('Retry-After', retryAfter);
        request.log.warn({ deviceId: device.id, retryAfter }, 'rt session token rate limited');
        throw new HttpError(429, 'TOO_MANY_REQUESTS', '获取试穿凭证过于频繁，请稍后再试');
      }
    };
    const issue = async () => {
      try {
        const key = await issueTemporaryKey(ctx);
        const expiry = key.expireTimestamp;
        const upstreamMs = expiry === null ? null : expiry < 1e12 ? expiry * 1000 : expiry;
        const { token } = issueCapability(ctx, {
          key: key.temporaryApiKey,
          deviceId: device.id,
          exp: upstreamMs,
          maxDeadlineAt: null,
          epoch: device.rt_epoch,
          model: config.xmax.tryonModel,
          scope: 'tryon',
          entitlementType: 'tryon',
          entitlementId: `device:${device.id}:${now()}`,
          refHash: null,
        });
        request.log.info({ deviceId: device.id }, 'rt session token issued');
        return {
          token,
          expireTimestamp: key.expireTimestamp,
          pointsLimit: key.pointsLimit,
          upstreamMs,
        };
      } catch (error) {
        request.log.error({ code: error.code, deviceId: device.id }, 'rt session token request failed');
        throw error;
      }
    };
    if (!request.body?.reuse) {
      reserve();
      const issued = await issue();
      return { token: issued.token, expireTimestamp: issued.expireTimestamp, pointsLimit: issued.pointsLimit };
    }
    const t = now();
    for (const [id, entry] of tryonTokens) {
      if (!entry.pending && entry.expiresAt <= t) tryonTokens.delete(id);
    }
    const cached = tryonTokens.get(device.id);
    if (cached && cached.merchantId === device.merchant_id && cached.epoch === device.rt_epoch) {
      if (cached.pending) return cached.pending;
      if (cached.key.keyId !== request.body.replaceKeyId) return cached.key;
    }
    tryonTokens.delete(device.id);
    reserve();
    const entry = { merchantId: device.merchant_id, epoch: device.rt_epoch, pending: null, expiresAt: 0, key: null };
    tryonTokens.set(device.id, entry);
    entry.pending = issue().then((issued) => {
      const fallbackExp = t + config.xmax.keyExpireSeconds * 1000;
      entry.expiresAt = Math.min(issued.upstreamMs ?? fallbackExp, fallbackExp) - 5000;
      entry.key = {
        token: issued.token,
        expireTimestamp: issued.expireTimestamp,
        pointsLimit: issued.pointsLimit,
        keyId: randomUUID(),
      };
      return entry.key;
    });
    try {
      return await entry.pending;
    } finally {
      entry.pending = null;
      if (tryonTokens.get(device.id) === entry && entry.expiresAt <= now()) tryonTokens.delete(device.id);
    }
  });

  // 服饰参考图服务端兜底转存：浏览器不再直接连接第三方对象存储或申请临时 STS。
  app.post('/device/garments/:id/prepare-ref', {
    preValidation: deviceAuth,
    schema: {
      params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } },
    },
  }, async (request) => {
    requireBound(request);
    const g = findVisibleDeviceGarment(db, now(), request.params.id, request.device.merchant_id);
    if (!g) {
      throw new HttpError(404, 'NOT_FOUND', '服饰不存在或已下架');
    }
    const url = g.xmax_url || (await retryXmaxUpload(ctx, g, request.log));
    if (!url) throw new HttpError(502, 'ENGINE_UPLOAD_FAILED', '服饰参考图准备失败，请稍后重试');
    return { renderRef: encodeRtRef(url) };
  });

  app.post('/device/rt/session', (request, reply) => forward(request, reply, 'session'));
  app.put('/device/rt/session/:sessionId/heartbeat', (request, reply) => forward(request, reply, 'heartbeat'));
  app.delete('/device/rt/session/:sessionId', (request, reply) => forward(request, reply, 'close'));
  app.post('/device/rt/client-event/relay', (request, reply) => forward(request, reply, 'relay'));
}
