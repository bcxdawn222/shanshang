import { L } from './i18n';
import type { NetworkBridge } from './views/deviceWifi';
export type CellularState = 'unavailable' | 'disconnected' | 'connecting' | 'connected' | 'error';
export type CellularResultCode = 'CONNECTED' | 'ALREADY_CONNECTED' | 'VENDOR_NOT_INTEGRATED' | 'NO_SIM' | 'TIMEOUT' | 'PERMISSION_DENIED' | 'BRIDGE_UNAVAILABLE' | 'FAILED';
export interface CellularStatus {
  supported: boolean; vendorIntegrated: boolean; state: CellularState; operator: string | null;
  signalLevel: number | null; simulated: boolean; message: string; code?: CellularResultCode;
}
export interface CellularConnectOptions { reason?: 'short_disconnect' | 'manual'; apn?: string; timeoutMs?: number }
export interface CellularConnectResult { ok: boolean; state: CellularState; code: CellularResultCode; message: string; simulated: boolean }
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const state = (v: unknown): v is CellularState => ['unavailable', 'disconnected', 'connecting', 'connected', 'error'].some(s => s === v);
const code = (v: unknown): v is CellularResultCode => ['CONNECTED', 'ALREADY_CONNECTED', 'VENDOR_NOT_INTEGRATED', 'NO_SIM', 'TIMEOUT', 'PERMISSION_DENIED', 'BRIDGE_UNAVAILABLE', 'FAILED'].some(s => s === v);
class CellularBridgeError extends Error { readonly code = 'FAILED'; }
class CellularTimeoutError extends Error {}
async function bounded<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new CellularTimeoutError('Cellular bridge timed out')), timeoutMs); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
export function parseCellularStatus(v: unknown): CellularStatus {
  if (!record(v) || typeof v.supported !== 'boolean' || typeof v.vendorIntegrated !== 'boolean' || !state(v.state) ||
    (v.operator !== null && typeof v.operator !== 'string') || (v.signalLevel !== null && (!Number.isInteger(v.signalLevel) || typeof v.signalLevel !== 'number' || v.signalLevel < 0 || v.signalLevel > 4)) ||
    typeof v.simulated !== 'boolean' || typeof v.message !== 'string') throw new CellularBridgeError(L('流量卡状态格式无效，请更新客户端', 'Invalid cellular status. Please update the client.'));
  return { supported: v.supported, vendorIntegrated: v.vendorIntegrated, state: v.state, operator: typeof v.operator === 'string' ? v.operator : null,
    signalLevel: typeof v.signalLevel === 'number' ? v.signalLevel : null, simulated: v.simulated, message: v.message };
}
export function parseCellularResult(v: unknown): CellularConnectResult {
  if (!record(v) || typeof v.ok !== 'boolean' || !state(v.state) || !code(v.code) || typeof v.message !== 'string' || typeof v.simulated !== 'boolean') {
    return { ok: false, state: 'error', code: 'FAILED', simulated: false, message: L('流量卡回执格式无效，请更新客户端', 'Invalid cellular response. Please update the client.') };
  }
  return { ok: v.ok, state: v.state, code: v.code, message: v.message, simulated: v.simulated };
}
export async function getCellularStatus(bridge: NetworkBridge | undefined = window.MagicMirrorKiosk): Promise<CellularStatus> {
  if (!bridge?.getCellularStatus) return { supported: false, vendorIntegrated: false, state: 'unavailable', operator: null,
    signalLevel: null, simulated: false, code: 'BRIDGE_UNAVAILABLE', message: L('当前客户端不支持流量卡，请更新客户端', 'This client does not support cellular data. Please update it.') };
  return parseCellularStatus(await bounded(bridge.getCellularStatus(), 5000));
}
export async function connectCellular(options: CellularConnectOptions = {}, bridge: NetworkBridge | undefined = window.MagicMirrorKiosk): Promise<CellularConnectResult> {
  if (!bridge?.connectCellular) return { ok: false, state: 'unavailable', code: 'BRIDGE_UNAVAILABLE', simulated: false,
    message: L('当前客户端不支持流量卡，请更新客户端', 'This client does not support cellular data. Please update it.') };
  try { return parseCellularResult(await bounded(bridge.connectCellular(options), options.timeoutMs ?? 30000)); }
  catch (error) { console.warn('[cellular] 连接失败', error); return { ok: false, state: 'error', code: error instanceof CellularTimeoutError ? 'TIMEOUT' : 'FAILED', simulated: false, message: L('流量卡连接失败，请重试', 'Cellular connection failed. Please retry.') }; }
}
