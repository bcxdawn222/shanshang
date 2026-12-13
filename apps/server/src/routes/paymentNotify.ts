import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { applyTransaction } from '../payments/orders.ts';
import { HttpError } from '../lib/http.js';
import type { PaymentContext, PaymentProviderId } from '../payments/types.ts';
import { applyConsumerTransaction } from '../consumer/orders.ts';
import type { Context } from '../consumer/types.ts';
import { applyBoostTransaction } from '../trainingBoost/orders.ts';

/** 原始字符串参与签名核验，不能先解析再序列化。 */
export default async function paymentNotifyRoutes(app: FastifyInstance, { ctx }: { ctx: PaymentContext & Context }) {
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => done(null, body));
  async function notify(request: FastifyRequest<{ Body: string }>, reply: FastifyReply, provider: PaymentProviderId, boostOnly = false) {
    try {
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers)) if (typeof value === 'string') headers.set(key, value);
      const transaction = ctx.payments[provider].notification(request.body, headers);
      const consumer = ctx.db.prepare('SELECT order_no FROM consumer_order WHERE order_no=?').get(transaction.orderNo);
      const recharge = ctx.db.prepare<{ provider: string }>('SELECT provider FROM recharge_order WHERE order_no=?').get(transaction.orderNo);
      const boost = ctx.db.prepare<{ provider: string }>('SELECT provider FROM training_boost_order WHERE order_no=?').get(transaction.orderNo);
      if (Number(Boolean(consumer)) + Number(Boolean(recharge)) + Number(Boolean(boost)) > 1)
        throw new HttpError(400, 'PAYMENT_MISMATCH', '订单归属冲突');
      if ((recharge && recharge.provider !== provider) || (boost && boost.provider !== provider))
        throw new HttpError(400, 'PAYMENT_MISMATCH', '订单支付通道不一致');
      if (boostOnly && !boost) throw new HttpError(404, 'ORDER_NOT_FOUND', '加速训练订单不存在');
      if (consumer && provider !== 'wechat') throw new HttpError(400, 'PAYMENT_MISMATCH', '订单支付通道不一致');
      if (consumer) applyConsumerTransaction(ctx, transaction);
      else if (recharge) applyTransaction(ctx.db, transaction, ctx.now());
      else if (boost) applyBoostTransaction(ctx, transaction);
      else throw new HttpError(404, 'ORDER_NOT_FOUND', '订单不存在');
      return reply.code(204).send();
    } catch (error) {
      const code = error instanceof HttpError ? error.code : 'INTERNAL';
      request.log.warn({ code }, 'payment notification rejected');
      return reply.code(error instanceof HttpError ? error.status : 500).send({ code: 'FAIL', message: '支付通知未确认' });
    }
  }
  app.post<{ Body: string }>('/payments/wechat/notify', (request, reply) => notify(request, reply, 'wechat'));
  app.post<{ Params: { provider: 'overseas_gateway' | 'factory_qr' }; Body: string }>('/payments/:provider/notify', {
    schema: { params: { type: 'object', required: ['provider'], properties: { provider: { type: 'string', enum: ['overseas_gateway', 'factory_qr'] } } } },
  }, (request, reply) => notify(request, reply, request.params.provider));
  app.post<{ Params: { provider: 'wechat' | 'overseas_gateway' | 'factory_qr' }; Body: string }>('/payments/training-boost/:provider/notify', {
    schema: { params: { type: 'object', required: ['provider'], properties: { provider: { type: 'string', enum: ['wechat', 'overseas_gateway', 'factory_qr'] } } } },
  }, (request, reply) => notify(request, reply, request.params.provider, true));
}
