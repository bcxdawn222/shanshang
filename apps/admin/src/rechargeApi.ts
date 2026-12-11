import { api } from './api.js';
import { invalid, isProvider, isProviderStatus, isUiMode, type UiMode, type PaymentProviderId, type ProviderStatus } from './api/contracts';

export interface Package { id: string; name: string; amountFen: number; pointsMilli: number; enabled: boolean; provider?: PaymentProviderId; currency?: string; amountMinor?: number; points?: number; priceLocked?: boolean }
export interface Order {
  orderNo: string; merchantId: number; brandName?: string; packageName: string;
  provider?: PaymentProviderId; currency?: string; amountMinor?: number; checkoutUrl?: string | null;
  amountFen: number; pointsMilli: number; status: 'pending' | 'paid' | 'closed';
  createdAt: number; expiresAt: number; paidAt: number | null; qrDataUrl: string | null; needsReview: boolean;
}
export interface Plan {
  id: string; family: 'park' | 'standard'; name: string; enabled: boolean; softwareFee: string;
  deviceFee: string; advertisingFee: string; sceneFee: string; slotRule: string; giftRule: string;
  giftStatus: 'draft' | 'recorded'; note: string;
}
export interface Merchant { merchantId: number; brandName: string; username: string }
export interface PaymentStatus { configured: boolean; enabled: boolean; missing: string[] }
export interface RechargeInfo { onlineAvailable: boolean; packages: Package[]; plan: Plan | null;
  contact: string; qrUrl: string; uiMode: UiMode; state: 'ready' | 'unconfigured'; providers: ProviderStatus[] }
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isPackage(v: unknown): v is Package {
  return record(v) && typeof v.id === 'string' && typeof v.name === 'string' &&
    Number.isSafeInteger(v.amountFen) && Number.isSafeInteger(v.pointsMilli) && typeof v.enabled === 'boolean' && (v.provider === undefined || isProvider(v.provider)) &&
    (v.currency === undefined || typeof v.currency === 'string') && (v.amountMinor === undefined || Number.isSafeInteger(v.amountMinor)) &&
    (v.points === undefined || typeof v.points === 'number') && (v.priceLocked === undefined || typeof v.priceLocked === 'boolean');
}
function isPlan(v: unknown): v is Plan {
  return record(v) && (v.family === 'park' || v.family === 'standard') && typeof v.enabled === 'boolean' &&
    ['id','name','softwareFee','deviceFee','advertisingFee','sceneFee','slotRule','giftRule','note'].every(k => typeof v[k] === 'string') &&
    (v.giftStatus === 'draft' || v.giftStatus === 'recorded');
}
function isOrder(v: unknown): v is Order {
  return record(v) && typeof v.orderNo === 'string' && typeof v.merchantId === 'number' && typeof v.packageName === 'string' &&
    typeof v.amountFen === 'number' && typeof v.pointsMilli === 'number' &&
    ['pending','paid','closed'].some(s => s === v.status) && typeof v.createdAt === 'number' &&
    typeof v.expiresAt === 'number' && (v.paidAt === null || typeof v.paidAt === 'number') &&
    (v.qrDataUrl === null || (typeof v.qrDataUrl === 'string' && v.qrDataUrl.startsWith('data:image/png;base64,'))) &&
    (v.provider === undefined || isProvider(v.provider)) && (v.currency === undefined || typeof v.currency === 'string') &&
    (v.amountMinor === undefined || typeof v.amountMinor === 'number') &&
    (v.checkoutUrl === undefined || v.checkoutUrl === null || typeof v.checkoutUrl === 'string') && typeof v.needsReview === 'boolean' && (v.brandName === undefined || typeof v.brandName === 'string');
}
export async function rechargeInfo(): Promise<RechargeInfo> {
  const r: unknown = await api('merchant/recharge');
  if (!record(r) || typeof r.onlineAvailable !== 'boolean' || !Array.isArray(r.packages) ||
      typeof r.contact !== 'string' || typeof r.qrUrl !== 'string' || (r.plan !== null && !isPlan(r.plan))) return invalid();
  const packages = r.packages.map((raw: unknown) => {
    const pack = record(raw) && raw.enabled === undefined ? { ...raw, enabled: true } : raw;
    return isPackage(pack) ? pack : invalid();
  });
  if ((r.uiMode !== undefined && !isUiMode(r.uiMode)) ||
      (r.state !== undefined && r.state !== 'ready' && r.state !== 'unconfigured') ||
      (r.providers !== undefined && (!Array.isArray(r.providers) || !r.providers.every(isProviderStatus)))) return invalid();
  return { onlineAvailable: r.onlineAvailable, packages, plan: r.plan,
    contact: r.contact, qrUrl: r.qrUrl,
    uiMode: isUiMode(r.uiMode) ? r.uiMode : 'domestic',
    state: r.state === 'ready' || r.state === 'unconfigured' ? r.state : r.onlineAvailable ? 'ready' : 'unconfigured',
    providers: Array.isArray(r.providers) && r.providers.every(isProviderStatus) ? r.providers : [] };
}
export async function orderRequest(path: string, method = 'GET', body?: { packageId: string }): Promise<Order> {
  const r: unknown = await api(path, { method, ...(body ? { body } : {}) });
  return record(r) && isOrder(r.order) ? r.order : invalid();
}
export async function orderList(path: string, query: Record<string, string | number>): Promise<{ items: Order[]; total: number }> {
  const r: unknown = await api(path, { query });
  return record(r) && Array.isArray(r.items) && r.items.every(isOrder) && typeof r.total === 'number'
    ? { items: r.items, total: r.total } : invalid();
}
export async function loadPackages(): Promise<Package[]> {
  const r: unknown = await api('admin/points/config');
  return record(r) && Array.isArray(r.rechargePackages) && r.rechargePackages.every(isPackage) ? r.rechargePackages : invalid();
}
export async function loadPlans(): Promise<Plan[]> {
  const r: unknown = await api('admin/points/plans');
  return record(r) && Array.isArray(r.items) && r.items.every(isPlan) ? r.items : invalid();
}
export async function paymentStatus(): Promise<PaymentStatus> {
  const r: unknown = await api('admin/points/payment-status');
  return record(r) && typeof r.configured === 'boolean' && typeof r.enabled === 'boolean' &&
    Array.isArray(r.missing) && r.missing.every(v => typeof v === 'string')
    ? { configured: r.configured, enabled: r.enabled, missing: r.missing } : invalid();
}
export async function loadMerchants(): Promise<Merchant[]> {
  const r: unknown = await api('admin/points/merchants');
  if (!record(r) || !Array.isArray(r.items)) return invalid();
  return r.items.map((v: unknown) => {
    if (!record(v) || typeof v.merchantId !== 'number' || typeof v.brandName !== 'string' || typeof v.username !== 'string') return invalid();
    return { merchantId: v.merchantId, brandName: v.brandName, username: v.username };
  });
}
export async function assignedPlan(id: number): Promise<Plan | null> {
  const r: unknown = await api(`admin/merchants/${id}/plan`);
  return record(r) && (r.plan === null || isPlan(r.plan)) ? r.plan : invalid();
}
export const money = (fen: number) => (fen / 100).toFixed(2);
export const time = (ms: number) => new Date(ms).toLocaleString('zh-CN', { hour12: false });
export const errorText = (error: unknown) => error instanceof Error ? error.message : '请求失败';
