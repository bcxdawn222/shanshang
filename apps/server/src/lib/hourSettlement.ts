// 按小时计费的月度结算单：生成、状态流转、逾期判断（spec/changes/hourly-channel-billing 第二期）
import type { Db } from '../payments/types.ts';
import { HttpError } from './http.js';
import { currentMonth, monthRange, shiftMonth } from '../routes/adminHourly.ts';

const DAY_MS = 86_400_000;
/** 每月几号生成上月结算单（北京时间） */
export const GENERATE_DAY = 5;
/** 每月几号当天结束前要付款（北京时间） */
export const DUE_DAY = 15;
const SHANGHAI_OFFSET_MS = 8 * 3600_000;

export type SettlementStatus = 'unpaid' | 'paid' | 'invoiced' | 'void';

/** 账单月 month 的付款截止：次月 DUE_DAY 日 24:00（北京时间） */
export function dueAtOf(month: string): number {
  return monthRange(shiftMonth(month, 1)).from + DUE_DAY * DAY_MS;
}

/** 生成某个已经过完的月份的结算单；同一商家同一月只生成一次。返回新生成的张数 */
export function generateSettlements(db: Db, month: string, now: number): number {
  const { from, to } = monthRange(month);
  if (to > now) throw new HttpError(400, 'MONTH_NOT_FINISHED', `${month} 还没过完，不能出结算单`);
  const res = db.prepare(
    `INSERT OR IGNORE INTO hour_settlement
       (merchant_id, month, recharge_hours, settle_price_fen, amount_fen, due_at, created_at, updated_at)
     SELECT l.merchant_id, @month, SUM(l.hours), m.settle_price_fen, SUM(l.hours) * m.settle_price_fen, @due, @now, @now
       FROM hour_ledger l JOIN merchant m ON m.account_id = l.merchant_id
      WHERE l.type = 'RECHARGE' AND l.created_at >= @from AND l.created_at < @to
      GROUP BY l.merchant_id
     HAVING SUM(l.hours) > 0`,
  ).run({ month, due: dueAtOf(month), now, from, to });
  return Number(res.changes);
}

/** 定时任务：北京时间每月 GENERATE_DAY 日起生成上月结算单（重复调用不会多生成） */
export function autoGenerateSettlements(db: Db, now: number): number {
  const day = new Date(now + SHANGHAI_OFFSET_MS).getUTCDate();
  if (day < GENERATE_DAY) return 0;
  return generateSettlements(db, shiftMonth(currentMonth(now), -1), now);
}

interface SettlementRecord {
  id: number; merchant_id: number; brand_name: string | null; month: string; recharge_hours: number; settle_price_fen: number;
  amount_fen: number; due_at: number; status: SettlementStatus; paid_at: number | null; paid_note: string;
  invoiced_at: number | null; invoice_no: string; void_note: string; created_at: number;
}

const view = (r: SettlementRecord, now: number) => ({
  id: r.id, merchantId: r.merchant_id, brandName: r.brand_name ?? '', month: r.month, rechargeHours: r.recharge_hours,
  settlePriceFen: r.settle_price_fen, amountFen: r.amount_fen, dueAt: r.due_at, status: r.status,
  overdue: r.status === 'unpaid' && now >= r.due_at, paidAt: r.paid_at, paidNote: r.paid_note, invoicedAt: r.invoiced_at,
  invoiceNo: r.invoice_no, voidNote: r.void_note, createdAt: r.created_at,
});
const SELECT = `SELECT s.*, m.brand_name FROM hour_settlement s LEFT JOIN merchant m ON m.account_id = s.merchant_id`;

export function listSettlements(db: Db, { month = null, status = null }: { month?: string | null; status?: string | null }, now: number) {
  const rows = db.prepare<SettlementRecord>(
    `${SELECT}
      WHERE (@month IS NULL OR s.month = @month)
        AND (@status IS NULL OR (@status = 'overdue' AND s.status = 'unpaid' AND s.due_at <= @now) OR s.status = @status)
      ORDER BY s.month DESC, s.status = 'unpaid' DESC, s.amount_fen DESC, s.id
      LIMIT 1000`,
  ).all({ month, status, now });
  const items = rows.map(r => view(r, now));
  const sum = (pick: (i: ReturnType<typeof view>) => boolean) => items.filter(pick).reduce((s, i) => s + i.amountFen, 0);
  return {
    items,
    summary: {
      unpaidFen: sum(i => i.status === 'unpaid'),
      overdueFen: sum(i => i.overdue),
      overdueCount: items.filter(i => i.overdue).length,
      paidFen: sum(i => i.status === 'paid' || i.status === 'invoiced'),
    },
  };
}

function load(db: Db, id: number) {
  const r = db.prepare<SettlementRecord>(`${SELECT} WHERE s.id = ?`).get(id);
  if (!r) throw new HttpError(404, 'SETTLEMENT_NOT_FOUND', '结算单不存在');
  return r;
}
const STATUS_TEXT: Record<SettlementStatus, string> = { unpaid: '待付款', paid: '已到账', invoiced: '已开票', void: '已作废' };
function expect(r: SettlementRecord, status: SettlementStatus, action: string) {
  if (r.status !== status) throw new HttpError(409, 'INVALID_STATUS', `结算单现在是「${STATUS_TEXT[r.status]}」，不能${action}`);
}

/** 确认到账：待付款 → 已到账；逾期的确认后不再算逾期 */
export function markPaid(db: Db, id: number, note: string, now: number) {
  const r = load(db, id);
  expect(r, 'unpaid', '确认到账');
  db.prepare("UPDATE hour_settlement SET status = 'paid', paid_at = ?, paid_note = ?, updated_at = ? WHERE id = ?").run(now, note, now, id);
  return { before: r, after: view(load(db, id), now) };
}

/** 已开票：已到账 → 已开票 */
export function markInvoiced(db: Db, id: number, invoiceNo: string, now: number) {
  const r = load(db, id);
  expect(r, 'paid', '标记开票');
  db.prepare("UPDATE hour_settlement SET status = 'invoiced', invoiced_at = ?, invoice_no = ?, updated_at = ? WHERE id = ?")
    .run(now, invoiceNo, now, id);
  return { before: r, after: view(load(db, id), now) };
}

/** 作废：只能从待付款作废，要写原因 */
export function voidSettlement(db: Db, id: number, note: string, now: number) {
  const r = load(db, id);
  expect(r, 'unpaid', '作废');
  db.prepare("UPDATE hour_settlement SET status = 'void', void_note = ?, updated_at = ? WHERE id = ?").run(note, now, id);
  return { before: r, after: view(load(db, id), now) };
}

/** 商家现在能不能开新充值：总后台手动暂停，或有逾期未确认到账的结算单时不能（收款上线后在下单前调用） */
export function rechargeBlock(db: Db, merchantId: number, now: number): { blocked: boolean; reason: string } {
  const m = db.prepare<{ recharge_suspended: number }>('SELECT recharge_suspended FROM merchant WHERE account_id = ?').get(merchantId);
  if (m?.recharge_suspended) return { blocked: true, reason: '总后台已暂停这个商家的充值' };
  const overdue = db.prepare<{ month: string }>(
    "SELECT month FROM hour_settlement WHERE merchant_id = ? AND status = 'unpaid' AND due_at <= ? ORDER BY month LIMIT 1",
  ).get(merchantId, now);
  if (overdue) return { blocked: true, reason: `${overdue.month} 的结算单逾期未付，暂停新充值` };
  return { blocked: false, reason: '' };
}
