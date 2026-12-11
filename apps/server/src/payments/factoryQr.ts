import { unintegratedProvider } from './unintegrated.ts';
import type { ProviderConfig } from './types.ts';
export function createFactoryQr(config: ProviderConfig) {
  return unintegratedProvider('factory_qr', 'PAYMENT_FACTORY_', config);
}
