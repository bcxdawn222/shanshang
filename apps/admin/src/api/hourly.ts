import { api } from '../api.js';
import { finite, invalid, nullableNumber, record } from './contracts';

/** 按小时计费：总后台的设备时长、人工调整、演示机、月度统计 */
export type BillingMode = 'hourly' | 'points';
export type HourBucket = 'gift' | 'paid';

export interface HourDevice {
  deviceId: number;
  code: string;
  name: string;
  merchantId: number | null;
  brandName: string;
  isDemo: boolean;
  giftHours: number;
  paidHours: number;
  totalHours: number;
  windowEndsAt: number | null;
  lastUsedAt: number | null;
}

export interface HourUsage {
  rechargeHours: number;
  usedGift: number;
  usedPaid: number;
  usedDemo: number;
  giftHours: number;
  remainingHours: number;
}
export interface HourDeviceStat extends HourUsage { deviceId: number; code: string; name: string; isDemo: boolean }
export interface HourMerchantStat extends HourUsage {
  merchantId: number;
  brandName: string;
  settlePriceFen: number;
  settleFen: number;
  devices: HourDeviceStat[];
}
export interface HourStats { month: string; mode: BillingMode; settleTotalFen: number; merchants: HourMerchantStat[] }

const USAGE_KEYS = ['rechargeHours', 'usedGift', 'usedPaid', 'usedDemo', 'giftHours', 'remainingHours'] as const;
const isMode = (v: unknown): v is BillingMode => v === 'hourly' || v === 'points';

function parseDevice(v: unknown): HourDevice {
  if (!record(v) || !finite(v.deviceId) || typeof v.code !== 'string' || typeof v.name !== 'string' ||
    !nullableNumber(v.merchantId) || typeof v.brandName !== 'string' || typeof v.isDemo !== 'boolean' ||
    !finite(v.giftHours) || !finite(v.paidHours) || !finite(v.totalHours) ||
    !nullableNumber(v.windowEndsAt) || !nullableNumber(v.lastUsedAt)) return invalid();
  return {
    deviceId: v.deviceId, code: v.code, name: v.name, merchantId: v.merchantId, brandName: v.brandName, isDemo: v.isDemo,
    giftHours: v.giftHours, paidHours: v.paidHours, totalHours: v.totalHours, windowEndsAt: v.windowEndsAt, lastUsedAt: v.lastUsedAt,
  };
}

function parseUsage(v: Record<string, unknown>): HourUsage {
  const out = {} as HourUsage;
  for (const key of USAGE_KEYS) {
    const n = v[key];
    if (!finite(n)) return invalid();
    out[key] = n;
  }
  return out;
}

function parseDeviceStat(v: unknown): HourDeviceStat {
  if (!record(v) || !finite(v.deviceId) || typeof v.code !== 'string' || typeof v.name !== 'string' ||
    typeof v.isDemo !== 'boolean') return invalid();
  return { deviceId: v.deviceId, code: v.code, name: v.name, isDemo: v.isDemo, ...parseUsage(v) };
}

function parseMerchantStat(v: unknown): HourMerchantStat {
  if (!record(v) || !finite(v.merchantId) || typeof v.brandName !== 'string' || !finite(v.settlePriceFen) ||
    !finite(v.settleFen) || !Array.isArray(v.devices)) return invalid();
  return {
    merchantId: v.merchantId, brandName: v.brandName, settlePriceFen: v.settlePriceFen, settleFen: v.settleFen,
    ...parseUsage(v), devices: v.devices.map(parseDeviceStat),
  };
}

function parseDeviceResponse(v: unknown): { device: HourDevice } {
  if (!record(v)) return invalid();
  return { device: parseDevice(v.device) };
}

export async function listHourDevices(): Promise<{ mode: BillingMode; items: HourDevice[] }> {
  const v: unknown = await api('admin/hourly/devices');
  if (!record(v) || !isMode(v.mode) || !Array.isArray(v.items)) return invalid();
  return { mode: v.mode, items: v.items.map(parseDevice) };
}

export async function adjustHours(deviceId: number, body: { bucket: HourBucket; hours: number; note: string }): Promise<{ device: HourDevice }> {
  return parseDeviceResponse(await api(`admin/hourly/devices/${deviceId}/adjust`, { method: 'POST', body }));
}

export async function setDemo(deviceId: number, isDemo: boolean): Promise<{ device: HourDevice }> {
  return parseDeviceResponse(await api(`admin/hourly/devices/${deviceId}/demo`, { method: 'PUT', body: { isDemo } }));
}

export async function hourStats(month: string): Promise<HourStats> {
  const v: unknown = await api('admin/hourly/stats', { query: { month } });
  if (!record(v) || typeof v.month !== 'string' || !isMode(v.mode) || !finite(v.settleTotalFen) || !Array.isArray(v.merchants)) {
    return invalid();
  }
  return { month: v.month, mode: v.mode, settleTotalFen: v.settleTotalFen, merchants: v.merchants.map(parseMerchantStat) };
}
