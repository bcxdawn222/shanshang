// 按小时计费的细账：人工调整分四种、设备流水、逐小时使用明细（spec/changes/hourly-channel-billing）
import type { Db } from '../payments/types.ts';
import { HttpError } from './http.js';
import { WINDOW_MS, addHours, type Bucket } from './deviceHours.ts';

export type AdjustKind = 'offline' | 'compensation' | 'promo' | 'correction';
export const PAY_METHODS = ['wechat', 'alipay', 'bank', 'cash', 'other'] as const;
export type PayMethod = (typeof PAY_METHODS)[number];
/** bucket 为 null 表示由操作人选（只有纠错）；positiveOnly 表示只能加不能扣 */
export const ADJUST_KINDS: Record<AdjustKind, { label: string; bucket: Bucket | null; positiveOnly: boolean }> = {
  offline: { label: '线下收款充值', bucket: 'paid', positiveOnly: true },
  compensation: { label: '补偿', bucket: 'gift', positiveOnly: true },
  promo: { label: '活动赠送', bucket: 'gift', positiveOnly: true },
  correction: { label: '纠错', bucket: null, positiveOnly: false },
};
/** 一小时里实际用了不到这么久，算「没用满」 */
export const LOW_USE_MS = 15 * 60_000;
/** 统计这一小时里开始的试穿时，允许会话比扣费晚记几秒 */
const START_SLACK_MS = 5_000;

export interface AdjustInput {
  deviceId: number; kind: AdjustKind; hours: number; note: string; bucket?: Bucket;
  amountFen?: number; payMethod?: string; voucherNo?: string; actorId: number; now: number;
}

export function adjustDeviceHours(db: Db, input: AdjustInput) {
  const spec = ADJUST_KINDS[input.kind];
  if (!spec) throw new HttpError(400, 'BAD_REQUEST', '调整类型不对');
  if (!Number.isSafeInteger(input.hours) || input.hours === 0) throw new HttpError(400, 'HOURS_INVALID', '小时数必须是非 0 整数');
  if (spec.positiveOnly && input.hours < 0) {
    throw new HttpError(400, 'HOURS_INVALID', `「${spec.label}」只能加时长，要扣请用「纠错」`);
  }
  const bucket = spec.bucket ?? input.bucket;
  if (!bucket) throw new HttpError(400, 'BAD_REQUEST', '纠错要选调整赠送时长还是充值时长');
  let amountFen: number | null = null;
  let payMethod = '';
  let voucherNo = '';
  if (input.kind === 'offline') {
    if (!Number.isSafeInteger(input.amountFen) || (input.amountFen ?? 0) <= 0) {
      throw new HttpError(400, 'BAD_REQUEST', '线下收款要填实际收到的金额');
    }
    if (!PAY_METHODS.includes(input.payMethod as PayMethod)) throw new HttpError(400, 'BAD_REQUEST', '请选收款方式');
    amountFen = input.amountFen!;
    payMethod = input.payMethod!;
    voucherNo = (input.voucherNo ?? '').trim();
  }
  const result = addHours(db, {
    deviceId: input.deviceId, bucket, hours: input.hours, type: 'ADJUST', note: input.note, actorId: input.actorId, now: input.now,
    orderNo: voucherNo ? `offline:${voucherNo}` : null,
    detail: { source: input.kind, amountFen, payMethod, voucherNo },
  });
  if (result.duplicate) throw new HttpError(409, 'VOUCHER_DUPLICATE', `凭证号 ${voucherNo} 已经登记过，不能重复入账`);
  return result;
}

export interface WindowUsage { tryonCount: number; usedMs: number }

/** 这一小时 [windowEndsAt - 60 分钟, windowEndsAt) 里：开始了几次试穿、试穿会话和它重叠了多久（没关的会话算到最后一次心跳） */
export function windowUsage(db: Db, deviceId: number, windowEndsAt: number): WindowUsage {
  const start = windowEndsAt - WINDOW_MS;
  const row = db.prepare<{ n: number; ms: number }>(
    `SELECT COUNT(CASE WHEN started_at >= @slack THEN 1 END) AS n,
            COALESCE(SUM(MAX(0, MIN(COALESCE(closed_at, last_heartbeat_at), @end) - MAX(started_at, @start))), 0) AS ms
       FROM tryon_billing_session
      WHERE device_id = @deviceId AND started_at < @end AND COALESCE(closed_at, last_heartbeat_at) > @start`,
  ).get({ deviceId, start, end: windowEndsAt, slack: start - START_SLACK_MS });
  return { tryonCount: row?.n ?? 0, usedMs: Math.min(WINDOW_MS, row?.ms ?? 0) };
}

interface LedgerRecord {
  id: number; type: string; bucket: string; hours: number; gift_after: number; paid_after: number; order_no: string | null;
  window_ends_at: number | null; note: string; source: string; amount_fen: number | null; pay_method: string; voucher_no: string;
  actor_name: string | null; created_at: number;
}

/** 每笔流水的中文名：系统记账按类型，人工调整按来源 */
export function entryLabel(r: { type: string; bucket: string; source: string }): string {
  if (r.type === 'GIFT') return '新设备赠送';
  if (r.type === 'RECHARGE') return '扫码充值';
  if (r.type === 'CONSUME') return r.bucket === 'demo' ? '演示机使用（不扣）' : '试穿扣时长';
  return ADJUST_KINDS[r.source as AdjustKind]?.label ?? '人工调整';
}

/** 一台设备在 [from, to) 的全部流水，新的在前；扣时长那一条带这一小时的使用情况 */
export function deviceLedger(db: Db, deviceId: number, from: number, to: number) {
  const rows = db.prepare<LedgerRecord>(
    `SELECT l.id, l.type, l.bucket, l.hours, l.gift_after, l.paid_after, l.order_no, l.window_ends_at, l.note, l.source,
            l.amount_fen, l.pay_method, l.voucher_no, a.username AS actor_name, l.created_at
       FROM hour_ledger l LEFT JOIN account a ON a.id = l.actor_id
      WHERE l.device_id = ? AND l.created_at >= ? AND l.created_at < ?
      ORDER BY l.id DESC LIMIT 2000`,
  ).all(deviceId, from, to);
  return rows.map(r => ({
    id: r.id, type: r.type, source: r.source, label: entryLabel(r), bucket: r.bucket, hours: r.hours,
    giftAfter: r.gift_after, paidAfter: r.paid_after, note: r.note, amountFen: r.amount_fen, payMethod: r.pay_method,
    voucherNo: r.voucher_no, actorName: r.actor_name ?? '', createdAt: r.created_at, windowEndsAt: r.window_ends_at,
    usage: r.type === 'CONSUME' && r.window_ends_at !== null ? windowUsage(db, deviceId, r.window_ends_at) : null,
  }));
}

interface ConsumeRecord {
  device_id: number; code: string; name: string; merchant_id: number | null; brand_name: string | null;
  bucket: string; window_ends_at: number; created_at: number;
}

/** 使用明细：[from, to) 里每扣（或演示机记）一小时一行，带试穿次数、实际使用时长；可按商家筛 */
export function usageDetail(db: Db, { from, to, merchantId = null }: { from: number; to: number; merchantId?: number | null }) {
  const rows = db.prepare<ConsumeRecord>(
    `SELECT l.device_id, d.code, d.name, l.merchant_id, m.brand_name, l.bucket, l.window_ends_at, l.created_at
       FROM hour_ledger l
       JOIN device d ON d.id = l.device_id
       LEFT JOIN merchant m ON m.account_id = l.merchant_id
      WHERE l.type = 'CONSUME' AND l.created_at >= @from AND l.created_at < @to
        AND (@merchantId IS NULL OR l.merchant_id = @merchantId)
      ORDER BY l.created_at DESC, l.id DESC LIMIT 5000`,
  ).all({ from, to, merchantId });
  const items = rows.map(r => {
    const u = windowUsage(db, r.device_id, r.window_ends_at);
    return {
      deviceId: r.device_id, code: r.code, name: r.name, merchantId: r.merchant_id, brandName: r.brand_name ?? '',
      bucket: r.bucket, startedAt: r.window_ends_at - WINDOW_MS, windowEndsAt: r.window_ends_at, ...u,
      lowUse: u.usedMs < LOW_USE_MS,
    };
  });
  const usedMs = items.reduce((sum, i) => sum + i.usedMs, 0);
  return {
    items,
    summary: {
      windows: items.length,
      usedMs,
      avgUsedMs: items.length ? Math.round(usedMs / items.length) : 0,
      lowUseWindows: items.filter(i => i.lowUse).length,
      lowUseMs: LOW_USE_MS,
    },
  };
}
