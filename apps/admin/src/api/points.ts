import { api } from '../api.js';
import { finite, invalid, isGender, nullableNumber, nullableString, record, type Gender } from './contracts';

export interface ConsumptionItem {
  id: number; createdAt: number; occurredAt: number; settledAt: number; segmentCount: number;
  type: 'ADMIN_ADD' | 'ADMIN_DEDUCT' | 'TRYON_CONSUME' | 'REFUND';
  source: 'online_recharge' | null;
  garmentId: number | null; garmentTitle: string | null; garmentImageUrl: string | null;
  garmentGender: Gender | null; durationMs: number | null; consumedPoints: number | null;
  /** 被代付商家的流水不带余额 */
  amount: number; balanceAfter?: number; deviceId: number | null; note?: string | null; brandName?: string;
}
export interface ConsumptionTotals { count: number; durationMs: number; consumedPoints: number }
export interface ConsumptionSummary { last24h: ConsumptionTotals; last7d: ConsumptionTotals }
/** sponsored 为真时试穿积分由平台统一结算：没有余额，也没有隐藏和低积分提醒 */
export interface PointsInfo {
  sponsored: boolean; balance: number | null; balanceMilli: number | null; usageMs: number; hideThreshold: number; hidden: boolean;
  lowPointsWarnThreshold: number; lowPointsAlert: boolean; summary: ConsumptionSummary;
}
export interface LedgerResult { items: ConsumptionItem[]; total: number; summary?: ConsumptionSummary | null }
function isTotals(value: unknown): value is ConsumptionTotals {
  return record(value) && finite(value.count) && finite(value.durationMs) && finite(value.consumedPoints);
}
export function isSummary(value: unknown): value is ConsumptionSummary {
  return record(value) && isTotals(value.last24h) && isTotals(value.last7d);
}
export function isConsumptionItem(value: unknown): value is ConsumptionItem {
  return record(value) && finite(value.id) && finite(value.createdAt) && finite(value.occurredAt) &&
    finite(value.settledAt) && finite(value.segmentCount) &&
    ['ADMIN_ADD', 'ADMIN_DEDUCT', 'TRYON_CONSUME', 'REFUND'].some(type => type === value.type) &&
    (value.source === 'online_recharge' || value.source === null) && nullableNumber(value.garmentId) && nullableString(value.garmentTitle) && nullableString(value.garmentImageUrl) &&
    (value.garmentGender === null || isGender(value.garmentGender)) && nullableNumber(value.durationMs) &&
    nullableNumber(value.consumedPoints) && finite(value.amount) && (value.balanceAfter === undefined || finite(value.balanceAfter)) &&
    nullableNumber(value.deviceId);
}
export async function getPoints(): Promise<PointsInfo> {
  const value: unknown = await api('merchant/points');
  if (record(value) && value.sponsored === true) {
    if (!finite(value.usageMs) || !isSummary(value.summary)) return invalid();
    return { sponsored: true, balance: null, balanceMilli: null, usageMs: value.usageMs, hideThreshold: 0, hidden: false,
      lowPointsWarnThreshold: 0, lowPointsAlert: false, summary: value.summary };
  }
  if (!record(value) || !finite(value.balance) || !finite(value.balanceMilli) || !finite(value.usageMs) ||
    !finite(value.hideThreshold) || typeof value.hidden !== 'boolean' || !finite(value.lowPointsWarnThreshold) ||
    typeof value.lowPointsAlert !== 'boolean' || !isSummary(value.summary)) return invalid();
  return { sponsored: false, balance: value.balance, balanceMilli: value.balanceMilli, usageMs: value.usageMs,
    hideThreshold: value.hideThreshold, hidden: value.hidden, lowPointsWarnThreshold: value.lowPointsWarnThreshold,
    lowPointsAlert: value.lowPointsAlert, summary: value.summary };
}
export async function getLedger(role: 'merchant' | 'admin', query: Record<string, string | number>): Promise<LedgerResult> {
  const value: unknown = await api(`${role}/points/ledger`, { query });
  if (!record(value) || !Array.isArray(value.items) || !value.items.every(isConsumptionItem) || !finite(value.total) ||
    (value.summary !== undefined && value.summary !== null && !isSummary(value.summary))) return invalid();
  return { items: value.items, total: value.total,
    ...(isSummary(value.summary) || value.summary === null ? { summary: value.summary } : {}) };
}
