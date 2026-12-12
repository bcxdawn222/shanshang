// 增值服务：国内商家后台默认只留「上传服饰」，其他功能按商家开通（迁移 039）
import type { Db } from '../payments/types.ts';
import { HttpError } from './http.js';

export type FeatureKey = 'train_boost' | 'stats_board' | 'data_hosting' | 'size_charts' | 'devices' | 'redeem' | 'home';
/** page：开通后商家后台多出的页面；null 表示不加页面（只改规则或由平台代办） */
export const FEATURES: Record<FeatureKey, { label: string; price: string; desc: string; page: string | null }> = {
  train_boost: { label: '渲染训练时长提速包', price: '*** 元/年', desc: '正常付费无订阅上传时长为30分钟以上，需要排队，订阅后，将视排队情况自动提前训练。', page: null },
  data_hosting: { label: '后台数据代管', price: '399 元/年', desc: '由平台替你上传服饰、完成训练', page: null },
  stats_board: { label: '经营数据看板', price: '29 元/年', desc: '点位级经营数据：曝光、试穿、拍照、核销、服饰排行', page: '/merchant/stats' },
  size_charts: { label: '品牌尺码表', price: '', desc: '体态识别按你的尺码表给顾客推荐尺码', page: '/merchant/size-charts' },
  devices: { label: '设备管理', price: '', desc: '远程重启、定时关机、每日休眠、待机视频', page: '/merchant/devices' },
  redeem: { label: '促销核销', price: '', desc: '优惠券和顾客快照核销', page: '/merchant/redeem' },
  home: { label: '账号概览', price: '', desc: '账号、格位、设备概况', page: '/merchant/home' },
};
export const FEATURE_KEYS = Object.keys(FEATURES) as FeatureKey[];

/** 提速包开通后的训练等待（分钟） */
export const BOOST_TRAIN_MINUTES = Object.freeze({ min: 5, max: 10 });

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
