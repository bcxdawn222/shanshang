import { api } from '../api.js';

/** 增值服务：国内商家后台默认只留上传服饰，其他功能总后台开通后才显示（服务端 lib/merchantFeatures.ts） */
export type FeatureKey = 'train_basic' | 'train_pro' | 'train_max' | 'slot_expand' | 'stats_board' | 'data_hosting' | 'size_charts' | 'devices' | 'redeem' | 'home';
export interface FeatureItem {
  key: FeatureKey; label: string; price: string; desc: string; page: string | null;
  /** owned：真的开通了；active：现在能用（全站开关关着时都能用） */
  owned: boolean; active: boolean; expiresAt: number | null; expired: boolean; note: string;
}
export interface FeatureStates { gate: boolean; items: FeatureItem[] }

const isItem = (v: unknown): v is FeatureItem => {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.key === 'string' && typeof o.label === 'string' && typeof o.price === 'string' && typeof o.desc === 'string' &&
    (o.page === null || typeof o.page === 'string') && typeof o.owned === 'boolean' && typeof o.active === 'boolean' &&
    (o.expiresAt === null || typeof o.expiresAt === 'number') && typeof o.expired === 'boolean' && typeof o.note === 'string';
};

export function parseFeatures(v: unknown): FeatureStates | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.gate !== 'boolean' || !Array.isArray(o.items) || !o.items.every(isItem)) return null;
  return { gate: o.gate, items: o.items };
}

/** 始终可用的商家页面 */
export const ALWAYS_PAGES = ['/merchant/garments', '/merchant/services', '/merchant/profile', '/merchant/password'];

/** 收起功能时商家能进的页面；null 表示不收起（全站开关关着或没拿到数据） */
export function allowedMerchantPages(f: FeatureStates | null): string[] | null {
  if (!f || !f.gate) return null;
  return [...ALWAYS_PAGES, ...f.items.filter(i => i.active && i.page).map(i => i.page as string)];
}

export async function adminFeatures(merchantId: number): Promise<FeatureStates> {
  const v = parseFeatures(await api(`admin/merchants/${merchantId}/features`));
  if (!v) throw new Error('接口数据格式不正确，请刷新重试');
  return v;
}

export async function adminSetFeature(
  merchantId: number, key: FeatureKey, body: { enabled: boolean; expiresAt: number | null; note?: string },
): Promise<FeatureStates> {
  const v = parseFeatures(await api(`admin/merchants/${merchantId}/features/${key}`, { method: 'PUT', body }));
  if (!v) throw new Error('接口数据格式不正确，请刷新重试');
  return v;
}
