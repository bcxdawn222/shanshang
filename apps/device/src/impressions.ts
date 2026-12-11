import { trackEvent } from './events.js';
import { randomUuid } from './randomId.ts';

interface Display {
  garmentId: number; sourceKey: string; viewKey: string;
}
interface Observed { display: Display; timer?: ReturnType<typeof setTimeout> }
let active: { click(element: HTMLElement): void } | null = null;

/** HTTP广告机也能使用，不依赖仅安全上下文支持的randomUUID。 */
export function viewKey(): string {
  return randomUuid();
}

export function markGarment(element: HTMLElement, garmentId: number, sourceKey: string, key = viewKey()): HTMLElement {
  element.dataset.impressionGarment = String(garmentId);
  element.dataset.impressionSource = sourceKey;
  element.dataset.impressionKey = key;
  return element;
}

export function trackGarmentClick(element: HTMLElement): void {
  active?.click(element);
}

function visible(element: HTMLElement): boolean {
  if (!element.isConnected || document.visibilityState !== 'visible') return false;
  const image = element.querySelector('img');
  if (!image?.complete || image.naturalWidth <= 0) return false;
  const bounds = element.getBoundingClientRect();
  if (bounds.width <= 0 || bounds.height <= 0) return false;
  let left = Math.max(0, bounds.left), right = Math.min(innerWidth, bounds.right);
  let top = Math.max(0, bounds.top), bottom = Math.min(innerHeight, bounds.bottom);
  if (right <= left || bottom <= top) return false;
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) return false;
    if (node === element) continue;
    const rect = node.getBoundingClientRect();
    if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) { left = Math.max(left, rect.left); right = Math.min(right, rect.right); }
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) { top = Math.max(top, rect.top); bottom = Math.min(bottom, rect.bottom); }
    if (right <= left || bottom <= top) return false;
  }
  if (Math.max(0, right - left) * Math.max(0, bottom - top) < bounds.width * bounds.height * 0.5) return false;
  const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
  return hit !== null && element.contains(hit);
}

/** 每页仅一个观察器；元素移除取消计时，同展示重绘保留已报状态。 */
export function observeImpressions(root: HTMLElement): () => void {
  const observed = new Map<HTMLElement, Observed>();
  const emitted = new Set<string>();
  let disposed = false;
  function register(element: HTMLElement): Observed {
    let state = observed.get(element);
    if (!state) {
      state = { display: { garmentId: Number(element.dataset.impressionGarment),
        sourceKey: element.dataset.impressionSource || '', viewKey: element.dataset.impressionKey! } };
      observed.set(element, state);
      observer.observe(element);
    }
    return state;
  }
  function emit(state: Observed) {
    if (emitted.has(state.display.viewKey)) return;
    emitted.add(state.display.viewKey);
    trackEvent('garment_impression', state.display);
  }
  function check(element: HTMLElement, state: Observed) {
    if (emitted.has(state.display.viewKey) || !visible(element)) {
      clearTimeout(state.timer);
      state.timer = undefined;
      return;
    }
    if (state.timer !== undefined) return;
    state.timer = setTimeout(() => {
      state.timer = undefined;
      if (!disposed && visible(element)) emit(state);
    }, 1000);
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!(entry.target instanceof HTMLElement)) continue;
      const state = observed.get(entry.target);
      if (state) check(entry.target, state);
    }
  }, { threshold: [0, 0.5, 1] });
  let scanTimer: ReturnType<typeof setTimeout> | undefined;
  let scanFrame = 0;
  let lastScan = 0;
  function runScan() {
    if (disposed) return;
    lastScan = performance.now();
    for (const [element, state] of observed) if (!root.contains(element)) {
      clearTimeout(state.timer);
      observer.unobserve(element);
      observed.delete(element);
    }
    for (const element of root.querySelectorAll<HTMLElement>('[data-impression-garment]')) check(element, register(element));
  }
  function scheduleScan() {
    if (disposed || scanFrame || scanTimer !== undefined) return;
    const elapsed = performance.now() - lastScan;
    if (elapsed >= 150) {
      scanFrame = requestAnimationFrame(() => {
        scanFrame = 0;
        runScan();
      });
    } else {
      scanTimer = setTimeout(() => {
        scanTimer = undefined;
        scanFrame = requestAnimationFrame(() => {
          scanFrame = 0;
          runScan();
        });
      }, 150 - elapsed);
    }
  }
  const mutation = new MutationObserver(scheduleScan);
  mutation.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
  const controller = { click(element: HTMLElement) {
    const state = register(element);
    if (visible(element)) emit(state);
    trackEvent('garment_click', state.display);
  } };
  active = controller;
  document.addEventListener('visibilitychange', scheduleScan);
  root.addEventListener('load', scheduleScan, true);
  root.addEventListener('error', scheduleScan, true);
  window.addEventListener('scroll', scheduleScan, true);
  window.addEventListener('resize', scheduleScan);
  runScan();
  return () => {
    disposed = true;
    if (active === controller) active = null;
    clearTimeout(scanTimer);
    if (scanFrame) cancelAnimationFrame(scanFrame);
    mutation.disconnect();
    observer.disconnect();
    for (const state of observed.values()) clearTimeout(state.timer);
    observed.clear();
    emitted.clear();
    document.removeEventListener('visibilitychange', scheduleScan);
    root.removeEventListener('load', scheduleScan, true);
    root.removeEventListener('error', scheduleScan, true);
    window.removeEventListener('scroll', scheduleScan, true);
    window.removeEventListener('resize', scheduleScan);
  };
}
