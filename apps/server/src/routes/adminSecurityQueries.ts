import type { FastifyInstance } from 'fastify';
import { requireAccount } from '../lib/guards.js';
import { HttpError } from '../lib/http.js';
import { shanghaiDay } from '../lib/stats.js';
import { normalizeIp } from '../security/ipRules.ts';
import type { SecurityEventRow } from '../security/types.ts';
import type { SecurityRouteContext } from '../security/index.ts';
import { HONEYPOT_PATHS } from './securityTraps.ts';
import { pageProperties, ruleView } from './adminSecurityCommon.ts';
import { isIP } from 'node:net';

const DAY = 86_400_000;
const eventSql = `SELECT e.*,d.code AS deviceCode FROM security_event e LEFT JOIN device d ON d.id=e.device_key`;
interface EventRow extends SecurityEventRow { deviceCode: string | null }
const eventView = (r: EventRow) => ({ id: r.id, firstAt: r.first_at, lastAt: r.last_at, level: r.level,
  signal: r.signal, score: r.score, ip: r.ip, deviceId: r.device_key || null, deviceCode: r.deviceCode,
  pathGroup: r.path_group, method: r.method, path: r.path, ua: r.ua, action: r.action, count: r.count, note: r.note });
interface EventQuery {
  page: number; pageSize: number; level?: string; signal?: string; ip?: string; deviceId?: number; from?: number; to?: number;
}
export default async function securityQueries(app: FastifyInstance, { ctx }: { ctx: SecurityRouteContext }) {
  const { db, security, now, config } = ctx, { rules } = security, guard = requireAccount('admin');
  app.get('/admin/security/overview', { preHandler: guard }, async () => {
    security.flush();
    const yesterday = security.usage.reconcile(shanghaiDay(now() - DAY), true);
    const today = security.usage.reconcile(shanghaiDay(now()));
    security.flush();
    const totals = db.prepare<{ total: number; D: number; S: number; A: number; honeypotHits: number;
      forgedTokens: number; blocked: number; wouldBlock: number; noBearer: number }>(`SELECT
      COALESCE(SUM(count),0) AS total,COALESCE(SUM(CASE WHEN level='D' THEN count ELSE 0 END),0) AS D,
      COALESCE(SUM(CASE WHEN level='S' THEN count ELSE 0 END),0) AS S,
      COALESCE(SUM(CASE WHEN level='A' THEN count ELSE 0 END),0) AS A,
      COALESCE(SUM(CASE WHEN signal LIKE 'hp.%' THEN count ELSE 0 END),0) AS honeypotHits,
      COALESCE(SUM(CASE WHEN signal='rt.forged' THEN count ELSE 0 END),0) AS forgedTokens,
      COALESCE(SUM(CASE WHEN action='blocked' THEN count ELSE 0 END),0) AS blocked,
      COALESCE(SUM(CASE WHEN action='would_block' THEN count ELSE 0 END),0) AS wouldBlock,
      COALESCE(SUM(CASE WHEN signal='rt.no_bearer' THEN count ELSE 0 END),0) AS noBearer
      FROM security_event WHERE last_at>=?`).get(now() - DAY)!;
    const { D, S, A, ...counts } = totals;
    const active = rules.list().filter(rules.active);
    const topIps = db.prepare<{ ip: string; score: number; events: number; lastAt: number }>(`SELECT ip,
      SUM(score) AS score,SUM(count) AS events,MAX(last_at) AS lastAt FROM security_event WHERE last_at>=?
      GROUP BY ip ORDER BY score DESC,events DESC LIMIT 20`).all(now() - DAY).map(row => ({
      ...row, blocked: Boolean(rules.activeBlock(row.ip)), protected: rules.isProtected(row.ip),
    }));
    const start = Math.floor(now() / 3600_000) * 3600_000 - 23 * 3600_000;
    const trendRows = db.prepare<{ hourAt: number; D: number; S: number; A: number }>(`SELECT
      (last_at/3600000)*3600000 AS hourAt,SUM(CASE WHEN level='D' THEN count ELSE 0 END) AS D,
      SUM(CASE WHEN level='S' THEN count ELSE 0 END) AS S,SUM(CASE WHEN level='A' THEN count ELSE 0 END) AS A
      FROM security_event WHERE last_at>=? GROUP BY hourAt`).all(start);
    return { mode: security.currentMode(), modeSource: security.modeSource,
      bearerPolicy: config.security.rtBearerPolicy, engineConfigured: Boolean(config.xmax.apiKey && config.xmax.apiBase),
      last24h: { ...counts, byLevel: { D, S, A } }, activeBlocks: {
        auto: active.filter(r => r.kind === 'block' && r.source === 'auto').length,
        manual: active.filter(r => r.kind === 'block' && r.source === 'manual').length,
      }, allowRules: active.filter(r => r.kind === 'allow').length, protectedIps: rules.protectedList().length, topIps,
      usageGaps: [...yesterday, ...today].filter(r => r.gapMs > 180_000 && r.gapMs > r.proxyMs * 0.2),
      trend: Array.from({ length: 24 }, (_, i) => {
        const hourAt = start + i * 3600_000;
        return trendRows.find(r => r.hourAt === hourAt) ?? { hourAt, D: 0, S: 0, A: 0 };
      }) };
  });
  app.get<{ Querystring: EventQuery }>('/admin/security/events', { preHandler: guard, schema: {
    querystring: { type: 'object', additionalProperties: false, properties: { ...pageProperties,
      level: { enum: ['D', 'S', 'A'] }, signal: { type: 'string', minLength: 3, maxLength: 32 },
      ip: { type: 'string', minLength: 2, maxLength: 45 }, deviceId: { type: 'integer', minimum: 1 },
      from: { type: 'integer', minimum: 0 }, to: { type: 'integer', minimum: 0 },
    } },
  } }, async req => {
    security.flush();
    if (req.query.from !== undefined && req.query.to !== undefined && req.query.from > req.query.to)
      throw new HttpError(400, 'BAD_REQUEST', '开始时间不能晚于结束时间');
    const clauses: string[] = [], args: (string | number)[] = [];
    for (const [field, column] of [['level', 'level'], ['signal', 'signal'], ['ip', 'ip'], ['deviceId', 'device_key'],
      ['from', 'last_at'], ['to', 'first_at']]) {
      const value = Object.entries(req.query).find(([key]) => key === field)?.[1];
      if (value === undefined) continue;
      clauses.push(`e.${column}${field === 'from' ? '>=' : field === 'to' ? '<=' : '='}?`);
      args.push(field === 'ip' ? normalizeIp(String(value)) : value);
    }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    return { items: db.prepare<EventRow>(`${eventSql}${where} ORDER BY e.last_at DESC,e.id DESC LIMIT ? OFFSET ?`)
      .all(...args, req.query.pageSize, (req.query.page - 1) * req.query.pageSize).map(eventView),
    total: db.prepare<{ n: number }>(`SELECT COUNT(*) AS n FROM security_event e${where}`).get(...args)!.n };
  });
  app.get<{ Querystring: { ip?: string; deviceId?: number } }>('/admin/security/timeline', { preHandler: guard,
    schema: { querystring: { type: 'object', additionalProperties: false, oneOf: [{ required: ['ip'] }, { required: ['deviceId'] }],
      properties: { ip: { type: 'string', minLength: 2, maxLength: 45 }, deviceId: { type: 'integer', minimum: 1 } } } },
  }, async req => {
    security.flush();
    const ip = req.query.ip === undefined ? undefined : normalizeIp(req.query.ip);
    if (ip && !isIP(ip)) throw new HttpError(400, 'BAD_REQUEST', 'IP 格式不正确');
    const items = db.prepare<EventRow>(`${eventSql} WHERE ${ip ? 'e.ip' : 'e.device_key'}=?
      ORDER BY e.last_at DESC,e.id DESC LIMIT 100`).all(ip ?? req.query.deviceId).map(eventView);
    const devices = ip ? db.prepare<{ id: number; code: string; name: string; lastSeenAt: number }>(`SELECT
      d.id,d.code,d.name,MAX(COALESCE(e.last_at,0),COALESCE(d.last_seen_at,0)) AS lastSeenAt FROM device d
      LEFT JOIN security_event e ON e.device_key=d.id AND e.ip=? AND e.last_at>=?
      WHERE (d.last_seen_ip=? AND d.last_seen_at>=?) OR e.id IS NOT NULL GROUP BY d.id`).all(ip, now() - 7 * DAY, ip, now() - 7 * DAY) :
      db.prepare<{ ip: string; lastSeenAt: number }>(`SELECT ip,MAX(t) AS lastSeenAt FROM (
        SELECT ip,last_at AS t FROM security_event WHERE device_key=? AND last_at>=?
        UNION ALL SELECT last_seen_ip,last_seen_at FROM device WHERE id=? AND last_seen_at>=? AND last_seen_ip IS NOT NULL
      ) GROUP BY ip`).all(req.query.deviceId, now() - 7 * DAY, req.query.deviceId, now() - 7 * DAY);
    return { items, rules: ip ? rules.matching(ip).map(r => ruleView(r, now())) : [], devices };
  });
  app.get<{ Querystring: { page: number; pageSize: number; risky?: number } }>('/admin/security/devices', {
    preHandler: guard, schema: { querystring: { type: 'object', additionalProperties: false,
      properties: { ...pageProperties, risky: { type: 'integer', const: 1 } } } },
  }, async req => {
    security.flush();
    const from = now() - 7 * DAY;
    const where = req.query.risky ? 'WHERE EXISTS(SELECT 1 FROM security_event e WHERE e.device_key=d.id AND e.last_at>=?)' : '';
    const args = req.query.risky ? [from] : [];
    const items = db.prepare<{ id: number; code: string; name: string; merchantId: number | null; status: string;
      lastSeenIp: string | null; lastSeenAt: number | null; rtEpoch: number; hw: string | null }>(`SELECT d.id,d.code,d.name,
      d.merchant_id AS merchantId,d.status,d.last_seen_ip AS lastSeenIp,d.last_seen_at AS lastSeenAt,
      d.rt_epoch AS rtEpoch,d.hw_hash AS hw FROM device d ${where} ORDER BY d.id DESC LIMIT ? OFFSET ?`)
      .all(...args, req.query.pageSize, (req.query.page - 1) * req.query.pageSize).map(({ hw, ...d }) => {
        const signals7d = db.prepare<{ signal: string; count: number }>(`SELECT signal,SUM(count) AS count
          FROM security_event WHERE device_key=? AND last_at>=? GROUP BY signal`).all(d.id, from);
        const ips7d = db.prepare<{ ip: string }>(`SELECT DISTINCT ip FROM security_event WHERE device_key=? AND last_at>=?
          UNION SELECT last_seen_ip FROM device WHERE id=? AND last_seen_at>=? AND last_seen_ip IS NOT NULL`).all(d.id, from, d.id, from);
        return { ...d, hwObserved: Boolean(hw), signals7d, ips7d: ips7d.map(v => v.ip),
          score7d: db.prepare<{ n: number }>('SELECT COALESCE(SUM(score),0) AS n FROM security_event WHERE device_key=? AND last_at>=?')
            .get(d.id, from)!.n,
          proxyMs7d: db.prepare<{ n: number }>(`SELECT COALESCE(SUM(COALESCE(closed_at,last_heartbeat_at)-first_seen_at),0) AS n
            FROM rt_session_usage WHERE device_id=? AND scope='tryon' AND first_seen_at>=?`).get(d.id, from)!.n,
          reportedMs7d: db.prepare<{ n: number }>(`SELECT COALESCE(SUM(duration_ms),0) AS n FROM point_ledger
            WHERE device_id=? AND type='TRYON_CONSUME' AND created_at>=?`).get(d.id, from)!.n };
      });
    return { items, total: db.prepare<{ n: number }>(`SELECT COUNT(*) AS n FROM device d ${where}`).get(...args)!.n };
  });
  app.get('/admin/security/honeypots', { preHandler: guard }, async () => {
    security.flush();
    const items = [...HONEYPOT_PATHS.map(path => ({ signal: 'hp.path', label: path, path })),
      { signal: 'hp.canary', label: '诱饵票据/诱饵引用', path: '' }].map(item => {
      const rows = db.prepare<{ hits24h: number; hits30d: number; lastAt: number | null }>(`SELECT
        COALESCE(SUM(CASE WHEN last_at>=? THEN count ELSE 0 END),0) AS hits24h,
        COALESCE(SUM(count),0) AS hits30d,MAX(last_at) AS lastAt FROM security_event
        WHERE signal=? AND last_at>=?${item.path ? ' AND path=?' : ''}`)
        .get(now() - DAY, item.signal, now() - 30 * DAY, ...(item.path ? [item.path] : []))!;
      const last = db.prepare<{ ip: string }>(`SELECT ip FROM security_event WHERE signal=?
        ${item.path ? 'AND path=?' : ''} ORDER BY last_at DESC,id DESC LIMIT 1`)
        .get(item.signal, ...(item.path ? [item.path] : []));
      return { signal: item.signal, label: item.label, ...rows, lastIp: last?.ip ?? null };
    });
    return { items };
  });
}
