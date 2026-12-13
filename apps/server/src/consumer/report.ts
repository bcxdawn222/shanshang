import { HttpError } from '../lib/http.js';
import type { Context, Kind } from './types.ts';

export interface ReportQuery {
  page?: number; pageSize?: number; kind?: Kind; deviceId?: number; dateFrom?: string; dateTo?: string;
  paymentStatus?: string; refundStatus?: string;
}
export interface Totals {
  paidCount: number; paidFen: number; fulfilledCount: number; redirectCount: number;
  refundPendingCount: number; refundedFen: number; netFen: number;
}
export interface Group extends Totals { date: string; kind: Kind; contentId: number; title: string; deviceId: number }
function parseBeijingDayStart(day: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new HttpError(400, 'INVALID_RANGE', '请选择不超过366天的有效日期范围');
  const ts = Date.parse(`${day}T00:00:00+08:00`);
  if (!Number.isFinite(ts) || new Date(ts + 8 * 3600_000).toISOString().slice(0, 10) !== day)
    throw new HttpError(400, 'INVALID_RANGE', '请选择不超过366天的有效日期范围');
  return ts;
}
export function range(ctx: Context, q: ReportQuery) {
  const today = new Date(ctx.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const end = q.dateTo ?? today;
  const endStart = parseBeijingDayStart(end);
  const start = q.dateFrom ?? new Date(endStart - 29 * 86400_000 + 8 * 3600_000).toISOString().slice(0, 10);
  const from = parseBeijingDayStart(start);
  const to = endStart + 86400_000;
  if (from >= to || to - from > 366 * 86400_000)
    throw new HttpError(400, 'INVALID_RANGE', '请选择不超过366天的有效日期范围');
  return { from, to };
}
const empty = (): Totals => ({ paidCount: 0, paidFen: 0, fulfilledCount: 0, redirectCount: 0, refundPendingCount: 0, refundedFen: 0, netFen: 0 });
export function settlement(ctx: Context, q: ReportQuery) {
  const { from, to } = range(ctx, q);
  const extraClauses: string[] = [];
  const extraArgs: unknown[] = [];
  if (q.kind) { extraClauses.push('o.kind=?'); extraArgs.push(q.kind); }
  if (q.deviceId !== undefined) { extraClauses.push('o.device_id=?'); extraArgs.push(q.deviceId); }
  const extraSql = extraClauses.length ? ` AND ${extraClauses.join(' AND ')}` : '';
  const rows = ctx.db.prepare<{ date: string; kind: Kind; content_id: number; title_snapshot: string; device_id: number;
    event_kind: string; cnt: number; amount_sum: number }>(`SELECT
    date((e.occurred_at + 28800000) / 1000, 'unixepoch') date,
    o.kind, o.content_id, MAX(o.title_snapshot) title_snapshot, o.device_id,
    e.kind event_kind, COUNT(*) cnt, COALESCE(SUM(o.amount_fen), 0) amount_sum
    FROM consumer_event e JOIN consumer_order o ON o.order_no=e.order_no
    WHERE e.occurred_at>=? AND e.occurred_at<?${extraSql}
    GROUP BY date, o.kind, o.content_id, o.device_id, e.kind`).all(from, to, ...extraArgs);
  const groups = new Map<string, Group>(), totals = empty();
  const group = (date: string, kind: Kind, contentId: number, title: string, deviceId: number) => {
    const key = `${date}/${kind}/${contentId}/${deviceId}`;
    let g = groups.get(key);
    if (!g) { g = { date, kind, contentId, title, deviceId, ...empty() }; groups.set(key, g); }
    return g;
  };
  for (const r of rows) {
    const g = group(r.date, r.kind, r.content_id, r.title_snapshot, r.device_id);
    for (const item of [g, totals]) {
      if (r.event_kind === 'paid') { item.paidCount += r.cnt; item.paidFen += r.amount_sum; }
      if (r.event_kind === 'redirect') { item.redirectCount += r.cnt; item.fulfilledCount += r.cnt; }
      if (r.event_kind === 'character_completed') item.fulfilledCount += r.cnt;
      if (r.event_kind === 'refund_succeeded') item.refundedFen += r.amount_sum;
      item.netFen = item.paidFen - item.refundedFen;
    }
  }
  const pending = ctx.db.prepare<{ date: string; kind: Kind; content_id: number; title_snapshot: string; device_id: number; cnt: number }>(
    `SELECT date((r.created_at + 28800000) / 1000, 'unixepoch') date,
      o.kind, o.content_id, MAX(o.title_snapshot) title_snapshot, o.device_id, COUNT(*) cnt
      FROM consumer_refund r JOIN consumer_order o ON o.order_no=r.order_no
      WHERE r.status!='success' AND r.created_at>=? AND r.created_at<?${extraSql}
      GROUP BY date, o.kind, o.content_id, o.device_id`).all(from, to, ...extraArgs);
  for (const r of pending) {
    group(r.date, r.kind, r.content_id, r.title_snapshot, r.device_id).refundPendingCount += r.cnt;
    totals.refundPendingCount += r.cnt;
  }
  return { groups: [...groups.values()].sort((a, b) => b.date.localeCompare(a.date)), totals };
}
