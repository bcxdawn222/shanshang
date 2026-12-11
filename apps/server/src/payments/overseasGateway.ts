import { unintegratedProvider } from './unintegrated.ts';
import type { ProviderConfig } from './types.ts';
export function createOverseasGateway(config: ProviderConfig) {
  return unintegratedProvider('overseas_gateway', 'PAYMENT_OVERSEAS_', config);
}
