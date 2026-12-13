import { randomBytes, randomInt } from 'node:crypto';
import QRCode from 'qrcode';
import { HttpError } from '../lib/http.js';
import { writeAudit } from '../lib/audit.js';
import type { Db, PaymentContext, PaymentProviderId, Transaction } from '../payments/types.ts';
import { boostConfig } from './config.ts';
import type { BoostItemRow, BoostOrderRow } from './types.ts';

export function getBoostOrder(db: Db, orderNo: string, merchantId?: number): BoostOrderRow {
  const row = db.prepare<BoostOrderRow>('SELECT * FROM training_boost_order WHERE order_no=? AND (? IS NULL OR merchant_id=?)')
    .get(orderNo, merchantId ?? null, merchantId ?? null);
  if (!row) throw new HttpError(404, 'ORDER_NOT_FOUND', '加速训练订单不存在');
  return row;
}
export async function boostOrderView(db: Db, row: BoostOrderRow) {
  const items = db.prepare<BoostItemRow>('SELECT * FROM training_boost_order_item WHERE order_no=? ORDER BY garment_id').all(row.order_no)
    .map(item => ({ garmentId: item.garment_id, appliedAt: item.applied_at, skipReason: item.skip_reason }));
  return {
    orderNo: row.order_no, provider: row.provider, currency: row.currency, amountMinor: row.amount_minor,
    status: row.status, qrDataUrl: row.status === 'pending' && row.payment_url ? await QRCode.toDataURL(row.payment_url, { width: 240, margin: 2 }) : null,
    checkoutUrl: row.checkout_url, createdAt: row.created_at, expiresAt: row.expires_at, paidAt: row.paid_at,
    needsReview: Boolean(row.last_error_code) || items.some(item => item.skipReason !== null),
    appliedCount: items.filter(item => item.appliedAt !== null).length,
    skippedCount: items.filter(item => item.skipReason !== null).length, items,
  };
}
export async function createBoostOrder(ctx: PaymentContext, merchantId: number, garmentIds: number[]) {
  const config = boostConfig(ctx);
  const provider: PaymentProviderId = config.configured && config.provider !== 'unconfigured' ? config.provider : 'mock';
  if (!config.configured && !config.mockEnabled) throw new HttpError(503, 'BOOST_PAYMENT_UNCONFIGURED', '加速训练价格或支付通道待厂家配置');
  const unitPrice = config.configured ? config.priceMinor : 0;
  const currency = config.configured ? config.currency : 'XXX';
  if (unitPrice === null || currency === null) throw new Error('Configured boost order lacks price or currency');
  if (!ctx.payments[provider].status().integrated) throw new HttpError(503, 'PROVIDER_NOT_INTEGRATED', '支付通道尚未接入');
  const orderNo = `TB${randomBytes(15).toString('hex')}`;
  const t = ctx.now();
  ctx.db.transaction(() => {
    const invalid: { id: number; reason: string }[] = [];
    for (const id of garmentIds) {
      const garment = ctx.db.prepare<{ status: string; train_mode: string; confirm_mode: string; available_at: number }>(
        'SELECT * FROM garment WHERE id=? AND merchant_id=? AND deleted_at IS NULL').get(id, merchantId);
      const pending = ctx.db.prepare(`SELECT 1 FROM training_boost_order o JOIN training_boost_order_item i ON i.order_no=o.order_no
        WHERE i.garment_id=? AND o.status='pending'`).get(id);
      const reason = !garment ? 'NOT_FOUND' : garment.status !== 'reviewing' ? 'NOT_REVIEWING' :
        garment.train_mode !== 'standard' ? 'ALREADY_ACCELERATED' : pending ? 'IN_PENDING_ORDER' :
        garment.confirm_mode !== 'manual' && garment.available_at - t <= config.maxMinutes * 60000 ? 'NOT_NEEDED' : null;
      if (reason) invalid.push({ id, reason });
    }
    if (invalid.length) throw new HttpError(400, 'BOOST_GARMENT_INVALID', invalid.map(item => `${item.id}:${item.reason}`).join(', '));
    ctx.db.prepare(`INSERT INTO training_boost_order(order_no,merchant_id,provider,currency,unit_price_minor,amount_minor,created_at,expires_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(orderNo, merchantId, provider, currency, unitPrice, unitPrice * garmentIds.length, t, t + 15 * 60000);
    for (const id of garmentIds) ctx.db.prepare('INSERT INTO training_boost_order_item(order_no,garment_id) VALUES (?,?)').run(orderNo, id);
  })();
  try {
    const row = getBoostOrder(ctx.db, orderNo);
    const payment = await ctx.payments[provider].create({ orderNo, purpose: 'training_boost', description: '加速训练 / Accelerated training',
      amountMinor: row.amount_minor, currency, expiresAt: row.expires_at });
    ctx.db.prepare('UPDATE training_boost_order SET payment_url=?,checkout_url=? WHERE order_no=?').run(payment.qrUrl, payment.checkoutUrl, orderNo);
  } catch (error) {
    ctx.db.prepare('UPDATE training_boost_order SET last_error_code=? WHERE order_no=?').run(error instanceof HttpError ? error.code : 'INTERNAL', orderNo);
    throw error;
  }
  return getBoostOrder(ctx.db, orderNo);
}
export function applyBoostTransaction(ctx: PaymentContext, transaction: Transaction): BoostOrderRow {
  return ctx.db.transaction(() => {
    const row = getBoostOrder(ctx.db, transaction.orderNo);
    const credentialsMatch = row.provider === 'wechat'
      ? transaction.appid === ctx.payment.config.appid && transaction.mchid === ctx.payment.config.mchid
      : transaction.appid === '' && transaction.mchid === '';
    if (!credentialsMatch) throw new HttpError(400, 'PAYMENT_MISMATCH', '支付商户身份与订单不一致');
    if ((transaction.currency !== null && transaction.currency !== row.currency) ||
        (row.provider !== 'mock' && transaction.total !== null && transaction.total !== row.amount_minor))
      throw new HttpError(400, 'PAYMENT_MISMATCH', '付款信息与加速训练订单不一致');
    if (transaction.state !== 'SUCCESS') return row;
    if (transaction.currency !== row.currency || (row.provider !== 'mock' && transaction.total !== row.amount_minor) || !transaction.transactionId || transaction.paidAt === null)
      throw new HttpError(400, 'PAYMENT_MISMATCH', '成功付款缺少核验信息');
    if (row.status === 'paid') {
      if (row.provider_transaction_id !== transaction.transactionId) throw new HttpError(400, 'PAYMENT_MISMATCH', '渠道交易号不一致');
      return row;
    }
    const reused = ctx.db.prepare(`SELECT order_no FROM recharge_order WHERE provider_transaction_id=?
      UNION ALL SELECT order_no FROM consumer_order WHERE provider_transaction_id=?
      UNION ALL SELECT order_no FROM training_boost_order WHERE provider_transaction_id=?`).get(transaction.transactionId, transaction.transactionId, transaction.transactionId);
    if (reused) throw new HttpError(400, 'PAYMENT_MISMATCH', '渠道交易号已经入账');
    const config = boostConfig(ctx);
    const now = ctx.now();
    ctx.db.prepare("UPDATE training_boost_order SET status='paid',provider_transaction_id=?,paid_at=? WHERE order_no=?")
      .run(transaction.transactionId, transaction.paidAt, row.order_no);
    const items = ctx.db.prepare<BoostItemRow>('SELECT * FROM training_boost_order_item WHERE order_no=?').all(row.order_no);
    for (const item of items) {
      const availableAt = now + randomInt(config.minMinutes * 60000, config.maxMinutes * 60000 + 1);
      const result = ctx.db.prepare(`UPDATE garment SET train_mode='accelerated',confirm_mode='auto',available_at=MIN(available_at,?),
        advance_review_requested_at=NULL,updated_at=? WHERE id=? AND status='reviewing' AND deleted_at IS NULL`).run(availableAt, now, item.garment_id);
      if (result.changes) ctx.db.prepare('UPDATE training_boost_order_item SET applied_at=? WHERE order_no=? AND garment_id=?').run(now, row.order_no, item.garment_id);
      else ctx.db.prepare("UPDATE training_boost_order_item SET skip_reason='NOT_REVIEWING' WHERE order_no=? AND garment_id=?").run(row.order_no, item.garment_id);
    }
    writeAudit(ctx.db, { actorId: null, action: 'training_boost.paid', targetType: 'training_boost_order', targetId: row.order_no,
      detail: { merchantId: row.merchant_id, count: items.length }, ip: '', now });
    return getBoostOrder(ctx.db, row.order_no);
  })();
}
const cooldowns = new WeakMap<Db, Map<string, number>>();
export async function syncBoostOrder(ctx: PaymentContext, orderNo: string, merchantId: number) {
  let row = getBoostOrder(ctx.db, orderNo, merchantId);
  if (row.status !== 'pending') return row;
  const now = ctx.now();
  if (row.provider !== 'mock') {
    let checks = cooldowns.get(ctx.db);
    if (!checks) { checks = new Map(); cooldowns.set(ctx.db, checks); }
    const next = checks.get(orderNo);
    if (next !== undefined && next > now) return row;
    for (const [key, until] of checks) if (until <= now) checks.delete(key);
    checks.set(orderNo, now + 5000);
    const transaction = await ctx.payments[row.provider].query(orderNo);
    if (transaction.orderNo !== orderNo) throw new HttpError(400, 'PAYMENT_MISMATCH', '查询返回了其他订单');
    row = applyBoostTransaction(ctx, transaction);
    if (row.status === 'paid') return row;
    if (transaction.state === 'CLOSED' || transaction.state === 'REVOKED') {
      ctx.db.prepare("UPDATE training_boost_order SET status='closed' WHERE order_no=? AND status='pending'").run(orderNo);
      return getBoostOrder(ctx.db, orderNo, merchantId);
    }
  }
  if (ctx.now() >= row.expires_at) {
    if (row.provider !== 'mock') await ctx.payments[row.provider].close(orderNo);
    ctx.db.prepare("UPDATE training_boost_order SET status='closed' WHERE order_no=? AND status='pending'").run(orderNo);
  }
  return getBoostOrder(ctx.db, orderNo, merchantId);
}
export function mockPayBoost(ctx: PaymentContext, orderNo: string, merchantId: number) {
  const row = getBoostOrder(ctx.db, orderNo, merchantId);
  if (row.provider !== 'mock') throw new HttpError(409, 'MOCK_PROVIDER_ONLY', '仅模拟订单支持模拟付款');
  if (row.status !== 'pending') throw new HttpError(409, 'ORDER_NOT_PENDING', '订单不再等待付款');
  return applyBoostTransaction(ctx, { orderNo, state: 'SUCCESS', currency: row.currency, total: row.amount_minor,
    transactionId: `MOCK-${orderNo}`, paidAt: ctx.now(), appid: '', mchid: '' });
}
