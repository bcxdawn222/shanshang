import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { WindowLimiter } from '../lib/limiter.js';
import { sha256 } from '../lib/tokens.js';
import { normalizeIp } from '../security/ipRules.ts';
import { NOT_FOUND } from '../security/gate.ts';
import type { SecurityRouteContext } from '../security/index.ts';

export const HONEYPOT_PATHS = ['/api/device/xmax-key', '/api/device/rt/raw-key',
  '/api/internal/upstream-config', '/api/admin/debug/env'];
export function isCanary(hashes: string[], value: string): boolean {
  if (!hashes.length || !value) return false;
  const digest = createHash('sha256').update(value).digest();
  return hashes.some(hash => timingSafeEqual(digest, Buffer.from(hash, 'hex')));
}
export default async function securityTraps(app: FastifyInstance, { ctx }: { ctx: SecurityRouteContext }) {
  for (const path of HONEYPOT_PATHS) {
    app.route({ method: ['GET', 'POST', 'PUT', 'DELETE'], url: path.slice(4),
      onRequest: async (request, reply) => {
        ctx.security.signals.record('hp.path', request, { action: 'rejected', note: path });
        return reply.code(404).send(NOT_FOUND);
      }, handler: async (_request, reply) => reply.code(404).send(NOT_FOUND) });
  }
  await app.register(async beacon => {
    const limiter = new WindowLimiter({ limit: 20, windowMs: 60_000, now: ctx.now });
    beacon.removeAllContentTypeParsers();
    beacon.addContentTypeParser('*', { parseAs: 'string' }, (_request, value, done) => done(null, value));
    beacon.setErrorHandler((_error, _request, reply) => reply.code(204).send());
    beacon.post('/sec/b', async (request, reply) => {
      if (!limiter.hit(normalizeIp(request.ip))) return reply.code(204).send();
      let input: unknown = request.body;
      if (typeof input === 'string') {
        try { input = JSON.parse(input); } catch { return reply.code(204).send(); }
      }
      if (!isBeacon(input)) return reply.code(204).send();
      const match = /^Bearer\s+(\S+)$/.exec(request.headers.authorization ?? '');
      const device = match ? ctx.db.prepare<{ id: number }>('SELECT id FROM device WHERE secret_hash=?')
        .get(sha256(match[1])) : undefined;
      // 构建号与 canary 只用于归因：构建号落库便于按版本检索，canary 只落“已验证”标记，
      // 原始 token 不写事件表（security_event.note 还会再经 redact）。
      const rawBuild = request.headers['x-guard-build'];
      const build = typeof rawBuild === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(rawBuild) ? rawBuild : '';
      const rawToken = request.headers['x-guard-token'];
      const canaryHit = typeof rawToken === 'string' && /^rt1\.[A-Za-z0-9_-]{16,128}$/.test(rawToken) &&
        isCanary(ctx.config.security.canarySha256, rawToken);
      ctx.security.signals.record('beacon.devtool', request, {
        deviceId: device?.id,
        note: `app=${input.a}${input.c === undefined ? '' : `; detector=${input.c}`}` +
          `${build ? `; build=${build}` : ''}${canaryHit ? '; canary=verified' : ''}`,
        ...(ctx.security.rules.isAdmin(request.ip) ? { action: 'skipped_allow' } : {}),
      });
      return reply.code(204).send();
    });
  });
}
function isBeacon(value: unknown): value is { k: 'dt'; a: 'device' | 'admin'; c?: number } {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    'k' in value && value.k === 'dt' && 'a' in value && (value.a === 'device' || value.a === 'admin') &&
    Object.keys(value).every(k => k === 'k' || k === 'a' || k === 'c') &&
    (!('c' in value) || typeof value.c === 'number' && Number.isInteger(value.c) && value.c >= 0 && value.c <= 15);
}
