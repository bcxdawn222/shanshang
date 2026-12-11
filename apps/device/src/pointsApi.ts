import { request } from './api.js';
import { L } from './i18n';
export interface ConsumptionTotals { count: number; durationMs: number; consumedPoints: number }
export interface ConsumptionSummary { last24h: ConsumptionTotals; last7d: ConsumptionTotals }
export interface DeviceConsumption {
  id: number; createdAt: number; occurredAt: number; settledAt: number; segmentCount: number;
  type: 'TRYON_CONSUME'; garmentId: number | null; garmentTitle: string | null; garmentImageUrl: string | null;
  garmentGender: 'male' | 'female' | 'kid' | null; durationMs: number | null; consumedPoints: number | null;
  /** 被代付商家的设备不下发余额，此字段缺省 */
  amount: number; balanceAfter?: number; deviceId: number | null; isThisDevice: boolean;
}
export interface PointsRecharge { contact: string; qrUrl: string | null; portalUrl: string | null; portalQrDataUrl: string | null }
export interface DevicePointsDashboard {
  /** null：试穿积分由平台统一结算（被代付），不显示余额和充值 */
  balance: number | null; lowPointsWarnThreshold: number; lowPointsAlert: boolean; hidden: boolean;
  summary: ConsumptionSummary; items: DeviceConsumption[]; total: number;
  recharge: PointsRecharge | null;
}
export function record(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
export function number(v: unknown): v is number { return typeof v === 'number' && Number.isFinite(v); }
function textOrNull(v: unknown): v is string | null { return v === null || typeof v === 'string'; }
function numberOrNull(v: unknown): v is number | null { return v === null || number(v); }
function totals(v: unknown): v is ConsumptionTotals { return record(v) && number(v.count) && number(v.durationMs) && number(v.consumedPoints); }
function summary(v: unknown): v is ConsumptionSummary { return record(v) && totals(v.last24h) && totals(v.last7d); }
function item(v: unknown): v is DeviceConsumption {
  return record(v) && number(v.id) && number(v.createdAt) && number(v.occurredAt) && number(v.settledAt) && number(v.segmentCount) &&
    v.type === 'TRYON_CONSUME' && numberOrNull(v.garmentId) && textOrNull(v.garmentTitle) && textOrNull(v.garmentImageUrl) &&
    (v.garmentGender === null || v.garmentGender === 'male' || v.garmentGender === 'female' || v.garmentGender === 'kid') &&
    numberOrNull(v.durationMs) && numberOrNull(v.consumedPoints) && number(v.amount) && (v.balanceAfter === undefined || number(v.balanceAfter)) &&
    numberOrNull(v.deviceId) && typeof v.isThisDevice === 'boolean';
}
export async function loadPointsDashboard(scope: 'merchant' | 'device', offset: number, signal?: AbortSignal): Promise<DevicePointsDashboard> {
  const { status, data } = await request(`device/points/dashboard?scope=${scope}&limit=20&offset=${offset}`, { signal });
  if (status !== 200) throw new Error(L(`读取积分看板失败（${status}）`, `Unable to load points dashboard (${status})`));
  const v: unknown = data;
  const rechargeOk = (r: unknown): r is PointsRecharge | null => r === null || (record(r) && typeof r.contact === 'string' &&
    textOrNull(r.qrUrl) && textOrNull(r.portalUrl) && textOrNull(r.portalQrDataUrl));
  if (!record(v) || !numberOrNull(v.balance) || !number(v.lowPointsWarnThreshold) || typeof v.lowPointsAlert !== 'boolean' || typeof v.hidden !== 'boolean' ||
    !summary(v.summary) || !Array.isArray(v.items) || !v.items.every(item) || !number(v.total) || !rechargeOk(v.recharge)) {
    throw new Error(L('积分看板数据格式错误，请重试', 'Invalid points dashboard response. Please retry.'));
  }
  const r = v.recharge;
  return { balance: v.balance, lowPointsWarnThreshold: v.lowPointsWarnThreshold, lowPointsAlert: v.lowPointsAlert, hidden: v.hidden,
    summary: v.summary, items: v.items, total: v.total,
    recharge: r === null ? null : { contact: r.contact, qrUrl: r.qrUrl, portalUrl: r.portalUrl, portalQrDataUrl: r.portalQrDataUrl } };
}
