// 增值服务：国内商家后台默认只留「上传服饰」，其他功能按商家开通（迁移 039）
import type { Db } from '../payments/types.ts';
import { HttpError } from './http.js';

export type FeatureKey = 'train_basic' | 'train_pro' | 'train_max' | 'slot_expand' | 'stats_board' | 'data_hosting' | 'size_charts' | 'devices' | 'redeem' | 'home';
/** page：开通后商家后台多出的页面；null 表示不加页面（只改规则或由平台代办） */
// 价格先全部显示 ***（12-12 按要求）。实价（元/年）：基础训练包 199、Pro 399、Max 899、格位扩容 399、数据代管 399、数据看板 29；尺码表、设备管理、促销核销、账号概览为按需开通
export const FEATURES: Record<FeatureKey, { label: string; price: string; desc: string; page: string | null }> = {
  train_basic: { label: '基础训练包', price: '*** 元/年', desc: '展示区共 59 套（男女童合计）。正常付费无订阅上传时长为30分钟以上，需要排队；订阅后，将视排队情况自动提前训练', page: null },
  train_pro: { label: 'Pro 训练包', price: '*** 元/年', desc: '展示区共 89 套（男女童合计）。订阅后，将视排队情况自动提前训练', page: null },
  train_max: { label: 'Max 训练包', price: '*** 元/年', desc: '展示区共 199 套（男女童合计）。上传后 1 分钟内上架', page: null },
  slot_expand: { label: '展示格位扩容', price: '*** 元/年', desc: '任一训练包再加 99 套展示格位。到期后已展示的服饰不动，新上传的自动进仓库', page: null },
  data_hosting: { label: '后台数据代管', price: '*** 元/年', desc: '由平台替你上传服饰、完成训练', page: null },
  stats_board: { label: '经营数据看板', price: '*** 元/年', desc: '点位级经营数据：曝光、试穿、拍照、核销、服饰排行', page: '/merchant/stats' },
  size_charts: { label: '品牌尺码表', price: '***', desc: '体态识别按你的尺码表给顾客推荐尺码', page: '/merchant/size-charts' },
  devices: { label: '设备管理', price: '***', desc: '远程重启、定时关机、每日休眠、待机视频', page: '/merchant/devices' },
  redeem: { label: '促销核销', price: '***', desc: '优惠券和顾客快照核销', page: '/merchant/redeem' },
  home: { label: '账号概览', price: '***', desc: '账号、格位、设备概况', page: '/merchant/home' },
};
export const FEATURE_KEYS = Object.keys(FEATURES) as FeatureKey[];

/** 训练包三档（高档在前）：展示格位为男女童合计；同时开了几档按最高一档算 */
export const TRAIN_TIERS: readonly { key: FeatureKey; slots: number; trainMs: { min: number; max: number } }[] = [
  { key: 'train_max', slots: 199, trainMs: { min: 30_000, max: 60_000 } },
  { key: 'train_pro', slots: 89, trainMs: { min: 5 * 60_000, max: 10 * 60_000 } },
  { key: 'train_basic', slots: 59, trainMs: { min: 5 * 60_000, max: 10 * 60_000 } },
];
/** 展示格位扩容：再加 99 套，只能开一份 */
export const SLOT_EXPAND_SLOTS = 99;

/** 全站开关：关掉时不收起任何功能（所有商家照旧看到完整菜单） */
export function featureGateOn(db: Db): boolean {
  return db.prepare<{ value: string }>("SELECT value FROM setting WHERE key = 'merchant_feature_gate'").get()?.value === 'on';
}

interface FeatureRow { feature: FeatureKey; expires_at: number | null; note: string; updated_at: number }
const rowsOf = (db: Db, merchantId: number) =>
  new Map(db.prepare<FeatureRow>('SELECT feature, expires_at, note, updated_at FROM merchant_feature WHERE merchant_id = ?')
    .all(merchantId).map(r => [r.feature, r]));
const live = (r: FeatureRow | undefined, now: number) => Boolean(r && (r.expires_at === null || r.expires_at > now));

/** 是否真的开通了（不看全站开关）；提速包按这个判断 */
export function ownsFeature(db: Db, merchantId: number, key: FeatureKey, now: number): boolean {
  return live(rowsOf(db, merchantId).get(key), now);
}

/** 现在生效的训练包（最高一档）；没开通返回 null */
export function trainTier(db: Db, merchantId: number, now: number) {
  const rows = rowsOf(db, merchantId);
  return TRAIN_TIERS.find(t => live(rows.get(t.key), now)) ?? null;
}

/**
 * 实际展示格位：base 为总后台设的格位（0 表示不限，照旧不限）；开了训练包至少给到档位数；开了扩容再加 99。
 * 只看真的开通了没有（不看全站开关）。传 base 可以先算「改成这个格位后」的实际格位。
 * 到期后格位变少时，已展示的不动；上架检查是「已展示 ≥ 格位就拦」，新上传的自动进仓库。
 */
export function effectiveSlotQuota(db: Db, merchantId: number, now: number, base?: number) {
  const b = base ?? db.prepare<{ slot_quota: number }>('SELECT slot_quota FROM merchant WHERE account_id = ?').get(merchantId)?.slot_quota ?? 0;
  const rows = rowsOf(db, merchantId);
  const tier = TRAIN_TIERS.find(t => live(rows.get(t.key), now)) ?? null;
  const expand = live(rows.get('slot_expand'), now);
  const withTier = tier ? Math.max(b, tier.slots) : b;
  const quota = b === 0 ? 0 : withTier + (expand ? SLOT_EXPAND_SLOTS : 0);
  return { quota, base: b, tier: tier?.key ?? null, expand };
}

/** 商家现在能不能用这项：全站开关关着时都能用 */
export function canUse(db: Db, merchantId: number, key: FeatureKey, now: number): boolean {
  return !featureGateOn(db) || ownsFeature(db, merchantId, key, now);
}

/** 每项的开通情况：owned 为真的开通了，active 为现在能用（含全站开关关着） */
export function featureStates(db: Db, merchantId: number, now: number) {
  const gate = featureGateOn(db);
  const rows = rowsOf(db, merchantId);
  return {
    gate,
    items: FEATURE_KEYS.map(key => {
      const r = rows.get(key);
      const owned = live(r, now);
      return { key, ...FEATURES[key], owned, active: !gate || owned, expiresAt: r?.expires_at ?? null,
        expired: Boolean(r && !owned), note: r?.note ?? '' };
    }),
  };
}

/** 开通（expiresAt 为 null 表示长期）或关闭；在调用方事务里调用 */
export function setFeature(
  db: Db, input: { merchantId: number; key: FeatureKey; enabled: boolean; expiresAt: number | null; note: string; actorId: number; now: number },
): void {
  if (!FEATURE_KEYS.includes(input.key)) throw new HttpError(400, 'BAD_REQUEST', '没有这项增值服务');
  if (!input.enabled) {
    db.prepare('DELETE FROM merchant_feature WHERE merchant_id = ? AND feature = ?').run(input.merchantId, input.key);
    return;
  }
  if (input.expiresAt !== null && input.expiresAt <= input.now) throw new HttpError(400, 'BAD_REQUEST', '到期时间要晚于现在');
  db.prepare(
    `INSERT INTO merchant_feature (merchant_id, feature, expires_at, note, actor_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (merchant_id, feature) DO UPDATE SET
       expires_at = excluded.expires_at, note = excluded.note, actor_id = excluded.actor_id, updated_at = excluded.updated_at`,
  ).run(input.merchantId, input.key, input.expiresAt, input.note, input.actorId, input.now, input.now);
}

/** 没开通时挡住的商家接口（按路由前缀）；上传服饰、改密码等不在这里，始终可用 */
const GATED: [RegExp, FeatureKey][] = [
  [/^\/api\/merchant\/stats(\/|$)/, 'stats_board'],
  [/^\/api\/merchant\/size-charts(\/|$)/, 'size_charts'],
  [/^\/api\/merchant\/garments\/:id\/size-chart$/, 'size_charts'],
  [/^\/api\/merchant\/devices(\/|$)/, 'devices'],
  [/^\/api\/merchant\/(redeem|coupons)(\/|$)/, 'redeem'],
];

export function gatedFeature(route: string | undefined): FeatureKey | null {
  if (!route) return null;
  return GATED.find(([re]) => re.test(route))?.[1] ?? null;
}
