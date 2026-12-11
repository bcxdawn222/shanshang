import { fortune, matchWheel, seededRng } from '@shanshang/shared';
import { h } from '../dom.js';
import { colorHex, loadFunConfig, todayStr } from '../fun.js';
import { loadGarments } from '../garments.js';
import { garmentGrid } from './browse.js';
import { genderLabel, genderOptions, isShort, pickGrid, runAsync, shortText, starText } from './funKit.js';
import { pageShell } from './layout.js';
import { fortuneModes, openElements } from './elements.ts';
import { L, formatMonth, formatMonthDay, trColor, trZodiac } from '../i18n.ts';

/**
 * 运势穿搭（FUN-04、FUN-05）：选月 → 选日 → 选男/女/童 → 今日运势卡 + 3 件推荐。
 * 生日只在页面闭包里，不写 localStorage、不上报。同一生日同一天结果相同（shared/fortune）。
 */
const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const pad2 = (n) => String(n).padStart(2, '0');

export function openFortune(nav) {
  nav.push({
    render(root, nav2) {
      const body = pageShell(root, nav2, {
        title: () => L('运势穿搭', 'Fortune Style'),
        subtitle: () => L('第 1 步 · 你的生日在几月？', 'Step 1 · Select your birth month'),
      });
      body.append(
        fortuneModes('zodiac', () => openElements(nav2)),
        pickGrid(
          DAYS.map((_, i) => ({ label: formatMonth(i + 1), onTap: () => pickDay(nav2, i + 1) })),
          4,
        ),
      );
    },
  });
}

function pickDay(nav, month) {
  nav.push({
    render(root, nav2) {
      const body = pageShell(root, nav2, {
        title: () => formatMonth(month),
        subtitle: () => L('第 2 步 · 选择日期', 'Step 2 · Select your birth day'),
      });
      const days = Array.from({ length: DAYS[month - 1] }, (_, i) => i + 1);
      body.append(pickGrid(days.map((day) => ({ label: String(day), onTap: () => pickGender(nav2, month, day) })), 7));
    },
  });
}

function pickGender(nav, month, day) {
  nav.push({
    render(root, nav2) {
      const body = pageShell(root, nav2, {
        title: () => formatMonthDay(month, day),
        subtitle: () => L('第 3 步 · 为谁挑选？', 'Step 3 · Who is this for?'),
      });
      body.append(pickGrid(genderOptions().map((g) => ({ ...g, onTap: () => nav2.push(resultEntry(month, day, g.key)) })), 3));
    },
  });
}

function starRow(label, n) {
  return h('div', { class: 'fortune-star-row' }, h('span', { class: 'fortune-star-label' }, label), starText(n));
}

function resultEntry(month, day, gender) {
  return {
    render(root, nav) {
      const body = pageShell(root, nav, {
        title: () => L('今日运势', "Today's Fortune"),
        subtitle: () => `${formatMonthDay(month, day)} · ${genderLabel(gender)}`,
      });
      return runAsync(
        body,
        async () => {
          const dateStr = todayStr();
          const cfg = await loadFunConfig();
          const card = fortune({ dateStr, month, day, library: cfg.fortuneLibrary });
          const garments = await loadGarments();
          const rng = seededRng(dateStr, `${pad2(month)}-${pad2(day)}`, 'fortune-garments', gender);
          const items = matchWheel(garments, card.luckyColor, { gender, rng, count: 3 }).slice(0, 3);
          return { dateStr, card, items };
        },
        ({ dateStr, card, items }) => {
          const swatch = h('span', { class: 'fortune-swatch', 'aria-hidden': 'true' });
          swatch.style.background = colorHex(card.luckyColor.color) || 'var(--accent)';
          const luckyLabel = trColor(card.luckyColor.label);
          body.replaceChildren(
            h(
              'section',
              { class: 'fortune-card' },
              h('p', { class: 'fortune-date' }, dateStr),
              h('p', { class: 'fortune-zodiac' }, trZodiac(card.zodiac.key || card.zodiac.name)),
              h(
                'div',
                { class: 'fortune-stars' },
                starRow(L('综合', 'Overall'), card.stars.overall),
                starRow(L('桃花', 'Romance'), card.stars.love),
                starRow(L('事业', 'Career'), card.stars.career),
              ),
              h('p', { class: 'fortune-text' }, L(card.text, `A bright day for ${trZodiac(card.zodiac.key || card.zodiac.name)} — accent your look with ${luckyLabel} for effortless energy.`)),
              h('p', { class: 'fortune-lucky' }, swatch, h('span', {}, L(`今日幸运色：${card.luckyColor.label}`, `Lucky Color: ${luckyLabel}`))),
            ),
            items.length
              ? h('p', { class: 'fun-section-title' }, isShort(items) ? `${L('幸运色穿搭', 'Lucky Color Picks')} · ${shortText()}` : L('幸运色穿搭 · 点击试穿', 'Lucky Color Picks · Tap to try on'))
              : h('p', { class: 'page-msg' }, L(`暂无可推荐的${genderLabel(gender)}服饰`, `No ${genderLabel(gender)} outfits available right now`)),
            items.length ? garmentGrid(items, nav, { sourceKey: 'fun' }) : null,
          );
        },
      );
    },
  };
}
