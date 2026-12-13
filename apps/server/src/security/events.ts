import type { Db } from '../payments/types.ts';
import { SIGNALS, type EventInput, type SecurityEventRow } from './types.ts';

const DAY = 86_400_000;
export function redact(value: string, limit = 200): string {
  return value.replace(/(?:rt1\.|rtref1:)[^\s"'<>]*/gi, '[redacted]')
    .replace(/Bearer(?:\s+[^\s"'<>]+)?/gi, '[redacted]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[url]')
    .replace(/[A-Za-z0-9_-]{32,}/g, '[redacted]')
    .replace(/(?:cookie|password|secret|sl_dbg|token)\s*[:=]\s*[^\s;,]+/gi, '[redacted]')
    .replace(/[\u0000-\u001f\u007f]/g, '').slice(0, limit);
}
export function createEvents(db: Db, now: () => number) {
  const buffer = new Map<string, SecurityEventRow>();
  const insert = db.prepare(`INSERT INTO security_event
    (bucket_at,first_at,last_at,level,signal,score,ip,device_key,account_id,path_group,method,path,ua,action,count,note)
    VALUES (@bucket_at,@first_at,@last_at,@level,@signal,@score,@ip,@device_key,@account_id,@path_group,
      @method,@path,@ua,@action,@count,@note)
    ON CONFLICT(bucket_at,signal,ip,device_key,path_group,action) DO UPDATE SET
      first_at=MIN(first_at,excluded.first_at),last_at=MAX(last_at,excluded.last_at),
      count=count+excluded.count,score=score+excluded.score`);
  function flush() {
    if (!buffer.size) return;
    db.transaction(() => { for (const row of buffer.values()) insert.run(row); })();
    buffer.clear();
  }
  function emit(input: EventInput) {
    const t = now(), def = SIGNALS[input.signal];
    const row: SecurityEventRow = {
      bucket_at: Math.floor(t / 60_000) * 60_000, first_at: t, last_at: t,
      level: input.level ?? def.level, signal: input.signal, score: input.score ?? def.score,
      ip: input.ip, device_key: input.deviceId ?? 0, account_id: input.accountId ?? null,
      path_group: input.pathGroup ?? 'P', method: redact(input.method ?? '', 8),
      path: redact((input.path ?? '').split('?')[0], 200), ua: redact(input.ua ?? '', 160),
      action: input.action ?? 'logged', count: 1, note: redact(input.note ?? ''),
    };
    const key = `${row.bucket_at}|${row.signal}|${row.ip}|${row.device_key}|${row.path_group}|${row.action}`;
    const previous = buffer.get(key);
    if (previous) { previous.last_at = t; previous.count += 1; previous.score += row.score; }
    else buffer.set(key, row);
    if (buffer.size >= 200) flush();
  }
  function purge() {
    flush();
    const remove = db.prepare(`DELETE FROM security_event WHERE id IN (
      SELECT id FROM security_event WHERE
      ((level='D' OR signal LIKE 'hp.%') AND last_at < ?) OR
      (level!='D' AND signal NOT LIKE 'hp.%' AND last_at < ?) LIMIT 5000)`);
    while (remove.run(now() - 180 * DAY, now() - 30 * DAY).changes > 0) { /* bounded transactions */ }
  }
  return { emit, flush, purge, get size() { return buffer.size; } };
}
