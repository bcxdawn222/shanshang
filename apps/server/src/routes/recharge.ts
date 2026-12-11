import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireAccount } from '../lib/guards.js';
import { HttpError } from '../lib/http.js';
import { writeAudit } from '../lib/audit.js';
import { isSponsored, pointsSponsoredError } from '../lib/points.js';
import { createPlan, merchantPlan, planSchema, plans, savePlan } from '../payments/catalog.ts';
import { createOrder, getOrder, orderView, mockPayRecharge, queryableProviders, reconcileStaleOrders, syncOrder } from '../payments/orders.ts';
import type { OrderRow, PaymentContext, Plan } from '../payments/types.ts';

declare module 'fastify' {
  interface FastifyRequest {
    account: { id: number; role: string; status: string } | null;
    device: import('../consumer/types.ts').Device | null;
  }
}
const pageProperties = {
  page: { type: 'integer', minimum: 1, default: 1 },
  pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
  status: { type: 'string', enum: ['pending', 'paid', 'closed'] },
};
const params = { type: 'object', required: ['orderNo'],
  properties: { orderNo: { type: 'string', pattern: '^SL[a-f0-9]{30}$' } } };
function accountId(request: FastifyRequest): number {
  if (!request.account) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录');
  return request.account.id;
}
interface ListQuery { page: number; pageSize: number; merchantId?: number; status?: string }

export default async function rechargeRoutes(app: FastifyInstance, { ctx }: { ctx: PaymentContext }) {
  const { db, now } = ctx;
  const merchant = requireAccount('merchant', { approved: true });
  const admin = requireAccount('admin');
  for (const role of ['merchant', 'admin']) {
    const base = role === 'merchant' ? '/merchant/recharge/orders' : '/admin/points/recharges';
    const guard = role === 'merchant' ? merchant : admin;
    app.get<{ Querystring: ListQuery }>(base, { preValidation: guard, schema: { querystring: {
      type: 'object', additionalProperties: false,
      properties: { ...pageProperties, ...(role === 'admin' ? { merchantId: { type: 'integer', minimum: 1 } } : {}) },
    } } }, async (request) => {
      const { page, pageSize, status } = request.query;
      const merchantId = role === 'merchant' ? accountId(request) : request.query.merchantId;
      const args = [merchantId ?? null, merchantId ?? null, status ?? null, status ?? null];
      const where = '(? IS NULL OR o.merchant_id=?) AND (? IS NULL OR o.status=?)';
      const total = db.prepare<{ n: number }>(`SELECT COUNT(*) AS n FROM recharge_order o WHERE ${where}`).get(...args)?.n;
      const rows = db.prepare<OrderRow>(`SELECT o.*,m.brand_name FROM recharge_order o
        JOIN merchant m ON m.account_id=o.merchant_id WHERE ${where}
        ORDER BY o.created_at DESC,o.order_no LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize);
      return { items: await Promise.all(rows.map(orderView)), total };
    });
    app.post<{ Params: { orderNo: string } }>(`${base}/:orderNo/sync`,
      { preValidation: guard, schema: { params } }, async request => {
        getOrder(db, request.params.orderNo, role === 'merchant' ? accountId(request) : undefined);
        return { order: await orderView(await syncOrder(ctx, request.params.orderNo, { manual: true })) };
      });
  }
  app.post<{ Body: { packageId: string } }>('/merchant/recharge/orders', {
    preValidation: merchant, schema: { body: { type: 'object', additionalProperties: false,
      required: ['packageId'], properties: { packageId: { type: 'string', maxLength: 40 } } } },
  }, async request => {
    // 被代付商家的试穿积分由平台统一结算，不能自己充值
    if (isSponsored(db, accountId(request))) throw pointsSponsoredError();
    return { order: await orderView(await createOrder(ctx, accountId(request), request.body.packageId)) };
  });
  app.get<{ Params: { orderNo: string } }>('/merchant/recharge/orders/:orderNo',
    { preValidation: merchant, schema: { params } },
    async request => ({ order: await orderView(getOrder(db, request.params.orderNo, accountId(request))) }));
  if (ctx.config.paymentMockEnabled) {
    app.post<{ Params: { orderNo: string } }>('/merchant/recharge/orders/:orderNo/mock-pay',
      { preValidation: merchant, schema: { params } }, async request => ({
        order: await orderView(mockPayRecharge(ctx, request.params.orderNo, accountId(request))),
      }));
  }
  app.get('/admin/points/payment-status', { preValidation: admin }, async () => ctx.payment.status());
  app.post('/admin/recharges/reconcile-stale', { preValidation: admin }, async (request) => {
    if (!queryableProviders(ctx).length) {
      throw new HttpError(503, 'PAYMENT_NOT_CONFIGURED', '在线支付尚未配置');
    }
    const result = await reconcileStaleOrders(
      ctx,
      (code) => request.log.warn({ code }, 'stale recharge reconcile needs review'),
      { force: true },
    );
    writeAudit(db, {
      actorId: accountId(request),
      action: 'recharge.reconcile_stale',
      targetType: 'recharge_order',
      targetId: '',
      detail: result,
      ip: request.ip,
      now: now(),
    });
    return result;
  });
  app.get('/admin/points/plans', { preValidation: admin }, async () => ({ items: plans(db) }));
  app.post<{ Body: Plan }>('/admin/points/plans', { preValidation: admin, schema: { body: planSchema } },
    async (request, reply) => {
      db.transaction(() => {
        createPlan(db, request.body, now());
        writeAudit(db, { actorId: accountId(request), action: 'business.plan.create', targetType: 'plan',
          targetId: request.body.id, detail: { family: request.body.family }, ip: request.ip, now: now() });
      })();
      return reply.code(201).send({ items: plans(db) });
    });
  app.put<{ Body: Plan }>('/admin/points/plans', { preValidation: admin, schema: { body: planSchema } },
    async request => {
      db.transaction(() => {
        savePlan(db, request.body, now());
        writeAudit(db, { actorId: accountId(request), action: 'business.plan', targetType: 'plan',
          targetId: request.body.id, detail: { family: request.body.family }, ip: request.ip, now: now() });
      })();
      return { items: plans(db) };
    });
  app.get<{ Params: { id: number } }>('/admin/merchants/:id/plan',
    { preValidation: admin, schema: { params: { type: 'object', properties: { id: { type: 'integer', minimum: 1 } }, required: ['id'] } } },
    async request => ({ plan: merchantPlan(db, request.params.id) }));
  app.put<{ Params: { id: number }; Body: { planId: string | null } }>('/admin/merchants/:id/plan',
    { preValidation: admin, schema: {
      params: { type: 'object', properties: { id: { type: 'integer', minimum: 1 } }, required: ['id'] },
      body: { type: 'object', additionalProperties: false, required: ['planId'],
        properties: { planId: { anyOf: [{ type: 'string', maxLength: 40 }, { type: 'null' }] } } },
    } }, async request => {
      const { id } = request.params;
      const { planId } = request.body;
      if (!db.prepare('SELECT account_id FROM merchant WHERE account_id=?').get(id))
        throw new HttpError(404, 'MERCHANT_NOT_FOUND', '商家不存在');
      if (planId && !plans(db).some(p => p.id === planId && p.enabled))
        throw new HttpError(400, 'PLAN_UNAVAILABLE', '请先启用要指定的商业套餐');
      db.transaction(() => {
        if (planId) db.prepare(`INSERT INTO merchant_plan VALUES (?,?,?) ON CONFLICT(merchant_id)
          DO UPDATE SET plan_id=excluded.plan_id,assigned_at=excluded.assigned_at`).run(id, planId, now());
        else db.prepare('DELETE FROM merchant_plan WHERE merchant_id=?').run(id);
        writeAudit(db, { actorId: accountId(request), action: 'merchant.plan', targetType: 'merchant',
          targetId: id, detail: { planId }, ip: request.ip, now: now() });
      })();
      return { plan: merchantPlan(db, id) };
    });
}
