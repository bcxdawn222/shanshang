import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { HttpError } from '../lib/http.js';
import { revokeEntitlementCapabilities } from '../lib/rtCapability.ts';
import { randomToken } from '../lib/tokens.js';
import { DEFAULT_CHARACTER_SECONDS } from '../../../../packages/shared/src/consumer.ts';
import type { Transaction } from '../payments/types.ts';
import { tableFor, type Context, type Kind, type Order, type Asset, type Refund } from './types.ts';

export function getOrder(ctx: Context, orderNo: string, deviceId?: number): Order {
  const row = ctx.db.prepare<Order>('SELECT * FROM consumer_order WHERE order_no=? AND (? IS NULL OR device_id=?)')
    .get(orderNo, deviceId ?? null, deviceId ?? null);
  if (!row) throw new HttpError(404, 'ORDER_NOT_FOUND', '订单不存在');
  return row;
}
export function event(ctx: Context, orderNo: string, kind: string, reason: string | null = null, time = ctx.now()) {
  ctx.db.prepare('INSERT OR IGNORE INTO consumer_event(order_no,kind,occurred_at,reason_code) VALUES(?,?,?,?)')
    .run(orderNo, kind, time, reason);
}
export function visibleAsset(ctx: Context, kind: Kind, id: number, deviceId: number): Asset {
  const row = ctx.db.prepare<Asset>(`SELECT a.* FROM ${tableFor(kind)} a JOIN device_content d
    ON d.content_id=a.id AND d.kind=? WHERE a.id=? AND d.device_id=? AND a.enabled=1 AND a.image_path IS NOT NULL`)
    .get(kind, id, deviceId);
  if (!row || (kind === 'character' && !row.xmax_url)) throw new HttpError(404, 'CONTENT_NOT_AVAILABLE', '内容未上架或未分配本设备');
  return row;
}
export function readiness(ctx: Context) {
  const p = ctx.payment.status(), paymentBlockers: string[] = [];
  if (!p.configured || !p.enabled) paymentBlockers.push('微信支付尚未配置或启用');
  if (!/^https:\/\/[^/?#]+(?:\/[^?#]*)?$/.test(ctx.config.publicBaseUrl)) paymentBlockers.push('需配置正式HTTPS公开地址');
  const characterConfigured = Boolean(ctx.config.xmax.apiKey && ctx.config.xmax.apiBase);
  const blockers = [...paymentBlockers];
  if (ctx.config.consumer.characterEnabled && !characterConfigured) blockers.push('试穿服务密钥尚未配置');
  return { onlineEnabled: ctx.config.consumer.onlineEnabled, characterEnabled: ctx.config.consumer.characterEnabled,
    paymentConfigured: p.configured && p.enabled, publicBaseUrl: ctx.config.publicBaseUrl, blockers,
    paymentBlockers, characterConfigured };
}
export async function orderView(ctx: Context, row: Order) {
  const refund = ctx.db.prepare<Refund>('SELECT * FROM consumer_refund WHERE order_no=?').get(row.order_no);
  const pickup = row.payment_status === 'paid' && row.kind === 'online' && !refund &&
    row.fulfillment_status === 'unused' && (row.use_expires_at ?? 0) > ctx.now();
  return { orderNo: row.order_no, kind: row.kind, contentId: row.content_id, title: row.title_snapshot,
    amountFen: row.amount_fen, durationSeconds: row.duration_seconds, paymentStatus: row.payment_status,
    fulfillmentStatus: row.fulfillment_status, refundStatus: refund?.status ?? 'none',
    paymentQrSvg: row.payment_status === 'pending' && row.payment_url
      ? await QRCode.toString(row.payment_url, { type: 'svg', margin: 1 }) : null,
    pickupQrSvg: pickup
      ? await QRCode.toString(`${ctx.config.publicBaseUrl}/api/consumer/pickup/${row.pickup_token}`, { type: 'svg', margin: 1 }) : null,
    createdAt: row.created_at, expiresAt: row.expires_at, paidAt: row.paid_at, useExpiresAt: row.use_expires_at, serverNow: ctx.now() };
}
export function requestRefund(ctx: Context, row: Order, reason: string) {
  if (row.payment_status !== 'paid') return;
  ctx.db.prepare(`INSERT OR IGNORE INTO consumer_refund
    (refund_no,order_no,reason,status,created_at,next_check_at) VALUES(?,?,?,'requested',?,?)`)
    .run(`RF${row.order_no}`, row.order_no, reason, ctx.now(), ctx.now());
  if (row.kind === 'character') {
    revokeEntitlementCapabilities(ctx, 'character_order', row.order_no, 'refund_requested');
  }
}
export function applyConsumerTransaction(ctx: Context, t: Transaction) {
  return ctx.db.transaction(() => {
    const row = getOrder(ctx, t.orderNo);
    if (t.appid !== row.appid || t.mchid !== row.mchid ||
        (t.currency !== null && t.currency !== 'CNY') || (t.total !== null && t.total !== row.amount_fen))
      throw new HttpError(400, 'PAYMENT_MISMATCH', '付款信息与订单不一致');
    if (t.state !== 'SUCCESS') return row;
    if (!t.transactionId || t.currency !== 'CNY' || t.total !== row.amount_fen || t.paidAt === null)
      throw new HttpError(400, 'PAYMENT_MISMATCH', '成功付款缺少核验信息');
    if (row.payment_status === 'paid') {
      if (row.provider_transaction_id !== t.transactionId) throw new HttpError(400, 'PAYMENT_MISMATCH', '交易号不一致');
      return row;
    }
    const used = ctx.db.prepare<{ order_no: string }>(`SELECT order_no FROM consumer_order WHERE provider_transaction_id=?
      UNION ALL SELECT order_no FROM recharge_order WHERE provider_transaction_id=?
      UNION ALL SELECT order_no FROM training_boost_order WHERE provider_transaction_id=?`).get(t.transactionId, t.transactionId, t.transactionId);
    if (used) throw new HttpError(400, 'PAYMENT_MISMATCH', '渠道交易号已入账');
    ctx.db.prepare(`UPDATE consumer_order SET payment_status='paid',provider_transaction_id=?,paid_at=?,
      use_expires_at=?,pickup_token=?,last_error_code=NULL WHERE order_no=?`)
      .run(t.transactionId, t.paidAt, t.paidAt + 600_000, row.kind === 'online' ? randomToken() : null, row.order_no);
    event(ctx, row.order_no, 'paid', null, t.paidAt);
    const paid = getOrder(ctx, row.order_no);
    if (row.payment_status === 'closed' || row.fulfillment_status !== 'unused' || ctx.now() >= t.paidAt + 600_000)
      requestRefund(ctx, paid, '订单已结束或逾期未使用');
    return paid;
  })();
}
export async function createOrder(ctx: Context, deviceId: number,
  input: { requestId: string; kind: Kind; contentId: number; durationSeconds?: number }) {
  const findRequest = () => ctx.db.prepare<Order>('SELECT * FROM consumer_order WHERE device_id=? AND request_id=?')
    .get(deviceId, input.requestId);
  const replay = (row: Order) => {
    if (row.kind !== input.kind || row.content_id !== input.contentId)
      throw new HttpError(409, 'REQUEST_CONFLICT', '请核验原订单');
    return row;
  };
  const previous = findRequest();
  if (previous) {
    return replay(previous);
  }
  const ready = readiness(ctx);
  if (!ready.paymentConfigured || ready.paymentBlockers.length || !(input.kind === 'online' ? ready.onlineEnabled : ready.characterEnabled && ready.characterConfigured))
    throw new HttpError(503, 'PAYMENT_DISABLED', '该付费功能尚未开放');
  const asset = visibleAsset(ctx, input.kind, input.contentId, deviceId), now = ctx.now();
  const duration = input.kind === 'character' ? input.durationSeconds ?? DEFAULT_CHARACTER_SECONDS : null;
  const orderNo = `SC${randomBytes(14).toString('hex')}`;
  try {
    ctx.db.prepare(`INSERT INTO consumer_order(order_no,device_id,request_id,kind,content_id,title_snapshot,
      target_url_snapshot,reference_url_snapshot,prompt_snapshot,model_snapshot,duration_seconds,appid,mchid,created_at,expires_at,next_check_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(orderNo, deviceId, input.requestId, input.kind, input.contentId, asset.title,
        asset.target_url ?? null, asset.xmax_url ?? null, input.kind === 'character' ? '视频中角色替换成参考图中角色' : null,
        input.kind === 'character' ? ctx.config.consumer.characterModel : null, duration,
        ctx.payment.config.appid, ctx.payment.config.mchid, now, now + 300_000, now + 5000);
  } catch (error) {
    // 并发重发时唯一索引可能先被另一请求占用；此时按幂等结果返回同一订单。
    const raced = findRequest();
    if (raced) return replay(raced);
    throw error;
  }
  try {
    const url = await ctx.payment.create({ orderNo, description: `${input.kind === 'online' ? '款式购买链接' : `角色体验${duration}秒`}-${asset.title}`,
      appid: ctx.payment.config.appid, mchid: ctx.payment.config.mchid, amountFen: 100, expiresAt: now + 300_000 });
    ctx.db.prepare('UPDATE consumer_order SET payment_url=? WHERE order_no=?').run(url, orderNo);
  } catch (error) {
    ctx.db.prepare("UPDATE consumer_order SET last_error_code='PAYMENT_UNCERTAIN' WHERE order_no=? AND payment_status='pending'").run(orderNo);
    if (!(error instanceof HttpError)) throw error;
  }
  return getOrder(ctx, orderNo);
}
const consumerDelays = [5000, 15_000, 30_000, 60_000, 180_000, 300_000];
export async function syncOrder(ctx: Context, orderNo: string) {
  let row = getOrder(ctx, orderNo);
  const t = ctx.now();
  if (row.payment_status !== 'pending' || row.next_check_at > t) return row;
  const delay = consumerDelays[Math.min(row.check_attempts, consumerDelays.length - 1)];
  const nextCheckAt = t < row.expires_at ? Math.min(t + delay, row.expires_at) : t + delay;
  ctx.db.prepare("UPDATE consumer_order SET next_check_at=?,check_attempts=check_attempts+1 WHERE order_no=? AND payment_status='pending'")
    .run(nextCheckAt, orderNo);
  try {
    const transaction = await ctx.payment.query(orderNo);
    if (transaction.orderNo !== orderNo) throw new HttpError(400, 'PAYMENT_MISMATCH', '查询返回其他订单');
    row = applyConsumerTransaction(ctx, transaction);
    if (row.payment_status === 'paid') return row;
    if (transaction.state === 'CLOSED' || (transaction.state === 'NOTPAY' && row.expires_at <= ctx.now())) {
      if (transaction.state !== 'CLOSED') await ctx.payment.close(orderNo);
      ctx.db.prepare("UPDATE consumer_order SET payment_status='closed',last_error_code=NULL WHERE order_no=? AND payment_status='pending'").run(orderNo);
    } else if (transaction.state === 'NOTPAY' && !row.payment_url && row.expires_at - ctx.now() >= 60_000) {
      const url = await ctx.payment.create({ orderNo, description: row.title_snapshot, appid: row.appid, mchid: row.mchid,
        amountFen: row.amount_fen, expiresAt: row.expires_at });
      ctx.db.prepare("UPDATE consumer_order SET payment_url=?,last_error_code=NULL WHERE order_no=? AND payment_status='pending'").run(url, orderNo);
    } else {
      ctx.db.prepare("UPDATE consumer_order SET last_error_code=NULL WHERE order_no=? AND payment_status='pending'").run(orderNo);
    }
  } catch (error) {
    // 查单明确返回“渠道从未建单”时：已过期则直接关单，未过期且余时充足则幂等恢复付款二维码。
    if (error instanceof HttpError && error.code === 'PAYMENT_ORDER_NOT_EXIST') {
      if (row.expires_at <= ctx.now()) {
        ctx.db.prepare("UPDATE consumer_order SET payment_status='closed',last_error_code=NULL WHERE order_no=? AND payment_status='pending'")
          .run(orderNo);
        return getOrder(ctx, orderNo);
      }
      if (!row.payment_url && row.expires_at - ctx.now() >= 60_000) {
        try {
          const url = await ctx.payment.create({ orderNo, description: row.title_snapshot, appid: row.appid, mchid: row.mchid,
            amountFen: row.amount_fen, expiresAt: row.expires_at });
          ctx.db.prepare("UPDATE consumer_order SET payment_url=?,last_error_code=NULL WHERE order_no=? AND payment_status='pending'")
            .run(url, orderNo);
          return getOrder(ctx, orderNo);
        } catch (creationError) {
          ctx.db.prepare("UPDATE consumer_order SET last_error_code='PAYMENT_UNCERTAIN' WHERE order_no=? AND payment_status='pending'")
            .run(orderNo);
          if (!(creationError instanceof HttpError)) throw creationError;
          return getOrder(ctx, orderNo);
        }
      }
    }
    if (!(error instanceof HttpError)) throw error;
    ctx.db.prepare("UPDATE consumer_order SET last_error_code=? WHERE order_no=? AND payment_status='pending'").run(error.code, orderNo);
  }
  return getOrder(ctx, orderNo);
}
