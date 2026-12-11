import { api } from './api.js';
import {
  invalid,
  isCategoryRule,
  isChart,
  isContent,
  isOrder,
  isRecord,
  type CategoryRule,
  type ContentKind,
  type GarmentFit,
  type GarmentGroup,
  type SizeDimKey,
} from '../../../packages/shared/src/consumer.ts';
export type Query = Record<string, string | number | boolean | undefined | null>;
export const contentPath = (kind: ContentKind) => kind === 'online' ? 'admin/online-styles' : 'admin/characters';
export async function contentList(kind: ContentKind, page = 1) {
  const r = await api(contentPath(kind), { query: { page, pageSize: 20 } });
  if (!isRecord(r) || !Array.isArray(r.items) || !r.items.every(isContent) || typeof r.total !== 'number') return invalid();
  return { items: r.items, total: r.total };
}
export async function saveContent(kind: ContentKind, body: object, id?: number) {
  const r = await api(`${contentPath(kind)}${id ? `/${id}` : ''}`, { method: id ? 'PATCH' : 'POST', body });
  return isContent(r) ? r : invalid();
}
export async function loadDevices() {
  const r = await api('admin/devices');
  if (!isRecord(r) || !Array.isArray(r.items)) return invalid();
  return r.items.map((v: unknown) => {
    if (!isRecord(v) || typeof v.id !== 'number' || typeof v.code !== 'string' || typeof v.name !== 'string') return invalid();
    return { id: v.id, name: v.name, code: v.code };
  });
}
export async function consumerOrders(query: Query) {
  const r = await api('admin/consumer-orders', { query });
  if (!isRecord(r) || !Array.isArray(r.items) || !r.items.every(isOrder) || typeof r.total !== 'number') return invalid();
  return { items: r.items, total: r.total };
}
export interface Totals {
  paidCount: number; paidFen: number; fulfilledCount: number; redirectCount: number;
  refundPendingCount: number; refundedFen: number; netFen: number;
}
export interface SettlementGroup extends Totals { date: string; kind: ContentKind; contentId: number; title: string; deviceId: number }
function isTotals(v: unknown): v is Totals {
  return isRecord(v) && ['paidCount', 'paidFen', 'fulfilledCount', 'redirectCount', 'refundPendingCount', 'refundedFen', 'netFen']
    .every(key => typeof v[key] === 'number' && Number.isFinite(v[key]));
}
function isGroup(v: unknown): v is SettlementGroup {
  return isTotals(v) && isRecord(v) && typeof v.date === 'string' && ['online', 'character'].includes(String(v.kind)) &&
    typeof v.contentId === 'number' && typeof v.title === 'string' && typeof v.deviceId === 'number';
}
export async function consumerSettlement(query: Query) {
  const r = await api('admin/consumer-settlement', { query });
  if (!isRecord(r) || !isTotals(r.totals) || !Array.isArray(r.groups) || !r.groups.every(isGroup)) return invalid();
  return { totals: r.totals, groups: r.groups };
}
export async function consumerReadiness() {
  const r = await api('admin/consumer-readiness');
  if (!isRecord(r) || typeof r.onlineEnabled !== 'boolean' || typeof r.characterEnabled !== 'boolean' ||
    typeof r.paymentConfigured !== 'boolean' || !Array.isArray(r.blockers) || !r.blockers.every((b: unknown) => typeof b === 'string'))
    return invalid();
  return { onlineEnabled: r.onlineEnabled, characterEnabled: r.characterEnabled, paymentConfigured: r.paymentConfigured, blockers: r.blockers };
}
export async function chartList(scope: 'admin' | 'merchant' = 'admin', page = 1) {
  const path = scope === 'merchant' ? 'merchant/size-charts' : 'admin/size-charts';
  const r = await api(path, { query: { page, pageSize: 20 } });
  if (!isRecord(r) || !Array.isArray(r.items) || !r.items.every(isChart) || typeof r.total !== 'number') return invalid();
  return {
    items: r.items,
    total: r.total,
    brandName: typeof r.brandName === 'string' ? r.brandName : '',
  };
}
export async function loadCategoryRules(): Promise<CategoryRule[]> {
  const r = await api('admin/size-category-rules');
  if (!isRecord(r) || !Array.isArray(r.items) || !r.items.every(isCategoryRule)) return invalid();
  return r.items;
}
export async function saveCategoryRule(
  categoryId: number,
  body: { garmentGroup: GarmentGroup; weights: Partial<Record<SizeDimKey, number>>; ease: Record<GarmentFit, Partial<Record<SizeDimKey, number>>> },
): Promise<CategoryRule> {
  const r = await api(`admin/size-category-rules/${categoryId}`, { method: 'PUT', body });
  return isCategoryRule(r) ? r : invalid();
}
export interface SizingStatsReport {
  from: string;
  to: string;
  totalSessions: number;
  manualAdjustedSessions: number;
  sideViewSessions: number;
  bySize: Array<{ categoryId: number; categoryName: string; label: string; count: number }>;
  byConfidence: Record<string, number>;
  byBodyShape: Record<string, number>;
}
export async function loadSizingStats(scope: 'admin' | 'merchant', query: Query): Promise<SizingStatsReport> {
  const path = scope === 'merchant' ? 'merchant/stats/sizing' : 'admin/stats/sizing';
  const r = await api(path, { query });
  if (!isRecord(r) || typeof r.totalSessions !== 'number' || !Array.isArray(r.bySize)) return invalid();
  return r as unknown as SizingStatsReport;
}
export async function categoryList() {
  const r = await api('dicts');
  if (!isRecord(r) || !Array.isArray(r.category)) return invalid();
  return r.category.map((c: unknown) => {
    if (!isRecord(c) || typeof c.id !== 'number' || typeof c.name !== 'string') return invalid();
    return { id: c.id, name: c.name };
  });
}
