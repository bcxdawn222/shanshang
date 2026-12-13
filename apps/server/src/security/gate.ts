import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { WindowLimiter } from '../lib/limiter.js';
import { normalizeIp, parseCidr, type createIpRules } from './ipRules.ts';
import type { createEvents } from './events.ts';
import { SIGNALS, type EventInput, type PathGroup, type SecurityMode, type SignalId, type SignalRequest } from './types.ts';
import type { Db } from '../payments/types.ts';

export const NOT_FOUND = { error: { code: 'NOT_FOUND', message: '接口不存在' } };
export const ENGINE_BUSY = { success: false, code: 503, message: '实时渲染服务暂时不可用' };
export function classifyPath(url: string): PathGroup {
  const path = url.split('?')[0];
  if (path.startsWith('/s/') || /^\/api\/consumer\/(?:pickup|recordings)\//.test(path)) return 'C';
  if (/^\/api\/device\/(?:heartbeat|status|register)$/.test(path)) return 'H';
  if (/^\/api\/device\/agent\/turns(?:\/[^/]+\/(?:ack|speech))?$/.test(path)) return 'E';
  if (/^\/api\/device\/(?:rt-token$|rt\/|garments\/[^/]+\/prepare-ref$|consumer-test-access(?:\/|$)|character-sessions(?:\/|$))/.test(path)) return 'E';
  if (path.startsWith('/api/device/')) return 'D';
  if (/^\/api\/(?:auth\/|admin\/|merchant\/|debug-bypass(?:\/|$))/.test(path)) return 'M';
  return 'P';
}
export function createGate({ db, rules, events, now, currentMode }: {
  db: Db;
  rules: ReturnType<typeof createIpRules>; events: ReturnType<typeof createEvents>;
  now(): number; currentMode(): SecurityMode;
}) {
  const windows = new Map<string, { at: number; score: number }[]>();
  const degraded = new Map<string, number>();
  const strikes = new Map<string, number[]>();
  const MAX_TRACKED_IPS = 10_000;
  const MAX_WINDOW_EVENTS_PER_IP = 256;
  const cLimiter = new WindowLimiter({ limit: 30, windowMs: 60_000, now });
  for (const row of db.prepare<{ ip: string; first_at: number }>(`SELECT ip,first_at FROM security_event
    WHERE note='auto_rule' AND first_at>? ORDER BY first_at`).all(now() - 30 * 86_400_000)) {
    const cidr = parseCidr(row.ip).cidr;
    strikes.set(cidr, [...(strikes.get(cidr) ?? []), row.first_at]);
  }
  for (const r of rules.list()) if (r.source === 'auto' && r.updated_at > now() - 30 * 86_400_000 &&
    !strikes.has(r.cidr)) strikes.set(r.cidr, Array(r.strikes).fill(r.updated_at));
  function score(ip: string) {
    const points = (windows.get(ip) ?? []).filter(v => v.at > now() - 15 * 60_000);
    if (points.length) windows.set(ip, points); else windows.delete(ip);
    return points.reduce((n, v) => n + v.score, 0);
  }
  function emit(input: EventInput) {
    const mode = currentMode();
    if (mode === 'off') return;
    const ip = normalizeIp(input.ip), def = SIGNALS[input.signal];
    const points = input.score ?? def.score;
    let action = input.action ?? 'logged';
    let note = input.note;
    if (rules.isAllowed(ip) || input.signal === 'beacon.devtool' && rules.isAdmin(ip)) action = 'skipped_allow';
    else {
      if (points > 0) {
        const recent = (windows.get(ip) ?? []).filter(v => v.at > now() - 15 * 60_000);
        if (recent.length >= MAX_WINDOW_EVENTS_PER_IP) recent.splice(0, recent.length - MAX_WINDOW_EVENTS_PER_IP + 1);
        recent.push({ at: now(), score: points });
        if (!windows.has(ip) && windows.size >= MAX_TRACKED_IPS) {
          const oldest = windows.keys().next().value;
          if (oldest !== undefined) windows.delete(oldest);
        }
        windows.set(ip, recent);
      }
      if (rules.isProtected(ip)) action = 'skipped_protected';
      else if ((input.level ?? def.level) === 'D' || score(ip) >= 100) {
        if (mode === 'observe') action = 'would_block';
        else {
          if (!rules.activeBlock(ip)) {
            const cidr = parseCidr(ip).cidr;
            const recent = (strikes.get(cidr) ?? []).filter(t => t > now() - 30 * 86_400_000);
            const count = recent.length + 1;
            const ttl = [15 * 60_000, 60 * 60_000, 86_400_000, 7 * 86_400_000][Math.min(count - 1, 3)];
            rules.save({ cidr, kind: 'block', source: 'auto', reason: 'automatic block', signal: input.signal,
              strikes: count, expires_at: now() + ttl, created_by: null });
            strikes.set(cidr, [...recent, now()]);
            note = 'auto_rule';
          }
          action = 'blocked';
        }
      } else if (score(ip) >= 60) {
        if (mode === 'observe') action = 'would_block';
        else { degraded.set(ip, now() + 5 * 60_000); action = 'degraded'; }
      }
    }
    events.emit({ ...input, ip, action, note, score: rules.isAllowed(ip) ? 0 : points });
  }
  function record(signal: SignalId, request: SignalRequest, extra: Partial<Omit<EventInput, 'signal' | 'ip'>> = {}) {
    emit({ signal, ip: request.ip, path: request.url, pathGroup: classifyPath(request.url),
      method: request.method, ua: request.headers['user-agent'], deviceId: request.device?.id,
      accountId: request.account?.id, ...extra,
      ...(request.account?.role === 'admin' ? { level: 'A', score: 0 } : {}) });
  }
  function reject(reply: FastifyReply, group: PathGroup) {
    return group === 'E' ? reply.code(503).send(ENGINE_BUSY) : reply.code(404).send(NOT_FOUND);
  }
  async function onRequest(request: FastifyRequest, reply: FastifyReply) {
    const mode = currentMode();
    if (mode === 'off') return;
    const ip = normalizeIp(request.ip), group = classifyPath(request.url);
    if (request.account?.role === 'admin') { rules.touchAdmin(ip); return; }
    if (rules.isAllowed(ip)) { request.securityExempt = 'allow'; return; }
    if (group === 'C') {
      const entry = cLimiter.entries.get(ip);
      if (entry && now() - entry.start < 60_000 && entry.count >= 30) {
        record('enum.c', request, { action: 'limited' });
        reply.header('Retry-After', cLimiter.retryAfterSeconds(ip));
        return reply.code(429).send({ error: { code: 'TOO_MANY_REQUESTS', message: '请求过于频繁，请稍后再试' } });
      }
      return;
    }
    if (group === 'H') return;
    const rule = rules.activeBlock(ip);
    if (rules.isProtected(ip)) {
      if (rule) events.emit({ signal: rule.signal ?? 'scan.path', ip, path: request.url, pathGroup: group,
        method: request.method, action: 'skipped_protected', score: 0 });
      return;
    }
    if (rule) {
      const blocked = rule.source === 'manual' || mode === 'enforce';
      events.emit({ signal: rule.signal ?? 'scan.path', ip, path: request.url, pathGroup: group,
        method: request.method, action: blocked ? 'blocked' : 'would_block', score: 0 });
      if (blocked) {
        rules.hit(rule);
        if (request.url.split('?')[0] === '/api/sec/b') return reply.code(204).send();
        return reject(reply, group);
      }
    }
    if (mode === 'enforce' && group === 'E' && (degraded.get(ip) ?? 0) > now()) return reject(reply, group);
  }
  function install(app: FastifyInstance) {
    app.decorateRequest('securityExempt', null);
    app.addHook('onRequest', onRequest);
    app.addHook('onResponse', async (request, reply) => {
      if (currentMode() !== 'off' && reply.statusCode === 404 && classifyPath(request.url) === 'C' &&
        !request.securityExempt && request.account?.role !== 'admin') cLimiter.hit(normalizeIp(request.ip));
    });
  }
  function prune() {
    for (const ip of windows.keys()) score(ip);
    for (const [ip, t] of degraded) if (t <= now()) degraded.delete(ip);
    for (const [ip, times] of strikes) {
      const recent = times.filter(t => t > now() - 30 * 86_400_000);
      if (recent.length) strikes.set(ip, recent); else strikes.delete(ip);
    }
  }
  return { emit, record, install, score, prune };
}
