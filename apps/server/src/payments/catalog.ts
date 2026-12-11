import { toPoints } from '../lib/points.js';
import { HttpError, isUniqueViolation } from '../lib/http.js';
import { effectiveUiMode } from '../lib/edition.ts';
import type { Db, Package, Plan, PaymentContext } from './types.ts';

export const packageSchema = {
  type: 'object', additionalProperties: false, required: ['id', 'name', 'amountFen', 'pointsMilli', 'enabled'],
  properties: {
    id: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,40}$' },
    name: { type: 'string', minLength: 1, maxLength: 80, pattern: '\\S' },
    amountFen: { type: 'integer', minimum: 1, maximum: 100_000_000 },
    pointsMilli: { type: 'integer', minimum: 1, maximum: 2_000_000_000 },
    enabled: { type: 'boolean' },
    provider: { type: 'string', enum: ['wechat', 'overseas_gateway', 'factory_qr', 'mock'], default: 'wechat' },
    currency: { type: 'string', pattern: '^[A-Z]{3}$', default: 'CNY' },
  },
};
const text = { type: 'string', maxLength: 300 };
export const planSchema = {
  type: 'object', additionalProperties: false,
  required: ['id', 'family', 'name', 'enabled', 'softwareFee', 'deviceFee', 'advertisingFee', 'sceneFee', 'slotRule', 'giftRule', 'giftStatus', 'note'],
  properties: {
    id: packageSchema.properties.id, family: { type: 'string', enum: ['park', 'standard'] },
    name: packageSchema.properties.name, enabled: { type: 'boolean' },
    softwareFee: text, deviceFee: text, advertisingFee: text, sceneFee: text, slotRule: text,
    giftRule: text, giftStatus: { type: 'string', enum: ['draft', 'recorded'] }, note: text,
  },
};
export function packages(db: Db): Package[] {
  return db.prepare<Package>(`SELECT id, name, amount_fen AS amountFen, points_milli AS pointsMilli, enabled, provider, currency
    FROM recharge_package ORDER BY amount_fen,id`).all().map(p => ({ ...p, enabled: Boolean(p.enabled) }));
}
export function savePackages(db: Db, items: Package[]) {
  if (new Set(items.map(p => p.id)).size !== items.length)
    throw new HttpError(400, 'BAD_REQUEST', '充值套餐编号不能重复');
  for (const p of items) {
    // 39元/小时、每分钟1积分是本批已批准合同，不能通过配置产生隐含折扣。
    if ((p.provider ?? 'wechat') === 'wechat' && (p.currency ?? 'CNY') === 'CNY' && p.amountFen * 60000 !== p.pointsMilli * 3900)
      throw new HttpError(400, 'PRICE_MISMATCH', '算力套餐须保持39元/小时，39元对应60积分');
  }
  db.transaction(() => {
    db.prepare('DELETE FROM recharge_package').run();
    for (const p of items) db.prepare(`INSERT INTO recharge_package (id,name,amount_fen,points_milli,enabled,provider,currency) VALUES (?,?,?,?,?,?,?)`)
      .run(p.id, p.name.trim(), p.amountFen, p.pointsMilli, Number(p.enabled), p.provider ?? 'wechat', p.currency ?? 'CNY');
  })();
}
const planSelect = `SELECT id,family,name,enabled,software_fee AS softwareFee,device_fee AS deviceFee,
  advertising_fee AS advertisingFee,scene_fee AS sceneFee,slot_rule AS slotRule,
  gift_rule AS giftRule,gift_status AS giftStatus,note FROM business_plan`;
export function plans(db: Db): Plan[] {
  return db.prepare<Plan>(`${planSelect} ORDER BY family,id`).all().map(p => ({ ...p, enabled: Boolean(p.enabled) }));
}
export function merchantPlan(db: Db, merchantId: number): Plan | null {
  const row = db.prepare<{ plan_id: string }>('SELECT plan_id FROM merchant_plan WHERE merchant_id=?').get(merchantId);
  return row ? plans(db).find(p => p.id === row.plan_id) ?? null : null;
}
export function createPlan(db: Db, p: Plan, now: number) {
  try {
    db.prepare(`INSERT INTO business_plan
      (id,family,name,enabled,software_fee,device_fee,advertising_fee,scene_fee,slot_rule,gift_rule,gift_status,note,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(p.id, p.family, p.name.trim(), Number(p.enabled), p.softwareFee, p.deviceFee, p.advertisingFee,
        p.sceneFee, p.slotRule, p.giftRule, p.giftStatus, p.note, now);
  } catch (error) {
    if (isUniqueViolation(error)) throw new HttpError(409, 'PLAN_EXISTS', '商业套餐编号已存在');
    throw error;
  }
}
export function savePlan(db: Db, p: Plan, now: number) {
  db.prepare(`INSERT INTO business_plan
    (id,family,name,enabled,software_fee,device_fee,advertising_fee,scene_fee,slot_rule,gift_rule,gift_status,note,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET family=excluded.family,name=excluded.name,
    enabled=excluded.enabled,software_fee=excluded.software_fee,device_fee=excluded.device_fee,
    advertising_fee=excluded.advertising_fee,scene_fee=excluded.scene_fee,slot_rule=excluded.slot_rule,
    gift_rule=excluded.gift_rule,gift_status=excluded.gift_status,note=excluded.note,updated_at=excluded.updated_at`)
    .run(p.id, p.family, p.name.trim(), Number(p.enabled), p.softwareFee, p.deviceFee, p.advertisingFee,
      p.sceneFee, p.slotRule, p.giftRule, p.giftStatus, p.note, now);
}

export function packageMatchesEdition(ctx: PaymentContext, merchantId: number, item: Package): boolean {
  if (item.provider === 'mock') return ctx.config.paymentMockEnabled;
  return (effectiveUiMode(ctx.db, ctx.config, merchantId) === 'domestic') === (item.provider === 'wechat');
}
export function rechargeCatalog(ctx: PaymentContext, merchantId: number) {
  const uiMode = effectiveUiMode(ctx.db, ctx.config, merchantId);
  const providers = Object.values(ctx.payments).filter(provider => provider.id === 'mock' ? ctx.config.paymentMockEnabled :
    (uiMode === 'domestic') === (provider.id === 'wechat')).map(provider => provider.status());
  const visible = packages(ctx.db).filter(item => item.enabled && packageMatchesEdition(ctx, merchantId, item) && ctx.payments[item.provider].status().enabled)
    .map(item => ({ ...item, amountMinor: item.amountFen, points: toPoints(item.pointsMilli),
      priceLocked: item.provider === 'wechat' && item.currency === 'CNY' }));
  return { uiMode, state: visible.length ? 'ready' : 'unconfigured', providers, packages: visible,
    onlineAvailable: visible.some(item => { const status = ctx.payments[item.provider].status(); return status.configured && status.enabled && status.integrated; }) };
}
