import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { HttpError } from '../lib/http.js';
import { appendEntry } from '../lib/points.js';
import { packages, packageMatchesEdition } from './catalog.ts';
import type { Db, OrderRow, PaymentContext, Transaction } from './types.ts';

export function getOrder(db: Db, orderNo: string, merchantId?: number): OrderRow {
  const row = db.prepare<OrderRow>(`SELECT * FROM recharge_order WHERE order_no=?
    AND (? IS NULL OR merchant_id=?)`).get(orderNo, merchantId ?? null, merchantId ?? null);
  if (!row) throw new HttpError(404, 'ORDER_NOT_FOUND', '充值订单不存在');
  return row;
}
export async function orderView(row: OrderRow) {
  return {
    orderNo: row.order_no, merchantId: row.merchant_id, brandName: row.brand_name,
    packageId: row.package_id, packageName: row.package_name, amountFen: row.amount_fen,
    provider: row.provider, currency: row.currency, amountMinor: row.amount_fen, checkoutUrl: row.checkout_url,
    pointsMilli: row.points_milli, status: row.status, createdAt: row.created_at,
    expiresAt: row.expires_at, paidAt: row.paid_at, needsReview: Boolean(row.last_error_code),
    qrDataUrl: row.status === 'pending' && row.payment_url ? await QRCode.toDataURL(row.payment_url, { width: 240, margin: 2 }) : null,
  };
}
export function applyTransaction(db: Db, transaction: Transaction, now: number) {
  return db.transaction(() => {
    const row = getOrder(db, transaction.orderNo);
    if (transaction.appid !== row.appid || transaction.mchid !== row.mchid ||
        (transaction.currency !== null && transaction.currency !== row.currency) ||
        (transaction.total !== null && transaction.total !== row.amount_fen))
      throw new HttpError(400, 'PAYMENT_MISMATCH', '付款信息与充值订单不一致');
    if (transaction.state !== 'SUCCESS') return row;
    if (transaction.currency !== row.currency || transaction.total !== row.amount_fen)
      throw new HttpError(400, 'PAYMENT_MISMATCH', '成功付款缺少金额核验信息');
    if (!transaction.transactionId || transaction.paidAt === null)
      throw new HttpError(400, 'PAYMENT_MISMATCH', '成功付款缺少交易号或付款时间');
    if (row.status === 'paid') {
      if (row.provider_transaction_id !== transaction.transactionId)
        throw new HttpError(400, 'PAYMENT_MISMATCH', '渠道交易号与已入账订单不一致');
      return row;
    }
    const reused = db.prepare<{ order_no: string }>(`SELECT order_no FROM recharge_order WHERE provider_transaction_id=?
      UNION ALL SELECT order_no FROM consumer_order WHERE provider_transaction_id=?
      UNION ALL SELECT order_no FROM training_boost_order WHERE provider_transaction_id=?`).get(transaction.transactionId, transaction.transactionId, transaction.transactionId);
    if (reused) throw new HttpError(400, 'PAYMENT_MISMATCH', '渠道交易号已经入账');
    appendEntry(db, { merchantId: row.merchant_id, type: 'ADMIN_ADD', amountMilli: row.points_milli,
      note: `在线充值 ${row.order_no}`, now });
    const ledger = db.prepare<{ id: number }>('SELECT last_insert_rowid() AS id').get();
    if (!ledger) throw new Error('Recharge ledger was not created');
    db.prepare(`UPDATE recharge_order SET status='paid',provider_transaction_id=?,ledger_id=?,paid_at=?,
      last_error_code=NULL WHERE order_no=?`)
      .run(transaction.transactionId, ledger.id, transaction.paidAt, row.order_no);
    return getOrder(db, row.order_no);
  })();
}
const inFlightOrders = new WeakMap<Db, Map<string, Promise<OrderRow>>>();
export function createOrder(ctx: PaymentContext, merchantId: number, packageId: string): Promise<OrderRow> {
  const { db } = ctx;
  let map = inFlightOrders.get(db);
  if (!map) {
    map = new Map();
    inFlightOrders.set(db, map);
  }
  const key = `${merchantId}:${packageId}`;
  const existing = map.get(key);
  if (existing) return existing;
  const task = createOrderInner(ctx, merchantId, packageId).finally(() => {
    if (map!.get(key) === task) map!.delete(key);
  });
  map.set(key, task);
  return task;
}
async function createOrderInner(ctx: PaymentContext, merchantId: number, packageId: string): Promise<OrderRow> {
  const { db, now, payment } = ctx;
  const p = packages(db).find(p => p.id === packageId && packageMatchesEdition(ctx, merchantId, p));
  if (!p) throw new HttpError(400, 'PACKAGE_UNAVAILABLE', '算力充值套餐不可用');
  const status = ctx.payments[p.provider].status();
  if (!status.integrated) throw new HttpError(503, 'PROVIDER_NOT_INTEGRATED', '支付通道尚未接入');
  if (!status.configured || !status.enabled)
    throw new HttpError(503, 'PAYMENT_NOT_CONFIGURED', '在线支付未接入或未启用');
  if (!p.enabled) throw new HttpError(400, 'PACKAGE_UNAVAILABLE', '算力充值套餐不可用');
  // 重试复用同一套餐（同金额与同积分）的待支付订单，网络结果不明确时不另造付款单。
  const t = now();
  const previous = db.prepare<OrderRow>(`SELECT * FROM recharge_order WHERE merchant_id=? AND package_id=?
    AND amount_fen=? AND points_milli=? AND provider=? AND currency=? AND status='pending' ORDER BY created_at DESC LIMIT 1`)
    .get(merchantId, packageId, p.amountFen, p.pointsMilli, p.provider, p.currency);
  if (previous) {
    if (previous.expires_at <= t) {
      const checked = await syncOrder(ctx, previous.order_no, { manual: true }).catch(() => getOrder(db, previous.order_no));
      if (checked.status === 'pending' || checked.status === 'paid') return checked;
    } else {
      return previous;
    }
  }
  const latestNow = now();
  const active = db.prepare<OrderRow>(`SELECT * FROM recharge_order WHERE merchant_id=? AND package_id=?
    AND amount_fen=? AND points_milli=? AND provider=? AND currency=? AND status='pending' AND expires_at>? ORDER BY created_at DESC LIMIT 1`)
    .get(merchantId, packageId, p.amountFen, p.pointsMilli, p.provider, p.currency, latestNow);
  if (active) return active;
  const orderNo = `SL${randomBytes(15).toString('hex')}`;
  db.prepare(`INSERT INTO recharge_order
    (order_no,merchant_id,package_id,package_name,amount_fen,points_milli,appid,mchid,created_at,expires_at,next_check_at,provider,currency)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(orderNo, merchantId, p.id, p.name, p.amountFen, p.pointsMilli,
      p.provider === 'wechat' ? payment.config.appid : '', p.provider === 'wechat' ? payment.config.mchid : '',
      latestNow, latestNow + 15 * 60_000, latestNow + 5000, p.provider, p.currency);
  try {
    const row = getOrder(db, orderNo);
    await requestPayment(ctx, row);
  } catch (error) {
    db.prepare("UPDATE recharge_order SET last_error_code='PAYMENT_UNCERTAIN' WHERE order_no=? AND status='pending'").run(orderNo);
    // 返回原单供核验，不能把渠道未知结果当成“没有创建订单”。
    if (p.provider !== 'wechat' || !(error instanceof HttpError)) throw error;
  }
  return getOrder(db, orderNo);
}

const delays = [5000, 30_000, 60_000, 180_000, 300_000, 600_000, 1800_000];
const MANUAL_COOLDOWN_MS = 5000;
const manualCooldowns = new WeakMap<Db, Map<string, number>>();
function claimManualCooldown(db: Db, orderNo: string, t: number, expiresAt: number): boolean {
  let map = manualCooldowns.get(db);
  if (!map) {
    map = new Map();
    manualCooldowns.set(db, map);
  }
  const until = map.get(orderNo);
  if (until !== undefined && until > t && until - t <= MANUAL_COOLDOWN_MS) return false;
  if (map.size >= 512) {
    for (const [k, exp] of map) if (exp <= t || exp - t > MANUAL_COOLDOWN_MS) map.delete(k);
  }
  const nextUntil = t < expiresAt ? Math.min(t + MANUAL_COOLDOWN_MS, expiresAt) : t + MANUAL_COOLDOWN_MS;
  map.set(orderNo, nextUntil);
  return true;
}
export async function syncOrder(ctx: PaymentContext, orderNo: string, options?: { manual?: boolean; skipCooldown?: boolean }) {
  const { db, now } = ctx;
  let row = getOrder(db, orderNo);
  const payment = ctx.payments[row.provider];
  const t = now();
  if (row.status === 'paid') return row;
  if (options?.manual) {
    // 手动查单/到期重下单与后台退避解耦，只做单号级短冷却，避免后台 30 分钟退避阻塞商户立即重试。
    if (!options.skipCooldown && !claimManualCooldown(db, orderNo, t, row.expires_at)) return row;
  } else {
    if (row.next_check_at > t) return row;
    // 后台任务使用持久化退避间隔；先占用时间段，再等待网络（未过期前确保到期时及时关单）。
    const delay = delays[Math.min(row.check_attempts, delays.length - 1)];
    const nextCheckAt = t < row.expires_at ? Math.min(t + delay, row.expires_at) : t + delay;
    db.prepare('UPDATE recharge_order SET next_check_at=?,check_attempts=check_attempts+1 WHERE order_no=?')
      .run(nextCheckAt, orderNo);
  }
  try {
    const transaction = await payment.query(orderNo);
    if (transaction.orderNo !== orderNo) throw new HttpError(400, 'PAYMENT_MISMATCH', '查询返回了其他订单');
    row = applyTransaction(db, transaction, now());
    if (row.status === 'paid') return row;
    if (transaction.state === 'CLOSED' || transaction.state === 'REVOKED') {
      db.prepare("UPDATE recharge_order SET status='closed',last_error_code=NULL WHERE order_no=? AND status='pending'").run(orderNo);
    } else if ((transaction.state === 'NOTPAY' || transaction.state === 'PAYERROR') && now() >= row.expires_at) {
      await payment.close(orderNo);
      db.prepare("UPDATE recharge_order SET status='closed',last_error_code=NULL WHERE order_no=? AND status='pending'").run(orderNo);
    } else if (transaction.state === 'NOTPAY' && !row.payment_url && row.expires_at - now() >= 60_000) {
      await requestPayment(ctx, row);
    } else if (transaction.state === 'NOTPAY' || transaction.state === 'USERPAYING' || transaction.state === 'PAYERROR') {
      db.prepare("UPDATE recharge_order SET last_error_code=NULL WHERE order_no=? AND status='pending'").run(orderNo);
    } else {
      db.prepare("UPDATE recharge_order SET last_error_code='PAYMENT_STATE_UNEXPECTED' WHERE order_no=? AND status='pending'").run(orderNo);
    }
  } catch (error) {
    // 查单明确返回渠道无单：已过期则直接关单解锁同套餐下单；未过期且余时充足则恢复二维码。
    if (error instanceof HttpError && error.code === 'PAYMENT_ORDER_NOT_EXIST') {
      if (now() >= row.expires_at) {
        db.prepare("UPDATE recharge_order SET status='closed',last_error_code=NULL WHERE order_no=? AND status='pending'").run(orderNo);
        return getOrder(db, orderNo);
      }
      if (!row.payment_url && row.expires_at - now() >= 60_000) {
        try {
          await requestPayment(ctx, row);
          return getOrder(db, orderNo);
        } catch (creationError) {
          db.prepare("UPDATE recharge_order SET last_error_code='PAYMENT_UNCERTAIN' WHERE order_no=? AND status!='paid'").run(orderNo);
          throw creationError;
        }
      }
    }
    db.prepare("UPDATE recharge_order SET last_error_code=? WHERE order_no=? AND status!='paid'")
      .run(error instanceof HttpError ? error.code : 'INTERNAL', orderNo);
    throw error;
  }
  return getOrder(db, orderNo);
}
export function queryableProviders(ctx: PaymentContext) {
  return Object.values(ctx.payments).filter(provider => {
    const status = provider.status();
    return status.configured && status.integrated && (provider.id !== 'mock' || status.enabled);
  }).map(provider => provider.id);
}
export async function pollOrders(ctx: PaymentContext, report: (code: string) => void) {
  const providers = queryableProviders(ctx);
  if (!providers.length) return;
  const rows = ctx.db.prepare<{ order_no: string }>(`SELECT order_no FROM recharge_order
    WHERE status='pending' AND provider IN (${providers.map(() => '?').join(',')}) AND check_attempts<10 AND next_check_at<=? ORDER BY next_check_at LIMIT 20`).all(...providers, ctx.now());
  for (const row of rows) {
    try { await syncOrder(ctx, row.order_no); }
    catch (error) { report(error instanceof HttpError ? error.code : 'INTERNAL'); }
  }
}

const STALE_INTERVAL_MS = 6 * 3_600_000;
const STALE_LOOKBACK_MS = 7 * 86_400_000;
const STALE_MAX_ATTEMPTS = 28;

export async function reconcileStaleOrders(
  ctx: PaymentContext,
  report: (code: string) => void,
  options?: { force?: boolean },
): Promise<{ scanned: number; paid: number; closed: number; failed: number }> {
  const providers = queryableProviders(ctx);
  if (!providers.length) return { scanned: 0, paid: 0, closed: 0, failed: 0 };
  const providerFilter = `provider IN (${providers.map(() => '?').join(',')})`;
  const t = ctx.now();
  const minCreatedAt = t - STALE_LOOKBACK_MS;
  const rows = options?.force
    ? ctx.db.prepare<{ order_no: string }>(`SELECT order_no FROM recharge_order
        WHERE status='pending' AND ${providerFilter} AND check_attempts>=10 AND stale_attempts<? AND created_at>=?
        ORDER BY COALESCE(last_reconcile_at, 0) ASC, created_at ASC LIMIT 20`)
      .all(...providers, STALE_MAX_ATTEMPTS, minCreatedAt)
    : ctx.db.prepare<{ order_no: string }>(`SELECT order_no FROM recharge_order
        WHERE status='pending' AND ${providerFilter} AND check_attempts>=10 AND stale_attempts<? AND created_at>=?
          AND (last_reconcile_at IS NULL OR last_reconcile_at<=?)
        ORDER BY COALESCE(last_reconcile_at, 0) ASC, created_at ASC LIMIT 20`)
      .all(...providers, STALE_MAX_ATTEMPTS, minCreatedAt, t - STALE_INTERVAL_MS);
  let paid = 0;
  let closed = 0;
  let failed = 0;
  for (const row of rows) {
    ctx.db.prepare(
      `UPDATE recharge_order SET stale_attempts = stale_attempts + 1, last_reconcile_at = ?
        WHERE order_no = ? AND status = 'pending'`,
    ).run(ctx.now(), row.order_no);
    try {
      const after = await syncOrder(ctx, row.order_no, { manual: true, skipCooldown: true });
      if (after.status === 'paid') paid += 1;
      else if (after.status === 'closed') closed += 1;
    } catch (error) {
      failed += 1;
      report(error instanceof HttpError ? error.code : 'INTERNAL');
    }
  }
  return { scanned: rows.length, paid, closed, failed };
}

async function requestPayment(ctx: PaymentContext, row: OrderRow) {
  const payment = await ctx.payments[row.provider].create({ orderNo: row.order_no, purpose: 'recharge', description: row.package_name,
    amountMinor: row.amount_fen, currency: row.currency, expiresAt: row.expires_at });
  ctx.db.prepare("UPDATE recharge_order SET payment_url=?,checkout_url=?,last_error_code=NULL WHERE order_no=? AND status='pending'")
    .run(payment.qrUrl, payment.checkoutUrl, row.order_no);
}
export function mockPayRecharge(ctx: PaymentContext, orderNo: string, merchantId: number) {
  const row = getOrder(ctx.db, orderNo, merchantId);
  if (row.provider !== 'mock') throw new HttpError(409, 'MOCK_PROVIDER_ONLY', '仅模拟订单支持模拟付款');
  if (row.status !== 'pending') throw new HttpError(409, 'ORDER_NOT_PENDING', '订单不再等待付款');
  return applyTransaction(ctx.db, { orderNo, state: 'SUCCESS', currency: row.currency, total: row.amount_fen,
    transactionId: `MOCK-${orderNo}`, paidAt: ctx.now(), appid: '', mchid: '' }, ctx.now());
}
