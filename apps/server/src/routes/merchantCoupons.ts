import type { FastifyInstance } from 'fastify';
import { requireAccount } from '../lib/guards.js';
import { HttpError } from '../lib/http.js';
import { writeAudit } from '../lib/audit.js';
import { COLLECTIONS } from '../merchandising/catalog.ts';
import { couponView, type CouponInput, type CouponRow } from '../merchandising/coupons.ts';
import type { Db } from '../payments/types.ts';

const integer = { type: 'integer', minimum: 0, maximum: 100000000 };
const schema = {
  type: 'object', additionalProperties: false,
  required: ['name', 'kind', 'amountFen', 'minSpendFen', 'discount', 'totalCount', 'validDays',
    'startsAt', 'endsAt', 'collectionKey', 'weekdays', 'startMinute', 'endMinute'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 40 },
    kind: { type: 'string', enum: ['reduce', 'discount', 'experience'] },
    amountFen: integer, minSpendFen: integer,
    discount: { type: 'integer', minimum: 1, maximum: 100 },
    totalCount: { type: 'integer', minimum: 1, maximum: 1000000 },
    validDays: { type: 'integer', minimum: 1, maximum: 366 },
    startsAt: { type: 'integer', minimum: 1 }, endsAt: { type: 'integer', minimum: 1 },
    collectionKey: { type: 'string', enum: ['all', ...COLLECTIONS] },
    weekdays: { type: 'array', minItems: 1, maxItems: 7, uniqueItems: true, items: { type: 'integer', minimum: 1, maximum: 7 } },
    startMinute: { type: 'integer', minimum: 0, maximum: 1439 },
    endMinute: { type: 'integer', minimum: 1, maximum: 1440 },
  },
};
const params = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } };
export default async function merchantCoupons(app: FastifyInstance, { ctx }: { ctx: { db: Db; now: () => number } }) {
  const { db, now } = ctx;
  app.addHook('preValidation', requireAccount('merchant', { approved: true }));
  const couponSelect = `SELECT c.*,
    (SELECT COUNT(*) FROM coupon_claim cc JOIN snapshot s ON s.id=cc.snapshot_id
      WHERE cc.coupon_id=c.id AND s.redeemed_at IS NOT NULL) redeemed_count
    FROM coupon c`;
  app.get('/merchant/coupons', async request => {
    const rows = db.prepare<CouponRow>(`${couponSelect} WHERE c.merchant_id=? ORDER BY c.id DESC`).all(request.account!.id);
    return { items: rows.map(row => couponView(row, now())) };
  });
  app.post<{ Body: CouponInput }>('/merchant/coupons', { schema: { body: schema } }, async (request, reply) => {
    const body = request.body;
    const t = now();
    if (!body.name.trim()) throw new HttpError(400, 'BAD_REQUEST', '请填写优惠名称');
    if (body.endsAt <= body.startsAt || body.endsAt <= t)
      throw new HttpError(400, 'BAD_REQUEST', '结束时间应晚于开始时间和当前时间');
    if (body.startMinute >= body.endMinute) throw new HttpError(400, 'BAD_REQUEST', '适用结束时刻应晚于开始时刻');
    if (body.kind !== 'discount' && body.amountFen <= 0) throw new HttpError(400, 'BAD_REQUEST', '优惠金额须大于零');
    if (body.kind === 'reduce' && body.minSpendFen < body.amountFen)
      throw new HttpError(400, 'BAD_REQUEST', '满减门槛不能低于优惠金额');
    if (body.kind === 'discount' && body.discount >= 100) throw new HttpError(400, 'BAD_REQUEST', '折扣须小于10折');
    const row = db.transaction(() => {
      const result = db.prepare<CouponRow>(`INSERT INTO coupon
        (merchant_id,name,kind,amount_fen,min_spend_fen,discount,total_count,valid_days,starts_at,ends_at,
         collection_key,weekdays,start_minute,end_minute,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`)
        .get(request.account!.id, body.name.trim(), body.kind, body.amountFen, body.minSpendFen, body.discount,
          body.totalCount, body.validDays, body.startsAt, body.endsAt, body.collectionKey, JSON.stringify(body.weekdays),
          body.startMinute, body.endMinute, t)!;
      writeAudit(db, { actorId: request.account!.id, action: 'coupon.create', targetType: 'coupon', targetId: result.id,
        detail: { name: result.name }, ip: request.ip, now: t });
      return result;
    })();
    return reply.code(201).send({ item: couponView(row, t) });
  });
  app.patch<{ Params: { id: number }; Body: { enabled: boolean } }>('/merchant/coupons/:id', { schema: {
    params, body: { type: 'object', additionalProperties: false, required: ['enabled'], properties: { enabled: { type: 'boolean' } } },
  } }, async request => {
    const row = db.prepare<CouponRow>(`${couponSelect} WHERE c.id=? AND c.merchant_id=?`).get(request.params.id, request.account!.id);
    if (!row) throw new HttpError(404, 'COUPON_NOT_FOUND', '优惠券不存在');
    db.transaction(() => {
      db.prepare('UPDATE coupon SET enabled=? WHERE id=?').run(Number(request.body.enabled), row.id);
      writeAudit(db, { actorId: request.account!.id, action: 'coupon.toggle', targetType: 'coupon', targetId: row.id,
        detail: request.body, ip: request.ip, now: now() });
    })();
    return { item: couponView({ ...row, enabled: Number(request.body.enabled) }, now()) };
  });
}
