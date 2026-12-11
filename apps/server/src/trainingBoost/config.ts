import { HttpError } from '../lib/http.js';
import type { PaymentContext, PaymentProviderId } from '../payments/types.ts';
import type { BoostConfig, BoostConfigPatch } from './types.ts';

export const BOOST_SETTING_KEYS = {
  provider: 'fast_train_provider', priceMinor: 'fast_train_price_minor', currency: 'fast_train_currency',
  minMinutes: 'fast_train_min_minutes', maxMinutes: 'fast_train_max_minutes', vendorConfig: 'fast_train_vendor_config',
};
function readBoostNumber(key: string, raw: string | undefined, max: number): number {
  const value = Number(raw);
  if (typeof raw !== 'string' || raw.trim() === '' || !Number.isInteger(value) || value < 1 || value > max) {
    throw new HttpError(500, 'CONFIG_INVALID', `配置 ${key} 必须为 1 至 ${max} 范围内的整数`);
  }
  return value;
}
export function boostConfig(ctx: PaymentContext, patch: BoostConfigPatch = {}): BoostConfig {
  const rows = ctx.db.prepare<{ key: string; value: string }>("SELECT key,value FROM setting WHERE key LIKE 'fast_train_%'").all();
  const values = new Map(rows.map(row => [row.key, row.value]));
  for (const field of ['provider', 'priceMinor', 'currency', 'minMinutes', 'maxMinutes'] satisfies (keyof BoostConfigPatch)[]) {
    const value = patch[field];
    if (value !== undefined) values.set(BOOST_SETTING_KEYS[field], value === null ? '' : String(value));
  }
  const rawProvider = values.get(BOOST_SETTING_KEYS.provider);
  let provider: PaymentProviderId | 'unconfigured';
  if (rawProvider === 'wechat' || rawProvider === 'overseas_gateway' || rawProvider === 'factory_qr' || rawProvider === 'mock' || rawProvider === 'unconfigured') provider = rawProvider;
  else throw new Error('Invalid training boost provider');
  const rawPrice = values.get(BOOST_SETTING_KEYS.priceMinor);
  const priceMinor = rawPrice === '' ? null : readBoostNumber(BOOST_SETTING_KEYS.priceMinor, rawPrice, 100000000);
  const minMinutes = readBoostNumber(BOOST_SETTING_KEYS.minMinutes, values.get(BOOST_SETTING_KEYS.minMinutes), 60);
  const maxMinutes = readBoostNumber(BOOST_SETTING_KEYS.maxMinutes, values.get(BOOST_SETTING_KEYS.maxMinutes), 60);
  if (minMinutes > maxMinutes) {
    const changingWindow = patch.minMinutes !== undefined || patch.maxMinutes !== undefined;
    throw new HttpError(changingWindow ? 400 : 500, changingWindow ? 'BAD_REQUEST' : 'CONFIG_INVALID',
      '配置 fast_train_min_minutes 不能大于 fast_train_max_minutes');
  }
  const currency = values.get(BOOST_SETTING_KEYS.currency) || null;
  const status = provider === 'unconfigured' ? null : ctx.payments[provider].status();
  return {
    configured: priceMinor !== null && currency !== null && Boolean(status?.enabled && status.configured),
    provider, priceMinor, currency, minMinutes, maxMinutes, mockEnabled: ctx.config.paymentMockEnabled,
  };
}
function stringRecord(value: unknown): value is Record<string, string> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every(item => typeof item === 'string');
}
export function adminBoostConfig(ctx: PaymentContext) {
  const row = ctx.db.prepare<{ value: string }>('SELECT value FROM setting WHERE key=?').get(BOOST_SETTING_KEYS.vendorConfig);
  if (!row) throw new Error('Training boost vendor configuration is missing');
  const vendorConfig: unknown = JSON.parse(row.value);
  if (!stringRecord(vendorConfig)) throw new HttpError(500, 'INTERNAL', '加速训练配置格式错误');
  return { ...boostConfig(ctx), vendorConfig, providers: Object.values(ctx.payments).map(provider => provider.status()) };
}
