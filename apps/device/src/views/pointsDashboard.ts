import { button, h } from '../dom.js';
import { glassModal } from '../glass.js';
import { mediaUrl } from '../api.js';
import { L, toggleLocale } from '../i18n';
import { loadPointsDashboard, type DevicePointsDashboard, type DeviceConsumption } from '../pointsApi';
import './pointsDashboard.css';
export const requestPointsDashboard = () => window.dispatchEvent(new Event('shanshang:open-points'));
const duration = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
export function createPointsDashboard() {
  const title = h('span');
  const body = h('div', { class: 'points-dashboard-body' });
  let value: DevicePointsDashboard | null = null, scope: 'merchant' | 'device' = 'merchant', offset = 0, sequence = 0, disposed = false;
  let controller: AbortController | undefined;
  const modal = glassModal({ variant: 'light', title, class: 'points-dashboard', children: [body], onClose: () => { sequence++; controller?.abort(); } });
  const language = button('', () => { toggleLocale(); }, 'btn points-locale');
  modal.el.querySelector('.glass-modal-head > span[aria-hidden]').replaceWith(language);
  function recordCard(item: DeviceConsumption) {
    const date = new Date(item.occurredAt);
    const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    const gender = item.garmentGender === 'male' ? L('男装', "Men's") : item.garmentGender === 'female' ? L('女装', "Women's") : item.garmentGender === 'kid' ? L('童装', "Kids'") : '';
    return h('article', { class: 'points-record' },
      item.garmentImageUrl ? h('img', { src: mediaUrl(item.garmentImageUrl), alt: item.garmentTitle || L('服饰', 'Garment'), width: 72, height: 96, loading: 'lazy' }) : null,
      h('div', { class: 'points-record-main' }, h('strong', {}, item.garmentTitle || L('已删除服饰', 'Removed garment')),
        h('span', {}, `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${time} · ${gender}`),
        h('span', {}, `${L('试穿', 'Duration')} ${duration(item.durationMs ?? 0)} · ${item.isThisDevice ? L('本机', 'This device') : L('其他设备', 'Other device')}`)),
      h('div', { class: 'points-record-numbers' }, h('strong', {}, `${L('消耗', 'Used')} ${(item.consumedPoints ?? 0).toFixed(2)}`),
        typeof item.balanceAfter === 'number' ? h('span', {}, `${L('剩余', 'Balance')} ${item.balanceAfter.toFixed(2)}`) : null));
  }
  function render() {
    title.textContent = L('积分消耗看板', 'Points Dashboard');
    modal.el.querySelector('.glass-modal-close')?.setAttribute('aria-label', L('关闭', 'Close'));
    const all = button(L('本店全部', 'All store devices'), () => { scope = 'merchant'; offset = 0; void load(); }, `btn ${scope === 'merchant' ? 'btn-primary' : ''}`);
    const device = button(L('仅看本机', 'This device only'), () => { scope = 'device'; offset = 0; void load(); }, `btn ${scope === 'device' ? 'btn-primary' : ''}`);
    language.textContent = L('EN', 'ZH');
    language.setAttribute('aria-label', L('切换为英文', 'Switch to Chinese'));
    body.replaceChildren(h('div', { class: 'points-controls' }, all, device, button(L('刷新', 'Refresh'), () => void load())));
    if (!value) return;
    const current = value;
    // 被代付（balance 为 null）：不显示余额卡、余额列和充值区域
    if (current.balance !== null) {
      body.append(h('div', { class: 'points-balance' }, h('span', {}, L('当前剩余积分', 'Current points balance')), h('strong', {}, current.balance.toFixed(2))));
    }
    if (current.lowPointsAlert) body.append(h('p', { class: 'points-warning' }, L('积分即将用完，请尽快充值', 'Points are running low. Please recharge soon.')));
    if (current.hidden) body.append(h('p', { class: 'points-warning' }, L('积分不足，服饰展示已暂停', 'Garment display is paused due to insufficient points.')));
    body.append(h('div', { class: 'points-summary' }, ...[current.summary.last24h, current.summary.last7d].map((s, i) => h('div', {},
      h('span', {}, i === 0 ? L('最近 24 小时', 'Last 24 hours') : L('最近 7 天', 'Last 7 days')),
      h('strong', {}, `${s.consumedPoints.toFixed(2)} ${L('积分', 'points')}`), h('span', {}, `${s.count} ${L('次试穿', 'try-ons')} · ${duration(s.durationMs)}`)))));
    body.append(h('div', { class: 'points-records' }, current.items.length ? current.items.map(recordCard) : h('p', {}, L('暂无试穿记录', 'No try-on records yet'))));
    const previous = button(L('上一页', 'Previous'), () => { offset = Math.max(0, offset - 20); void load(); });
    const next = button(L('下一页', 'Next'), () => { offset += 20; void load(); });
    previous.disabled = offset === 0; next.disabled = offset + 20 >= current.total;
    body.append(h('div', { class: 'points-controls' }, previous, h('span', {}, `${Math.floor(offset / 20) + 1} / ${Math.max(1, Math.ceil(current.total / 20))}`), next));
    const info = current.recharge;
    if (current.balance === null || info === null) return;
    const recharge = h('section', { class: 'points-recharge' }, h('h3', {}, L('充值指引', 'How to recharge')), h('p', {}, info.contact || L('请联系门店管理员充值', 'Contact your store administrator to recharge')));
    if (info.qrUrl) recharge.append(h('div', {}, h('img', { src: mediaUrl(info.qrUrl), alt: L('充值二维码', 'Recharge QR code'), width: 180, height: 180 }), h('p', {}, L('扫码联系充值', 'Scan to recharge'))));
    if (info.portalQrDataUrl) recharge.append(h('div', {}, h('img', { src: info.portalQrDataUrl, alt: L('商家后台二维码', 'Merchant portal QR code'), width: 180, height: 180 }), h('p', {}, L('扫码打开商家后台', 'Scan to open the merchant portal'))));
    body.append(recharge);
  }
  async function load() {
    const token = ++sequence; controller?.abort(); controller = new AbortController();
    value = null; render(); body.append(h('p', { role: 'status' }, L('正在读取积分明细…', 'Loading point usage…')));
    try { const data = await loadPointsDashboard(scope, offset, controller.signal); if (!disposed && token === sequence) { value = data; render(); } }
    catch (error) {
      if (!disposed && token === sequence) {
        render();
        const message = error instanceof Error ? error.message : '';
        body.append(h('p', { role: 'alert', class: 'points-warning' }, L(message || '加载失败，请重试',
          message && !/[\u3400-\u9fff]/.test(message) ? message : 'Unable to load the points dashboard. Check your connection and retry.')));
      }
    }
  }
  const locale = () => { if (modal.isOpen()) render(); };
  window.addEventListener('shanshang:locale-change', locale);
  return { el: modal.el, isOpen: modal.isOpen, open() { modal.open(); void load(); }, close() { sequence++; controller?.abort(); modal.close(); },
    dispose() { disposed = true; sequence++; controller?.abort(); modal.close(); window.removeEventListener('shanshang:locale-change', locale); modal.el.remove(); } };
}
