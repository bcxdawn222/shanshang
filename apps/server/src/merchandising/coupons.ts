import { HttpError } from '../lib/http.js';
import type { Db } from '../payments/types.ts';
import { collectionKey } from './catalog.ts';

export interface CouponInput {
  name: string; kind: 'reduce' | 'discount' | 'experience'; amountFen: number; minSpendFen: number;
  discount: number; totalCount: number; validDays: number; startsAt: number; endsAt: number;
  collectionKey: string; weekdays: number[]; startMinute: number; endMinute: number;
}
export interface CouponRow {
  id: number; merchant_id: number; name: string; kind: CouponInput['kind']; amount_fen: number;
  min_spend_fen: number; discount: number; total_count: number; issued_count: number; valid_days: number;
  starts_at: number; ends_at: number; collection_key: string; weekdays: string;
  start_minute: number; end_minute: number; enabled: number; created_at: number; redeemed_count?: number;
}
interface ClaimRow extends CouponRow { expires_at: number; order_fen: number | null; discount_fen: number | null }
const money = (fen: number) => (fen / 100).toFixed(2);
export function couponRule(row: CouponRow): string {
  if (row.kind === 'discount') return `满 ¥${money(row.min_spend_fen)}享 ${row.discount / 10} 折`;
  return `满 ¥${money(row.min_spend_fen)}减 ¥${money(row.amount_fen)}${row.kind === 'experience' ? '（体验券）' : ''}`;
}
export function couponView(row: CouponRow, now: number) {
  return { id: row.id, name: row.name, kind: row.kind, rule: couponRule(row), amountFen: row.amount_fen,
    minSpendFen: row.min_spend_fen, discount: row.discount, totalCount: row.total_count,
    issuedCount: row.issued_count, redeemedCount: row.redeemed_count ?? 0, validDays: row.valid_days,
    startsAt: row.starts_at, endsAt: row.ends_at, collectionKey: row.collection_key,
    weekdays: JSON.parse(row.weekdays) as number[], startMinute: row.start_minute, endMinute: row.end_minute,
    enabled: Boolean(row.enabled), claimMethod: '设备扫码',
    state: !row.enabled ? 'stopped' : row.ends_at <= now ? 'expired' : row.issued_count >= row.total_count
      ? 'exhausted' : row.starts_at > now ? 'scheduled' : 'active' };
}
export function couponTimeAllowed(row: CouponRow, now: number): boolean {
  const time = new Date(now + 8 * 3600000);
  const minute = time.getUTCHours() * 60 + time.getUTCMinutes();
  const weekdays: number[] = JSON.parse(row.weekdays);
  return weekdays.includes(time.getUTCDay() || 7) && minute >= row.start_minute && minute < row.end_minute;
}
export function claimCoupon(db: Db, snapshotId: number, now: number) {
  if (db.prepare<{ n: number }>('SELECT 1 n FROM coupon_claim WHERE snapshot_id=?').get(snapshotId))
    return snapshotCoupon(db, snapshotId);
  const snapshot = db.prepare<{ merchant_id: number; expires_at: number; collection_key: string; gender: string; set_type: string }>(
    `SELECT s.merchant_id,s.expires_at,g.collection_key,g.gender,g.set_type
      FROM snapshot s JOIN garment g ON g.id=s.garment_id WHERE s.id=?`).get(snapshotId);
  if (!snapshot) throw new HttpError(404, 'SNAPSHOT_NOT_FOUND', '快照不存在');
  const candidates = db.prepare<CouponRow>(`SELECT * FROM coupon WHERE merchant_id=? AND enabled=1
    AND starts_at<=? AND ends_at>? AND issued_count<total_count AND (collection_key='all' OR collection_key=?)
    ORDER BY id DESC`).all(snapshot.merchant_id, now, now, collectionKey(snapshot));
  const coupon = candidates.find(row => couponTimeAllowed(row, now));
  if (!coupon) return null;
  const expiresAt = Math.min(snapshot.expires_at, coupon.ends_at, now + coupon.valid_days * 86400000);
  db.prepare('INSERT INTO coupon_claim(snapshot_id,coupon_id,expires_at) VALUES(?,?,?)').run(snapshotId, coupon.id, expiresAt);
  db.prepare('UPDATE coupon SET issued_count=issued_count+1 WHERE id=?').run(coupon.id);
  return snapshotCoupon(db, snapshotId);
}
export function snapshotCoupon(db: Db, snapshotId: number) {
  const row = db.prepare<ClaimRow>(`SELECT c.*,cc.expires_at,cc.order_fen,cc.discount_fen FROM coupon_claim cc
    JOIN coupon c ON c.id=cc.coupon_id WHERE cc.snapshot_id=?`).get(snapshotId);
  return row ? { id: row.id, name: row.name, rule: couponRule(row), expiresAt: row.expires_at,
    minSpendFen: row.min_spend_fen, orderFen: row.order_fen, discountFen: row.discount_fen,
    weekdays: JSON.parse(row.weekdays) as number[], startMinute: row.start_minute, endMinute: row.end_minute } : null;
}
export function redeemCoupon(db: Db, snapshotId: number, orderFen: number | undefined, now: number) {
  const row = db.prepare<ClaimRow>(`SELECT c.*,cc.expires_at,cc.order_fen FROM coupon_claim cc
    JOIN coupon c ON c.id=cc.coupon_id WHERE cc.snapshot_id=?`).get(snapshotId);
  if (!row) return;
  if (row.order_fen !== null) throw new HttpError(409, 'SNAPSHOT_REDEEMED', '该优惠已核销，不能重复核销');
  if (row.expires_at <= now) throw new HttpError(410, 'COUPON_EXPIRED', '优惠券已过期');
  if (!couponTimeAllowed(row, now)) throw new HttpError(409, 'COUPON_TIME', '当前不在该券适用星期或时段内');
  if (orderFen === undefined) throw new HttpError(400, 'ORDER_AMOUNT_REQUIRED', '请填写实际订单金额');
  if (orderFen < row.min_spend_fen) throw new HttpError(409, 'COUPON_THRESHOLD', '订单金额未达到使用门槛');
  const discountFen = row.kind === 'discount' ? Math.floor(orderFen * (100 - row.discount) / 100)
    : Math.min(orderFen, row.amount_fen);
  const res = db.prepare('UPDATE coupon_claim SET order_fen=?,discount_fen=? WHERE snapshot_id=? AND order_fen IS NULL')
    .run(orderFen, discountFen, snapshotId);
  if (!res.changes) throw new HttpError(409, 'SNAPSHOT_REDEEMED', '该优惠已核销，不能重复核销');
}
