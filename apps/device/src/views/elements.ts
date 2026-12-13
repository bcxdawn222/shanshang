import { matchWheel, seededRng } from '@shanshang/shared';
import { button, h } from '../dom.js';
import { colorHex, todayStr } from '../fun.js';
import { loadGarments } from '../garments.js';
import { garmentGrid } from './browse.js';
import { genderLabel, genderOptions, isShort, pickGrid, runAsync, shortText } from './funKit.js';
import { pageShell } from './layout.js';
import { L, trColor } from '../i18n.ts';

interface Entry {
  render(root: HTMLElement, nav: Navigation): void | (() => void);
}
interface Navigation {
  push(entry: Entry): void;
  back(): void;
}
interface ElementPalette {
  name: string;
  enName: string;
  colors: readonly [string, string];
  advice: string;
  enAdvice: string;
}
const PALETTES: readonly ElementPalette[] = [
  { name: '金', enName: 'Metal', colors: ['白色', '灰色'], advice: '用利落线条和干净留白，穿出从容感。', enAdvice: 'Clean tailoring and crisp neutrals bring effortless calm.' },
  { name: '木', enName: 'Wood', colors: ['绿色', '米色'], advice: '一抹自然色，让今天的搭配轻松生长。', enAdvice: 'Fresh botanical hues bring natural ease to your look.' },
  { name: '水', enName: 'Water', colors: ['蓝色', '黑色'], advice: '清爽蓝调与经典黑，留一点自由流动的空间。', enAdvice: 'Cool blues and classic black create fluid sophistication.' },
  { name: '火', enName: 'Fire', colors: ['红色', '粉色'], advice: '把暖色留给细节，带着好心情出发。', enAdvice: 'Warm accents lift your energy and frame the whole look.' },
  { name: '土', enName: 'Earth', colors: ['黄色', '棕色'], advice: '柔和大地色，搭出安定而舒展的日常。', enAdvice: 'Soft earth tones deliver grounded, relaxed elegance.' },
];
const WISHES = [
  { key: 'mood', label: '好心情', enLabel: 'Good Mood', sub: '给日常一点新鲜感', enSub: 'Add a fresh spark to your day' },
  { key: 'focus', label: '专注力', enLabel: 'Sharp Focus', sub: '从容进入今天的节奏', enSub: 'Step into your flow with ease' },
  { key: 'friends', label: '好人缘', enLabel: 'Warm Vibe', sub: '自在相见，轻松表达', enSub: 'Approachable and expressive' },
  { key: 'inspiration', label: '新灵感', enLabel: 'Fresh Ideas', sub: '试试不一样的自己', enSub: 'Try a bold new version of you' },
] as const;
type Wish = typeof WISHES[number];

export function fortuneModes(active: 'zodiac' | 'elements', onSwitch: () => void): HTMLElement {
  return h('div', { class: 'fortune-modes', role: 'tablist', 'aria-label': L('穿搭玩法', 'Style Modes') },
    ...(['zodiac', 'elements'] as const).map((key, index) => {
      const tab = button(index === 0 ? L('星座运势', 'Zodiac Fortune') : L('五行穿搭', 'Five Elements'), () => {
        if (key !== active) onSwitch();
      }, 'btn fortune-mode');
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(active === key));
      tab.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          if (key !== active) onSwitch();
        }
      });
      return tab;
    }));
}

export function openElements(nav: Navigation): void {
  nav.push({
    render(root, nav2) {
      const body = pageShell(root, nav2, {
        title: () => L('五行穿搭', 'Five Elements'),
        subtitle: () => L('今天想给自己一点什么？', 'What vibe are you dressing for today?'),
      });
      body.append(fortuneModes('elements', () => nav2.back()),
        pickGrid(WISHES.map(wish => ({
          label: L(wish.label, wish.enLabel),
          sub: L(wish.sub, wish.enSub),
          onTap: () => pickGender(nav2, wish),
        })), 2));
    },
  });
}

function pickGender(nav: Navigation, wish: Wish): void {
  nav.push({
    render(root, nav2) {
      const body = pageShell(root, nav2, {
        title: () => L('五行穿搭', 'Five Elements'),
        subtitle: () => `${L(wish.label, wish.enLabel)} · ${L('为谁挑选？', 'Who is this for?')}`,
      });
      body.append(pickGrid(genderOptions().map(option => ({
        ...option, onTap: () => nav2.push(resultEntry(wish, option.key)),
      })), 3));
    },
  });
}

function resultEntry(wish: Wish, gender: string): Entry {
  return {
    render(root, nav) {
      const body = pageShell(root, nav, {
        title: () => L('今日五行穿搭', "Today's Element Palette"),
        subtitle: () => `${L(wish.label, wish.enLabel)} · ${genderLabel(gender)}`,
      });
      return runAsync(body, async () => {
        const date = todayStr();
        const rng = seededRng(date, wish.key, 'five-elements');
        const palette = PALETTES[Math.floor(rng() * PALETTES.length)];
        const all = await loadGarments();
        const items = matchWheel(all, { color: palette.colors[0] }, {
          gender, rng: seededRng(date, wish.key, gender, 'element-garments'), count: 3,
        });
        return { date, palette, items };
      }, ({ date, palette, items }) => {
        const swatches = palette.colors.map(color => {
          const swatch = h('span', { class: 'fortune-swatch', 'aria-hidden': 'true' });
          swatch.style.background = colorHex(color) || 'var(--accent-solid)';
          return h('span', { class: 'element-color' }, swatch, h('span', {}, trColor(color)));
        });
        body.replaceChildren(
          h('section', { class: 'fortune-card element-result' },
            h('p', { class: 'fortune-date' }, date),
            h('p', { class: 'fortune-zodiac' }, L(`今日五行 · ${palette.name}`, `Element · ${palette.enName}`)),
            h('div', { class: 'element-colors' }, swatches),
            h('p', { class: 'fortune-text' }, L(palette.advice, palette.enAdvice)),
            h('p', { class: 'fortune-date' }, L('趣味配色灵感', 'Color Styling Inspiration'))),
          items.length
            ? h('p', { class: 'fun-section-title' }, isShort(items) ? shortText() : L('今日穿搭 · 点击试穿', "Today's Looks · Tap to try on"))
            : h('p', { class: 'page-msg' }, L(`暂无可推荐的${genderLabel(gender)}服饰`, `No ${genderLabel(gender)} outfits available right now`)),
          items.length ? garmentGrid(items, nav, { sourceKey: 'fun' }) : null);
      });
    },
  };
}
