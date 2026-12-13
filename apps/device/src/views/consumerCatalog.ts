import { button, h } from '../dom.js';
import { loadIdentity, mediaUrl } from '../api.js';
import { getCharacterSeconds } from '../config.js';
import { beginTest, buy, getCachedCharacterAds, loadCatalog, orderRequest, verifyCharacterInvite } from '../consumerApi.ts';
import { CHARACTER_CATEGORIES, DEFAULT_CHARACTER_SECONDS, isCharacterSeconds, isRecord, type Content, type ContentKind, type OrderView } from '../../../../packages/shared/src/consumer.ts';
import { isUuid, randomUuid } from '../randomId.ts';
import { pageShell } from './layout.js';
import { characterEntry } from './character.ts';
import { createCharacterAdFloat } from './characterAdFloat.ts';
import './consumer.css';
import { ChevronLeft, ChevronRight, createElement } from 'lucide';
import { isBuyout } from '../edition.ts';
import { preloadXmaxSdk } from './xmaxSession.ts';
import { createCameraWarmup } from './cameraWarmup.ts';
import { resetIdle } from '../idle.js';
import { L, trCharCategory } from '../i18n.ts';

export interface Entry { fullscreen?: boolean; handlesLocaleChange?: boolean; render(root: HTMLElement, nav: Navigation): void | (() => void) }
export interface Navigation { push(entry: Entry): void; replace?(entry: Entry): void; back(): void; home(): void }
let busy = 0;
export const isConsumerActive = () => busy > 0;
const PENDING_KEY = 'sl_consumer_pending';
interface Pending { kind: ContentKind; contentId: number; requestId: string; durationSeconds?: number }
function characterSeconds() {
  const identity = loadIdentity();
  return getCharacterSeconds(identity?.shellCode || identity?.code || '');
}
let memoryPending: string | null = null;
function readPendingRaw(): string | null {
  try {
    return sessionStorage.getItem(PENDING_KEY);
  } catch {
    return memoryPending;
  }
}
function writePendingRaw(value: string) {
  memoryPending = value;
  try {
    sessionStorage.setItem(PENDING_KEY, value);
  } catch {
    // 浏览器禁用站点存储时至少保留当前页面会话，订单号仍可由服务端幂等恢复。
  }
}
function removePendingRaw() {
  memoryPending = null;
  try {
    sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // 存储被禁用时无需清理。
  }
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('shanshang:consumer-order-finished', () => removePendingRaw());
}
function readPending(): Pending | null {
  const raw = readPendingRaw();
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (!isRecord(v) || (v.kind !== 'online' && v.kind !== 'character') ||
        typeof v.contentId !== 'number' || !Number.isSafeInteger(v.contentId) || !isUuid(v.requestId) ||
        (v.durationSeconds !== undefined && !isCharacterSeconds(v.durationSeconds))) {
      removePendingRaw();
      return null;
    }
    return { kind: v.kind, contentId: v.contentId, requestId: v.requestId,
      ...(v.kind === 'character' ? { durationSeconds: isCharacterSeconds(v.durationSeconds) ? v.durationSeconds : DEFAULT_CHARACTER_SECONDS } : {}) };
  } catch {
    removePendingRaw();
    return null;
  }
}
function pendingFor(kind: ContentKind, contentId: number): Pending {
  const previous = readPending();
  if (previous) {
    if (previous.kind !== kind || previous.contentId !== contentId)
      throw new Error(L('仍有其他订单待核验，请先返回原款式处理', 'Another order needs verification. Return to the original style first.'));
    return previous;
  }
  const value = { kind, contentId, requestId: randomUuid(),
    ...(kind === 'character' ? { durationSeconds: characterSeconds() } : {}) };
  writePendingRaw(JSON.stringify(value));
  return value;
}
const message = (e: unknown) => e instanceof Error ? e.message : L('请求失败，请重试', 'Request failed. Please try again.');
export function openConsumer(nav: Navigation, kind: ContentKind) {
  if (isBuyout) return;
  nav.push(kind === 'character' ? inviteEntry() : catalogEntry('online'));
}

function inviteEntry(): Entry {
  return { render(root, nav) {
    const body = pageShell(root, nav, { title: () => L('角色体验', 'Role Play') });
    const input = document.createElement('input');
    input.type = 'password';
    input.autocomplete = 'off';
    input.required = true;
    input.maxLength = 64;
    input.setAttribute('aria-label', L('邀请码', 'Invitation code'));
    const submit = h('button', { type: 'submit', class: 'btn btn-primary' }, L('验证邀请码', 'Verify invitation code'));
    const status = h('p', { class: 'consumer-status', role: 'status' });
    const form = h('form', { class: 'character-invite' },
      h('p', {}, L('角色体验仅限受邀使用，请向工作人员获取邀请码。', 'Role Play is by invitation only. Ask a staff member for a code.')),
      input, submit, status);
    let disposed = false;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const code = input.value.trim();
      if (!code || submit.disabled) return;
      submit.disabled = true;
      status.textContent = L('正在验证…', 'Verifying…');
      try {
        await verifyCharacterInvite(code);
        if (disposed) return;
        const entry = catalogEntry('character', code);
        if (nav.replace) nav.replace(entry);
        else nav.push(entry);
      } catch (error) {
        if (!disposed) status.textContent = message(error);
      } finally {
        if (!disposed) { submit.disabled = false; input.value = ''; }
      }
    });
    body.append(form);
    return () => { disposed = true; input.value = ''; };
  } };
}

function catalogEntry(kind: ContentKind, inviteCode?: string): Entry {
  let category = 'all';
  let currentPage = 0;
  return { render(root, navigation) {
    const body = pageShell(root, navigation, {
      title: () => kind === 'online' ? L('线上款式', 'Online Styles') : L('角色体验', 'Role Play'),
    });
    body.classList.add('consumer-browser');
    const warmup = kind === 'character' ? createCameraWarmup(root, false) : undefined;
    const adFloat = kind === 'character' ? createCharacterAdFloat(root, getCachedCharacterAds()) : undefined;
    if (kind === 'character')
      void preloadXmaxSdk().catch(error => console.warn('[character] SDK代码预载失败', error));
    let disposed = false;
    const tabs = h('div', { class: 'consumer-tabs', role: 'tablist' });
    const grid = h('div', { class: 'consumer-grid' });
    const status = h('p', { class: 'consumer-status', role: 'status' }, L('正在加载…', 'Loading…'));
    const pageNumber = h('span', { 'aria-live': 'polite' });
    const previous = button(createElement(ChevronLeft), () => { currentPage--; draw(); });
    const next = button(createElement(ChevronRight), () => { currentPage++; draw(); });
    previous.setAttribute('aria-label', L('上一页', 'Previous page')); previous.title = L('上一页', 'Previous page');
    next.setAttribute('aria-label', L('下一页', 'Next page')); next.title = L('下一页', 'Next page');
    const pagination = h('div', { class: 'consumer-pagination' }, previous, pageNumber, next);
    const layout = h('div', { class: `consumer-catalog ${kind === 'online' ? 'is-online' : ''}` },
      h('div', { class: 'consumer-catalog-main' }, grid, pagination), tabs);
    let draw = () => {};
    let loadSeq = 0;
    body.append(status, layout);
    const refresh = () => {
      const seq = ++loadSeq;
      void loadCatalog().then(catalog => {
        if (disposed || seq !== loadSeq) return;
        adFloat?.update(catalog.characterAds);
      const items = kind === 'online' ? catalog.online : catalog.characters.filter(item => item.category !== 'funny');
      const mode = catalog.accessMode[kind], enabled = mode !== 'disabled';
      tabs.hidden = kind !== 'character';
      draw = () => {
        const filtered = items.filter(i => category === 'all' || i.category === category);
        const pages = Math.max(1, Math.ceil(filtered.length / 15));
        currentPage = Math.max(0, Math.min(currentPage, pages - 1));
        previous.disabled = currentPage === 0; next.disabled = currentPage >= pages - 1;
        pageNumber.textContent = `${currentPage + 1} / ${pages}`;
        pagination.hidden = pages === 1;
        grid.replaceChildren(...filtered.slice(currentPage * 15, (currentPage + 1) * 15).map(item => {
          const secs = characterSeconds();
          const card = button([
            h('img', { src: mediaUrl(item.imageUrl), alt: item.title, loading: 'lazy' }),
            h('span', { class: 'consumer-title' }, item.title),
            h('span', { class: 'consumer-price' }, mode === 'test'
              ? (kind === 'online' ? L('免费查看', 'Free Preview') : L(`免费体验 · 录制${secs}秒`, `Free · ${secs}s Clip`))
              : kind === 'online' ? L('¥1 / 次领取', '¥1 / Unlock') : L(`¥1 / 录制${secs}秒`, `¥1 / ${secs}s Clip`)),
          ], () => navigation.push(mode === 'test'
            ? kind === 'character' ? characterEntry(randomUuid(), item.id, secs, inviteCode) : testOnlineEntry(item)
            : paymentEntry(item, kind, inviteCode)), 'consumer-item');
          card.disabled = !enabled;
          return card;
        }));
        if (!grid.childElementCount) grid.append(h('p', { class: 'consumer-status' }, L('暂未上架内容', 'No items available yet')));
      };
      const secs = characterSeconds();
      status.textContent = !enabled ? L('暂未开放体验', 'Currently unavailable') : mode === 'test' ? L('免费测试', 'Free Preview') : kind === 'online'
        ? L('扫码付费后，再扫码领取本款购买链接。', 'Scan to pay, then scan to receive the purchase link.')
        : L(`每个角色录制${secs}秒1元，先付款；录制后扫码保存。角色效果包含脸部与发型变化。`, `¥1 per ${secs}s character clip; pay first, then scan to save. Includes face & hairstyle transformation.`);
      tabs.replaceChildren();
      if (kind === 'character') for (const [key, label] of [
        ['all', L('全部', 'All')], ...CHARACTER_CATEGORIES.filter(c => c.value !== 'funny').map(c => [c.value, trCharCategory(c.value, c.label)]),
      ]) {
        const tab = button(label, () => {
          category = key;
          currentPage = 0;
          for (const child of tabs.children) child.setAttribute('aria-selected', String(child === tab));
          draw();
        }, 'btn');
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-selected', String(key === category));
        tabs.append(tab);
      }
      draw();
      }).catch(e => { if (!disposed && seq === loadSeq) status.textContent = message(e); });
    };
    window.addEventListener('shanshang:data-sync', refresh);
    refresh();
    return () => {
      disposed = true;
      window.removeEventListener('shanshang:data-sync', refresh);
      adFloat?.dispose();
      warmup?.dispose();
    };
  } };
}

function testOnlineEntry(item: Content): Entry {
  const requestId = randomUuid();
  return { render(root, nav) {
    const body = pageShell(root, nav, { title: item.title });
    const status = h('p', { class: 'consumer-status', role: 'status' }, L('正在读取购买链接…', 'Loading purchase link…'));
    const link = h('a', { class: 'btn', target: '_blank', rel: 'noopener noreferrer', hidden: true }, L('打开购买链接', 'Open purchase link'));
    let disposed = false;
    body.append(h('img', { class: 'consumer-preview', src: mediaUrl(item.imageUrl), alt: item.title }), status, link);
    void beginTest('online', item.id, requestId).then(r => {
      if (disposed) return;
      if (!r.targetUrl || !/^https?:\/\//i.test(r.targetUrl)) {
        status.textContent = L('购买链接格式无效，请联系工作人员', 'Invalid purchase link. Please contact a staff member.');
        return;
      }
      link.href = r.targetUrl; link.hidden = false; status.textContent = L('免费查看', 'Free Preview');
    }).catch(e => { if (!disposed) status.textContent = message(e); });
    return () => { disposed = true; };
  } };
}

function paymentEntry(item: Content, kind: ContentKind, inviteCode?: string): Entry {
  return { render(root, nav) {
    const pending = readPending();
    const body = pageShell(root, nav, { title: item.title,
      subtitle: kind === 'online' ? L('线上款式 · ¥1', 'Online Styles · ¥1') : L(`角色体验 · ${pending?.durationSeconds ?? characterSeconds()}秒 ¥1`, `Role Play · ${pending?.durationSeconds ?? characterSeconds()}s ¥1`) });
    const subtitle = root.querySelector('.page-title p');
    const warmup = kind === 'character' ? createCameraWarmup(root, false) : undefined;
    busy++;
    let busyHeld = true;
    let disposed = false, working = false, order: OrderView | null = null, qrUrl: string | null = null;
    let transferred = false, lastSvg: string | null = null;
    let timer: number | undefined;
    const isTerminal = (o: OrderView) => o.paymentStatus === 'closed' || o.fulfillmentStatus === 'completed'
      || o.refundStatus === 'success' || o.refundStatus === 'attention';
    const canCancel = (o: OrderView | null) => Boolean(o) && !isTerminal(o!)
      && o!.refundStatus === 'none' && !['failed', 'cancelled'].includes(o!.fulfillmentStatus);
    function stopPolling() {
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    }
    function releaseBusy() {
      if (!busyHeld) return;
      busyHeld = false;
      busy = Math.max(0, busy - 1);
      resetIdle();
    }
    const status = h('p', { class: 'consumer-status', role: 'status' }, L('正在准备订单…', 'Preparing your order…'));
    const qr = h('img', { class: 'consumer-qr', alt: L('付款二维码', 'Payment QR code'), hidden: true });
    const number = h('p', { class: 'consumer-order' });
    const panel = h('div', { class: 'consumer-payment' }, h('img', {
      class: 'consumer-preview', src: mediaUrl(item.imageUrl), alt: item.title,
    }), h('div', { class: 'consumer-payment-main' }, status, qr, number));
    const start = button(L('开始体验', 'Start experience'), () => {
      if (working || !order || transferred) return;
      transferred = true;
      const target = characterEntry(order.orderNo, undefined, undefined, inviteCode);
      if (nav.replace) nav.replace(target);
      else nav.push(target);
    });
    start.hidden = true;
    const retry = button(L('核验原订单', 'Check original order'), () => void update());
    const cancel = button(L('取消并核验退款', 'Cancel and check refund'), () => void cancelOrder());
    body.append(panel, h('div', { class: 'consumer-actions' }, start, retry, cancel));
    function syncControls() {
      const canStart = Boolean(order && kind === 'character' && order.paymentStatus === 'paid'
        && order.refundStatus === 'none' && order.fulfillmentStatus === 'unused');
      start.hidden = !canStart;
      start.disabled = working || transferred || !canStart;
      retry.disabled = working;
      const cancellable = canCancel(order);
      cancel.hidden = Boolean(order && isTerminal(order));
      cancel.disabled = working || !cancellable;
    }
    function draw(next: OrderView) {
      order = next;
      if (subtitle && next.durationSeconds !== null) subtitle.textContent = L(`角色体验 · ${next.durationSeconds}秒 ¥1`, `Role Play · ${next.durationSeconds}s ¥1`);
      number.textContent = L(`订单 ${next.orderNo}${next.durationSeconds === null ? '' : ` · ${next.durationSeconds}秒`}`, `Order ${next.orderNo}${next.durationSeconds === null ? '' : ` · ${next.durationSeconds}s`}`);
      const svg = next.paymentQrSvg ?? next.pickupQrSvg;
      if (svg !== lastSvg) {
        if (qrUrl) URL.revokeObjectURL(qrUrl);
        lastSvg = svg;
        qrUrl = svg ? URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })) : null;
        qr.hidden = !qrUrl;
        if (qrUrl) qr.src = qrUrl;
      }
      qr.alt = next.paymentStatus === 'paid' ? L('购买链接领取二维码', 'Purchase link QR code') : L('微信付款二维码', 'WeChat payment QR code');
      status.textContent = next.refundStatus === 'success' ? L('已原路退款', 'Refunded to your original payment method') :
        next.refundStatus === 'attention' ? L('退款需人工处理，请联系工作人员', 'Your refund needs manual handling. Please contact a staff member.') :
        next.refundStatus !== 'none' ? L('已申请原路退款，正在核验到账', 'Refund requested. Checking when it reaches your original payment method.') :
        next.fulfillmentStatus === 'completed' ? (kind === 'online' ? L('已领取购买链接', 'Purchase link claimed') : L('体验已结束', 'Experience ended')) :
        ['failed', 'cancelled'].includes(next.fulfillmentStatus) ? L('订单已结束，正在核验付款与退款', 'Order ended. Checking payment and refund status.') :
        next.paymentStatus === 'closed' ? L('订单已关闭', 'Order closed') :
        next.paymentStatus === 'paid' ? (kind === 'online' ? L('付款成功，请用手机再扫此码领取购买链接', 'Payment complete. Scan again with your phone to claim the purchase link.') : L('付款成功，可以开始体验', 'Payment complete. You can start the experience.')) :
        next.paymentQrSvg ? L('请用微信扫码付款 ¥1', 'Scan with WeChat to pay ¥1') : L('付款状态待核验，请勿重复付款', 'Payment is being verified. Please do not pay again.');
      if (isTerminal(next)) {
        removePendingRaw();
        stopPolling();
        releaseBusy();
      }
      syncControls();
    }
    async function update() {
      if (working || disposed) return;
      working = true;
      syncControls();
      try {
        let next: OrderView;
        if (order) next = await orderRequest(`device/consumer-orders/${order.orderNo}/reconcile`, {});
        else {
          let original: Pending;
          try {
            original = pendingFor(kind, item.id);
          } catch (conflictError) {
            stopPolling();
            releaseBusy();
            throw conflictError;
          }
          next = await buy(original.kind, original.contentId, original.requestId, original.durationSeconds, inviteCode);
        }
        if (!disposed) draw(next);
      } catch (e) { if (!disposed) status.textContent = message(e); }
      finally { working = false; if (!disposed) syncControls(); }
    }
    async function cancelOrder() {
      if (working || disposed || !canCancel(order) || !order) return;
      working = true;
      syncControls();
      try {
        const next = await orderRequest(`device/consumer-orders/${order.orderNo}/finish`, { reason: 'user_cancel' });
        if (!disposed) draw(next);
      } catch (e) { if (!disposed) status.textContent = message(e); }
      finally { working = false; if (!disposed) syncControls(); }
    }
    syncControls();
    void update();
    timer = window.setInterval(() => void update(), 5000);
    return () => {
      disposed = true;
      stopPolling();
      releaseBusy();
      warmup?.dispose();
      if (qrUrl) URL.revokeObjectURL(qrUrl);
      // 离页保留原单，重新进入核验；逾期未用由服务端申请退款。
    };
  } };
}
