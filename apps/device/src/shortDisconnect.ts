import { button, h } from './dom.js';
import { glassModal } from './glass.js';
import { L } from './i18n';
import { connectCellular, getCellularStatus, type CellularConnectResult } from './cellularBridge';
export const SHORT_DISCONNECT_SECONDS = 8;
export function createShortDisconnect() {
  let failures = 0, disconnected = false, declined = false, generation = 0, connecting = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let result: CellularConnectResult | null = null;
  const title = h('span'), message = h('p'), feedback = h('p', { role: 'status', 'aria-live': 'polite' });
  const accept = button('', () => void connect(), 'btn btn-primary');
  const cancel = button('', decline, 'btn');
  const modal = glassModal({ variant: 'light', title, class: 'cellular-prompt', onClose: decline,
    children: [message, feedback, h('div', { class: 'points-controls' }, cancel, accept)] });
  document.body.append(modal.el);
  function translate() {
    title.textContent = L('网络连接已断开', 'Network disconnected');
    message.textContent = L('设备WIFI和家里网络已经断开，是否连接流量卡？', 'The device Wi-Fi and home network are disconnected. Connect via cellular data?');
    accept.textContent = connecting ? L('连接中…', 'Connecting…') : L('连接流量卡', 'Connect Cellular');
    accept.disabled = connecting; cancel.textContent = L('取消', 'Cancel');
    modal.el.querySelector('.glass-modal-close')?.setAttribute('aria-label', L('关闭', 'Close'));
    const descriptions = {
      CONNECTED: L('流量卡连接成功', 'Cellular data connected'), ALREADY_CONNECTED: L('流量卡已连接', 'Cellular data is already connected'),
      VENDOR_NOT_INTEGRATED: L('流量卡功能待厂家接入，暂时无法连接', 'Cellular integration is pending vendor setup.'),
      BRIDGE_UNAVAILABLE: L('旧客户端不支持流量卡，请更新客户端', 'This older client does not support cellular data. Please update it.'),
      NO_SIM: L('未检测到流量卡，请检查 SIM 卡', 'No SIM detected. Please check the SIM card.'), TIMEOUT: L('连接超时，请重试', 'Connection timed out. Please retry.'),
      PERMISSION_DENIED: L('缺少流量卡连接权限，请联系维护人员', 'Cellular permission denied. Contact support.'), FAILED: L('流量卡连接失败，请重试或更新客户端', 'Cellular connection failed. Retry or update the client.'),
    };
    feedback.textContent = result ? `${descriptions[result.code]}${result.simulated ? L('（模拟测试）', ' (Simulation)') : ''}` : '';
  }
  function decline() { declined = true; generation++; clearTimeout(timer); modal.close(); }
  function recover() {
    disconnected = false; failures = 0; declined = false; connecting = false; result = null;
    generation++; clearTimeout(timer); timer = undefined; modal.close();
  }
  function begin() {
    if (disconnected) return;
    disconnected = true; declined = false;
    const token = ++generation;
    timer = setTimeout(async () => {
      try { const status = await getCellularStatus(); if (status.state === 'connected') return; }
      catch (error) { console.warn('[cellular] 无法读取流量卡状态', error); result = { ok: false, state: 'error', code: 'FAILED', simulated: false, message: '' }; }
      if (token !== generation || !disconnected || declined) return;
      translate(); modal.open();
    }, SHORT_DISCONNECT_SECONDS * 1000);
  }
  async function connect() {
    if (connecting) return;
    connecting = true; translate(); const token = generation;
    const response = await connectCellular({ reason: 'short_disconnect' });
    if (token !== generation || !disconnected) return;
    result = response; connecting = false; translate();
  }
  window.addEventListener('offline', begin); window.addEventListener('online', recover);
  window.addEventListener('shanshang:locale-change', translate);
  if (!navigator.onLine) begin();
  return { heartbeatFailed() { failures++; if (failures >= 2) begin(); }, heartbeatRecovered: recover,
    dispose() { recover(); modal.el.remove(); window.removeEventListener('offline', begin); window.removeEventListener('online', recover); window.removeEventListener('shanshang:locale-change', translate); } };
}
