import { loadIdentity } from './api.js';
import { getIdleAdSettings } from './config.js';

/**
 * 触屏、鼠标、按键或滚动重置空闲计时。
 */
const DISCRETE_EVENTS = ['pointerdown', 'pointerup', 'keydown'];
const THROTTLED_EVENTS = ['pointermove', 'wheel', 'scroll'];
const THROTTLE_MS = 500;

let current = null;

/** 手动重新开始计时：试穿结束（含超时自动结束，没有触屏事件）后调用，PLY-03 */
export function resetIdle() {
  current?.reset(true);
}

/** 待机设置变了（如后台下发）：重新读一次，开关或秒数变了就重新计时 */
export function refreshIdleSettings() {
  current?.refresh();
}

export function startIdleWatch(onIdle) {
  let timer = null;
  let lastResetAt = 0;
  let cachedSettings = null;

  function loadSettings() {
    const identity = loadIdentity();
    cachedSettings = getIdleAdSettings(identity?.shellCode || identity?.code || '');
    return cachedSettings;
  }

  function reset(refreshSettings = false) {
    clearTimeout(timer);
    lastResetAt = performance.now();
    const settings = refreshSettings || !cachedSettings ? loadSettings() : cachedSettings;
    timer = settings.enabled ? setTimeout(fire, settings.seconds * 1000) : null;
  }

  function onThrottledActivity() {
    if (performance.now() - lastResetAt < THROTTLE_MS) return;
    reset(false);
  }

  function onDiscreteActivity() {
    reset(false);
  }

  function onRefreshSettings() {
    const prev = cachedSettings;
    const next = loadSettings();
    if (!prev || prev.enabled !== next.enabled || prev.seconds !== next.seconds) {
      reset(false);
    }
  }

  function fire() {
    try {
      onIdle();
    } catch (error) {
      console.error('[idle]', error);
    }
    reset(true); // 继续计时：在播放页里 onIdle 自己判断不重复进入
  }

  for (const type of DISCRETE_EVENTS) window.addEventListener(type, onDiscreteActivity, { capture: true, passive: true });
  for (const type of THROTTLED_EVENTS) window.addEventListener(type, onThrottledActivity, { capture: true, passive: true });
  window.addEventListener('storage', onRefreshSettings);
  window.addEventListener('shanshang:data-sync', onRefreshSettings);
  reset(true);
  current = { reset, refresh: onRefreshSettings };
  return current;
}
