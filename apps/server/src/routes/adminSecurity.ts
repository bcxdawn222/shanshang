import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireAccount } from '../lib/guards.js';
import { HttpError } from '../lib/http.js';
import { writeAudit } from '../lib/audit.js';
import { randomToken, sha256 } from '../lib/tokens.js';
import { revokeDeviceCapabilities } from '../lib/rtCapability.ts';
import { parseCidr, matchesCidr } from '../security/ipRules.ts';
import { redact } from '../security/events.ts';
import type { SecurityMode } from '../security/types.ts';
import type { SecurityRouteContext } from '../security/index.ts';
import securityQueries from './adminSecurityQueries.ts';
import { idParams, pageProperties, ruleView } from './adminSecurityCommon.ts';
const expiry = { anyOf: [{ type: 'integer', minimum: 5, maximum: 525600 }, { type: 'null' }] };
export default async function adminSecurity(app: FastifyInstance, { ctx }: { ctx: SecurityRouteContext }) {
  const { db, security, now } = ctx, { rules } = security;
  const guard = requireAccount('admin');
  app.addHook('preValidation', guard);
  await securityQueries(app, { ctx });
  const audit = (req: FastifyRequest, action: string, targetType = '', targetId: number | string = '',
    detail: Record<string, unknown> | null = null) => writeAudit(db, {
    actorId: req.account!.id, action, targetType, targetId, detail, ip: req.ip, now: now(),
  });
  const findRule = (id: number) => {
    const row = rules.list().find(r => r.id === id);
    if (!row) throw new HttpError(404, 'NOT_FOUND', '规则不存在');
    return row;
  };
  const protectedFor = (cidr: string, req: FastifyRequest) => {
    rules.refreshProtected();
    const protectedItems = rules.protectedList().filter(p => matchesCidr(cidr, p.ip));
    return {
      blocked: matchesCidr(cidr, req.ip) || protectedItems.length > 0,
      devices: protectedItems.flatMap(p => p.devices.map(d => ({ ...d, ip: p.ip }))),
    };
  };
  app.put<{ Body: { mode: SecurityMode } }>('/admin/security/mode', {
    preHandler: guard, schema: { body: { type: 'object', additionalProperties: false, required: ['mode'],
      properties: { mode: { enum: ['observe', 'enforce', 'off'] } } } },
  }, async req => {
    if (security.modeSource === 'env') throw new HttpError(409, 'MODE_FROM_ENV', '模式由环境变量指定');
    db.transaction(() => {
      audit(req, 'security.mode', 'setting', 'security_mode', { mode: req.body.mode });
      security.setMode(req.body.mode);
    })();
    return { mode: security.currentMode() };
  });
  app.get<{ Querystring: { page: number; pageSize: number; kind?: string; source?: string; active?: number } }>(
    '/admin/security/ip-rules', { preHandler: guard, schema: { querystring: { type: 'object',
      additionalProperties: false, properties: { ...pageProperties, kind: { enum: ['block', 'allow'] },
        source: { enum: ['auto', 'manual'] }, active: { type: 'integer', const: 1 } } } } }, async req => {
      const { page, pageSize, kind, source, active } = req.query;
      const rows = rules.list().filter(r => (!kind || kind === r.kind) && (!source || source === r.source) &&
        (!active || rules.active(r))).sort((a, b) => b.id - a.id);
      return { items: rows.slice((page - 1) * pageSize, page * pageSize).map(r => ruleView(r, now())), total: rows.length };
    });
  app.post<{ Body: { cidr: string; kind: 'block' | 'allow'; reason: string; expiresInMinutes?: number | null } }>(
    '/admin/security/ip-rules', { preHandler: guard, schema: { body: { type: 'object', additionalProperties: false,
      required: ['cidr', 'kind', 'reason'], properties: {
        cidr: { type: 'string', minLength: 2, maxLength: 49 }, kind: { enum: ['block', 'allow'] },
        reason: { type: 'string', minLength: 1, maxLength: 200 }, expiresInMinutes: expiry,
      } } } }, async (req, reply) => {
      let cidr: string;
      try { cidr = parseCidr(req.body.cidr).cidr; }
      catch { throw new HttpError(400, 'BAD_REQUEST', 'IP 或 CIDR 格式不正确'); }
      if (!req.body.reason.trim()) throw new HttpError(400, 'BAD_REQUEST', '请填写原因');
      const protectedMatch = req.body.kind === 'block' ? protectedFor(cidr, req) : null;
      if (protectedMatch?.blocked) return reply.code(409).send({
        error: { code: 'IP_PROTECTED', message: '活跃设备或管理员出口不能封禁，请停用设备或重置票据' },
        devices: protectedMatch.devices,
      });
      const existing = rules.list().find(r => r.cidr === cidr && r.kind === req.body.kind);
      const rule = db.transaction(() => {
        audit(req, 'security.ip_rule.create', 'ip_rule', existing?.id ?? cidr,
          { cidr, kind: req.body.kind, reason: redact(req.body.reason) });
        return rules.save({ cidr, kind: req.body.kind, source: 'manual', reason: req.body.reason.trim(),
          expires_at: req.body.expiresInMinutes == null ? null : now() + req.body.expiresInMinutes * 60_000,
          signal: null, strikes: existing?.strikes ?? 0, created_by: req.account!.id });
      })();
      return reply.code(existing ? 200 : 201).send({ rule: ruleView(rule, now()) });
    });
  app.patch<{ Params: { id: number }; Body: { expiresInMinutes?: number | null; reason?: string } }>(
    '/admin/security/ip-rules/:id', { preHandler: guard, schema: { params: idParams,
      body: { type: 'object', minProperties: 1, additionalProperties: false, properties: {
        expiresInMinutes: expiry, reason: { type: 'string', minLength: 1, maxLength: 200 },
      } } } }, async (req, reply) => {
      const row = findRule(req.params.id);
      if (req.body.reason !== undefined && !req.body.reason.trim()) throw new HttpError(400, 'BAD_REQUEST', '请填写原因');
      const expiresAt = req.body.expiresInMinutes === undefined ? row.expires_at :
        req.body.expiresInMinutes === null ? null : now() + req.body.expiresInMinutes * 60_000;
      const protectedMatch = row.kind === 'block' && (expiresAt === null || expiresAt > now()) ?
        protectedFor(row.cidr, req) : null;
      if (protectedMatch?.blocked) return reply.code(409).send({
        error: { code: 'IP_PROTECTED', message: '活跃设备或管理员出口不能封禁，请停用设备或重置票据' },
        devices: protectedMatch.devices,
      });
      const rule = db.transaction(() => {
        audit(req, 'security.ip_rule.update', 'ip_rule', row.id);
        return rules.save({ ...row, source: 'manual', expires_at: expiresAt,
          reason: req.body.reason?.trim() ?? row.reason, created_by: req.account!.id });
      })();
      return { rule: ruleView(rule, now()) };
    });
  app.delete<{ Params: { id: number } }>('/admin/security/ip-rules/:id', {
    preHandler: guard, schema: { params: idParams },
  }, async (req, reply) => {
    const row = findRule(req.params.id);
    db.transaction(() => { audit(req, 'security.ip_rule.delete', 'ip_rule', row.id); rules.remove(row.id); })();
    return reply.code(204).send();
  });
  app.post('/admin/security/ip-rules/clear-auto', { preHandler: guard }, async req => {
    const removed = db.transaction(() => { audit(req, 'security.ip_rule.clear_auto', 'ip_rule'); return rules.clearAuto(); })();
    return { removed };
  });
  app.get('/admin/security/protected-ips', { preHandler: guard }, async () => {
    rules.refreshProtected();
    return { items: rules.protectedList() };
  });
  for (const action of ['rt-epoch', 'revoke']) {
    app.post<{ Params: { id: number }; Body: { confirm: true } }>(`/admin/security/devices/:id/${action}`, {
      preHandler: guard, schema: { params: idParams, ...(action === 'revoke' ? {
        body: { type: 'object', required: ['confirm'], additionalProperties: false, properties: { confirm: { const: true } } },
      } : {}) },
    }, async req => {
      if (!db.prepare('SELECT 1 FROM device WHERE id=?').get(req.params.id)) throw new HttpError(404, 'NOT_FOUND', '设备不存在');
      db.transaction(() => {
        audit(req, action === 'revoke' ? 'security.device.revoke' : 'security.device.rt_epoch', 'device', req.params.id);
        if (action === 'revoke') db.prepare("UPDATE device SET secret_hash=?,status='disabled',rt_epoch=rt_epoch+1 WHERE id=?")
          .run(sha256(randomToken()), req.params.id);
        else db.prepare('UPDATE device SET rt_epoch=rt_epoch+1 WHERE id=?').run(req.params.id);
      })();
      revokeDeviceCapabilities(ctx, req.params.id, action === 'revoke' ? 'security_revoke' : 'security_rt_epoch', req.log);
      if (action === 'revoke') { rules.refreshProtected(); return { ok: true }; }
      return { rtEpoch: db.prepare<{ rt_epoch: number }>('SELECT rt_epoch FROM device WHERE id=?').get(req.params.id)!.rt_epoch };
    });
  }
}
