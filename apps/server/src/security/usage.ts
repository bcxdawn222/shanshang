import { shanghaiDay } from '../lib/stats.js';
import type { Db } from '../payments/types.ts';
import type { EventInput, RtSessionUsage, Scope } from './types.ts';

const DAY = 86_400_000, OFFSET = 8 * 3600_000;
export interface UsageGap {
  deviceId: number; code: string; name: string; day: string; proxyMs: number; reportedMs: number; gapMs: number;
}
export function createUsage(db: Db, now: () => number, emit: (input: EventInput) => void) {
  const buffer = new Map<string, RtSessionUsage>();
  const alerted = new Set<string>();
  let lastCheckedDay = '';
  const key = (deviceId: number, sessionId: string) => `${deviceId}|${sessionId}`;
  function created(deviceId: number, sessionId: string, scope: Scope, model: string) {
    const id = key(deviceId, sessionId);
    if (buffer.has(id) || db.prepare('SELECT 1 FROM rt_session_usage WHERE device_id=? AND session_id=?').get(deviceId, sessionId)) return;
    buffer.set(id, { device_id: deviceId, session_id: sessionId, scope, model,
      first_seen_at: now(), last_heartbeat_at: now(), heartbeats: 0, closed_at: null });
  }
  function update(deviceId: number, sessionId: string, closed = false) {
    const id = key(deviceId, sessionId);
    const row = buffer.get(id) ?? db.prepare<RtSessionUsage>('SELECT * FROM rt_session_usage WHERE device_id=? AND session_id=?').get(deviceId, sessionId);
    if (!row || row.closed_at !== null) return;
    if (closed) row.closed_at = now();
    else { row.last_heartbeat_at = now(); row.heartbeats += 1; }
    buffer.set(id, row);
  }
  function flush() {
    const insert = db.prepare(`INSERT INTO rt_session_usage
      (device_id,session_id,scope,model,first_seen_at,last_heartbeat_at,heartbeats,closed_at)
      VALUES(@device_id,@session_id,@scope,@model,@first_seen_at,@last_heartbeat_at,@heartbeats,@closed_at)
      ON CONFLICT(device_id,session_id) DO UPDATE SET last_heartbeat_at=MAX(last_heartbeat_at,excluded.last_heartbeat_at),
      heartbeats=MAX(heartbeats,excluded.heartbeats),closed_at=COALESCE(closed_at,excluded.closed_at)`);
    db.transaction(() => { for (const row of buffer.values()) insert.run(row); })();
    buffer.clear();
  }
  function reconcile(day: string, alert = false): UsageGap[] {
    flush();
    const from = Date.parse(`${day}T00:00:00+08:00`), to = from + DAY;
    const rows = db.prepare<Omit<UsageGap, 'day' | 'gapMs'> & { ip: string | null }>(`SELECT d.id AS deviceId,d.code,d.name,d.last_seen_ip AS ip,
      COALESCE(u.ms,0) AS proxyMs,COALESCE(p.ms,0) AS reportedMs FROM device d
      LEFT JOIN (SELECT device_id,SUM(COALESCE(closed_at,last_heartbeat_at)-first_seen_at) AS ms
        FROM rt_session_usage WHERE scope='tryon' AND first_seen_at>=? AND first_seen_at<? GROUP BY device_id) u ON u.device_id=d.id
      LEFT JOIN (SELECT device_id,SUM(duration_ms) AS ms FROM point_ledger
        WHERE type='TRYON_CONSUME' AND created_at>=? AND created_at<? GROUP BY device_id) p ON p.device_id=d.id
      WHERE COALESCE(u.ms,0)>0 OR COALESCE(p.ms,0)>0`).all(from, to, from, to);
    const results = rows.map(({ ip, ...row }) => ({ ...row, day, gapMs: row.proxyMs - row.reportedMs }));
    if (alert && day < shanghaiDay(now())) for (const row of rows) {
      const gap = row.proxyMs - row.reportedMs, alertKey = `${day}|${row.deviceId}`;
      if (gap <= 180_000 || gap <= 0.2 * row.proxyMs || alerted.has(alertKey)) continue;
      const duplicate = db.prepare(`SELECT 1 FROM security_event
        WHERE signal='usage.gap' AND device_key=? AND note=? LIMIT 1`).get(row.deviceId, `day=${day}`);
      if (!duplicate) {
        emit({ signal: 'usage.gap', ip: row.ip ?? '0.0.0.0', deviceId: row.deviceId, pathGroup: 'E', note: `day=${day}` });
        alerted.add(alertKey);
      }
    }
    return results;
  }
  function checkDaily() {
    const today = shanghaiDay(now());
    if ((now() + OFFSET) % DAY < 600_000 || lastCheckedDay === today) return;
    reconcile(shanghaiDay(now() - DAY), true);
    lastCheckedDay = today;
  }
  function purge() {
    const remove = db.prepare(`DELETE FROM rt_session_usage WHERE rowid IN (
      SELECT rowid FROM rt_session_usage WHERE first_seen_at<? LIMIT 5000)`);
    while (remove.run(now() - 90 * DAY).changes > 0) { /* bounded transactions */ }
    for (const id of alerted) if (id.split('|')[0] < shanghaiDay(now() - 90 * DAY)) alerted.delete(id);
  }
  return { created, heartbeat: (d: number, s: string) => update(d, s),
    closed: (d: number, s: string) => update(d, s, true), flush, reconcile, checkDaily, purge };
}
