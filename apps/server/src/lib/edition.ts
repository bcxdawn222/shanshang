import { HttpError } from './http.js';
import type { Db } from '../payments/types.ts';

export type UiMode = 'domestic' | 'overseas';
export interface EditionConfig { adminUiMode: UiMode }
export interface OverseasSettings {
  adminUiMode: UiMode | null;
  envDefaultUiMode: UiMode;
  siteUiMode: UiMode;
  garmentConfirmMode: 'auto' | 'manual';
  overseasTrainMinMinutes: number;
  overseasTrainMaxMinutes: number;
  lowPointsWarnThreshold: number;
}
export const OVERSEAS_MERCHANT_ROUTES = new Set([
  'GET /api/merchant/profile', 'GET /api/merchant/garments', 'POST /api/merchant/garments',
  'POST /api/merchant/garments/confirm', 'GET /api/merchant/points', 'GET /api/merchant/points/ledger',
  'GET /api/merchant/recharge', 'GET /api/merchant/recharge/orders', 'POST /api/merchant/recharge/orders',
  'GET /api/merchant/recharge/orders/:orderNo', 'POST /api/merchant/recharge/orders/:orderNo/sync',
  'POST /api/merchant/recharge/orders/:orderNo/mock-pay', 'GET /api/merchant/training-boost/config',
  'POST /api/merchant/training-boost/orders', 'GET /api/merchant/training-boost/orders/:orderNo',
  'POST /api/merchant/training-boost/orders/:orderNo/mock-pay',
]);
const MERCHANT_PAGES = ['/merchant/overseas/upload', '/merchant/overseas/points', '/merchant/overseas/boost', '/merchant/password'];
const ADMIN_PAGES = ['/admin/merchants', '/admin/garments', '/admin/points', '/admin/devices', '/admin/settings', '/admin/overseas-settings', '/admin/password'];

export function overseasSettings(db: Db, config: EditionConfig): OverseasSettings {
  const rows = db.prepare<{ key: string; value: string }>('SELECT key,value FROM setting').all();
  const values = new Map(rows.map(row => [row.key, row.value]));
  const storedMode = values.get('admin_ui_mode');
  const adminUiMode = storedMode === 'domestic' || storedMode === 'overseas' ? storedMode : null;
  const garmentConfirmMode = values.get('garment_confirm_mode');
  if (garmentConfirmMode !== 'auto' && garmentConfirmMode !== 'manual') {
    throw new HttpError(500, 'CONFIG_INVALID', '配置 garment_confirm_mode 必须为 auto 或 manual');
  }
  const readNumber = (key: string, min: number, max: number, integer: boolean): number => {
    const raw = values.get(key);
    const value = Number(raw);
    if (raw === undefined || raw.trim() === '' || !Number.isFinite(value) || value < min || value > max ||
      (integer && !Number.isInteger(value))) {
      throw new HttpError(500, 'CONFIG_INVALID', `配置 ${key} 必须为 ${min} 至 ${max} 范围内的${integer ? '整数' : '有限数值'}`);
    }
    return value;
  };
  const overseasTrainMinMinutes = readNumber('overseas_train_min_minutes', 1, 240, true);
  const overseasTrainMaxMinutes = readNumber('overseas_train_max_minutes', 1, 240, true);
  const lowPointsWarnThreshold = readNumber('low_points_warn_threshold', 0, 100000, false);
  if (overseasTrainMinMinutes > overseasTrainMaxMinutes) {
    throw new HttpError(500, 'CONFIG_INVALID', '配置 overseas_train_min_minutes 不能大于 overseas_train_max_minutes');
  }
  return {
    adminUiMode, envDefaultUiMode: config.adminUiMode, siteUiMode: adminUiMode ?? config.adminUiMode,
    garmentConfirmMode, overseasTrainMinMinutes, overseasTrainMaxMinutes, lowPointsWarnThreshold,
  };
}
export function effectiveUiMode(db: Db, config: EditionConfig, merchantId: number): UiMode {
  if (overseasSettings(db, config).siteUiMode === 'overseas') return 'overseas';
  const merchant = db.prepare<{ ui_mode: UiMode }>('SELECT ui_mode FROM merchant WHERE account_id=?').get(merchantId);
  if (!merchant) throw new HttpError(404, 'MERCHANT_NOT_FOUND', '商家不存在');
  return merchant.ui_mode;
}
export function editionView(db: Db, config: EditionConfig, account: { id: number; role: string }) {
  const { siteUiMode } = overseasSettings(db, config);
  const uiMode = account.role === 'merchant' ? effectiveUiMode(db, config, account.id) : siteUiMode;
  return { siteUiMode, uiMode, overseasAllowlist: uiMode === 'overseas' ? (account.role === 'merchant' ? MERCHANT_PAGES : ADMIN_PAGES) : [] };
}
