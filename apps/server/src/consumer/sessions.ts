import { HttpError } from '../lib/http.js';
import { sha256 } from '../lib/tokens.js';
import { issueCapability, revokeEntitlementCapabilities } from '../lib/rtCapability.ts';
import { issueTemporaryKey } from '../lib/xmax.js';
import { encodeRtRef } from '../../../../packages/shared/src/rtCodec.ts';
import { event, getOrder, requestRefund, visibleAsset } from './orders.ts';
import type { CharacterSession, Context, Refund } from './types.ts';

export function sessionFor(ctx: Context, id: number, deviceId: number): CharacterSession {
  const row = ctx.db.prepare<CharacterSession>(`SELECT s.* FROM character_session s JOIN consumer_order o ON o.order_no=s.order_no
    WHERE s.id=? AND o.device_id=?`).get(id, deviceId);
  if (!row) throw new HttpError(404, 'SESSION_NOT_FOUND', '体验不存在');
  return row;
}
export function sessionView(ctx: Context, s: CharacterSession) {
  return { id: s.id, orderNo: s.order_no, characterId: s.character_id, state: s.state,
    durationSeconds: sessionDuration(ctx, s),
    prepareDeadlineAt: s.prepare_deadline_at, startedAt: s.started_at, deadlineAt: s.deadline_at, endedAt: s.ended_at, serverNow: ctx.now() };
}
export function sessionDuration(ctx: Context, s: CharacterSession) {
  const duration = getOrder(ctx, s.order_no).duration_seconds;
  if (duration === null) throw new Error('角色订单缺少体验时长');
  return duration;
}
export function endSession(ctx: Context, s: CharacterSession, reason: 'completed' | 'user_stop' | 'system_error') {
  if (s.state === 'ended' || s.state === 'failed') return;
  const completed = reason === 'completed' && s.state === 'active' && s.deadline_at !== null && ctx.now() >= s.deadline_at;
  const failed = !completed && reason !== 'user_stop';
  ctx.db.transaction(() => {
    ctx.db.prepare('UPDATE character_session SET state=?,ended_at=?,end_reason=? WHERE id=?')
      .run(failed ? 'failed' : 'ended', ctx.now(), completed ? 'completed' : reason, s.id);
    ctx.db.prepare('UPDATE consumer_order SET fulfillment_status=? WHERE order_no=?')
      .run(completed ? 'completed' : failed ? 'failed' : 'cancelled', s.order_no);
    if (completed) event(ctx, s.order_no, 'character_completed');
    if (failed) event(ctx, s.order_no, 'character_failed', reason);
    if (failed || s.state === 'connecting') requestRefund(ctx, getOrder(ctx, s.order_no), '角色体验未完成');
  })();
  revokeEntitlementCapabilities(ctx, 'character_order', s.order_no, completed ? 'completed' : reason);
}
export async function startSession(ctx: Context, orderNo: string, deviceId: number) {
  const order = getOrder(ctx, orderNo, deviceId);
  const previous = ctx.db.prepare<CharacterSession>('SELECT * FROM character_session WHERE order_no=?').get(orderNo);
  if (previous) return { session: sessionView(ctx, previous), connection: null };
  if (order.kind !== 'character' || order.payment_status !== 'paid') throw new HttpError(403, 'PAYMENT_REQUIRED', '请先付款');
  if (order.fulfillment_status !== 'unused' || (order.use_expires_at ?? 0) <= ctx.now() ||
      ctx.db.prepare<Refund>('SELECT * FROM consumer_refund WHERE order_no=?').get(orderNo))
    throw new HttpError(410, 'ENTITLEMENT_EXPIRED', '体验已结束或退款中');
  visibleAsset(ctx, 'character', order.content_id, deviceId);
  if (!order.model_snapshot || !order.reference_url_snapshot)
    throw new HttpError(410, 'ENTITLEMENT_EXPIRED', '体验授权已失效');
  const id = ctx.db.transaction(() => {
    ctx.db.prepare("UPDATE consumer_order SET fulfillment_status='connecting' WHERE order_no=?").run(orderNo);
    return Number(ctx.db.prepare(`INSERT INTO character_session
      (order_no,character_id,state,created_at,prepare_deadline_at,last_heartbeat_at) VALUES(?,?,'connecting',?,?,?)`)
      .run(orderNo, order.content_id, ctx.now(), ctx.now() + 45_000, ctx.now()).lastInsertRowid);
  })();
  try {
    const key = await issueTemporaryKey(ctx);
    const current = sessionFor(ctx, id, deviceId);
    if (current.state !== 'connecting' || ctx.now() >= current.prepare_deadline_at)
      throw new HttpError(410, 'ENTITLEMENT_EXPIRED', '连接准备已结束');
    const expiry = key.expireTimestamp;
    const expMs = expiry === null ? null : expiry < 1e12 ? expiry * 1000 : expiry;
    const maxDeadlineAt = Math.max(current.prepare_deadline_at, ctx.now() + 45_000) + sessionDuration(ctx, current) * 1000 + 60_000;
    const issued = issueCapability(ctx, {
      key: key.temporaryApiKey,
      deviceId,
      exp: expMs,
      maxDeadlineAt,
      epoch: ctx.db.prepare<{ rt_epoch: number }>('SELECT rt_epoch FROM device WHERE id=?').get(deviceId)!.rt_epoch,
      model: order.model_snapshot,
      scope: 'character',
      entitlementType: 'character_order',
      entitlementId: orderNo,
      refHash: sha256(order.reference_url_snapshot),
    });
    return { session: sessionView(ctx, current), connection: {
      temporaryApiKey: issued.token,
      expireTimestamp: key.expireTimestamp, model: order.model_snapshot, prompt: order.prompt_snapshot,
      referenceImageUrl: encodeRtRef(order.reference_url_snapshot) ?? '' } };
  } catch (error) {
    endSession(ctx, sessionFor(ctx, id, deviceId), 'system_error');
    throw error;
  }
}
export function tickSession(ctx: Context, s: CharacterSession) {
  if (s.state === 'connecting' && ctx.now() >= s.prepare_deadline_at) endSession(ctx, s, 'system_error');
  if (s.state === 'active') {
    if (s.deadline_at !== null && ctx.now() >= s.deadline_at) {
      if (s.last_heartbeat_at + 15_000 < s.deadline_at) endSession(ctx, s, 'system_error');
      else endSession(ctx, s, 'completed');
    } else if (ctx.now() - s.last_heartbeat_at >= 15_000) endSession(ctx, s, 'system_error');
  }
}
