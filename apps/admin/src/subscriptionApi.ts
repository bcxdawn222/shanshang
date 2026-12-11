import { api } from './api.js';
import { array, boolean, number, object, text } from './merchantApi.ts';

export interface SubscriptionInput { amountFen: number; cycleMonths: 1 | 3 | 12; startDay: string }
export interface Subscription extends SubscriptionInput {
  id: number; endDay: string; createdAt: number; updatedAt: number;
}
interface Metrics {
  costFen: number; exposureCostFen: number; impressions: number | null; clicks: number;
  clickedImpressions: number | null; redeems: number; ctr: number | null;
  costPerImpressionFen: number | null; costPerClickFen: number | null; costPerRedeemFen: number | null;
}
export interface EffectDay extends Metrics {
  day: string; closed: boolean; plannedCostFen: number; consumedFen: number; remainingFen: number;
}
export interface EffectReport {
  subscription: Subscription; asOf: number; timezone: string; range: { from: string; to: string } | null;
  cost: { totalFen: number; monthlyAverageFen: number; dailyAverageFen: number; totalDays: number;
    elapsedDays: number; remainingDays: number; consumedFen: number; remainingFen: number; exposureCostFen: number };
  measurement: { sinceDay: string; historyComplete: boolean; warning: string };
  coverage: { currentDisplayGarments: number; exposedDisplayGarments: number; rate: number | null };
  totals: Metrics; daily: EffectDay[];
}
const nullable = (value: unknown) => value === null ? null : number(value);
export const yuan = (fen: number | null) => fen === null ? '—' : `¥${(fen / 100).toFixed(2)}`;
export const percent = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(1)}%`;
export const beijingDay = () => new Date(Date.now() + 28800000).toISOString().slice(0, 10);
export function subscriptionState(s: Subscription, today = beijingDay()) {
  return today < s.startDay ? '未开始' : today >= s.endDay ? '已到期' : '进行中';
}
function subscription(value: unknown): Subscription {
  const r = object(value), months = number(r.cycleMonths);
  if (months !== 1 && months !== 3 && months !== 12) throw new Error('订阅周期格式不正确');
  return { id: number(r.id), amountFen: number(r.amountFen), cycleMonths: months, startDay: text(r.startDay),
    endDay: text(r.endDay), createdAt: number(r.createdAt), updatedAt: number(r.updatedAt) };
}
function metrics(value: unknown): Metrics {
  const r = object(value);
  return { costFen: number(r.costFen), exposureCostFen: number(r.exposureCostFen),
    impressions: nullable(r.impressions), clicks: number(r.clicks), clickedImpressions: nullable(r.clickedImpressions),
    redeems: number(r.redeems), ctr: nullable(r.ctr), costPerImpressionFen: nullable(r.costPerImpressionFen),
    costPerClickFen: nullable(r.costPerClickFen), costPerRedeemFen: nullable(r.costPerRedeemFen) };
}
export async function getSubscriptions(): Promise<Subscription[]> {
  return array(object(await api('merchant/subscriptions')).items).map(subscription);
}
export async function saveSubscription(input: SubscriptionInput, id?: number): Promise<Subscription> {
  const row = await api(`merchant/subscriptions${id ? `/${id}` : ''}`, { method: id ? 'PUT' : 'POST', body: input });
  return subscription(object(row).item);
}
export async function getEffect(id: number, range?: [string, string]): Promise<EffectReport> {
  const r = object(await api(`merchant/subscriptions/${id}/effect`, { query: { from: range?.[0], to: range?.[1] } }));
  const c = object(r.cost), m = object(r.measurement), v = object(r.coverage);
  const rangeValue = r.range === null ? null : object(r.range);
  return { subscription: subscription(r.subscription), asOf: number(r.asOf), timezone: text(r.timezone),
    range: rangeValue && { from: text(rangeValue.from), to: text(rangeValue.to) },
    cost: { totalFen: number(c.totalFen), monthlyAverageFen: number(c.monthlyAverageFen),
      dailyAverageFen: number(c.dailyAverageFen), totalDays: number(c.totalDays), elapsedDays: number(c.elapsedDays),
      remainingDays: number(c.remainingDays), consumedFen: number(c.consumedFen), remainingFen: number(c.remainingFen),
      exposureCostFen: number(c.exposureCostFen) },
    measurement: { sinceDay: text(m.sinceDay), historyComplete: boolean(m.historyComplete), warning: text(m.warning) },
    coverage: { currentDisplayGarments: number(v.currentDisplayGarments),
      exposedDisplayGarments: number(v.exposedDisplayGarments), rate: nullable(v.rate) },
    totals: metrics(r.totals),
    daily: array(r.daily).map(value => {
      const d = object(value);
      return { ...metrics(d), day: text(d.day), closed: boolean(d.closed), plannedCostFen: number(d.plannedCostFen),
        consumedFen: number(d.consumedFen), remainingFen: number(d.remainingFen) };
    }) };
}
