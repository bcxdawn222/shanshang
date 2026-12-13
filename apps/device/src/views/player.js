import { loadIdentity, logoSrc } from '../api.js';
import { getDeviceConfig, getIdleAdSettings } from '../config.js';
import { h } from '../dom.js';
import { getPlaylist, mediaSource } from '../playlist.js';
import { startDeviceSession } from '../session.js';
import { L } from '../i18n.ts';

/**
 * 待机播放页：视频 / 图片混排按顺序循环，两个图层交替淡入。
 *   图片停留 seconds 秒；视频按本机广告音量自动播放，播完即切。
 *   素材优先读 Cache Storage（断网可播），列表变化（version 不同）时从头播新列表。
 *   有素材时铺满屏幕；列表为空或素材全部加载失败时保留品牌栏，广告区留空并定时重试。
 * 触摸屏幕立即回到首页；离开时开启新的设备会话。本页不连接摄像头。
 */
const FADE_MS = 800;
const LOAD_TIMEOUT_MS = 20_000;
const VIDEO_MAX_MS = 30 * 60_000; // 视频卡住不触发 ended 时的兜底
const FAIL_GAP_MS = 1000;
const STANDBY_CHECK_MS = 30_000;

let active = false;

/** 供空闲计时判断：已经在播放页就不重复进入 */
export const isPlayerActive = () => active;

function withTimeout(promise, ms) {
  let t = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      t = setTimeout(() => reject(new Error('加载超时')), ms);
    }),
  ]).finally(() => clearTimeout(t));
}

function loadImage(slot, src) {
  const img = h('img', { class: 'player-media', alt: '', draggable: 'false' });
  img.src = src;
  slot.append(img);
  return withTimeout(img.decode(), LOAD_TIMEOUT_MS).then(() => img);
}

function loadVideo(slot, src, volume) {
  const video = document.createElement('video');
  video.className = 'player-media';
  video.volume = volume / 100;
  video.muted = volume === 0;
  video.playsInline = true;
  video.preload = 'auto';
  video.setAttribute('playsinline', '');
  video.setAttribute('disablepictureinpicture', '');
  slot.append(video);
  const ready = new Promise((resolve, reject) => {
    video.addEventListener('canplay', resolve, { once: true });
    video.addEventListener('error', () => reject(new Error('视频无法播放')), { once: true });
  });
  video.src = src;
  return withTimeout(ready.then(async () => {
    try {
      await video.play();
    } catch (error) {
      // 普通浏览器可能禁止有声自动播放，此时保留画面轮播。
      if (error?.name !== 'NotAllowedError' || video.muted) throw error;
      video.muted = true;
      await video.play();
    }
  }), LOAD_TIMEOUT_MS).then(() => video);
}

export const playerEntry = {
  fullscreen: true,
  render(root, nav) {
    active = true;
    let disposed = false;
    let list = getPlaylist();
    let index = -1;
    let failures = 0;
    let front = 0;
    let token = 0;
    let timer = null;
    let waitingForPlaylist = false;

    const slots = [h('div', { class: 'player-slot' }), h('div', { class: 'player-slot' })];
    const revokes = [null, null];
    const cfg = getDeviceConfig();
    const identity = loadIdentity();
    const { volume } = getIdleAdSettings(identity?.shellCode || identity?.code || '');
    const start = h('button', { class: 'player-start', type: 'button' }, L('触摸屏幕，开始实时试穿', 'Touch screen to start live try-on'));
    const header = h(
      'header',
      { class: 'player-header' },
      h('div', { class: 'player-brand' },
        h('img', { src: logoSrc(cfg.logoUrl), alt: '', draggable: 'false' }),
        h('span', { class: 'player-name' }, cfg.platformName),
      ),
      start,
    );
    const stage = h('section', { class: 'player', 'aria-label': L('待机播放', 'Standby Showcase') },
      header, h('div', { class: 'player-ads' }, slots),
    );
    root.append(stage);

    // 等完整 click 再切页，避免触屏产生的 click 落到刚打开的首页入口。
    const exit = () => nav.home();
    stage.addEventListener('click', exit);

    function clearSlot(i) {
      for (const v of slots[i].querySelectorAll('video')) {
        v.pause();
        v.removeAttribute('src');
        v.load();
      }
      slots[i].replaceChildren();
      revokes[i]?.();
      revokes[i] = null;
    }

    function showStandby() {
      waitingForPlaylist = true;
      clearTimeout(timer);
      token += 1;
      slots.forEach((slot, i) => {
        slot.classList.remove('show');
        clearSlot(i);
      });
      timer = setTimeout(restart, STANDBY_CHECK_MS);
    }

    function restart() {
      if (disposed) return;
      list = getPlaylist();
      index = -1;
      failures = 0;
      void next();
    }

    async function next() {
      if (disposed) return;
      clearTimeout(timer);
      const latest = getPlaylist();
      if (latest.version !== list.version) {
        list = latest;
        index = -1;
        failures = 0;
      }
      if (!list.items.length || failures >= list.items.length) return showStandby();

      waitingForPlaylist = false;
      index = (index + 1) % list.items.length;
      const item = list.items[index];
      const my = ++token;
      const back = 1 - front;
      clearSlot(back);
      try {
        const source = await mediaSource(item);
        if (disposed || my !== token) return source.revoke();
        revokes[back] = source.revoke;
        const el =
          item.type === 'video' ? await loadVideo(slots[back], source.src, volume) : await loadImage(slots[back], source.src);
        if (disposed || my !== token) return;

        slots[back].classList.add('show');
        slots[front].classList.remove('show');
        const old = front;
        front = back;
        setTimeout(() => {
          if (!disposed && my === token) clearSlot(old);
        }, FADE_MS);
        failures = 0;

        if (item.type === 'image') {
          timer = setTimeout(next, item.seconds * 1000);
        } else {
          const done = () => {
            if (my !== token) return;
            el.pause();
            void next();
          };
          el.addEventListener('ended', done, { once: true });
          el.addEventListener('error', done, { once: true });
          timer = setTimeout(done, VIDEO_MAX_MS);
        }
      } catch (error) {
        if (disposed || my !== token) return;
        console.warn('[player] 素材播放失败，跳过', item.assetId, error?.message || error);
        clearSlot(back);
        failures += 1;
        timer = setTimeout(next, FAIL_GAP_MS);
      }
    }

    void next();
    // 进入时顺带刷新一次列表；当前在待机画面而新列表有内容就立即开播
    const onSync = () => { if (!disposed && waitingForPlaylist && getPlaylist().items.length) restart(); };
    window.addEventListener('shanshang:data-sync', onSync);
    window.dispatchEvent(new Event('shanshang:sync-request'));

    return () => {
      disposed = true;
      window.removeEventListener('shanshang:data-sync', onSync);
      active = false;
      token += 1;
      clearTimeout(timer);
      stage.removeEventListener('click', exit);
      clearSlot(0);
      clearSlot(1);
      startDeviceSession();
    };
  },
};
