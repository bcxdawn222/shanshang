import { mediaUrl } from '../api.js';
import { button, h } from '../dom.js';
import { createBrandDwell, trackEvent } from '../events.js';
import { markGarment, trackGarmentClick } from '../impressions.ts';
import { isBanquet, loadGarments } from '../garments.js';
import { failure, loading, pageShell } from './layout.js';
import { tryonEntry } from './tryon.js';
import { preloadXmaxSdk } from './xmaxSession.ts';
import { ChevronDown, createElement } from 'lucide';
import { createCameraWarmup } from './cameraWarmup.ts';
import { createTryonWardrobe } from './tryonWardrobe.ts';
import { createFlashList } from './flashList.js';
import './catalog.css';
import { registerBrowseControl } from '../voice/controls.ts';
import { L } from '../i18n.ts';

const genderTitle = (key) => ({
  male: L('流行男装', "Men's"),
  female: L('流行女装', "Women's"),
  kid: L('童装', 'Kids'),
})[key];
const GENDER_KEYS = ['male', 'female', 'kid'];
const outfitTypes = () => [
  { key: 'suit', label: L('套装', 'Sets') },
  { key: 'top', label: L('上装', 'Tops') },
  { key: 'bottom', label: L('下装', 'Bottoms') },
];

/**
 * 通用“拉清单 → 筛选 → 渲染”页。filter 是纯函数，每次进入页面都按最新清单重算，
 * 这样返回上一层时数据也是新的（清单本身有 60 秒缓存）。
 */
export function garmentListEntry({ title, subtitle, filter = all => all, load: loadItems = loadGarments,
  ranked = false, sourceKey = '', emptyText = () => L('暂无可试穿的服饰', 'No garments available') }) {
  const wardrobe = createTryonWardrobe();
  let scrollTop = 0, rootScrollTop = 0;
  return {
    render(root, nav) {
      const body = pageShell(root, nav, { title, subtitle });
      const warmup = createCameraWarmup(root);
      let alive = true;
      let loadSeq = 0;
      let loaded = false;
      const load = async (silent = false) => {
        const seq = ++loadSeq;
        if (!silent) loading(body);
        try {
          const items = filter(await loadItems());
          if (!alive || seq !== loadSeq) return;
          const savedBodyTop = loaded ? body.scrollTop : scrollTop;
          const savedRootTop = loaded ? root.scrollTop : rootScrollTop;
          loaded = true;
          wardrobe.retain(new Set(items.map(item => item.id)));
          const emptyMsg = typeof emptyText === 'function' ? emptyText() : emptyText;
          if (!items.length) body.replaceChildren(h('p', { class: 'page-msg' }, emptyMsg));
          else body.replaceChildren(garmentGrid(items, nav, { ranked, sourceKey, warmup, wardrobe }));
          body.scrollTop = savedBodyTop;
          root.scrollTop = savedRootTop;
        } catch (error) {
          if (!alive || seq !== loadSeq || silent) return;
          failure(body, error instanceof TypeError ? L('网络异常，请稍后再试', 'Network error. Please try again.') : error.message, () => void load(false));
        }
      };
      const refresh = () => { void load(loaded); };
      window.addEventListener('shanshang:data-sync', refresh);
      void load();
      return () => {
        scrollTop = body.scrollTop;
        rootScrollTop = root.scrollTop;
        alive = false;
        warmup.dispose();
        window.removeEventListener('shanshang:data-sync', refresh);
      };
    },
  };
}

/** 分类页保留筛选状态，返回时重新读取当前可见服饰。 */
export function browseGender(nav, gender) {
  let selected = 'all', audience = gender, brand = 'all';
  let scrollTop = 0, filtersScrollTop = 0;
  const wardrobe = createTryonWardrobe();
  nav.push({
    render(root, nav2) {
      const body = pageShell(root, nav2, { title: () => genderTitle(gender) });
      const heading = root.querySelector('.page-title h2');
      const warmup = createCameraWarmup(root);
      body.classList.add('catalog-layout');
      const content = h('div', { class: 'catalog-results', id: `outfits-${gender}` });
      const filters = h('aside', { class: 'catalog-filters', 'aria-label': L('服饰筛选', 'Garment Filters') });
      const brandPanel = h('section', { class: 'catalog-brands', id: `brands-${gender}`,
        'aria-label': L('品牌选择', 'Select Brand'), role: 'region', hidden: true });
      let expandedFor = '';
      const arrow = createElement(ChevronDown);
      arrow.setAttribute('aria-hidden', 'true');
      const brandToggle = button([h('span', {}, L('全部品牌', 'All Brands')), arrow], () => {
        expandedFor = expandedFor === 'brands' ? '' : 'brands'; syncPanels();
      }, 'btn catalog-filter catalog-toggle catalog-brand-toggle');
      brandToggle.setAttribute('aria-controls', `brands-${gender}`);
      function syncPanels() {
        brandPanel.hidden = !expandedFor;
        brandToggle.setAttribute('aria-expanded', String(expandedFor === 'brands'));
        brandToggle.setAttribute('aria-pressed', String(brand !== 'all'));
        for (const control of filters.querySelectorAll('.catalog-category-toggle')) {
          control.setAttribute('aria-expanded', String(control.dataset.categoryLabel === expandedFor));
        }
      }
      brandPanel.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          const trigger = filters.querySelector('button[aria-expanded=true]') || brandToggle;
          expandedFor = ''; syncPanels(); trigger.focus();
        }
      });
      let all = [];
      let alive = true;
      function choice(label, pressed, onClick) {
        const icon = createElement(ChevronDown);
        icon.setAttribute('aria-hidden', 'true');
        const control = button([h('span', {}, label), icon], () => {
          expandedFor = expandedFor === label ? '' : label;
          if (pressed) syncPanels();
          else { onClick(); paint(); }
        }, 'btn catalog-filter catalog-toggle catalog-category-toggle');
        control.setAttribute('aria-pressed', String(pressed));
        control.setAttribute('aria-controls', `brands-${gender}`);
        control.dataset.categoryLabel = label;
        return control;
      }
      function paint() {
        const types = outfitTypes();
        heading.textContent = genderTitle(audience) || types.find(type => type.key === selected)?.label || L('全部服饰', 'All Garments');
        /** @type {Map<string, {id: string, name: string, logoUrl: string | null}>} */
        const brands = new Map();
        for (const g of all) {
          const id = String(g.merchantId);
          if (!brands.has(id)) brands.set(id, { id, name: g.brandName || L('未命名品牌', 'Unnamed Brand'),
            logoUrl: typeof g.brandLogoUrl === 'string' && g.brandLogoUrl ? mediaUrl(g.brandLogoUrl) : null });
        }
        const shortGender = { male: L('男装', 'Men'), female: L('女装', 'Women'), kid: L('童装', 'Kids') };
        filters.replaceChildren(
          h('h3', {}, L('品牌', 'Brands')),
          brandToggle,
          h('h3', {}, L('分类', 'Categories')),
          ...GENDER_KEYS.map(key => choice(shortGender[key], audience === key && selected === 'all', () => {
            audience = key; selected = 'all';
          })),
          ...types.map(type => choice(type.label, audience === 'all' && selected === type.key, () => {
            audience = 'all'; selected = type.key;
          })),
        );
        const clearBrand = button(L('全部品牌', 'All Brands'), () => { brand = 'all'; expandedFor = ''; paint(); }, 'btn catalog-brand-card');
        clearBrand.setAttribute('aria-pressed', String(brand === 'all'));
        brandPanel.replaceChildren(clearBrand, ...[...brands.values()].map(item => {
          const missing = h('span', { class: 'catalog-brand-missing', hidden: Boolean(item.logoUrl) }, L('未配置 Logo', 'No Logo'));
          const image = item.logoUrl ? h('img', { src: item.logoUrl, alt: item.name, loading: 'lazy', decoding: 'async' }) : null;
          image?.addEventListener('error', () => {
            image.hidden = true; missing.textContent = L('Logo 暂不可用', 'Logo Unavailable'); missing.hidden = false;
          }, { once: true });
          const control = button([image, missing, h('span', {}, item.name)], () => {
            brand = item.id; expandedFor = ''; paint();
          }, 'btn catalog-brand-card');
          control.setAttribute('aria-label', item.name);
          control.setAttribute('aria-pressed', String(brand === item.id));
          return control;
        }));
        syncPanels();
        const items = all.filter(g => {
          const type = g.setType === 'suit' || g.category === '连衣裙' ? 'suit'
            : /裤|半身裙|短裙|长裙/.test(g.category || '') ? 'bottom' : 'top';
          return (brand === 'all' || String(g.merchantId) === brand) &&
            (audience === 'all' || g.gender === audience) && (selected === 'all' || selected === type);
        });
        content.replaceChildren(garmentGrid(items, nav2, { sourceKey: gender, warmup, wardrobe, availableItems: all }));
      }
      body.append(filters, h('div', { class: 'catalog-main' }, brandPanel, content));
      let loadSeq = 0;
      let loaded = false;
      const load = async (silent = false) => {
        const seq = ++loadSeq;
        if (!silent) loading(content);
        try {
          const garments = await loadGarments();
          if (!alive || seq !== loadSeq) return;
          const savedContentTop = loaded ? content.scrollTop : scrollTop;
          const savedFiltersTop = loaded ? filters.scrollTop : filtersScrollTop;
          loaded = true;
          all = garments;
          wardrobe.retain(new Set(all.map(item => item.id)));
          paint();
          content.scrollTop = savedContentTop;
          filters.scrollTop = savedFiltersTop;
        } catch (error) {
          if (alive && seq === loadSeq && !silent) failure(content, error instanceof TypeError ? L('网络异常，请稍后再试', 'Network error. Please try again.') : error.message, () => void load(false));
        }
      };
      const refresh = () => { void load(loaded); };
      window.addEventListener('shanshang:data-sync', refresh);
      void load();
      return () => {
        scrollTop = content.scrollTop;
        filtersScrollTop = filters.scrollTop;
        alive = false;
        warmup.dispose();
        window.removeEventListener('shanshang:data-sync', refresh);
      };
    },
  });
}

/** 宴会时装：场景含“宴会”，直接进入服饰网格 */
export function browseBanquet(nav) {
  nav.push(
    garmentListEntry({
      title: () => L('宴会时装', 'Evening & Gala'),
      subtitle: () => L('点击服饰开始试穿', 'Tap an item to try on'),
      filter: (all) => all.filter(isBanquet),
    }),
  );
}

/** 分类选衣进入的这次试穿记录品牌停留；cleanup 时结束计时。 */
function withDwell(entry, dwell) {
  return {
    ...entry,
    render(root, nav) {
      dwell.enter();
      const cleanup = entry.render(root, nav);
      return () => {
        try {
          if (typeof cleanup === 'function') cleanup();
        } finally {
          dwell.leave();
        }
      };
    },
  };
}

/** 手点和受控入口共用完整衣柜交接，移出与清空仍使用同一个选择集。 */
export function enterGarmentTryon(nav, availableItems, garmentId, { sourceKey = '', warmup = null,
  wardrobe = createTryonWardrobe(), sequence = false } = {}) {
  const garment = availableItems.find(item => item.id === garmentId);
  if (!garment) throw new Error(L('服饰已不可用', 'Garment unavailable'));
  wardrobe.add(garment.id);
  const selectedItems = availableItems.filter(item => wardrobe.has(item.id));
  const entry = tryonEntry(selectedItems, garment.id, sourceKey, warmup ? warmup.take() : null, wardrobe, sequence);
  if (GENDER_KEYS.includes(sourceKey)) {
    trackEvent('brand_click', { merchantId: garment.merchantId });
    nav.push(withDwell(entry, createBrandDwell(garment.merchantId)));
  } else nav.push(entry);
}

/** 首页没有目录实例时，在切页之后接过首页已释放的预热相机。 */
export function enterHomeTryon(nav, items, garmentId) {
  const wardrobe = createTryonWardrobe();
  wardrobe.add(garmentId);
  nav.push({
    fullscreen: true,
    render(root, innerNav) {
      const warmup = createCameraWarmup(root, false);
      const cleanup = tryonEntry(items.filter(item => wardrobe.has(item.id)), garmentId, 'voice',
        warmup.take(), wardrobe, false).render(root, innerNav);
      return () => { cleanup?.(); warmup.dispose(); };
    },
  });
}

/** 服饰图片可直接试穿；加入只改变本次选择，侧栏展示已选服饰。 */
export function garmentGrid(items, nav, { ranked = false, sourceKey = ranked ? 'hot' : '', warmup = null,
  wardrobe = createTryonWardrobe(), availableItems = items } = {}) {
  if (items.length) void preloadXmaxSdk().catch(error => console.warn('[tryon] SDK代码预载失败', error));
  const choices = new Map();
  const cards = new Map();
  const selection = createFlashList({ wardrobe, availableItems, onChange: syncChoices,
    onStart: g => open(g, true) });
  function open(g, sequence = false) {
    const card = cards.get(g.id);
    if (card) trackGarmentClick(card);
    enterGarmentTryon(nav, availableItems, g.id, { sourceKey, warmup, wardrobe, sequence });
  }
  function syncChoices() {
    for (const [id, control] of choices) {
      control.textContent = wardrobe.has(id) ? L('移出列表', 'Remove') : L('加入列表', 'Add');
      control.setAttribute('aria-pressed', String(wardrobe.has(id)));
    }
    selection.refresh();
  }
  const grid = h(
    'div',
    { class: 'garment-grid' },
    items.map((g, i) => {
      const content = [
        h('img', { class: 'garment-img', src: mediaUrl(g.imagePath), alt: '', loading: 'lazy', draggable: 'false' }),
        ranked && Number.isFinite(Number(g.tryonCount))
          ? h('span', { class: 'garment-count' }, L(`${Number(g.tryonCount)} 次试穿`, `${Number(g.tryonCount)} try-ons`))
          : null,
        g.discountText ? h('span', { class: 'garment-discount' }, g.discountText) : null,
        ranked ? h('span', { class: `garment-rank${i < 3 ? ' top' : ''}` }, `TOP ${i + 1}`) : null,
      ];
      const add = button(L('加入列表', 'Add'), () => {
        if (wardrobe.has(g.id)) wardrobe.remove(g.id);
        else wardrobe.add(g.id);
        syncChoices();
      }, 'btn garment-add');
      choices.set(g.id, add);
      const preview = button(content, () => open(g), 'btn garment-preview');
      preview.setAttribute('aria-label', L(`试穿第 ${i + 1} 件服饰`, `Try on item ${i + 1}`));
      const card = h('div', { class: 'garment-card wardrobe-card' },
        preview,
        h('div', { class: 'garment-actions' }, add, button(L('立即试穿', 'Try On'), () => open(g), 'btn garment-try')));
      cards.set(g.id, card);
      return markGarment(card, g.id, sourceKey);
    }),
  );
  syncChoices();
  const root = h('div', { class: 'garment-selection' },
    items.length ? grid : h('p', { class: 'page-msg' }, L('暂无符合条件的服饰', 'No matching garments found')), selection.panel);
  if (import.meta.env.VITE_PRODUCT_EDITION !== 'buyout') registerBrowseControl({
    root, visibleGarmentIds: () => items.slice(0, 12).map(item => item.id),
    enter: id => open(items.find(item => item.id === id)),
  });
  return root;
}
