import { api } from '../api.js';
import { finite, invalid, nullableNumber, record } from './contracts';

/** 总后台：平台算力账户余额（只读，不扣积分） */
export interface ComputeBalance {
  configured: boolean; balance: number | null; warnThreshold: number; lowAlert: boolean; checkedAt: number | null;
}

export const COMPUTE_UPDATED_EVENT = 'shanshang:compute-updated';

export async function getComputeBalance(refresh = false): Promise<ComputeBalance> {
  const value: unknown = await api('admin/compute/balance', { query: refresh ? { refresh: '1' } : undefined });
  if (!record(value) || typeof value.configured !== 'boolean' || !nullableNumber(value.balance) ||
    !finite(value.warnThreshold) || typeof value.lowAlert !== 'boolean' || !nullableNumber(value.checkedAt)) return invalid();
  return { configured: value.configured, balance: value.balance, warnThreshold: value.warnThreshold,
    lowAlert: value.lowAlert, checkedAt: value.checkedAt };
}

export async function saveComputeAlert(warnThreshold: number): Promise<number> {
  const value: unknown = await api('admin/compute/alert', { method: 'PUT', body: { warnThreshold } });
  if (!record(value) || !finite(value.warnThreshold)) return invalid();
  window.dispatchEvent(new Event(COMPUTE_UPDATED_EVENT));
  return value.warnThreshold;
}
