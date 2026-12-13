import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireAccount } from '../lib/guards.js';
import { writeAudit } from '../lib/audit.js';
import { HttpError } from '../lib/http.js';
import { FEATURE_KEYS, featureStates, setFeature, type FeatureKey } from '../lib/merchantFeatures.ts';
import type { PaymentContext } from '../payments/types.ts';

/** 总后台：给商家开通 / 关闭增值服务（线下收款后操作），每次记操作日志 */
const idParams = { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'integer', minimum: 1 } } };

function actorId(request: FastifyRequest): number {
  if (!request.account) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录');
  return request.account.id;
}

export default async function adminMerchantFeaturesRoutes(app: FastifyInstance, { ctx }: { ctx: PaymentContext }) {
  const { db, now } = ctx;
  app.addHook('preValidation', requireAccount('admin'));
  const merchantExists = (id: number) => {
    if (!db.prepare('SELECT 1 FROM merchant WHERE account_id = ?').get(id)) throw new HttpError(404, 'MERCHANT_NOT_FOUND', '商家不存在');
  };

  app.get<{ Params: { id: number } }>('/admin/merchants/:id/features', { schema: { params: idParams } }, async request => {
    merchantExists(request.params.id);
    return featureStates(db, request.params.id, now());
  });

  app.put<{ Params: { id: number; key: FeatureKey }; Body: { enabled: boolean; expiresAt: number | null; note?: string } }>(
    '/admin/merchants/:id/features/:key',
    { schema: {
      params: { type: 'object', required: ['id', 'key'], additionalProperties: false, properties: {
        id: { type: 'integer', minimum: 1 }, key: { type: 'string', enum: FEATURE_KEYS },
      } },
      body: { type: 'object', additionalProperties: false, required: ['enabled', 'expiresAt'], properties: {
        enabled: { type: 'boolean' },
        expiresAt: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 1 }] },
        note: { type: 'string', maxLength: 200 },
      } },
    } },
    async request => {
      const { id, key } = request.params;
      merchantExists(id);
      const t = now();
      const before = featureStates(db, id, t).items.find(i => i.key === key);
      db.transaction(() => {
        setFeature(db, { merchantId: id, key, enabled: request.body.enabled, expiresAt: request.body.expiresAt,
          note: (request.body.note ?? '').trim(), actorId: actorId(request), now: t });
        writeAudit(db, { actorId: actorId(request), action: 'merchant.feature', targetType: 'merchant', targetId: id,
          detail: { feature: key, enabled: request.body.enabled, expiresAt: request.body.expiresAt,
            before: before ? { owned: before.owned, expiresAt: before.expiresAt } : null }, ip: request.ip, now: t });
      })();
      return featureStates(db, id, t);
    },
  );
}
