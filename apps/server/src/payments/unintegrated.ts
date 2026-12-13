import { HttpError } from '../lib/http.js';
import type { PaymentProviderAdapter, PaymentProviderId, ProviderConfig } from './types.ts';

export function unintegratedProvider(id: PaymentProviderId, prefix: string, config: ProviderConfig): PaymentProviderAdapter {
  function unavailable(): never { throw new HttpError(503, 'PROVIDER_NOT_INTEGRATED', '支付通道尚未接入 / Payment provider is not integrated'); }
  return {
    id,
    status() {
      const missing = [!config.merchantId && 'MERCHANT_ID', !config.apiKey && 'API_KEY',
        !config.notifyUrl && 'NOTIFY_URL', !config.currencies.length && 'CURRENCIES']
        .filter((key): key is string => Boolean(key)).map(key => `${prefix}${key}`);
      return { provider: id, configured: missing.length === 0, enabled: config.enabled,
        integrated: false, missing, currencies: config.currencies };
    },
    async create() { return unavailable(); }, async query() { return unavailable(); },
    async close() { unavailable(); }, notification: unavailable,
  };
}
