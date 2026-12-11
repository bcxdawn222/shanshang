import { HttpError } from '../lib/http.js';
import type { Db } from '../payments/types.ts';
import type { Subscription, SubscriptionInput, SubscriptionRow } from './types.ts';
import { endDay } from './cost.ts';

export function subscriptionView(row: SubscriptionRow): Subscription {
  return { id: row.id, amountFen: row.amount_fen, cycleMonths: row.cycle_months,
    startDay: row.start_day, endDay: row.end_day, createdAt: row.created_at, updatedAt: row.updated_at };
}
export function findSubscription(db: Db, merchantId: number, id: number): SubscriptionRow {
  const row = db.prepare<SubscriptionRow>('SELECT * FROM merchant_subscription WHERE id=? AND merchant_id=?')
    .get(id, merchantId);
  if (!row) throw new HttpError(404, 'SUBSCRIPTION_NOT_FOUND', '订阅记录不存在');
  return row;
}
export function saveSubscription(db: Db, merchantId: number, input: SubscriptionInput, now: number, id = 0) {
  const end = endDay(input.startDay, input.cycleMonths);
  const overlap = db.prepare<{ id: number }>(`SELECT id FROM merchant_subscription
    WHERE merchant_id=? AND id<>? AND start_day<? AND end_day>? LIMIT 1`)
    .get(merchantId, id, end, input.startDay);
  if (overlap) throw new HttpError(409, 'SUBSCRIPTION_OVERLAP', '该日期与已有订阅周期重叠，请更正原记录或选择衔接日期');
  const row = id
    ? db.prepare<SubscriptionRow>(`UPDATE merchant_subscription SET amount_fen=?,cycle_months=?,start_day=?,end_day=?,updated_at=?
      WHERE id=? AND merchant_id=? RETURNING *`).get(input.amountFen, input.cycleMonths, input.startDay, end, now, id, merchantId)
    : db.prepare<SubscriptionRow>(`INSERT INTO merchant_subscription
      (merchant_id,amount_fen,cycle_months,start_day,end_day,created_at,updated_at) VALUES(?,?,?,?,?,?,?) RETURNING *`)
      .get(merchantId, input.amountFen, input.cycleMonths, input.startDay, end, now, now);
  if (!row) throw new HttpError(404, 'SUBSCRIPTION_NOT_FOUND', '订阅记录不存在');
  return row;
}
