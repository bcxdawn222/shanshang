import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { FailureLimiter } from '../lib/limiter.js';
import { normalizeIp } from '../security/ipRules.ts';
import type { SecurityRouteContext } from '../security/index.ts';

const TTL = 4 * 3600_000;
export default async function debugBypass(app: FastifyInstance, { ctx }: { ctx: SecurityRouteContext }) {
  const { config, now, security } = ctx, hash = config.security.bypassSha256;
  const configured = Buffer.from(hash, 'hex');
  const key = createHash('sha256').update(`shanshang-dbg:v1:${hash}`).digest();
  const limiter = new FailureLimiter({ maxFailures: 5, lockMs: 15 * 60_000, now });
  const signature = (payload: string) => createHmac('sha256', key).update(payload).digest();
  const cookieOptions: { path: string; httpOnly: boolean; sameSite: 'strict'; secure: boolean } =
    { path: '/', httpOnly: true, sameSite: 'strict', secure: config.cookieSecure };
  app.post<{ Body: { code: string } }>('/debug-bypass', {
    onRequest: async (request, reply) => {
      if (!hash || limiter.lockedFor(normalizeIp(request.ip)) > 0) {
        security.signals.record('dbg.fail', request, { action: 'rejected' });
        return reply.code(403).send({ error: { code: 'FORBIDDEN', message: '没有权限' } });
      }
    },
    schema: { body: { type: 'object', required: ['code'], additionalProperties: false,
      properties: { code: { type: 'string', minLength: 1, maxLength: 128 } } } },
  }, async (request, reply) => {
    const ip = normalizeIp(request.ip);
    const digest = createHash('sha256').update(request.body.code).digest();
    if (!hash || limiter.lockedFor(ip) > 0 || !timingSafeEqual(digest, configured)) {
      if (limiter.lockedFor(ip) === 0) limiter.fail(ip);
      security.signals.record('dbg.fail', request, { action: 'rejected' });
      return reply.code(403).send({ error: { code: 'FORBIDDEN', message: '没有权限' } });
    }
    limiter.reset(ip);
    const payload = `v1.${now() + TTL}`;
    reply.setCookie('sl_dbg', `${payload}.${signature(payload).toString('base64url')}`,
      { ...cookieOptions, maxAge: TTL / 1000 });
    return reply.code(204).send();
  });
  app.get('/debug-bypass/status', async (request, reply) => {
    const match = /^v1\.(\d{1,16})\.([A-Za-z0-9_-]{43})$/.exec(request.cookies.sl_dbg ?? '');
    let enabled = false;
    if (hash && match && Number(match[1]) > now() && Number(match[1]) <= now() + TTL) {
      const expected = signature(`v1.${match[1]}`), actual = Buffer.from(match[2], 'base64url');
      enabled = expected.length === actual.length && timingSafeEqual(expected, actual);
    }
    return reply.header('Cache-Control', 'no-store').send({ enabled });
  });
  app.delete('/debug-bypass', async (_request, reply) => {
    reply.clearCookie('sl_dbg', cookieOptions);
    return reply.code(204).send();
  });
}
