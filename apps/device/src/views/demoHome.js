import { button, h } from '../dom.js';
import { loadGarments } from '../garments.js';
import { garmentListEntry } from './browse.js';
import { createDeviceSettings } from './deviceSettings.ts';
import './demoHome.css';
import { isBuyout } from '../edition.ts';
import { isEn, L, toggleLocale } from '../i18n.ts';
import { Phone, Settings, Shirt, createElement } from 'lucide';
import { preloadXmaxSdk } from './xmaxSession.ts';
import { createCameraWarmup } from './cameraWarmup.ts';
import { openContactUs } from './contactUs.ts';

const PHOTOS = import.meta.glob('../assets/home-photos/*.{jpg,webp,gif}', {
  eager: true, query: '?url', import: 'default',
});

function featuredEntry() {
  return garmentListEntry({
    title: () => L('精选试穿', 'Featured Try-On'),
    load: () => loadGarments({ force: true }),
    emptyText: () => L('暂无可试穿服饰，请确认已上架且商家积分余额充足', 'No garments available right now. Please check catalog availability.'),
  });
}

export function renderDemoHome(root, nav, entries, { demo = true } = {}) {
  const warmup = createCameraWarmup(root, false);
  // 首页预热摄像头并预载代码，不创建生成会话。
  const preload = window.requestIdleCallback(() => {
    void preloadXmaxSdk().catch(error => console.warn('[tryon] SDK代码预载失败', error));
  });
  const settings = createDeviceSettings(nav, warmup);
  const icon = node => {
    const element = createElement(node);
    element.setAttribute('aria-hidden', 'true');
    return element;
  };
  function tile(entry) {
    const image = h('img', {
      src: ['gif', 'webp', 'jpg'].map(ext => PHOTOS[`../assets/home-photos/${entry.photo}.${ext}`]).find(Boolean), alt: '',
      width: 720, height: 720, draggable: false, decoding: 'async',
    });
    const picture = h('span', { class: 'demo-picture', 'aria-hidden': 'true' }, image);
    image.addEventListener('error', () => {
      image.hidden = true;
      picture.classList.add('is-unavailable');
    }, { once: true });
    const element = button([picture, h('span', { class: 'demo-label' }, entry.label)],
      () => entry.open(nav), 'btn demo-cover');
    element.dataset.entryKey = entry.key;
    return element;
  }
  const headingTitle = h('h1', { 'data-maintenance-trigger': 'true' },
    isBuyout ? L('随心穿搭 · 买断款', 'Style Studio · Buyout') : L('随心穿搭', 'Style Studio'));
  const tapTimes = [];
  const onTitleTap = () => {
    const nowMs = Date.now();
    while (tapTimes.length && nowMs - tapTimes[0] > 2500) tapTimes.shift();
    tapTimes.push(nowMs);
    if (tapTimes.length >= 5) {
      tapTimes.length = 0;
      settings.openWithGate();
    }
  };
  headingTitle.addEventListener('click', onTitleTap);
  // 每日休眠时黑层盖住首页，黑层上连点 5 次走同一个维护入口
  const onMaintenance = () => settings.openWithGate();
  window.addEventListener('shanshang:open-maintenance', onMaintenance);
  const contactBtn = !isBuyout
    ? button([icon(Phone), h('span', {}, L('联系我们', 'Contact Us'))], () => openContactUs(nav), 'btn demo-featured demo-home-contact')
    : null;
  const settingsBtn = button(icon(Settings), () => settings.openWithGate(), 'btn demo-featured device-settings-open');
  settingsBtn.setAttribute('aria-label', L('设置', 'Settings'));
  settingsBtn.setAttribute('title', L('设置', 'Settings'));
  const langBtn = button(isEn() ? 'ZH' : 'EN', () => toggleLocale(), 'btn demo-featured demo-home-lang');
  langBtn.setAttribute('aria-label', isEn() ? 'Switch to Chinese' : '切换为英文');
  const secondaryEntries = entries.slice(6);
  const secondaryClass = `demo-secondary-grid${secondaryEntries.length === 4 ? ' is-cols-4' : secondaryEntries.length === 2 ? ' is-cols-2' : ''}`;
  root.append(h('div', { class: 'demo-home' },
    h('div', { class: 'demo-home-content' },
      h('header', { class: 'demo-heading' }, headingTitle,
        h('div', { class: 'demo-home-tools' },
          button([icon(Shirt), L('精选试穿', 'Featured Try-On')], () => nav.push(featuredEntry()), 'btn demo-featured'),
          h('div', { class: 'demo-home-tools-right' }, contactBtn, settingsBtn, langBtn))),
      h('nav', { class: 'demo-cover-grid', 'aria-label': L('穿搭与趣味玩法', 'Style & Discovery') }, entries.slice(0, 6).map(tile)),
      h('nav', { class: secondaryClass, 'aria-label': L('更多精选', 'More Experiences') }, secondaryEntries.map(tile)),
    ),
  ), ...settings.layers);
  document.body.classList.add('is-demo-home', 'demo-experience');
  return () => {
    headingTitle.removeEventListener('click', onTitleTap);
    window.removeEventListener('shanshang:open-maintenance', onMaintenance);
    window.cancelIdleCallback(preload);
    warmup.dispose();
    settings.dispose();
    document.body.classList.remove('is-demo-home');
  };
}
