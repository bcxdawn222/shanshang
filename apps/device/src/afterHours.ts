/**
 * 每日休眠（设备端）。
 * - 时段随心跳下发（北京时间 HH:MM，可跨午夜），按服务器时间判断，本机时钟不准不影响。开始时刻算休眠，结束时刻不算。
 * - 每 30 秒判断一次；正在试穿 / 角色体验时不打断，等回到待机后再进入。
 * - 休眠：全屏黑层（压在弹窗之下，维护弹窗仍可显示），停广告和声音、释放摄像头、不能试穿；
 *   点触显示 5 秒灰色小字「休息中，<结束时间> 开始营业」，2.5 秒内连点 5 次打开维护设置。
 * - 只黑屏，不关机；安卓背光不灭。
 * 本文件顶层不碰 DOM，纯函数可在 Node 下测试。
 */

export interface SleepWindow { from: string; to: string }

export const AFTER_HOURS_EVENT = 'shanshang:after-hours';
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_MS = 86_400_000;
const CST_OFFSET_MS = 8 * 3_600_000;
const CHECK_MS = 30_000;
const HINT_MS = 5_000;
const TAP_WINDOW_MS = 2_500;
const TAPS = 5;

function minutesOf(hhmm: string): number | null {
  const match = HHMM_RE.exec(hhmm);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** 当前北京时间分钟数（0–1439）是否在 [from, to) 内；跨午夜时为 [from, 24:00) ∪ [00:00, to) */
export function inSleepWindow(nowBeijingMinutes: number, from: string, to: string): boolean {
  const start = minutesOf(from);
  const end = minutesOf(to);
  if (start === null || end === null || start === end) return false;
  return start < end
    ? nowBeijingMinutes >= start && nowBeijingMinutes < end
    : nowBeijingMinutes >= start || nowBeijingMinutes < end;
}

/** 毫秒时间戳 → 北京时间当天的分钟数 */
export function beijingMinutes(ms: number): number {
  const inDay = (((ms + CST_OFFSET_MS) % DAY_MS) + DAY_MS) % DAY_MS;
  return Math.floor(inDay / 60_000);
}

/** 心跳里的 sleepWindow：两项都合法且不同才算设置了 */
export function parseSleepWindow(value: unknown): SleepWindow | null {
  if (typeof value !== 'object' || value === null) return null;
  const { from, to } = value as Record<string, unknown>;
  if (typeof from !== 'string' || typeof to !== 'string' || !HHMM_RE.test(from) || !HHMM_RE.test(to) || from === to) return null;
  return { from, to };
}

interface AfterHoursOptions {
  /** 正在使用（试穿、角色体验等）时为真，不进入休眠 */
  busy(): boolean;
  /** 进入休眠时回到首页等收尾 */
  enter(): void;
  /** 结束休眠时恢复待机播放等 */
  leave(): void;
  /** 连点 5 次打开维护设置 */
  openMaintenance(): void;
  /** 点触提示文案 */
  hint(to: string): string;
}

let options: AfterHoursOptions | null = null;
let win: SleepWindow | null = null;
let serverOffset = 0;
let sleeping = false;
let timer: ReturnType<typeof setInterval> | null = null;
let layer: HTMLElement | null = null;

export function isAfterHours(): boolean {
  return sleeping;
}

export function initAfterHours(next: AfterHoursOptions): void {
  options = next;
  if (!timer) timer = setInterval(evaluate, CHECK_MS);
}

/** 每次心跳成功后调用：更新时段与服务器时差并立即判断一次 */
export function applySleepWindow(next: SleepWindow | null, serverOffsetMs: number): void {
  win = next;
  serverOffset = serverOffsetMs;
  evaluate();
}

function evaluate(): void {
  if (!options) return;
  const want = win !== null && inSleepWindow(beijingMinutes(Date.now() + serverOffset), win.from, win.to);
  if (want === sleeping) return;
  if (want) {
    if (options.busy()) return; // 不打断，30 秒后再看
    enter();
  } else {
    leave();
  }
}

function notify(): void {
  window.dispatchEvent(new CustomEvent(AFTER_HOURS_EVENT, { detail: { sleeping } }));
}

function enter(): void {
  sleeping = true;
  // 收起顾客留下的弹窗（glass 弹窗都响应 Esc），再回到首页
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  options?.enter();
  showLayer();
  document.body.classList.add('is-after-hours');
  notify();
}

function leave(): void {
  sleeping = false;
  layer?.remove();
  layer = null;
  document.body.classList.remove('is-after-hours');
  notify();
  options?.leave();
}

function showLayer(): void {
  layer?.remove();
  const hint = document.createElement('p');
  hint.className = 'after-hours-hint';
  hint.hidden = true;
  const el = document.createElement('div');
  el.className = 'after-hours';
  el.setAttribute('role', 'presentation');
  el.append(hint);
  let hintTimer: ReturnType<typeof setTimeout> | undefined;
  const taps: number[] = [];
  el.addEventListener('click', () => {
    hint.textContent = options?.hint(win?.to ?? '') ?? '';
    hint.hidden = false;
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => { hint.hidden = true; }, HINT_MS);
    const now = Date.now();
    while (taps.length && now - taps[0] > TAP_WINDOW_MS) taps.shift();
    taps.push(now);
    if (taps.length >= TAPS) {
      taps.length = 0;
      options?.openMaintenance();
    }
  });
  document.body.append(el);
  layer = el;
}
