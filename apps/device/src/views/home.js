import { browseGender } from './browse.js';
import { browseHot } from './topics.js';
import { openConsumer } from './consumerCatalog.ts';
import { openFortune } from './fortune.js';
import { openRecommend } from './recommend.js';
import { openZodiac } from './zodiac.js';
import { renderDemoHome } from './demoHome.js';
import { loadIdentity } from '../api.js';
import { isHomeSizingVisible } from '../config.js';
import { isBuyout } from '../edition.ts';
import { L } from '../i18n.ts';
import { toast } from '../dom.js';

function baseEntries() {
  return [
    { key: 'male', label: L('流行男装', "Men's"), photo: 'male', open: (nav) => browseGender(nav, 'male') },
    { key: 'female', label: L('流行女装', "Women's"), photo: 'female', open: (nav) => browseGender(nav, 'female') },
    { key: 'kid', label: L('童装', 'Kids'), photo: 'kid', open: (nav) => browseGender(nav, 'kid') },
    { key: 'fortune', label: L('运势穿搭', 'Fortune Style'), photo: 'zodiac', open: openFortune },
    { key: 'hot', label: L('热门榜', 'Trending'), photo: 'hot', open: browseHot },
    { key: 'ai', label: L('AI智趣推荐', 'AI Stylist'), photo: 'ai', open: openRecommend },
    { key: 'zodiac', label: L('星座轮盘', 'Zodiac Wheel'), photo: 'zodiac-wheel', open: openZodiac },
    { key: 'drama', label: L('角色体验', 'Role Play'), photo: 'drama', open: (nav) => openConsumer(nav, 'character') },
    { key: 'ads', label: L('线上款式', 'Online Styles'), photo: 'ads', open: (nav) => openConsumer(nav, 'online') },
  ];
}

function sizingEntry() {
  return {
    key: 'sizing',
    label: L('体型尺码 · Coming Soon', 'Body & Size · Coming Soon'),
    photo: 'sizing',
    open: () => toast(L('体型尺码暂未开放 · Coming Soon', 'Body & Size · Coming Soon')),
  };
}

function currentDeviceCode() {
  const id = loadIdentity();
  return id?.shellCode || id?.code || '';
}

function buildEntries() {
  const all = baseEntries();
  const base = isBuyout ? all.filter(entry => !['drama', 'ads'].includes(entry.key)) : all;
  return isHomeSizingVisible(currentDeviceCode()) ? [...base, sizingEntry()] : base;
}

export const homeEntry = {
  render(root, nav) {
    const demo = (new URLSearchParams(location.search).get('home') ?? import.meta.env.VITE_DEVICE_HOME) === 'demo';
    let lastSizingEnabled = isHomeSizingVisible(currentDeviceCode());
    let cleanup = renderDemoHome(root, nav, buildEntries(), { demo });

    const onSizingChange = () => {
      const next = isHomeSizingVisible(currentDeviceCode());
      if (next === lastSizingEnabled) return;
      if (document.querySelector('.glass-modal:not([hidden])')) return;
      lastSizingEnabled = next;
      cleanup?.();
      root.replaceChildren();
      cleanup = renderDemoHome(root, nav, buildEntries(), { demo });
    };
    window.addEventListener('shanshang:data-sync', onSizingChange);
    window.addEventListener('shanshang:sizing-toggle', onSizingChange);

    return () => {
      window.removeEventListener('shanshang:data-sync', onSizingChange);
      window.removeEventListener('shanshang:sizing-toggle', onSizingChange);
      cleanup?.();
    };
  },
};
