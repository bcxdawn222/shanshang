import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireAccount } from '../lib/guards.js';
import { HttpError } from '../lib/http.js';
import { writeAudit } from '../lib/audit.js';
import { adminBoostConfig, boostConfig, BOOST_SETTING_KEYS } from '../trainingBoost/config.ts';
import { boostOrderView, createBoostOrder, mockPayBoost, syncBoostOrder } from '../trainingBoost/orders.ts';
import type { BoostConfigPatch } from '../trainingBoost/types.ts';
import type { PaymentContext } from '../payments/types.ts';

const orderParams = { type: 'object', required: ['orderNo'], properties: { orderNo: { type: 'string', pattern: '^TB[a-f0-9]{30}$' } } };
function accountId(request: FastifyRequest): number {
  if (!request.account) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录');
  return request.account.id;
}
export default async function trainingBoostRoutes(app: FastifyInstance, { ctx }: { ctx: PaymentContext }) {
  const admin = requireAccount('admin');
  const merchant = requireAccount('merchant', { approved: true });
  app.get('/admin/training-boost/config', { preValidation: admin }, async () => adminBoostConfig(ctx));
  app.get('/merchant/training-boost/config', { preValidation: merchant }, async () => boostConfig(ctx));
  app.put<{ Body: BoostConfigPatch }>('/admin/training-boost/config', { preValidation: admin, schema: { body: {
    type: 'object', additionalProperties: false, minProperties: 1, properties: {
      provider: { type: 'string', enum: ['unconfigured', 'wechat', 'overseas_gateway', 'factory_qr', 'mock'] },
      priceMinor: { anyOf: [{ type: 'integer', minimum: 1, maximum: 100000000 }, { type: 'null' }] },
      currency: { anyOf: [{ type: 'string', pattern: '^[A-Z]{3}$' }, { type: 'null' }] },
      minMinutes: { type: 'integer', minimum: 1, maximum: 60 }, maxMinutes: { type: 'integer', minimum: 1, maximum: 60 },
      vendorConfig: { type: 'object', maxProperties: 20, propertyNames: { pattern: '^[A-Za-z0-9_]{1,40}$' }, additionalProperties: { type: 'string', maxLength: 500 } },
    },
  } } }, async request => {
    const merged = boostConfig(ctx, request.body);
    if (merged.provider === 'wechat' && merged.currency !== 'CNY')
      throw new HttpError(400, 'BAD_REQUEST', '训练时间范围或微信币种配置不正确');
    return ctx.db.transaction(() => {
      for (const field of ['provider', 'priceMinor', 'currency', 'minMinutes', 'maxMinutes', 'vendorConfig'] satisfies (keyof BoostConfigPatch)[]) {
        const value = request.body[field];
        if (value === undefined) continue;
        ctx.db.prepare('INSERT INTO setting(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
          .run(BOOST_SETTING_KEYS[field], value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value), ctx.now());
      }
      writeAudit(ctx.db, { actorId: accountId(request), action: 'training_boost.config', targetType: 'setting', targetId: '',
        detail: { changed: Object.keys(request.body) }, ip: request.ip, now: ctx.now() });
      return adminBoostConfig(ctx);
    })();
  });
  app.post<{ Body: { garmentIds: number[] } }>('/merchant/training-boost/orders', { preValidation: merchant, schema: { body: {
    type: 'object', additionalProperties: false, required: ['garmentIds'], properties: {
      garmentIds: { type: 'array', minItems: 1, maxItems: 50, uniqueItems: true, items: { type: 'integer', minimum: 1 } },
    },
  } } }, async request => ({ order: await boostOrderView(ctx.db, await createBoostOrder(ctx, accountId(request), request.body.garmentIds)) }));
  app.get<{ Params: { orderNo: string } }>('/merchant/training-boost/orders/:orderNo', { preValidation: merchant, schema: { params: orderParams } },
    async request => ({ order: await boostOrderView(ctx.db, await syncBoostOrder(ctx, request.params.orderNo, accountId(request))) }));
  if (ctx.config.paymentMockEnabled) app.post<{ Params: { orderNo: string } }>('/merchant/training-boost/orders/:orderNo/mock-pay',
    { preValidation: merchant, schema: { params: orderParams } },
    async request => ({ order: await boostOrderView(ctx.db, mockPayBoost(ctx, request.params.orderNo, accountId(request))) }));
}
