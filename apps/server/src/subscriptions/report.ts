import type { Db } from '../payments/types.ts';
import type { EffectMetrics, EffectReport, Subscription } from './types.ts';
import { allocated, daysBetween, shiftDay, subscriptionCost } from './cost.ts';
import { resolveRange, shanghaiDay } from '../lib/stats.js';
import { deviceGarments } from '../lib/garments.js';
import { HttpError } from '../lib/http.js';

interface DayCount { day: string; value: number }
const ratio = (numerator: number, denominator: number | null) =>
  denominator ? numerator / denominator : null;

function metrics(costFen: number, exposureCostFen: number, impressions: number | null,
  clicks: number, clickedImpressions: number | null, redeems: number, closed = true): EffectMetrics {
  return { costFen, exposureCostFen, impressions, clicks, clickedImpressions, redeems,
    ctr: impressions && clickedImpressions !== null ? clickedImpressions / impressions : null,
    costPerImpressionFen: closed ? ratio(exposureCostFen, impressions) : null,
    costPerClickFen: closed ? ratio(costFen, clicks) : null,
    costPerRedeemFen: closed ? ratio(costFen, redeems) : null };
}

/** 同一展示重复上传只取最早曝光日，点击按展示关联，允许点击批次先到。 */
const VIEWS = `WITH views AS (
  SELECT device_id,session_id,garment_id,view_key,MIN(day) day FROM event
  WHERE merchant_id=@merchant AND type='garment_impression' AND view_key<>'' AND ts<=@now
  GROUP BY device_id,session_id,garment_id,view_key
)`;

export function effectReport(db: Db, merchant: number, subscription: Subscription,
  query: { from?: string; to?: string }, now: number): EffectReport {
  const today = shanghaiDay(now);
  const last = [shiftDay(subscription.endDay, -1), today].sort()[0];
  const requested = resolveRange(!query.from && !query.to ? { to: last } : query, now);
  const from = [requested.from, subscription.startDay].sort().at(-1)!;
  const to = [requested.to, last].sort()[0];
  const range = from <= to ? { from, to } : null;
  const raw = db.prepare<{ value: string }>("SELECT value FROM setting WHERE key='garment_impression_since'").get()?.value;
  const measuredAt = Number(raw);
  const invalidMeasurement = () => new HttpError(500, 'CONFIG_INVALID', '配置 garment_impression_since 必须为有效的毫秒时间戳');
  if (typeof raw !== 'string' || raw.trim() === '' || !Number.isInteger(measuredAt)) throw invalidMeasurement();
  let sinceDay: string;
  try { sinceDay = shanghaiDay(measuredAt); }
  catch (error) {
    if (error instanceof RangeError) throw invalidMeasurement();
    throw error;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sinceDay)) throw invalidMeasurement();
  const impressions = new Map<string, number>();
  const clicked = new Map<string, number>();
  const exposedGarmentIds = new Set<number>();
  let clicks = new Map<string, number>();
  let redeems = new Map<string, number>();
  if (range) {
    const params = { merchant, from, to, now };
    const viewRows = db.prepare<{ day: string; garment_id: number; impressions: number; clicked: number }>(`${VIEWS}
      SELECT v.day, v.garment_id, COUNT(*) impressions,
        SUM(CASE WHEN EXISTS (
          SELECT 1 FROM event c WHERE c.type='garment_click' AND c.merchant_id=@merchant AND c.ts<=@now
          AND c.device_id=v.device_id AND c.session_id=v.session_id AND c.garment_id=v.garment_id
          AND c.view_key=v.view_key AND c.view_key<>''
        ) THEN 1 ELSE 0 END) clicked
      FROM views v WHERE v.day BETWEEN @from AND @to GROUP BY v.day, v.garment_id`).all(params);
    for (const row of viewRows) {
      impressions.set(row.day, (impressions.get(row.day) ?? 0) + row.impressions);
      clicked.set(row.day, (clicked.get(row.day) ?? 0) + (row.clicked ?? 0));
      if (row.day >= sinceDay) exposedGarmentIds.add(row.garment_id);
    }
    clicks = new Map(db.prepare<DayCount>(`SELECT day,COUNT(*) value FROM event WHERE merchant_id=@merchant
      AND type='garment_click' AND day BETWEEN @from AND @to AND ts<=@now GROUP BY day`).all(params).map(row => [row.day, row.value]));
    redeems = new Map(db.prepare<DayCount>(`SELECT day,SUM(redeem_count) value FROM stat_daily
      WHERE merchant_id=? AND day BETWEEN ? AND ? GROUP BY day`).all(merchant, from, to).map(row => [row.day, row.value]));
  }
  const daily: EffectReport['daily'] = [];
  if (range) for (let day = from; day <= to; day = shiftDay(day, 1)) {
    const offset = daysBetween(subscription.startDay, day);
    const closed = day < today;
    const plannedCostFen = allocated(subscription, offset + 1) - allocated(subscription, offset);
    const costFen = closed ? plannedCostFen : 0;
    const known = day >= sinceDay;
    const consumedFen = allocated(subscription, offset + Number(closed));
    daily.push({ day, closed, plannedCostFen, consumedFen, remainingFen: subscription.amountFen - consumedFen,
      ...metrics(costFen, known ? costFen : 0, known ? impressions.get(day) ?? 0 : null,
        clicks.get(day) ?? 0, known ? clicked.get(day) ?? 0 : null, redeems.get(day) ?? 0, closed) });
  }
  const complete = daily.filter(row => row.closed);
  const sum = (key: 'costFen' | 'exposureCostFen' | 'clicks' | 'redeems') =>
    complete.reduce((total, row) => total + row[key], 0);
  const known = complete.filter(row => row.impressions !== null);
  const count = (key: 'impressions' | 'clickedImpressions') =>
    known.length ? known.reduce((total, row) => total + row[key]!, 0) : null;
  // 设备范围含代付方的服饰，订阅效果只算本商家自己的在架服饰
  const current = new Set<number>(deviceGarments(db, now, merchant)
    .filter((row: { merchantId: number }) => row.merchantId === merchant)
    .map((row: { id: number }) => row.id));
  const exposed = range ? [...exposedGarmentIds].filter(id => current.has(id)).length : 0;
  const exposureCostFen = sum('exposureCostFen');
  return { subscription, asOf: now, timezone: 'Asia/Shanghai', range,
    cost: { ...subscriptionCost(subscription, now), exposureCostFen },
    measurement: { sinceDay, historyComplete: Boolean(range && from >= sinceDay),
      warning: `有效曝光从 ${sinceDay} 开始采集，仅包含已更新设备；不代表客流人数。此前曝光未采集。` },
    coverage: { currentDisplayGarments: current.size, exposedDisplayGarments: exposed, rate: ratio(exposed, current.size) },
    totals: metrics(sum('costFen'), exposureCostFen, count('impressions'), sum('clicks'), count('clickedImpressions'), sum('redeems')),
    daily };
}
