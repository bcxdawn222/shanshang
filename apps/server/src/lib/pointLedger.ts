import { toPoints } from './points.js';
import type { Db } from '../payments/types.ts';

export interface ConsumptionItem {
  id: number; merchantId: number; brandName: string; type: string; source: 'online_recharge' | null;
  amount: number; amountMilli: number; balanceAfter: number;
  garmentId: number | null; garmentTitle: string | null; garmentImageUrl: string | null;
  garmentGender: 'female' | 'male' | 'kid' | null; deviceId: number | null;
  durationMs: number | null; note: string; createdAt: number; occurredAt: number;
  settledAt: number; segmentCount: number; consumedPoints: number | null;
}
interface LedgerRow {
  id: number; merchant_id: number; brand_name: string; type: string; amount_milli: number; online_recharge: number;
  balance_after_milli: number; garment_id: number | null; garment_title: string | null;
  image_key: string | null; gender: ConsumptionItem['garmentGender']; device_id: number | null;
  duration_ms: number | null; note: string; created_at: number; occurred_at: number; segment_count: number;
}
interface LedgerQuery {
  merchantId?: number | null; deviceId?: number | null; type?: string | null;
  /** 只列当前绑定在该商家名下的设备产生的记录（被代付商家的设备看代付方账本时用） */
  deviceOwnerId?: number | null;
  /** 只列这个商家自己服饰的记录（被代付商家看自己服饰的消耗时用，配合 merchantId=null 跨账本） */
  garmentOwnerId?: number | null;
  page?: number; pageSize?: number; offset?: number; view?: 'raw' | 'sessions';
}
interface ConsumptionTotals { count: number; durationMs: number; consumedPoints: number }
export interface ConsumptionSummary { last24h: ConsumptionTotals; last7d: ConsumptionTotals }

// 在同一商家的每台设备内按 id 标记连续组，再筛选设备，保留 A→B→A。
const sessionEntries = `WITH ordered AS (
  SELECT l.*, CASE WHEN type='TRYON_CONSUME' AND session_id IS NOT NULL AND session_id!=''
    AND LAG(type) OVER w='TRYON_CONSUME' AND session_id=LAG(session_id) OVER w
    AND garment_id IS LAG(garment_id) OVER w AND device_id IS LAG(device_id) OVER w
    THEN 0 ELSE 1 END AS split
  FROM point_ledger l WHERE (? IS NULL OR merchant_id=?) AND type='TRYON_CONSUME'
  WINDOW w AS (PARTITION BY merchant_id, COALESCE(device_id, -1) ORDER BY id)
), islands AS (
  SELECT *, SUM(split) OVER (PARTITION BY merchant_id, COALESCE(device_id, -1) ORDER BY id) AS island FROM ordered
), grouped AS (
  SELECT merchant_id,island,MIN(id) AS first_id,MAX(id) AS last_id,SUM(amount_milli) AS amount_milli,
    SUM(duration_ms) AS duration_ms,COUNT(*) AS segment_count FROM islands GROUP BY merchant_id,COALESCE(device_id, -1),island
), entries AS (
  SELECT last.id,last.merchant_id,last.type,grouped.amount_milli,last.balance_after_milli,
    last.garment_id,last.device_id,grouped.duration_ms,last.note,last.created_at,
    COALESCE(first.occurred_at,first.created_at) AS occurred_at,grouped.segment_count
  FROM grouped JOIN point_ledger first ON first.id=grouped.first_id JOIN point_ledger last ON last.id=grouped.last_id
  UNION ALL SELECT id,merchant_id,type,amount_milli,balance_after_milli,garment_id,device_id,duration_ms,note,created_at,
    COALESCE(occurred_at,created_at),1 FROM point_ledger WHERE type!='TRYON_CONSUME' AND (? IS NULL OR merchant_id=?)
)`;
const rawEntries = `WITH entries AS (
  SELECT id,merchant_id,type,amount_milli,balance_after_milli,garment_id,device_id,duration_ms,note,created_at,
    COALESCE(occurred_at,created_at) AS occurred_at,1 AS segment_count
  FROM point_ledger WHERE (? IS NULL OR merchant_id=?)
)`;
const filter = `WHERE (? IS NULL OR l.type=?) AND (? IS NULL OR l.device_id=?)
  AND (? IS NULL OR l.device_id IN (SELECT id FROM device WHERE merchant_id=?))
  AND (? IS NULL OR l.garment_id IN (SELECT id FROM garment WHERE merchant_id=?))`;
function ledgerView(row: LedgerRow): ConsumptionItem {
  return {
    id: row.id, merchantId: row.merchant_id, brandName: row.brand_name, type: row.type,
    source: row.online_recharge ? 'online_recharge' : null,
    amount: toPoints(row.amount_milli), amountMilli: row.amount_milli, balanceAfter: toPoints(row.balance_after_milli),
    garmentId: row.garment_id, garmentTitle: row.garment_title, garmentImageUrl: row.image_key ? `media/${row.image_key}` : null, garmentGender: row.gender,
    deviceId: row.device_id, durationMs: row.duration_ms, note: row.note,
    createdAt: row.created_at, occurredAt: row.occurred_at, settledAt: row.created_at, segmentCount: row.segment_count,
    consumedPoints: row.type === 'TRYON_CONSUME' ? toPoints(-row.amount_milli) : null,
  };
}
export function queryLedger(db: Db, { merchantId = null, deviceId = null, type = null, deviceOwnerId = null, garmentOwnerId = null,
  page = 1, pageSize = 20, offset = (page - 1) * pageSize, view = 'raw' }: LedgerQuery) {
  const cte = view === 'sessions' ? sessionEntries : rawEntries;
  const args = [...(view === 'sessions' ? [merchantId, merchantId, merchantId, merchantId] : [merchantId, merchantId]), type, type, deviceId, deviceId,
    deviceOwnerId, deviceOwnerId, garmentOwnerId, garmentOwnerId];
  const total = db.prepare<{ total: number }>(`${cte} SELECT COUNT(*) AS total FROM entries l ${filter}`).get(...args);
  if (!total) throw new Error('Ledger count unavailable');
  const rows = db.prepare<LedgerRow>(`${cte} SELECT l.*,m.brand_name,g.title AS garment_title,g.image_key,g.gender,
    EXISTS(SELECT 1 FROM recharge_order r WHERE r.ledger_id=l.id) AS online_recharge
    FROM entries l JOIN merchant m ON m.account_id=l.merchant_id LEFT JOIN garment g ON g.id=l.garment_id
    ${filter} ORDER BY l.id DESC LIMIT ? OFFSET ?`).all(...args, pageSize, offset);
  return { items: rows.map(ledgerView), total: total.total };
}
export function consumptionSummary(db: Db, merchantId: number | null, now: number, deviceId: number | null = null,
  deviceOwnerId: number | null = null, garmentOwnerId: number | null = null): ConsumptionSummary {
  const summary = db.prepare<{ count24: number; duration24: number; points24: number; count7: number; duration7: number; points7: number }>(`${sessionEntries}
    SELECT COUNT(CASE WHEN occurred_at>=? THEN 1 END) AS count24,
      COALESCE(SUM(CASE WHEN occurred_at>=? THEN duration_ms ELSE 0 END),0) AS duration24,
      COALESCE(SUM(CASE WHEN occurred_at>=? THEN -amount_milli ELSE 0 END),0) AS points24,
      COUNT(*) AS count7,COALESCE(SUM(duration_ms),0) AS duration7,COALESCE(SUM(-amount_milli),0) AS points7
    FROM entries WHERE type='TRYON_CONSUME' AND occurred_at>=? AND occurred_at<=? AND (? IS NULL OR device_id=?)
      AND (? IS NULL OR device_id IN (SELECT id FROM device WHERE merchant_id=?))
      AND (? IS NULL OR garment_id IN (SELECT id FROM garment WHERE merchant_id=?))`)
    .get(merchantId, merchantId, merchantId, merchantId, now - 86400000, now - 86400000, now - 86400000, now - 7 * 86400000, now, deviceId, deviceId,
      deviceOwnerId, deviceOwnerId, garmentOwnerId, garmentOwnerId);
  if (!summary) throw new Error('Consumption summary unavailable');
  return {
    last24h: { count: summary.count24, durationMs: summary.duration24, consumedPoints: toPoints(summary.points24) },
    last7d: { count: summary.count7, durationMs: summary.duration7, consumedPoints: toPoints(summary.points7) },
  };
}
