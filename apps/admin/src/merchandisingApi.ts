import { api } from './api.js';
import { array, boolean, number, object, text } from './merchantApi.ts';

export const COLLECTIONS = [
  { key: 'male', label: '男装' }, { key: 'female', label: '女装' }, { key: 'kid', label: '童装' },
  { key: 'suit', label: '套装' }, { key: 'hot', label: '热门' }, { key: 'other', label: '其他' },
] as const;
export type Collection = typeof COLLECTIONS[number]['key'];
export interface Garment {
  id: number; title: string; imagePath: string; gender: string; setType: string; category: string;
  color: string; tryonReferencePath: string | null; collectionKey: Collection; placement: 'display' | 'warehouse'; status: string;
  offlineBy: string | null;
  availableAt: number; publishAt: number | null; scheduleState: string; reviewNote: string;
  advanceReviewRequestedAt: number | null;
  suitPriceFen: number | null; topPriceFen: number | null; bottomPriceFen: number | null;
}
export interface Dictionaries {
  genders: Record<string, string>; setTypes: Record<string, string>;
  category: { id: number; name: string }[]; color: { id: number; name: string }[]; scene: { id: number; name: string }[];
}
export async function requestGarmentReview(ids: number[]) {
  const data = object(await api('merchant/garments/advance-review', { method: 'POST', body: { ids } }));
  return {
    ok: array(data.ok).map(number),
    skipped: array(data.skipped).map(value => {
      const row = object(value);
      return { id: number(row.id), reason: text(row.reason) };
    }),
  };
}
export async function deleteGarments(ids: number[]) {
  const data = object(await api('merchant/garments/batch', { method: 'POST', body: { ids, action: 'delete' } }));
  return { ok: array(data.ok).map(number), skipped: array(data.skipped).map(value => {
    const row = object(value);
    return { id: number(row.id), reason: text(row.reason) };
  }) };
}
export async function getCatalog() {
  const data = object(await api('merchant/garments'));
  return { items: array(data.items).map(value => {
    const row = object(value);
    const collectionKey = COLLECTIONS.find(item => item.key === row.collectionKey)?.key;
    if (!collectionKey || (row.placement !== 'display' && row.placement !== 'warehouse')) throw new Error('服饰分类或区域格式不正确');
    return { id: number(row.id), title: text(row.title), imagePath: text(row.imagePath), gender: text(row.gender),
      setType: text(row.setType), category: text(row.category), color: text(row.color), collectionKey,
      tryonReferencePath: row.tryonReferencePath === null ? null : text(row.tryonReferencePath),
      placement: row.placement, status: text(row.status),
      offlineBy: row.offlineBy === null || row.offlineBy === undefined ? null : text(row.offlineBy),
      availableAt: number(row.availableAt),
      publishAt: row.publishAt === null ? null : number(row.publishAt), scheduleState: text(row.scheduleState),
      advanceReviewRequestedAt: row.advanceReviewRequestedAt === null ? null : number(row.advanceReviewRequestedAt),
      suitPriceFen: row.suitPriceFen === null ? null : number(row.suitPriceFen),
      topPriceFen: row.topPriceFen === null ? null : number(row.topPriceFen),
      bottomPriceFen: row.bottomPriceFen === null ? null : number(row.bottomPriceFen),
      reviewNote: text(row.reviewNote) } satisfies Garment;
  }), slots: { used: number(object(data.slots).used), quota: number(object(data.slots).quota) } };
}
export async function getDictionaries(): Promise<Dictionaries> {
  const data = object(await api('dicts'));
  const map = (value: unknown) => Object.fromEntries(Object.entries(object(value)).map(([key, label]) => [key, text(label)]));
  const list = (value: unknown) => array(value).map(item => {
    const row = object(item); return { id: number(row.id), name: text(row.name) };
  });
  return { genders: map(data.genders), setTypes: map(data.setTypes), category: list(data.category),
    color: list(data.color), scene: list(data.scene) };
}
export interface Coupon {
  id: number; name: string; kind: string; rule: string; totalCount: number; issuedCount: number; redeemedCount: number;
  startsAt: number; endsAt: number; collectionKey: string; enabled: boolean; state: string; claimMethod: string;
  weekdays: number[]; startMinute: number; endMinute: number; validDays: number;
}
export interface CouponInput {
  name: string; kind: 'reduce' | 'discount' | 'experience'; amountFen: number; minSpendFen: number; discount: number;
  totalCount: number; validDays: number; startsAt: number; endsAt: number; collectionKey: string;
  weekdays: number[]; startMinute: number; endMinute: number;
}
export async function getCoupons(): Promise<Coupon[]> {
  return array(object(await api('merchant/coupons')).items).map(value => {
    const row = object(value);
    return { id: number(row.id), name: text(row.name), kind: text(row.kind), rule: text(row.rule),
      totalCount: number(row.totalCount), issuedCount: number(row.issuedCount), redeemedCount: number(row.redeemedCount),
      startsAt: number(row.startsAt), endsAt: number(row.endsAt), collectionKey: text(row.collectionKey),
      enabled: boolean(row.enabled), state: text(row.state), claimMethod: text(row.claimMethod),
      weekdays: array(row.weekdays).map(number), startMinute: number(row.startMinute),
      endMinute: number(row.endMinute), validDays: number(row.validDays) };
  });
}
export interface CategoryItem {
  garmentId: number; title: string; imagePath: string; category: string; gender: string;
  tryonCount: number; clickCount: number; share: number; deleted: boolean;
}
export interface CategoryReport {
  groups: { key: string; label: string; count: number; items: CategoryItem[] }[];
  daily: { day: string; tryonCount: number }[]; hourly: { hour: number; value: number }[];
}
export async function getCategoryReport(from: string, to: string): Promise<CategoryReport> {
  const data = object(await api('merchant/stats/categories', { query: { from, to } }));
  return { groups: array(data.groups).map(value => {
    const group = object(value);
    return { key: text(group.key), label: text(group.label), count: number(group.count),
      items: array(group.items).map(value => {
        const row = object(value);
        return { garmentId: number(row.garmentId), title: text(row.title), imagePath: text(row.imagePath),
          category: text(row.category), gender: text(row.gender), tryonCount: number(row.tryonCount),
          clickCount: number(row.clickCount), share: number(row.share), deleted: boolean(row.deleted) };
      }) };
  }), daily: array(data.daily).map(value => ({ day: text(object(value).day), tryonCount: number(object(value).tryonCount) })),
  hourly: array(data.hourly).map(value => ({ hour: number(object(value).hour), value: number(object(value).value) })) };
}
