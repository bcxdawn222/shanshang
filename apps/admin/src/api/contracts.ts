import { at } from '../i18n';

export type UiMode = 'domestic' | 'overseas';
export type Gender = 'male' | 'female' | 'kid';
export type PaymentProviderId = 'wechat' | 'overseas_gateway' | 'factory_qr' | 'mock';
export interface ProviderStatus {
  provider: PaymentProviderId; configured: boolean; enabled: boolean; integrated: boolean;
  missing: string[]; currencies: string[];
}
export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
export function nullableNumber(value: unknown): value is number | null { return value === null || finite(value); }
export function nullableString(value: unknown): value is string | null { return value === null || typeof value === 'string'; }
export function isUiMode(value: unknown): value is UiMode { return value === 'domestic' || value === 'overseas'; }
export function isGender(value: unknown): value is Gender { return value === 'male' || value === 'female' || value === 'kid'; }
export function isProvider(value: unknown): value is PaymentProviderId {
  return value === 'wechat' || value === 'overseas_gateway' || value === 'factory_qr' || value === 'mock';
}
export function invalid(): never { throw new Error(at('接口数据格式不正确，请刷新重试', 'Invalid response. Please refresh and try again.')); }
export function isProviderStatus(value: unknown): value is ProviderStatus {
  return record(value) && isProvider(value.provider) && typeof value.configured === 'boolean' &&
    typeof value.enabled === 'boolean' && typeof value.integrated === 'boolean' &&
    Array.isArray(value.missing) && value.missing.every(v => typeof v === 'string') &&
    Array.isArray(value.currencies) && value.currencies.every(v => typeof v === 'string');
}
export function genderLabel(gender: Gender | null): string {
  return gender === 'male' ? at('男装', "Men's") : gender === 'female' ? at('女装', "Women's") :
    gender === 'kid' ? at('童装', "Kids'") : '—';
}
export function providerLabel(provider: PaymentProviderId | 'unconfigured'): string {
  const names = {
    wechat: at('微信支付', 'WeChat Pay'), overseas_gateway: at('海外网关', 'Overseas Gateway'),
    factory_qr: at('厂家收款', 'Vendor Payment'), mock: at('模拟支付（测试）', 'Mock Payment (Test)'),
    unconfigured: at('待配置', 'Not configured'),
  };
  return names[provider];
}
export function formatMoney(amountMinor: number, currency: string): string {
  const formatter = new Intl.NumberFormat('en', { style: 'currency', currency });
  const digits = formatter.resolvedOptions().maximumFractionDigits;
  if (digits === undefined) return invalid();
  return `${currency} ${(amountMinor / 10 ** digits).toFixed(digits)}`;
}
