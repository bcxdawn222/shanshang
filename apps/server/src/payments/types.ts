export interface Statement<Row> {
  get(...params: unknown[]): Row | undefined;
  all(...params: unknown[]): Row[];
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
}
export interface Db {
  prepare<Row = never>(sql: string): Statement<Row>;
  transaction<T>(fn: () => T): () => T;
}
export interface WechatConfig {
  enabled: boolean;
  appid: string;
  mchid: string;
  serial: string;
  privateKeyPath: string;
  publicKeyId: string;
  publicKeyPath: string;
  apiV3Key: string;
  notifyUrl: string;
}
export interface Package {
  id: string;
  name: string;
  amountFen: number;
  pointsMilli: number;
  enabled: boolean;
  provider: PaymentProviderId;
  currency: string;
}
export interface OrderRow {
  order_no: string;
  merchant_id: number;
  provider: PaymentProviderId;
  currency: string;
  checkout_url: string | null;
  package_id: string;
  package_name: string;
  amount_fen: number;
  points_milli: number;
  appid: string;
  mchid: string;
  status: 'pending' | 'paid' | 'closed';
  payment_url: string | null;
  provider_transaction_id: string | null;
  ledger_id: number | null;
  created_at: number;
  expires_at: number;
  paid_at: number | null;
  next_check_at: number;
  check_attempts: number;
  stale_attempts?: number;
  last_reconcile_at?: number | null;
  last_error_code: string | null;
  brand_name?: string;
}
export interface Transaction {
  appid: string;
  mchid: string;
  orderNo: string;
  state: string;
  total: number | null;
  currency: string | null;
  transactionId: string | null;
  paidAt: number | null;
}
export interface Plan {
  id: string;
  family: 'park' | 'standard';
  name: string;
  enabled: boolean;
  softwareFee: string;
  deviceFee: string;
  advertisingFee: string;
  sceneFee: string;
  slotRule: string;
  giftRule: string;
  giftStatus: 'draft' | 'recorded';
  note: string;
}
export type PaymentProviderId = 'wechat' | 'overseas_gateway' | 'factory_qr' | 'mock';
export type PaymentPurpose = 'recharge' | 'training_boost';
export interface ProviderStatus {
  provider: PaymentProviderId; configured: boolean; enabled: boolean; integrated: boolean;
  missing: string[]; currencies: string[];
}
export interface ProviderCreateInput {
  orderNo: string; purpose: PaymentPurpose; description: string; amountMinor: number; currency: string; expiresAt: number;
}
export interface ProviderCreateResult { qrUrl: string | null; checkoutUrl: string | null }
export interface PaymentProviderAdapter {
  readonly id: PaymentProviderId;
  status(): ProviderStatus;
  create(input: ProviderCreateInput): Promise<ProviderCreateResult>;
  query(orderNo: string): Promise<Transaction>;
  close(orderNo: string): Promise<void>;
  notification(raw: string, headers: Headers): Transaction;
}
export type PaymentRegistry = Readonly<Record<PaymentProviderId, PaymentProviderAdapter>>;
export interface ProviderConfig {
  enabled: boolean; merchantId: string; apiKey: string; notifyUrl: string; currencies: string[];
}
export interface PaymentSettings {
  adminUiMode: import('../lib/edition.ts').UiMode;
  paymentMockEnabled: boolean;
  adminPortalUrl: string;
  paymentProviders: Record<'OVERSEAS' | 'FACTORY', ProviderConfig>;
}
export interface PaymentContext {
  db: Db;
  config: PaymentSettings;
  payments: PaymentRegistry;
  now: () => number;
  payment: {
    config: WechatConfig;
    status(): { configured: boolean; enabled: boolean; missing: string[] };
    create(order: import('../consumer/types.ts').ChannelOrder): Promise<string>;
    query(orderNo: string): Promise<Transaction>;
    close(orderNo: string): Promise<void>;
    notification(raw: string, headers: Headers): Transaction;
  };
}
