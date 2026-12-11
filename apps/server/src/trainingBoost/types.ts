import type { PaymentProviderId } from '../payments/types.ts';
export interface BoostConfig {
  configured: boolean; provider: PaymentProviderId | 'unconfigured'; priceMinor: number | null;
  currency: string | null; minMinutes: number; maxMinutes: number; mockEnabled: boolean;
}
export interface BoostConfigPatch {
  provider?: PaymentProviderId | 'unconfigured'; priceMinor?: number | null; currency?: string | null;
  minMinutes?: number; maxMinutes?: number; vendorConfig?: Record<string, string>;
}
export interface BoostOrderRow {
  order_no: string; merchant_id: number; provider: PaymentProviderId; currency: string;
  unit_price_minor: number; amount_minor: number; status: 'pending' | 'paid' | 'closed';
  payment_url: string | null; checkout_url: string | null; provider_transaction_id: string | null;
  created_at: number; expires_at: number; paid_at: number | null; last_error_code: string | null;
}
export interface BoostItemRow {
  garment_id: number; applied_at: number | null; skip_reason: 'NOT_REVIEWING' | null;
}
