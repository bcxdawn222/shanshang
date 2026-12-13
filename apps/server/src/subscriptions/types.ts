export interface SubscriptionInput {
  amountFen: number;
  cycleMonths: 1 | 3 | 12;
  startDay: string;
}
export interface Subscription extends SubscriptionInput {
  id: number; endDay: string; createdAt: number; updatedAt: number;
}
export interface SubscriptionRow {
  id: number; merchant_id: number; amount_fen: number; cycle_months: 1 | 3 | 12;
  start_day: string; end_day: string; created_at: number; updated_at: number;
}
export interface EffectMetrics {
  costFen: number; exposureCostFen: number; impressions: number | null; clicks: number;
  clickedImpressions: number | null; redeems: number; ctr: number | null;
  costPerImpressionFen: number | null; costPerClickFen: number | null; costPerRedeemFen: number | null;
}
export interface EffectDay extends EffectMetrics {
  day: string; closed: boolean; plannedCostFen: number; consumedFen: number; remainingFen: number;
}
export interface EffectReport {
  subscription: Subscription; asOf: number; timezone: 'Asia/Shanghai';
  range: { from: string; to: string } | null;
  cost: {
    totalFen: number; monthlyAverageFen: number; dailyAverageFen: number; totalDays: number;
    elapsedDays: number; remainingDays: number; consumedFen: number; remainingFen: number;
    exposureCostFen: number;
  };
  measurement: { sinceDay: string; historyComplete: boolean; warning: string };
  coverage: { currentDisplayGarments: number; exposedDisplayGarments: number; rate: number | null };
  totals: EffectMetrics;
  daily: EffectDay[];
}
