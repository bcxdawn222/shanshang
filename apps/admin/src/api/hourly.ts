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

/** rechargeHours 只含扫码充值（进应结）；线下收款单列 offlineHours / offlineFen（已收，不进应结） */
export interface HourUsage {
  rechargeHours: number;
  usedGift: number;
  usedPaid: number;
  usedDemo: number;
  giftHours: number;
  remainingHours: number;
  offlineHours: number;
  offlineFen: number;
  compensationHours: number;
  promoHours: number;
}
export interface HourDeviceStat extends HourUsage { deviceId: number; code: string; name: string; isDemo: boolean }
export interface HourMerchantStat extends HourUsage {
  merchantId: number;
  brandName: string;
  settlePriceFen: number;
  settleFen: number;
  devices: HourDeviceStat[];
}
export interface HourStats { month: string; mode: BillingMode; settleTotalFen: number; offlineTotalFen: number; merchants: HourMerchantStat[] }

/** 人工调整四种（服务端 lib/hourDetail.ts 同一份规则） */
export type AdjustKind = 'offline' | 'compensation' | 'promo' | 'correction';
export type PayMethod = 'wechat' | 'alipay' | 'bank' | 'cash' | 'other';
export const ADJUST_KIND_TEXT: Record<AdjustKind, string> = {
  offline: '线下收款充值', compensation: '补偿', promo: '活动赠送', correction: '纠错',
};
export const PAY_METHOD_TEXT: Record<PayMethod, string> = {
  wechat: '微信', alipay: '支付宝', bank: '银行转账', cash: '现金', other: '其他',
};
export interface AdjustBody {
  kind: AdjustKind; hours: number; note: string; bucket?: HourBucket; amountFen?: number; payMethod?: PayMethod; voucherNo?: string;
}
export interface WindowUsage { tryonCount: number; usedMs: number }
export interface LedgerEntry {
  id: number; type: string; source: string; label: string; bucket: string; hours: number; giftAfter: number; paidAfter: number;
  note: string; amountFen: number | null; payMethod: string; voucherNo: string; actorName: string; createdAt: number;
  windowEndsAt: number | null; usage: WindowUsage | null;
}
export interface UsageWindowRow {
  deviceId: number; code: string; name: string; merchantId: number | null; brandName: string; bucket: string;
  startedAt: number; windowEndsAt: number; tryonCount: number; usedMs: number; lowUse: boolean;
}
export interface UsageSummary { windows: number; usedMs: number; avgUsedMs: number; lowUseWindows: number; lowUseMs: number }

/** 利润：收入 = 应结 + 线下已收；成本 = 实际用掉的小时 × 成本价 */
export interface MerchantProfit {
  merchantId: number; brandName: string; settlePriceFen: number; rechargeHours: number; settleFen: number; offlineFen: number;
  revenueFen: number; usedPaid: number; usedGift: number; usedDemo: number; costFen: number; grossFen: number; marginRate: number | null;
}
export interface ProfitTotals {
  settleFen: number; offlineFen: number; revenueFen: number; costFen: number; grossFen: number; marginRate: number | null;
  usedPaid: number; usedGift: number; usedDemo: number; costPaidFen: number; costGiftFen: number; costDemoFen: number;
}
export interface ProfitReport {
  month: string; costPriceFen: number; merchants: MerchantProfit[]; totals: ProfitTotals;
  trend: { month: string; revenueFen: number; costFen: number; grossFen: number }[];
  remaining: { giftHours: number; paidHours: number; costFen: number };
}

const USAGE_KEYS = ['rechargeHours', 'usedGift', 'usedPaid', 'usedDemo', 'giftHours', 'remainingHours',
  'offlineHours', 'offlineFen', 'compensationHours', 'promoHours'] as const;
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

export async function adjustHours(deviceId: number, body: AdjustBody): Promise<{ device: HourDevice }> {
  return parseDeviceResponse(await api(`admin/hourly/devices/${deviceId}/adjust`, { method: 'POST', body }));
}

export async function setDemo(deviceId: number, isDemo: boolean): Promise<{ device: HourDevice }> {
  return parseDeviceResponse(await api(`admin/hourly/devices/${deviceId}/demo`, { method: 'PUT', body: { isDemo } }));
}

export async function hourStats(month: string): Promise<HourStats> {
  const v: unknown = await api('admin/hourly/stats', { query: { month } });
  if (!record(v) || typeof v.month !== 'string' || !isMode(v.mode) || !finite(v.settleTotalFen) || !finite(v.offlineTotalFen) ||
    !Array.isArray(v.merchants)) {
    return invalid();
  }
  return { month: v.month, mode: v.mode, settleTotalFen: v.settleTotalFen, offlineTotalFen: v.offlineTotalFen,
    merchants: v.merchants.map(parseMerchantStat) };
}

function parseWindowUsage(v: unknown): WindowUsage | null {
  if (v === null) return null;
  if (!record(v) || !finite(v.tryonCount) || !finite(v.usedMs)) return invalid();
  return { tryonCount: v.tryonCount, usedMs: v.usedMs };
}

const str = (v: unknown): v is string => typeof v === 'string';
function parseLedgerEntry(v: unknown): LedgerEntry {
  if (!record(v) || !finite(v.id) || !str(v.type) || !str(v.source) || !str(v.label) || !str(v.bucket) || !finite(v.hours) ||
    !finite(v.giftAfter) || !finite(v.paidAfter) || !str(v.note) || !nullableNumber(v.amountFen) || !str(v.payMethod) ||
    !str(v.voucherNo) || !str(v.actorName) || !finite(v.createdAt) || !nullableNumber(v.windowEndsAt)) return invalid();
  return {
    id: v.id, type: v.type, source: v.source, label: v.label, bucket: v.bucket, hours: v.hours, giftAfter: v.giftAfter,
    paidAfter: v.paidAfter, note: v.note, amountFen: v.amountFen, payMethod: v.payMethod, voucherNo: v.voucherNo,
    actorName: v.actorName, createdAt: v.createdAt, windowEndsAt: v.windowEndsAt, usage: parseWindowUsage(v.usage),
  };
}

export async function deviceLedger(deviceId: number, month: string): Promise<{ month: string; items: LedgerEntry[] }> {
  const v: unknown = await api(`admin/hourly/devices/${deviceId}/ledger`, { query: { month } });
  if (!record(v) || !str(v.month) || !Array.isArray(v.items)) return invalid();
  return { month: v.month, items: v.items.map(parseLedgerEntry) };
}

function parseUsageRow(v: unknown): UsageWindowRow {
  if (!record(v) || !finite(v.deviceId) || !str(v.code) || !str(v.name) || !nullableNumber(v.merchantId) || !str(v.brandName) ||
    !str(v.bucket) || !finite(v.startedAt) || !finite(v.windowEndsAt) || !finite(v.tryonCount) || !finite(v.usedMs) ||
    typeof v.lowUse !== 'boolean') return invalid();
  return {
    deviceId: v.deviceId, code: v.code, name: v.name, merchantId: v.merchantId, brandName: v.brandName, bucket: v.bucket,
    startedAt: v.startedAt, windowEndsAt: v.windowEndsAt, tryonCount: v.tryonCount, usedMs: v.usedMs, lowUse: v.lowUse,
  };
}

const numbers = (v: Record<string, unknown>, keys: readonly string[]) => keys.every(k => finite(v[k]));
const PROFIT_KEYS = ['settleFen', 'offlineFen', 'revenueFen', 'costFen', 'grossFen', 'usedPaid', 'usedGift', 'usedDemo'] as const;

function parseMerchantProfit(v: unknown): MerchantProfit {
  if (!record(v) || !finite(v.merchantId) || !str(v.brandName) || !finite(v.settlePriceFen) || !finite(v.rechargeHours) ||
    !numbers(v, PROFIT_KEYS) || !nullableNumber(v.marginRate)) return invalid();
  return v as unknown as MerchantProfit;
}

export async function hourProfit(month: string): Promise<ProfitReport> {
  const v: unknown = await api('admin/hourly/profit', { query: { month } });
  if (!record(v) || !str(v.month) || !finite(v.costPriceFen) || !Array.isArray(v.merchants) || !record(v.totals) ||
    !Array.isArray(v.trend) || !record(v.remaining)) return invalid();
  const t = v.totals;
  if (!numbers(t, [...PROFIT_KEYS, 'costPaidFen', 'costGiftFen', 'costDemoFen']) || !nullableNumber(t.marginRate)) return invalid();
  const trend = v.trend.map(row => {
    if (!record(row) || !str(row.month) || !numbers(row, ['revenueFen', 'costFen', 'grossFen'])) return invalid();
    return { month: row.month, revenueFen: row.revenueFen as number, costFen: row.costFen as number, grossFen: row.grossFen as number };
  });
  const r = v.remaining;
  if (!numbers(r, ['giftHours', 'paidHours', 'costFen'])) return invalid();
  return {
    month: v.month, costPriceFen: v.costPriceFen, merchants: v.merchants.map(parseMerchantProfit), totals: t as unknown as ProfitTotals,
    trend, remaining: { giftHours: r.giftHours as number, paidHours: r.paidHours as number, costFen: r.costFen as number },
  };
}

/** 月度结算单：上月扫码充值小时 × 结算单价；待付款 → 已到账 → 已开票，待付款可作废 */
export type SettlementStatus = 'unpaid' | 'paid' | 'invoiced' | 'void';
export const SETTLEMENT_STATUS_TEXT: Record<SettlementStatus, string> = { unpaid: '待付款', paid: '已到账', invoiced: '已开票', void: '已作废' };
export interface Settlement {
  id: number; merchantId: number; brandName: string; month: string; rechargeHours: number; settlePriceFen: number; amountFen: number;
  dueAt: number; status: SettlementStatus; overdue: boolean; paidAt: number | null; paidNote: string; invoicedAt: number | null;
  invoiceNo: string; voidNote: string; createdAt: number;
}
export interface SettlementSummary { unpaidFen: number; overdueFen: number; overdueCount: number; paidFen: number }
const isStatus = (v: unknown): v is SettlementStatus => v === 'unpaid' || v === 'paid' || v === 'invoiced' || v === 'void';

function parseSettlement(v: unknown): Settlement {
  if (!record(v) || !numbers(v, ['id', 'merchantId', 'rechargeHours', 'settlePriceFen', 'amountFen', 'dueAt', 'createdAt']) ||
    !str(v.brandName) || !str(v.month) || !isStatus(v.status) || typeof v.overdue !== 'boolean' || !nullableNumber(v.paidAt) ||
    !str(v.paidNote) || !nullableNumber(v.invoicedAt) || !str(v.invoiceNo) || !str(v.voidNote)) return invalid();
  return v as unknown as Settlement;
}

export async function listSettlements(query: { month?: string; status?: string }): Promise<{ items: Settlement[]; summary: SettlementSummary }> {
  const q: Record<string, string> = {};
  if (query.month) q.month = query.month;
  if (query.status) q.status = query.status;
  const v: unknown = await api('admin/hourly/settlements', { query: q });
  if (!record(v) || !Array.isArray(v.items) || !record(v.summary) ||
    !numbers(v.summary, ['unpaidFen', 'overdueFen', 'overdueCount', 'paidFen'])) return invalid();
  return { items: v.items.map(parseSettlement), summary: v.summary as unknown as SettlementSummary };
}

export async function generateSettlements(month: string): Promise<number> {
  const v: unknown = await api('admin/hourly/settlements/generate', { method: 'POST', body: { month } });
  if (!record(v) || !finite(v.created)) return invalid();
  return v.created;
}

export async function settlementAction(id: number, action: 'paid' | 'invoiced' | 'void', body: Record<string, string>): Promise<Settlement> {
  const v: unknown = await api(`admin/hourly/settlements/${id}/${action}`, { method: 'POST', body });
  if (!record(v)) return invalid();
  return parseSettlement(v.settlement);
}

export async function setCostPrice(costPriceFen: number): Promise<number> {
  const v: unknown = await api('admin/hourly/cost-price', { method: 'PUT', body: { costPriceFen } });
  if (!record(v) || !finite(v.costPriceFen)) return invalid();
  return v.costPriceFen;
}

export async function hourUsage(month: string): Promise<{ month: string; items: UsageWindowRow[]; summary: UsageSummary }> {
  const v: unknown = await api('admin/hourly/usage', { query: { month } });
  if (!record(v) || !str(v.month) || !Array.isArray(v.items) || !record(v.summary)) return invalid();
  const s = v.summary;
  if (!finite(s.windows) || !finite(s.usedMs) || !finite(s.avgUsedMs) || !finite(s.lowUseWindows) || !finite(s.lowUseMs)) return invalid();
  return {
    month: v.month, items: v.items.map(parseUsageRow),
    summary: { windows: s.windows, usedMs: s.usedMs, avgUsedMs: s.avgUsedMs, lowUseWindows: s.lowUseWindows, lowUseMs: s.lowUseMs },
  };
}
