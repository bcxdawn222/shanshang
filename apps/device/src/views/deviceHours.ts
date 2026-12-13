import { h } from '../dom.js';
import { request } from '../api.js';
import { L } from '../i18n';

/** 按小时计费：时长快用完 / 已用完时在画面底部浮出提示，不挡画面、不打断试穿；演示机和按积分的设备不提示 */
const POLL_MS = 30_000;
const TICK_MS = 5_000;

export interface DeviceHours {
  mode: 'hourly' | 'points';
  isDemo: boolean;
  totalHours: number;
  windowRemainingMs: number;
  promptBeforeMs: number;
}

export function parseDeviceHours(v: unknown): DeviceHours | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  if (r.mode === 'points') return { mode: 'points', isDemo: false, totalHours: 0, windowRemainingMs: 0, promptBeforeMs: 0 };
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const total = num(r.totalHours), remaining = num(r.windowRemainingMs), before = num(r.promptBeforeMs);
  if (r.mode !== 'hourly' || typeof r.isDemo !== 'boolean' || total === null || remaining === null || before === null) return null;
  return { mode: 'hourly', isDemo: r.isDemo, totalHours: total, windowRemainingMs: remaining, promptBeforeMs: before };
}

/** 提示文字：null 表示不提示。remainingMs 为按本地时钟推算的当前窗口剩余 */
export function hoursNotice(state: DeviceHours | null, remainingMs: number): string | null {
  if (!state || state.mode !== 'hourly' || state.isDemo || state.totalHours > 0) return null;
  if (remainingMs > 0 && remainingMs <= state.promptBeforeMs) {
    const minutes = Math.max(1, Math.ceil(remainingMs / 60_000));
    return L(`本小时还剩 ${minutes} 分钟，时长已用完，请联系销售充值`, `${minutes} min left. Hours used up, please contact sales to recharge.`);
  }
  if (remainingMs <= 0) return L('试穿时长已用完，请联系销售充值', 'Try-on hours used up. Please contact sales to recharge.');
  return null;
}

export function createHoursExperience(isBound: () => boolean) {
  const toast = h('div', { class: 'hours-toast', role: 'status', 'aria-live': 'polite' });
  toast.hidden = true;
  document.body.append(toast);
  let state: DeviceHours | null = null;
  let fetchedAt = 0;
  let inflight = false;

  function render() {
    const remaining = state ? Math.max(0, state.windowRemainingMs - (Date.now() - fetchedAt)) : 0;
    const text = isBound() ? hoursNotice(state, remaining) : null;
    toast.hidden = text === null;
    if (text !== null && toast.textContent !== text) toast.textContent = text;
  }

  async function refresh() {
    if (!isBound() || inflight) { render(); return; }
    inflight = true;
    try {
      const { status, data } = await request('device/hours');
      if (status === 200) {
        state = parseDeviceHours(data);
        fetchedAt = Date.now();
      }
    } catch (error) {
      console.warn('[hours] 读取设备时长失败', error);
    } finally {
      inflight = false;
      render();
    }
  }

  const poll = setInterval(refresh, POLL_MS);
  const tick = setInterval(render, TICK_MS);
  const soon = () => { setTimeout(refresh, 0); };
  window.addEventListener('shanshang:navigation', soon);
  window.addEventListener('shanshang:tryon-settled', soon);
  window.addEventListener('shanshang:locale-change', render);
  refresh();
  return {
    dispose() {
      clearInterval(poll); clearInterval(tick); toast.remove();
      window.removeEventListener('shanshang:navigation', soon);
      window.removeEventListener('shanshang:tryon-settled', soon);
      window.removeEventListener('shanshang:locale-change', render);
    },
  };
}
