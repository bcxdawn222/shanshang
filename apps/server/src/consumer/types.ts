import type { Db, Transaction, WechatConfig } from '../payments/types.ts';
import type { createLocalStorage } from '../lib/storage.js';
export type Kind = 'online' | 'character';
export interface Device { id: number; merchant_id: number | null; status: string }
export interface Order {
  order_no: string; device_id: number; request_id: string; kind: Kind; content_id: number; title_snapshot: string;
  target_url_snapshot: string | null; reference_url_snapshot: string | null; prompt_snapshot: string | null; model_snapshot: string | null;
  amount_fen: number; currency: string; duration_seconds: number | null; appid: string; mchid: string;
  payment_status: 'pending' | 'paid' | 'closed';
  fulfillment_status: 'unused' | 'connecting' | 'active' | 'completed' | 'cancelled' | 'failed';
  payment_url: string | null; provider_transaction_id: string | null; created_at: number; expires_at: number;
  paid_at: number | null; use_expires_at: number | null; pickup_token: string | null;
  claim_browser_hash: string | null; claimed_at: number | null; next_check_at: number; check_attempts: number;
  last_error_code: string | null;
}
export interface Asset {
  id: number; title: string; image_path: string | null; target_url?: string; xmax_url?: string | null;
  category?: string; source_note?: string; enabled: number; sort: number; created_at: number; updated_at: number;
}
export interface Refund {
  refund_no: string; order_no: string; amount_fen: number; reason: string;
  status: 'requested' | 'processing' | 'success' | 'attention'; provider_refund_id: string | null;
  created_at: number; succeeded_at: number | null; next_check_at: number; check_attempts: number; last_error_code: string | null;
}
export interface CharacterSession {
  id: number; order_no: string; character_id: number; state: 'connecting' | 'active' | 'ended' | 'failed';
  created_at: number; prepare_deadline_at: number; started_at: number | null; deadline_at: number | null;
  last_heartbeat_at: number; ended_at: number | null; end_reason: string | null;
}
export interface ChannelOrder {
  orderNo: string; description: string; appid: string; mchid: string; amountFen: number; expiresAt: number;
}
export interface RefundResult {
  refundNo: string; providerRefundId: string; orderNo: string; amountFen: number; currency: 'CNY';
  status: 'processing' | 'success' | 'closed' | 'abnormal'; succeededAt: number | null;
}
export interface Context {
  db: Db; now(): number; fetchImpl: typeof fetch;
  closeSignal?: AbortSignal;
  config: { publicBaseUrl: string; consumer: { onlineEnabled: boolean; characterEnabled: boolean; characterModel: string; characterInviteHash: string; testDeviceIds?: number[] };
    xmax: { apiKey: string; apiBase: string; keyExpireSeconds: number; keyPointsLimit: number };
    deviceMaintenance?: { defaultPin?: string };
    billing?: { tryonMode: string; allowLegacyRtToken: boolean } };
  limiters: {
    maintenancePin: { lockedFor(key: string): number; fail(key: string): void; reset(key: string): void };
    characterInvite: Context['limiters']['maintenancePin'];
  };
  payment: {
    config: WechatConfig; status(): { configured: boolean; enabled: boolean; missing: string[] };
    create(order: ChannelOrder): Promise<string>; query(orderNo: string): Promise<Transaction>; close(orderNo: string): Promise<void>;
    refund(input: { orderNo: string; refundNo: string; amountFen: number; reason: string }): Promise<RefundResult>;
    queryRefund(refundNo: string): Promise<RefundResult>;
  };
  storage: ReturnType<typeof createLocalStorage>;
}
export const tableFor = (kind: Kind) => kind === 'online' ? 'online_style' : 'character_asset';
