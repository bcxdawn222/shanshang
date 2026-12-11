import type { FastifyInstance } from 'fastify';
import { deviceAuthFor, requireBound } from '../lib/deviceGuard.js';
import { HttpError } from '../lib/http.js';
import { inviteCodeField, requireCharacterInvite } from '../consumer/characterInvite.ts';
import { createOrder, event, getOrder, orderView, requestRefund, syncOrder } from '../consumer/orders.ts';
import { endSession, sessionDuration, sessionFor, sessionView, startSession, tickSession } from '../consumer/sessions.ts';
import { MAX_CHARACTER_SECONDS } from '../../../../packages/shared/src/consumer.ts';
import type { CharacterSession, Context, Kind } from '../consumer/types.ts';

const orderParams = { type: 'object', required: ['orderNo'], properties: { orderNo: { type: 'string', pattern: '^SC[a-f0-9]{28}$' } } };
const sessionParams = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } };
const requestIdPattern = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$';
export default async function consumerDevice(app: FastifyInstance, { ctx }: { ctx: Context }) {
  app.addHook('preValidation', deviceAuthFor(ctx));
  app.addHook('preValidation', async req => requireBound(req));
  app.post<{ Body: { inviteCode: string } }>('/device/character-invite', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['inviteCode'], properties: { inviteCode: inviteCodeField },
  } } }, async (req, reply) => {
    requireCharacterInvite(ctx, req.device!.id, req.body.inviteCode);
    return reply.header('Cache-Control', 'no-store').send({ ok: true });
  });
  app.post<{ Body: { requestId: string; kind: Kind; contentId: number; durationSeconds?: number; inviteCode?: string } }>('/device/consumer-orders', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['requestId', 'kind', 'contentId'], properties: {
      requestId: { type: 'string', pattern: requestIdPattern }, kind: { enum: ['online', 'character'] },
      contentId: { type: 'integer', minimum: 1 },
      inviteCode: inviteCodeField,
      durationSeconds: { type: 'integer', minimum: 1, maximum: MAX_CHARACTER_SECONDS },
    },
  } } }, async (req, reply) => {
    if (req.body.kind === 'character') requireCharacterInvite(ctx, req.device!.id, req.body.inviteCode);
    return reply.code(201).send({ order: await orderView(ctx, await createOrder(ctx, req.device!.id, req.body)) });
  });
  app.get<{ Params: { orderNo: string } }>('/device/consumer-orders/:orderNo', { schema: { params: orderParams } },
    async req => ({ order: await orderView(ctx, getOrder(ctx, req.params.orderNo, req.device!.id)) }));
  app.post<{ Params: { orderNo: string } }>('/device/consumer-orders/:orderNo/reconcile', { schema: { params: orderParams } }, async req => {
    getOrder(ctx, req.params.orderNo, req.device!.id);
    return { order: await orderView(ctx, await syncOrder(ctx, req.params.orderNo)) };
  });
  app.post<{ Params: { orderNo: string }; Body: { reason: 'user_cancel' | 'left_page' | 'system_error' } }>(
    '/device/consumer-orders/:orderNo/finish', { schema: { params: orderParams, body: {
      type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: { enum: ['user_cancel', 'left_page', 'system_error'] } },
    } } }, async req => {
      const row = getOrder(ctx, req.params.orderNo, req.device!.id);
      const session = ctx.db.prepare<CharacterSession>('SELECT * FROM character_session WHERE order_no=?').get(row.order_no);
      if (session) endSession(ctx, session, req.body.reason === 'system_error' ? 'system_error' : 'user_stop');
      else if (row.fulfillment_status === 'unused') {
        ctx.db.prepare("UPDATE consumer_order SET fulfillment_status='cancelled' WHERE order_no=?").run(row.order_no);
        if (row.payment_status === 'paid') requestRefund(ctx, row, '顾客取消未使用订单');
        else {
          ctx.db.prepare('UPDATE consumer_order SET expires_at=?,next_check_at=? WHERE order_no=?').run(ctx.now(), ctx.now(), row.order_no);
          const paid = await syncOrder(ctx, row.order_no);
          if (paid.payment_status === 'paid') requestRefund(ctx, paid, '取消时订单已支付');
        }
      }
      return { order: await orderView(ctx, getOrder(ctx, row.order_no)) };
    });
  app.post<{ Body: { orderNo: string; inviteCode?: string } }>('/device/character-sessions', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['orderNo'], properties: { ...orderParams.properties, inviteCode: inviteCodeField },
  } } }, async (req, reply) => {
    requireCharacterInvite(ctx, req.device!.id, req.body.inviteCode);
    return reply.code(201).send(await startSession(ctx, req.body.orderNo, req.device!.id));
  });
  for (const action of ['ready', 'heartbeat', 'end'] as const) {
    app.post<{ Params: { id: number }; Body: { reason: 'completed' | 'user_stop' | 'system_error' } }>(
      `/device/character-sessions/:id/${action}`, { schema: { params: sessionParams, ...(action === 'end' ? { body: {
        type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: { enum: ['completed', 'user_stop', 'system_error'] } },
      } } : {}) } }, async req => {
        let s = sessionFor(ctx, req.params.id, req.device!.id);
        tickSession(ctx, s);
        s = sessionFor(ctx, s.id, req.device!.id);
        if (action === 'ready' && s.state === 'connecting') ctx.db.transaction(() => {
          const startedAt = ctx.now();
          const duration = sessionDuration(ctx, s);
          ctx.db.prepare("UPDATE character_session SET state='active',started_at=?,deadline_at=?,last_heartbeat_at=? WHERE id=?")
            .run(startedAt, startedAt + duration * 1000, startedAt, s.id);
          ctx.db.prepare("UPDATE consumer_order SET fulfillment_status='active' WHERE order_no=?").run(s.order_no);
          event(ctx, s.order_no, 'character_started', null, startedAt);
        })();
        if (action === 'heartbeat' && s.state === 'active')
          ctx.db.prepare('UPDATE character_session SET last_heartbeat_at=? WHERE id=?').run(ctx.now(), s.id);
        if (action === 'end') {
          if (req.body.reason === 'completed' && (s.deadline_at === null || ctx.now() < s.deadline_at))
            throw new HttpError(409, 'SESSION_NOT_FINISHED', '体验尚未到期');
          endSession(ctx, s, req.body.reason);
        }
        const current = sessionFor(ctx, s.id, req.device!.id);
        return { session: sessionView(ctx, current), ...(action === 'end' ? { order: await orderView(ctx, getOrder(ctx, s.order_no)) } : {}) };
      });
  }
}
