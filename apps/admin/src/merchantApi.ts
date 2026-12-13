import { api } from './api.js';

export interface MerchantProfile {
  id: number; role: string; username: string; nickname: string; status: string; createdAt: number;
  merchant: { brandName: string; contact: string; shopLocation: string; slotQuota: number; reviewNote: string; logoUrl: string };
}
/** sponsored：试穿积分由平台统一结算，balance 为 null */
export interface MerchantPoints { sponsored: boolean; balance: number | null; usageMs: number; hideThreshold: number; hidden: boolean }
export interface Metrics {
  brandClicks: number; brandDwellMs: number; tryonCount: number;
  tryonMs: number; redeemCount: number; recommendCount: number;
}
export interface GarmentSummary {
  id: number; title: string; imagePath: string; category: string; gender: string;
  setType: string; status: string; placement: string;
}
export interface GarmentMetrics extends Metrics {
  garmentId: number; garmentTitle: string; garmentDeleted: boolean;
}
export interface MerchantReport {
  totals: Metrics; daily: (Metrics & { day: string })[]; byGarment: GarmentMetrics[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
export function object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('商家接口响应格式不正确');
  return value;
}
export function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('商家接口文字字段格式不正确');
  return value;
}
export function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('商家接口数字字段格式不正确');
  return value;
}
export function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('商家接口状态字段格式不正确');
  return value;
}
export function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('商家接口列表格式不正确');
  return value;
}
function metrics(value: unknown): Metrics {
  const row = object(value);
  return { brandClicks: number(row.brandClicks), brandDwellMs: number(row.brandDwellMs),
    tryonCount: number(row.tryonCount), tryonMs: number(row.tryonMs),
    redeemCount: number(row.redeemCount), recommendCount: number(row.recommendCount) };
}
function profile(value: unknown): MerchantProfile {
  const account = object(object(value).account);
  const merchant = object(account.merchant);
  return { id: number(account.id), role: text(account.role), username: text(account.username),
    nickname: text(account.nickname), status: text(account.status), createdAt: number(account.createdAt),
    merchant: { brandName: text(merchant.brandName), contact: text(merchant.contact),
      shopLocation: text(merchant.shopLocation), slotQuota: number(merchant.slotQuota),
      reviewNote: merchant.reviewNote === null ? '' : text(merchant.reviewNote),
      logoUrl: typeof merchant.logoUrl === 'string' ? merchant.logoUrl : '' } };
}
export async function getMerchantProfile(): Promise<MerchantProfile> {
  return profile(await api('merchant/profile'));
}
export async function saveMerchantProfile(body: { nickname: string; shopLocation: string }): Promise<MerchantProfile> {
  return profile(await api('merchant/profile', { method: 'PUT', body }));
}
/** 店铺标志：表单字段名 image；服务端按文件头校验，换新的删旧的 */
export async function uploadMerchantLogo(file: File): Promise<MerchantProfile> {
  const body = new FormData();
  body.append('image', file);
  return profile(await api('merchant/logo', { method: 'POST', body }));
}
export async function removeMerchantLogo(): Promise<MerchantProfile> {
  return profile(await api('merchant/logo', { method: 'DELETE' }));
}
export async function getMerchantPoints(): Promise<MerchantPoints> {
  const row = object(await api('merchant/points'));
  if (row.sponsored === true) return { sponsored: true, balance: null, usageMs: number(row.usageMs), hideThreshold: 0, hidden: false };
  return { sponsored: false, balance: number(row.balance), usageMs: number(row.usageMs),
    hideThreshold: number(row.hideThreshold), hidden: boolean(row.hidden) };
}
export async function getMerchantGarments(): Promise<GarmentSummary[]> {
  const row = object(await api('merchant/garments'));
  return array(row.items).map(value => {
    const item = object(value);
    return { id: number(item.id), title: text(item.title), imagePath: text(item.imagePath),
      category: text(item.category), gender: text(item.gender), setType: text(item.setType), status: text(item.status),
      placement: text(item.placement) };
  });
}
export async function getMerchantReport(from: string, to: string): Promise<MerchantReport> {
  const row = object(await api('merchant/stats', { query: { from, to } }));
  return { totals: metrics(row.totals),
    daily: array(row.daily).map(value => ({ ...metrics(value), day: text(object(value).day) })),
    byGarment: array(row.byGarment).map(value => {
      const item = object(value);
      return { ...metrics(item), garmentId: number(item.garmentId),
        garmentTitle: text(item.garmentTitle), garmentDeleted: boolean(item.garmentDeleted) };
    }) };
}
