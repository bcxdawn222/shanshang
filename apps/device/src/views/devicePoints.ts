import { button, h } from '../dom.js';
import { glassModal } from '../glass.js';
import { L } from '../i18n';
import { getPointsSnapshot } from '../pointsState';
import { createPointsDashboard } from './pointsDashboard';

export const DEVICE_LOW_POINTS_KEY = 'shanshang.device-low-points.v1';
export const DEVICE_LOW_POINTS_COOLDOWN_MS = 10 * 60_000;
export function createPointsExperience(isBusy: () => boolean) {
  const dashboard = createPointsDashboard();
  const title = h('span'), message = h('p', { class: 'points-warning' }), balance = h('strong');
  const detail = button('', () => { closeAlert(); dashboard.open(); }, 'btn btn-primary');
  const dismiss = button('', closeAlert, 'btn');
  let lastClosed = 0, previousLow = false, received = false;
  try { lastClosed = Number(sessionStorage.getItem(DEVICE_LOW_POINTS_KEY)) || 0; }
  catch (error) { console.warn('[points] 无法读取设备提醒冷却', error); }
  const alert = glassModal({ variant: 'light', title, class: 'points-low-modal', onClose: rememberClose,
    children: [h('div', { class: 'points-balance' }, balance), message, h('div', { class: 'points-low-actions' }, detail, dismiss)] });
  document.body.append(dashboard.el, alert.el);
  function rememberClose() {
    lastClosed = Date.now();
    try { sessionStorage.setItem(DEVICE_LOW_POINTS_KEY, String(lastClosed)); }
    catch (error) { console.warn('[points] 无法保存设备提醒冷却', error); }
  }
  function closeAlert() { if (alert.isOpen()) { alert.close(); rememberClose(); } }
  function translate() {
    const state = getPointsSnapshot();
    title.textContent = L('积分不足提醒', 'Low points');
    balance.textContent = `${L('剩余积分', 'Points remaining')} ${state.balance === null ? '—' : state.balance.toFixed(2)}`;
    message.textContent = L('积分即将用完，请尽快在商家后台充值，以免影响继续试穿。', 'Points are running low. Please recharge in the merchant portal to keep try-ons available.');
    detail.textContent = L('查看消耗明细', 'View usage details'); dismiss.textContent = L('关闭，继续试穿', 'Close and continue');
    alert.el.querySelector('.glass-modal-close')?.setAttribute('aria-label', L('关闭', 'Close'));
  }
  function check() {
    const state = getPointsSnapshot();
    if (!state.lowPointsAlert || state.balance === null) { closeAlert(); return; }
    if (isBusy() || dashboard.isOpen() || alert.isOpen() || Date.now() - lastClosed < DEVICE_LOW_POINTS_COOLDOWN_MS) return;
    if (document.querySelector('.glass-modal:not([hidden])')) return;
    translate(); alert.open();
  }
  function updated() {
    const state = getPointsSnapshot();
    if (received && !previousLow && state.lowPointsAlert) lastClosed = 0;
    received = state.balance !== null; previousLow = state.lowPointsAlert;
    if (state.balance === null) dashboard.close();
    translate(); check();
  }
  const navigation = () => { setTimeout(check, 0); };
  const open = () => { closeAlert(); dashboard.open(); };
  const timer = setInterval(check, 1000);
  window.addEventListener('shanshang:points-balance', updated);
  window.addEventListener('shanshang:open-points', open);
  window.addEventListener('shanshang:locale-change', translate);
  window.addEventListener('shanshang:navigation', navigation);
  window.addEventListener('shanshang:tryon-settled', navigation);
  return { dispose() { clearInterval(timer); closeAlert(); dashboard.dispose(); alert.el.remove();
    window.removeEventListener('shanshang:points-balance', updated); window.removeEventListener('shanshang:open-points', open);
    window.removeEventListener('shanshang:locale-change', translate); window.removeEventListener('shanshang:navigation', navigation);
    window.removeEventListener('shanshang:tryon-settled', navigation); } };
}
