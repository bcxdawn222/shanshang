// 每件衣服的转化漏斗：曝光 → 点击 → 试穿 → 拍照 → 核销，并标出该换的款。
// 口径与分类统计（analytics.ts）一致：试穿、点击按 event.counted=1；曝光按 view_key 去重；
// 拍照的 snapshot_create 不进日汇总（counted 恒为 0），直接数事件；核销取 stat_daily.redeem_count。
// 列出范围内所有未删除的衣服，没人试的也列，「该换掉」的提示靠的就是它们。
import type { Db } from '../payments/types.ts';
import { spreadsheetXml } from '../lib/stats.js';

/** 已上架满这么多天、所选范围内一次试穿都没有：提示换款。所选范围短于这个天数时不做这项判断 */
export const IDLE_DAYS = 7;
/** 曝光至少这么多次才判断试穿率，样本太少不提示 */
export const LOW_RATE_MIN_IMPRESSIONS = 50;
/** 试穿 / 曝光 低于这个比例：顾客看到了但不想试，多半是图片或款式问题 */
export const LOW_RATE = 0.02;
const DAY_MS = 86_400_000;

export type FunnelHint = 'idle' | 'low_rate';
export interface FunnelItem {
  garmentId: number; title: string; imagePath: string; merchantId: number; brandName: string;
  gender: string; category: string; status: string; availableAt: number; hasSizeChart: boolean;
  impressions: number; clicks: number; tryons: number; snapshots: number; redeems: number;
  /** 试穿 / 曝光；没有曝光时为 null */
  tryonRate: number | null;
  hint: FunnelHint | null;
}

interface GarmentRecord {
  id: number; title: string; image_key: string; merchant_id: number; brand_name: string; gender: string;
  status: string; available_at: number; size_chart_id: number | null; category: string | null;
}
interface EventCounts { gid: number; impressions: number; clicks: number; tryons: number; snapshots: number }

export function garmentFunnel(
  db: Db,
  { from, to, merchantId = null, now }: { from: string; to: string; merchantId?: number | null; now: number },
) {
  const p = { from, to, merchantId };
  const garments = db.prepare<GarmentRecord>(
    `SELECT g.id, g.title, g.image_key, g.merchant_id, m.brand_name, g.gender, g.status, g.available_at, g.size_chart_id,
            d.name AS category
       FROM garment g
       JOIN merchant m ON m.account_id = g.merchant_id
       LEFT JOIN dict_item d ON d.id = g.category_id
      WHERE g.deleted_at IS NULL AND (@merchantId IS NULL OR g.merchant_id = @merchantId)`,
  ).all(p);
  // 按衣服归属筛商家，不依赖事件行上的 merchant_id（拍照事件不一定带）
  const events = new Map(db.prepare<EventCounts>(
    `SELECT garment_id AS gid,
            COUNT(DISTINCT CASE WHEN type = 'garment_impression' AND counted = 1 AND view_key <> '' THEN view_key END) AS impressions,
            COALESCE(SUM(CASE WHEN type = 'garment_click' AND counted = 1 THEN 1 END), 0) AS clicks,
            COALESCE(SUM(CASE WHEN type = 'tryon_start' AND counted = 1 THEN 1 END), 0) AS tryons,
            COALESCE(SUM(CASE WHEN type = 'snapshot_create' THEN 1 END), 0) AS snapshots
       FROM event
      WHERE day BETWEEN @from AND @to AND garment_id IS NOT NULL
        AND type IN ('garment_impression', 'garment_click', 'tryon_start', 'snapshot_create')
        AND (@merchantId IS NULL OR garment_id IN (SELECT id FROM garment WHERE merchant_id = @merchantId))
      GROUP BY garment_id`,
  ).all(p).map(r => [r.gid, r]));
  const redeems = new Map(db.prepare<{ gid: number; n: number }>(
    `SELECT garment_id AS gid, COALESCE(SUM(redeem_count), 0) AS n FROM stat_daily
      WHERE day BETWEEN @from AND @to AND garment_id > 0 AND (@merchantId IS NULL OR merchant_id = @merchantId)
      GROUP BY garment_id`,
  ).all(p).map(r => [r.gid, r.n]));

  const rangeDays = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
  const judgeIdle = rangeDays >= IDLE_DAYS;
  const items: FunnelItem[] = garments.map(g => {
    const e = events.get(g.id);
    const impressions = e?.impressions ?? 0;
    const tryons = e?.tryons ?? 0;
    const tryonRate = impressions ? tryons / impressions : null;
    // 先看试穿率：曝光够多却很少有人试，是图片或款式的问题；曝光都不够还没人试，才归为「没人试」（多半排得太靠后）
    let hint: FunnelHint | null = null;
    if (impressions >= LOW_RATE_MIN_IMPRESSIONS && tryonRate !== null && tryonRate < LOW_RATE) hint = 'low_rate';
    else if (judgeIdle && g.status === 'ready' && g.available_at <= now - IDLE_DAYS * DAY_MS && tryons === 0) hint = 'idle';
    return {
      garmentId: g.id, title: g.title, imagePath: `media/${g.image_key}`, merchantId: g.merchant_id, brandName: g.brand_name,
      gender: g.gender, category: g.category ?? '', status: g.status, availableAt: g.available_at, hasSizeChart: g.size_chart_id !== null,
      impressions, clicks: e?.clicks ?? 0, tryons, snapshots: e?.snapshots ?? 0, redeems: redeems.get(g.id) ?? 0, tryonRate, hint,
    };
  }).sort((a, b) => b.tryons - a.tryons || b.impressions - a.impressions || a.garmentId - b.garmentId);

  return {
    range: { from, to },
    thresholds: { idleDays: IDLE_DAYS, lowRateMinImpressions: LOW_RATE_MIN_IMPRESSIONS, lowRate: LOW_RATE, judgeIdle },
    summary: {
      garments: items.length,
      idle: items.filter(i => i.hint === 'idle').length,
      lowRate: items.filter(i => i.hint === 'low_rate').length,
      noSizeChart: items.filter(i => !i.hasSizeChart).length,
    },
    items,
  };
}

const HINT_TEXT: Record<FunnelHint, string> = { idle: '上架满 7 天没人试，建议换款', low_rate: '曝光多试穿少，检查图片' };
const pct = (v: number | null) => (v === null ? '' : `${(v * 100).toFixed(1)}%`);

export function funnelWorkbook(report: ReturnType<typeof garmentFunnel>, withBrand: boolean) {
  const header = [...(withBrand ? ['商家'] : []), '款式ID', '款式名', '品类', '曝光', '点击', '试穿', '拍照', '核销', '试穿率', '尺码表', '提示'];
  const rows = report.items.map(i => [
    ...(withBrand ? [i.brandName] : []), i.garmentId, i.title, i.category, i.impressions, i.clicks, i.tryons, i.snapshots,
    i.redeems, pct(i.tryonRate), i.hasSizeChart ? '已挂' : '未挂', i.hint ? HINT_TEXT[i.hint] : '',
  ]);
  return spreadsheetXml([{ name: '服饰排行', header, rows }]);
}
