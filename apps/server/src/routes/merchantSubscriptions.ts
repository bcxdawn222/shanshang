import type { FastifyInstance } from 'fastify';
import type { Db } from '../payments/types.ts';
import type { SubscriptionInput, SubscriptionRow } from '../subscriptions/types.ts';
import { requireAccount } from '../lib/guards.js';
import { writeAudit } from '../lib/audit.js';
import { sendWorkbook } from '../lib/stats.js';
import { findSubscription, saveSubscription, subscriptionView } from '../subscriptions/records.ts';
import { effectReport } from '../subscriptions/report.ts';
import { effectWorkbook } from '../subscriptions/export.ts';

const day = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const body = { type: 'object', additionalProperties: false, required: ['amountFen', 'cycleMonths', 'startDay'],
  properties: { amountFen: { type: 'integer', minimum: 1, maximum: 100000000 },
    cycleMonths: { type: 'integer', enum: [1, 3, 12] }, startDay: day } };
const params = { type: 'object', additionalProperties: false, required: ['id'],
  properties: { id: { type: 'integer', minimum: 1 } } };
const querystring = { type: 'object', additionalProperties: false, properties: { from: day, to: day } };
interface EffectQuery { Params: { id: number }; Querystring: { from?: string; to?: string } }

export default async function merchantSubscriptions(app: FastifyInstance, { ctx }: { ctx: { db: Db; now: () => number } }) {
  const { db, now } = ctx;
  app.addHook('preValidation', requireAccount('merchant', { approved: true }));
  app.get('/merchant/subscriptions', async request => ({
    items: db.prepare<SubscriptionRow>('SELECT * FROM merchant_subscription WHERE merchant_id=? ORDER BY start_day DESC,id DESC')
      .all(request.account!.id).map(subscriptionView),
  }));
  for (const update of [false, true]) {
    app.route<{ Body: SubscriptionInput; Params: { id: number } }>({
      method: update ? 'PUT' : 'POST',
      url: update ? '/merchant/subscriptions/:id' : '/merchant/subscriptions',
      schema: { body, ...(update ? { params } : {}) },
      handler: async (request, reply) => {
        const merchant = request.account!.id;
        const t = now();
        const result = db.transaction(() => {
          const before = update ? subscriptionView(findSubscription(db, merchant, request.params.id)) : null;
          const after = subscriptionView(saveSubscription(db, merchant, request.body, t, before?.id));
          writeAudit(db, { actorId: merchant, action: update ? 'subscription.correct' : 'subscription.create',
            targetType: 'merchant_subscription', targetId: after.id, detail: { before, after }, ip: request.ip, now: t });
          return after;
        })();
        return reply.code(update ? 200 : 201).send({ item: result });
      },
    });
  }
  app.get<EffectQuery>('/merchant/subscriptions/:id/effect', { schema: { params, querystring } }, async request =>
    effectReport(db, request.account!.id, subscriptionView(findSubscription(db, request.account!.id, request.params.id)), request.query, now()));
  app.get<EffectQuery>('/merchant/subscriptions/:id/effect/export', { schema: { params, querystring } }, async (request, reply) => {
    const report = effectReport(db, request.account!.id,
      subscriptionView(findSubscription(db, request.account!.id, request.params.id)), request.query, now());
    return sendWorkbook(reply, effectWorkbook(report), `订阅效果_${report.subscription.startDay}.xls`);
  });
}
