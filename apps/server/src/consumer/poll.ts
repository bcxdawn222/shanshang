import { HttpError } from '../lib/http.js';
import { sweepStaleTryonBillingSessions } from '../lib/rtCapability.ts';
import { event, getOrder, requestRefund, syncOrder } from './orders.ts';
import { endSession, tickSession } from './sessions.ts';
import type { CharacterSession, Context, Order, Refund, RefundResult } from './types.ts';
import { endTest, tickTest, type TestAccess } from './testAccess.ts';

function applyRefund(ctx: Context, refund: Refund, result: RefundResult) {
  if (result.orderNo !== refund.order_no || result.refundNo !== refund.refund_no ||
      result.amountFen !== refund.amount_fen || result.currency !== 'CNY' ||
      (refund.provider_refund_id !== null && result.providerRefundId !== refund.provider_refund_id))
    throw new HttpError(400, 'PAYMENT_MISMATCH', '退款信息与原单不一致');
  ctx.db.transaction(() => {
    const status = result.status === 'closed' || result.status === 'abnormal' ? 'attention' : result.status;
    ctx.db.prepare(`UPDATE consumer_refund SET status=?,provider_refund_id=?,succeeded_at=?,last_error_code=? WHERE refund_no=?`)
      .run(status, result.providerRefundId, result.succeededAt, status === 'attention' ? result.status : null, refund.refund_no);
    if (status === 'success') event(ctx, refund.order_no, 'refund_succeeded', null, result.succeededAt ?? ctx.now());
  })();
}
export function tickConsumerLocal(ctx: Context) {
  // 纯本地数据库状态推进，独立于外部支付网络轮询执行，避免网络延迟拖慢会话超时与过期自动退款。
  for (const row of ctx.db.prepare<TestAccess>("SELECT * FROM consumer_test_access WHERE state IN ('connecting','active')").all())
    tickTest(ctx, row);
  for (const s of ctx.db.prepare<CharacterSession>("SELECT * FROM character_session WHERE state IN ('connecting','active')").all())
    tickSession(ctx, s);
  const unused = ctx.db.prepare<Order>(`SELECT * FROM consumer_order WHERE payment_status='paid'
    AND fulfillment_status='unused' AND use_expires_at<=?`).all(ctx.now());
  for (const row of unused) ctx.db.transaction(() => {
    ctx.db.prepare("UPDATE consumer_order SET fulfillment_status='cancelled' WHERE order_no=? AND fulfillment_status='unused'").run(row.order_no);
    requestRefund(ctx, row, '付款后未使用');
  })();
  sweepStaleTryonBillingSessions(ctx);
}
export async function pollConsumer(ctx: Context, report: (code: string) => void) {
  tickConsumerLocal(ctx);
  const now = ctx.now();
  const pending = ctx.db.prepare<Order>(`SELECT * FROM consumer_order
    WHERE payment_status='pending' AND (check_attempts<20 OR expires_at<=?) AND next_check_at<=?
    ORDER BY next_check_at ASC LIMIT 50`).all(now, now);
  for (const row of pending) {
    try {
      await syncOrder(ctx, row.order_no);
      const current = getOrder(ctx, row.order_no);
      if (current.last_error_code) report(current.last_error_code);
    } catch (error) {
      report(error instanceof HttpError ? error.code : 'INTERNAL');
    }
  }
  const refunds = ctx.db.prepare<Refund>("SELECT * FROM consumer_refund WHERE status IN ('requested','processing') AND next_check_at<=? ORDER BY next_check_at ASC LIMIT 20").all(ctx.now());
  for (const refund of refunds) {
    const delays = [60_000, 300_000, 600_000, 1200_000, 1800_000];
    ctx.db.prepare('UPDATE consumer_refund SET next_check_at=?,check_attempts=check_attempts+1 WHERE refund_no=?')
      .run(ctx.now() + delays[Math.min(refund.check_attempts, delays.length - 1)], refund.refund_no);
    try {
      // 未收到申请响应时复用原退款号再申请；渠道按原号幂等，不创建第二笔退款。
      const result = refund.status === 'requested'
        ? await ctx.payment.refund({ orderNo: refund.order_no, refundNo: refund.refund_no, amountFen: refund.amount_fen, reason: refund.reason })
        : await ctx.payment.queryRefund(refund.refund_no);
      applyRefund(ctx, refund, result);
    } catch (error) {
      const code = error instanceof HttpError ? error.code : 'INTERNAL';
      ctx.db.prepare('UPDATE consumer_refund SET last_error_code=? WHERE refund_no=?').run(code, refund.refund_no);
      report(code);
    }
  }
}
export function failInterruptedSessions(ctx: Context) {
  for (const row of ctx.db.prepare<TestAccess>("SELECT * FROM consumer_test_access WHERE state IN ('connecting','active')").all())
    endTest(ctx, row, 'system_error');
  for (const s of ctx.db.prepare<CharacterSession>("SELECT * FROM character_session WHERE state IN ('connecting','active')").all()) {
    endSession(ctx, s, 'system_error');
  }
}
