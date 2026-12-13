import { Maximize2, Minus, createElement } from 'lucide';
import { mediaUrl } from '../api.js';
import { button, h } from '../dom.js';
import type { CharacterFloatingAd } from '../../../../packages/shared/src/consumer.ts';

const VIDEO_FALLBACK_MS = 5 * 60_000;
const FAIL_SKIP_MS = 1000;
const MARGIN = 12;

export interface CharacterAdFloat {
  update(items: CharacterFloatingAd[]): void;
  setHidden(hidden: boolean): void;
  dispose(): void;
}

/** 角色体验广告浮窗：支持图片/视频自动轮播、拖动定位、收起为胶囊，无素材时完全隐藏。 */
export function createCharacterAdFloat(root: HTMLElement, initialItems: CharacterFloatingAd[] = []): CharacterAdFloat {
  let items: CharacterFloatingAd[] = [];
  let index = 0;
  let failures = 0;
  let timer: number | undefined;
  let token = 0;
  let disposed = false;
  let externallyHidden = false;
  let collapsed = false;
  let customPosition: { x: number; y: number } | null = null;
  let drag: { id: number; startX: number; startY: number; originLeft: number; originTop: number; moved: boolean } | null = null;
  let suppressClick = false;
  let currentVideo: HTMLVideoElement | null = null;
  let lastSignature = '';

  const icon = (node: Parameters<typeof createElement>[0]) => {
    const el = createElement(node);
    el.setAttribute('aria-hidden', 'true');
    return el;
  };
  const badge = h('span', { class: 'character-ad-float-badge' }, '广告');
  const counter = h('span', { class: 'character-ad-float-index' });
  const collapseBtn = button(icon(Minus), () => {
    setCollapsed(true);
  }, 'btn character-ad-float-toggle');
  collapseBtn.setAttribute('aria-label', '收起广告浮窗');
  collapseBtn.title = '收起广告浮窗';

  const expandBtn = button([icon(Maximize2), h('span', {}, '广告')], () => {
    setCollapsed(false);
  }, 'btn character-ad-float-pill');
  expandBtn.setAttribute('aria-label', '展开广告浮窗');
  expandBtn.title = '展开广告浮窗';
  expandBtn.hidden = true;

  const head = h('div', { class: 'character-ad-float-head' }, badge, counter, collapseBtn);
  const media = h('div', { class: 'character-ad-float-media' });
  const caption = h('p', { class: 'character-ad-float-title' });
  const card = h('div', { class: 'character-ad-float-card' }, head, media, caption);
  const panel = h('aside', { class: 'character-ad-float', 'aria-label': '角色体验广告浮窗', hidden: true }, card, expandBtn);
  root.append(panel);

  function clearTimer() {
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
  }

  function clearMedia() {
    if (currentVideo) {
      currentVideo.pause();
      currentVideo.removeAttribute('src');
      currentVideo.load();
      currentVideo = null;
    }
    media.replaceChildren();
  }

  function clampPosition(left: number, top: number) {
    const rect = panel.getBoundingClientRect();
    const width = rect.width || 240;
    const height = rect.height || 180;
    const maxX = Math.max(MARGIN, window.innerWidth - width - MARGIN);
    const maxY = Math.max(MARGIN, window.innerHeight - height - MARGIN);
    return {
      x: Math.max(MARGIN, Math.min(maxX, left)),
      y: Math.max(MARGIN, Math.min(maxY, top)),
    };
  }

  function applyPosition() {
    if (!customPosition) return;
    const clamped = clampPosition(customPosition.x, customPosition.y);
    customPosition = clamped;
    panel.style.left = `${clamped.x}px`;
    panel.style.top = `${clamped.y}px`;
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
  }

  function shouldRun() {
    return !disposed && !externallyHidden && items.length > 0 && failures < items.length;
  }

  function syncVisibility() {
    const visible = shouldRun();
    panel.hidden = !visible;
    if (!visible) {
      clearTimer();
      clearMedia();
      return;
    }
    panel.classList.toggle('is-collapsed', collapsed);
    card.hidden = collapsed;
    expandBtn.hidden = !collapsed;
    if (collapsed) {
      clearTimer();
      currentVideo?.pause();
    }
    if (customPosition) requestAnimationFrame(applyPosition);
  }

  function setCollapsed(next: boolean) {
    if (collapsed === next) return;
    collapsed = next;
    syncVisibility();
    if (!collapsed && shouldRun()) renderCurrent();
  }

  function advance() {
    if (!shouldRun() || collapsed) return;
    if (items.length <= 1) return;
    index = (index + 1) % items.length;
    renderCurrent();
  }

  function renderCurrent() {
    clearTimer();
    clearMedia();
    if (!shouldRun() || collapsed || document.hidden) return;
    const item = items[index];
    if (!item) return;
    const my = ++token;
    counter.textContent = `${index + 1} / ${items.length}`;
    counter.hidden = items.length <= 1;
    caption.textContent = item.name;
    caption.hidden = !item.name;
    const src = mediaUrl(item.url);

    if (item.type === 'video') {
      const video = document.createElement('video');
      video.className = 'character-ad-float-video';
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.loop = items.length === 1;
      video.preload = 'auto';
      video.setAttribute('muted', '');
      video.setAttribute('playsinline', '');
      video.setAttribute('disablepictureinpicture', '');
      video.setAttribute('aria-label', item.name);
      currentVideo = video;
      media.append(video);
      video.addEventListener('playing', () => {
        if (my === token) failures = 0;
      }, { once: true });
      video.addEventListener('ended', () => {
        if (my === token && items.length > 1) advance();
      });
      video.addEventListener('error', () => {
        if (disposed || my !== token) return;
        failures += 1;
        clearTimer();
        if (failures >= items.length) { syncVisibility(); return; }
        timer = window.setTimeout(advance, FAIL_SKIP_MS);
      }, { once: true });
      video.src = src;
      void video.play().catch(() => {
        // 某些受限环境下忽略自动播放 Promise 拒绝；若无法解码将由 error 或兜底超时处理。
      });
      if (items.length > 1) {
        timer = window.setTimeout(() => {
          if (my === token) advance();
        }, VIDEO_FALLBACK_MS);
      }
      return;
    }

    const img = h('img', {
      class: 'character-ad-float-image',
      src,
      alt: item.name,
      draggable: 'false',
    });
    img.addEventListener('load', () => {
      if (my === token) failures = 0;
    }, { once: true });
    img.addEventListener('error', () => {
      if (disposed || my !== token) return;
      failures += 1;
      if (failures >= items.length) { syncVisibility(); return; }
      clearTimer();
      timer = window.setTimeout(advance, FAIL_SKIP_MS);
    }, { once: true });
    media.append(img);
    if (items.length > 1) {
      timer = window.setTimeout(() => {
        if (my === token) advance();
      }, item.seconds * 1000);
    }
  }

  function bindDrag(handle: HTMLElement, skipButtons: boolean) {
    handle.addEventListener('pointerdown', (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0) return;
      if (skipButtons && event.target instanceof Element && event.target.closest('button')) return;
      suppressClick = false;
      const rect = panel.getBoundingClientRect();
      drag = {
        id: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originLeft: rect.left,
        originTop: rect.top,
        moved: false,
      };
      handle.setPointerCapture(event.pointerId);
    }, true);

    handle.addEventListener('pointermove', (event: PointerEvent) => {
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (Math.hypot(dx, dy) > 4) drag.moved = true;
      if (!drag.moved) return;
      event.preventDefault();
      customPosition = clampPosition(drag.originLeft + dx, drag.originTop + dy);
      applyPosition();
    });

    const finishDrag = (event: PointerEvent) => {
      if (!drag || drag.id !== event.pointerId) return;
      const moved = drag.moved;
      drag = null;
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
      if (moved) {
        suppressClick = true;
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    handle.addEventListener('pointerup', finishDrag, true);
    handle.addEventListener('pointercancel', finishDrag, true);
    handle.addEventListener('click', (event: MouseEvent) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }
  expandBtn.style.touchAction = 'none';
  bindDrag(head, true);
  bindDrag(expandBtn, false);

  const onResize = () => {
    if (customPosition) applyPosition();
  };
  const onVisibility = () => {
    if (disposed) return;
    if (document.hidden) {
      clearTimer();
      currentVideo?.pause();
    } else if (shouldRun() && !collapsed) {
      if (currentVideo) {
        void currentVideo.play().catch(() => {});
        if (items.length > 1 && timer === undefined) {
          const my = token;
          timer = window.setTimeout(() => {
            if (my === token) advance();
          }, VIDEO_FALLBACK_MS);
        }
      } else renderCurrent();
    }
  };
  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', onVisibility);

  function update(nextItems: CharacterFloatingAd[]) {
    if (disposed) return;
    const signature = JSON.stringify(nextItems.map(i => [i.id, i.type, i.url, i.seconds, i.sort, i.name]));
    if (signature === lastSignature && failures < items.length && !panel.hidden === shouldRun()) return;
    lastSignature = signature;
    items = [...nextItems];
    index = 0;
    failures = 0;
    syncVisibility();
    if (shouldRun() && !collapsed) renderCurrent();
  }

  update(initialItems);

  return {
    update,
    setHidden(hidden: boolean) {
      if (disposed || externallyHidden === hidden) return;
      externallyHidden = hidden;
      syncVisibility();
      if (!hidden && shouldRun() && !collapsed) renderCurrent();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      token += 1;
      clearTimer();
      clearMedia();
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      panel.remove();
    },
  };
}
