import { api } from '../api.js';
import { finite, invalid, isGender, isProvider, isProviderStatus, isUiMode, nullableNumber, nullableString, record,
  type Gender, type PaymentProviderId, type ProviderStatus, type UiMode } from './contracts';

export interface Edition { siteUiMode: UiMode; uiMode: UiMode; overseasAllowlist: string[] }
export const merchantOverseasRoutes = ['/merchant/overseas/upload', '/merchant/overseas/points', '/merchant/overseas/boost', '/merchant/password'];
export const adminOverseasRoutes = ['/admin/merchants', '/admin/garments', '/admin/points', '/admin/devices', '/admin/settings', '/admin/overseas-settings', '/admin/password'];
export function parseEdition(value: unknown): Edition {
  if (value === undefined) return { siteUiMode: 'domestic', uiMode: 'domestic', overseasAllowlist: [] };
  if (!record(value) || !isUiMode(value.siteUiMode) || !isUiMode(value.uiMode) ||
    !Array.isArray(value.overseasAllowlist) || !value.overseasAllowlist.every(v => typeof v === 'string')) return invalid();
  return { siteUiMode: value.siteUiMode, uiMode: value.uiMode, overseasAllowlist: value.overseasAllowlist };
}
export interface OverseasSettings {
  adminUiMode: UiMode | null; envDefaultUiMode: UiMode; siteUiMode: UiMode; garmentConfirmMode: 'auto' | 'manual';
  overseasTrainMinMinutes: number; overseasTrainMaxMinutes: number; lowPointsWarnThreshold: number;
}
export type SettingsInput = Pick<OverseasSettings, 'adminUiMode' | 'garmentConfirmMode' | 'overseasTrainMinMinutes' | 'overseasTrainMaxMinutes' | 'lowPointsWarnThreshold'>;
export async function overseasSettings(body?: SettingsInput): Promise<OverseasSettings> {
  const v: unknown = await api('admin/settings/overseas', body ? { method: 'PUT', body } : {});
  if (!record(v) || (v.adminUiMode !== null && !isUiMode(v.adminUiMode)) || !isUiMode(v.envDefaultUiMode) || !isUiMode(v.siteUiMode) ||
    (v.garmentConfirmMode !== 'auto' && v.garmentConfirmMode !== 'manual') || !finite(v.overseasTrainMinMinutes) ||
    !finite(v.overseasTrainMaxMinutes) || !finite(v.lowPointsWarnThreshold)) return invalid();
  return { adminUiMode: v.adminUiMode, envDefaultUiMode: v.envDefaultUiMode, siteUiMode: v.siteUiMode,
    garmentConfirmMode: v.garmentConfirmMode, overseasTrainMinMinutes: v.overseasTrainMinMinutes,
    overseasTrainMaxMinutes: v.overseasTrainMaxMinutes, lowPointsWarnThreshold: v.lowPointsWarnThreshold };
}
export interface OverseasGarment {
  id: number; title: string; imagePath: string; gender: Gender; status: 'reviewing' | 'ready' | 'rejected' | 'offline';
  availableAt: number; confirmMode: 'auto' | 'manual'; trainMode: 'standard' | 'accelerated';
  confirmedAt: number | null; remainingSeconds: number; awaitingConfirm: boolean; boostPending: boolean;
}
export async function overseasGarments(): Promise<OverseasGarment[]> {
  const v: unknown = await api('merchant/garments');
  if (!record(v) || !Array.isArray(v.items)) return invalid();
  return v.items.map((g: unknown) => {
    if (!record(g) || !finite(g.id) || typeof g.title !== 'string' || typeof g.imagePath !== 'string' || !isGender(g.gender) ||
      (g.status !== 'reviewing' && g.status !== 'ready' && g.status !== 'rejected' && g.status !== 'offline') ||
      !finite(g.availableAt) || (g.confirmMode !== 'auto' && g.confirmMode !== 'manual') ||
      (g.trainMode !== 'standard' && g.trainMode !== 'accelerated') || !nullableNumber(g.confirmedAt) ||
      !finite(g.remainingSeconds) || typeof g.awaitingConfirm !== 'boolean' || typeof g.boostPending !== 'boolean') return invalid();
    return { id: g.id, title: g.title, imagePath: g.imagePath, gender: g.gender, status: g.status, availableAt: g.availableAt,
      confirmMode: g.confirmMode, trainMode: g.trainMode, confirmedAt: g.confirmedAt,
      remainingSeconds: g.remainingSeconds, awaitingConfirm: g.awaitingConfirm, boostPending: g.boostPending };
  });
}
export interface BoostConfig {
  configured: boolean; provider: PaymentProviderId | 'unconfigured'; priceMinor: number | null; currency: string | null;
  minMinutes: number; maxMinutes: number; mockEnabled: boolean;
}
export interface AdminBoostConfig extends BoostConfig { vendorConfig: Record<string, string>; providers: ProviderStatus[] }
export interface BoostConfigInput {
  provider: PaymentProviderId | 'unconfigured'; priceMinor: number | null; currency: string | null;
  minMinutes: number; maxMinutes: number; vendorConfig: Record<string, string>;
}
function isBoostConfig(v: unknown): v is BoostConfig {
  return record(v) && typeof v.configured === 'boolean' && (v.provider === 'unconfigured' || isProvider(v.provider)) &&
    nullableNumber(v.priceMinor) && nullableString(v.currency) && finite(v.minMinutes) && finite(v.maxMinutes) && typeof v.mockEnabled === 'boolean';
}
export async function boostConfig(): Promise<BoostConfig> {
  const v: unknown = await api('merchant/training-boost/config');
  return isBoostConfig(v) ? v : invalid();
}
export async function adminBoostConfig(body?: BoostConfigInput): Promise<AdminBoostConfig> {
  const v: unknown = await api('admin/training-boost/config', body ? { method: 'PUT', body } : {});
  if (!isBoostConfig(v) || !record(v) || !record(v.vendorConfig) || !Array.isArray(v.providers) || !v.providers.every(isProviderStatus)) return invalid();
  const config: Record<string, string> = {};
  for (const [key, value] of Object.entries(v.vendorConfig)) { if (typeof value !== 'string') return invalid(); config[key] = value; }
  return { ...v, vendorConfig: config, providers: v.providers };
}
export interface BoostOrder {
  orderNo: string; provider: PaymentProviderId; currency: string; amountMinor: number; status: 'pending' | 'paid' | 'closed';
  qrDataUrl: string | null; checkoutUrl: string | null; createdAt: number; expiresAt: number; paidAt: number | null;
  needsReview: boolean; appliedCount: number; skippedCount: number;
  items: { garmentId: number; appliedAt: number | null; skipReason: 'NOT_REVIEWING' | null }[];
}
export async function boostOrder(path: string, garmentIds?: number[], method = 'GET'): Promise<BoostOrder> {
  const response: unknown = await api(`merchant/training-boost/orders${path}`, { method, ...(garmentIds ? { body: { garmentIds } } : {}) });
  const v = record(response) ? response.order : null;
  if (!record(v) || typeof v.orderNo !== 'string' || !isProvider(v.provider) || typeof v.currency !== 'string' || !finite(v.amountMinor) ||
    (v.status !== 'pending' && v.status !== 'paid' && v.status !== 'closed') || !nullableString(v.qrDataUrl) || !nullableString(v.checkoutUrl) ||
    !finite(v.createdAt) || !finite(v.expiresAt) || !nullableNumber(v.paidAt) || typeof v.needsReview !== 'boolean' ||
    !finite(v.appliedCount) || !finite(v.skippedCount) || !Array.isArray(v.items)) return invalid();
  const items = v.items.map((item: unknown): BoostOrder['items'][number] => {
    if (!record(item) || !finite(item.garmentId) || !nullableNumber(item.appliedAt) || (item.skipReason !== null && item.skipReason !== 'NOT_REVIEWING')) return invalid();
    return { garmentId: item.garmentId, appliedAt: item.appliedAt, skipReason: item.skipReason };
  });
  return { orderNo: v.orderNo, provider: v.provider, currency: v.currency, amountMinor: v.amountMinor, status: v.status,
    qrDataUrl: v.qrDataUrl, checkoutUrl: v.checkoutUrl, createdAt: v.createdAt, expiresAt: v.expiresAt, paidAt: v.paidAt,
    needsReview: v.needsReview, appliedCount: v.appliedCount, skippedCount: v.skippedCount, items };
}
export function canBoost(g: OverseasGarment, maxMinutes = 5): boolean {
  return g.status === 'reviewing' && g.trainMode === 'standard' && !g.boostPending &&
    (g.confirmMode === 'manual' || g.remainingSeconds > maxMinutes * 60);
}
