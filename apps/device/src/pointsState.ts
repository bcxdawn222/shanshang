import { number, record } from './pointsApi';
export interface PointsSnapshot { balance: number | null; threshold: number | null; lowPointsAlert: boolean }
let snapshot: PointsSnapshot = { balance: null, threshold: null, lowPointsAlert: false };
export const getPointsSnapshot = (): PointsSnapshot => ({ ...snapshot });
export function acceptHeartbeatPoints(value: unknown): void {
  if (!record(value) || !('pointsBalance' in value)) return;
  if ((value.pointsBalance !== null && !number(value.pointsBalance)) || !number(value.lowPointsWarnThreshold) || typeof value.lowPointsAlert !== 'boolean') {
    throw new Error('Invalid heartbeat points summary');
  }
  snapshot = { balance: typeof value.pointsBalance === 'number' ? value.pointsBalance : null, threshold: value.lowPointsWarnThreshold, lowPointsAlert: value.lowPointsAlert };
  window.dispatchEvent(new CustomEvent('shanshang:points-balance', { detail: getPointsSnapshot() }));
}
export function acceptSegmentPoints(value: unknown): void {
  if (!record(value) || !('balance' in value)) return;
  if ((value.balance !== null && !number(value.balance)) || typeof value.lowPointsAlert !== 'boolean') throw new Error('Invalid settlement points summary');
  snapshot = { ...snapshot, balance: typeof value.balance === 'number' ? value.balance : null, lowPointsAlert: value.lowPointsAlert };
  window.dispatchEvent(new CustomEvent('shanshang:points-balance', { detail: getPointsSnapshot() }));
}
export function resetPoints(): void {
  snapshot = { balance: null, threshold: null, lowPointsAlert: false };
  window.dispatchEvent(new CustomEvent('shanshang:points-balance', { detail: getPointsSnapshot() }));
}
if (typeof window !== 'undefined') window.addEventListener('shanshang:device-identity-changed', resetPoints);
