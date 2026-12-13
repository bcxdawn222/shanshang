import { ZODIACS, matchWheel, seededRng } from '@shanshang/shared';
import { button, h } from '../dom.js';
import { todayStr } from '../fun.js';
import { loadGarments } from '../garments.js';
import { unlockAudio, playTick } from '../tick.js';
import { TAU, angleAt, indexAt, planSpin, velocityAt } from '../wheel.js';
import { garmentGrid } from './browse.js';
import { genderLabel, genderOptions, pickGrid } from './funKit.js';
import { pageShell } from './layout.js';
import { dailyOutfits } from './dailyOutfit.ts';
import { dailyWheelCanvas } from './dailyWheelCanvas.ts';
import './dailyWheel.css';
import { L, trColor, trZodiac } from '../i18n.ts';

const ICONS = ['♑', '♒', '♓', '♈', '♉', '♊', '♋', '♌', '♍', '♎', '♏', '♐'];
const ORDER = [...ZODIACS.slice(3), ...ZODIACS.slice(0, 3)];
const range = z => `${z.start[0]}.${z.start[1]} - ${z.end[0]}.${z.end[1]}`;

export function openZodiac(nav) {
  nav.push({
    render(root, nav2) {
      const body = pageShell(root, nav2, {
        title: () => L('星座轮盘', 'Zodiac Wheel'),
        subtitle: () => L('选择你的星座', 'Select your zodiac sign'),
      });
      body.append(pickGrid(ORDER.map(z => ({ icon: ICONS[ZODIACS.indexOf(z)],
        label: trZodiac(z.key), sub: range(z), onTap: () => pickGender(nav2, z) })), 3));
    },
  });
}
function pickGender(nav, zodiac) {
  nav.push({
    render(root, nav2) {
      const body = pageShell(root, nav2, {
        title: () => trZodiac(zodiac.key),
        subtitle: () => L('为谁挑选？', 'Who is this for?'),
      });
      body.append(pickGrid(genderOptions().map(g => ({ ...g,
        onTap: () => nav2.push(wheelEntry(zodiac, g.key)) })), 3));
    },
  });
}
function wheelEntry(zodiac, gender) {
  const state = { rotation: 0, result: null, date: '' };
  return {
    render(root, nav) {
      const body = pageShell(root, nav, {
        title: () => `${trZodiac(zodiac.key)} · ${L('幸运轮盘', 'Lucky Wheel')}`,
        subtitle: () => `${genderLabel(gender)} · ${L('今日气运穿搭', "Today's Lucky Style")}`,
      });
      body.parentElement.classList.add('page-wheel');
      const ordered = date => { const daily = dailyOutfits(date); return [...daily.slice(3), ...daily.slice(0, 3)]; };
      let date = todayStr(), cells = ordered(date);
      if (state.date !== date) state.result = null;
      state.date = date;
      const canvas = h('canvas', { class: 'wheel-canvas', role: 'img', 'aria-label': L('十二星座今日气运轮盘', 'Zodiac Daily Style Wheel') });
      const painter = dailyWheelCanvas(canvas);
      const result = h('section', { class: 'wheel-result', 'aria-live': 'polite' });
      const day = h('p', { class: 'wheel-day' }, `${date} · ${L('每日穿搭灵感', 'Daily Outfit Inspiration')}`);
      const spin = button(state.result ? L('再转一次', 'Spin Again') : L('开启今日气运', "Spin Today's Look"), () => start(11, 1), 'btn btn-primary wheel-spin');
      const hint = h('p', { class: 'wheel-hint' }, L('今日气运已更新', "Today's palette is ready"));
      body.append(h('div', { class: 'wheel-stage' }, canvas), spin, hint, day, result);
      let disposed = false, raf = 0, plan = null, startAt = 0, drag = null, lastIndex = -1, generation = 0;
      function show(reading, items) {
        result.replaceChildren(
          h('h3', { class: 'wheel-daily-title' }, L('今日气运穿搭', "Today's Lucky Style")),
          h('p', { class: 'wheel-result-title' }, `${reading.symbol} ${reading.label} · ${reading.colorLabel}`),
          h('p', { class: 'wheel-daily-text' }, reading.text),
          h('p', { class: 'wheel-result-sub' }, items === null ? L('正在挑选同色系服饰…', 'Finding matching outfits…')
            : items.length
              ? L(`幸运色：${reading.color} · 为你推荐 ${items.length} 件`, `Lucky Color: ${trColor(reading.color)} · ${items.length} picks for you`)
              : L(`暂无可推荐的${genderLabel(gender)}服饰`, `No ${genderLabel(gender)} outfits available right now`)),
          items?.length ? garmentGrid(items, nav, { sourceKey: 'fun' }) : null,
        );
      }
      function refreshDate() {
        const next = todayStr();
        if (date === next) return;
        date = next; state.date = next; cells = ordered(next); state.result = null;
        generation++; cancelAnimationFrame(raf); raf = 0; plan = null; drag = null;
        spin.disabled = false; spin.textContent = L('开启今日气运', "Spin Today's Look"); hint.textContent = L('今日气运已更新', "Today's palette is ready");
        result.replaceChildren(); day.textContent = `${date} · ${L('每日穿搭灵感', 'Daily Outfit Inspiration')}`;
        painter.rebuild(cells); painter.draw(state.rotation);
      }
      async function finish() {
        refreshDate();
        const id = ++generation, reading = cells.find(c => c.key === zodiac.key);
        spin.disabled = false; spin.textContent = L('再转一次', 'Spin Again'); hint.textContent = L('今日气运已更新', "Today's palette is ready");
        show(reading, null);
        try {
          const garments = await loadGarments();
          if (disposed || generation !== id) return;
          const items = matchWheel(garments, reading, { gender, rng: seededRng(date, zodiac.key, gender, 'daily'), count: 2 });
          state.result = { reading, items }; show(reading, items);
          result.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } catch (error) {
          if (disposed || generation !== id) return;
          show(reading, []);
          result.append(h('p', { class: 'page-msg error' }, error.message || L('服饰加载失败', 'Failed to load outfits')));
        }
      }
      function frame(now) {
        raf = 0;
        if (disposed || !plan) return;
        const seconds = (now - startAt) / 1000;
        state.rotation = angleAt(plan, seconds);
        const index = indexAt(state.rotation, cells.length);
        if (index !== lastIndex) { lastIndex = index; playTick(velocityAt(plan, seconds) / 12); }
        painter.draw(state.rotation);
        if (seconds >= plan.duration) {
          state.rotation = ((plan.to % TAU) + TAU) % TAU; plan = null;
          painter.draw(state.rotation); void finish();
        } else raf = requestAnimationFrame(frame);
      }
      function start(speed, direction) {
        if (disposed || plan) return;
        refreshDate(); unlockAudio(); generation++;
        const index = cells.findIndex(c => c.key === zodiac.key);
        plan = planSpin({ from: state.rotation, index, n: cells.length, v0: speed, dir: direction, frac: .5 });
        state.result = null; result.replaceChildren(); spin.disabled = true; hint.textContent = L('转动中…', 'Spinning…');
        startAt = performance.now(); raf = requestAnimationFrame(frame);
      }
      function resize() { if (!disposed) { painter.rebuild(cells); painter.draw(state.rotation); } }
      const angle = event => {
        const box = canvas.getBoundingClientRect();
        return Math.atan2(event.clientY - box.top - box.height / 2, event.clientX - box.left - box.width / 2);
      };
      canvas.addEventListener('pointerdown', event => {
        if (plan) return;
        drag = { id: event.pointerId, angle: angle(event), time: event.timeStamp, speed: 0 };
        canvas.setPointerCapture(event.pointerId);
      });
      canvas.addEventListener('pointermove', event => {
        if (!drag || drag.id !== event.pointerId) return;
        const next = angle(event);
        let delta = next - drag.angle;
        if (delta > Math.PI) delta -= TAU;
        if (delta < -Math.PI) delta += TAU;
        drag.speed = delta / Math.max(.001, (event.timeStamp - drag.time) / 1000);
        drag.angle = next; drag.time = event.timeStamp; state.rotation += delta; painter.draw(state.rotation);
      });
      canvas.addEventListener('pointerup', event => {
        if (!drag || drag.id !== event.pointerId) return;
        const speed = event.timeStamp - drag.time < 150 ? drag.speed : 0; drag = null;
        start(Math.min(20, Math.max(9, Math.abs(speed))), speed < 0 ? -1 : 1);
      });
      canvas.addEventListener('pointercancel', () => { drag = null; });
      window.addEventListener('resize', resize);
      const resizeFrame = requestAnimationFrame(resize);
      const midnight = setInterval(refreshDate, 30_000);
      if (state.result) show(state.result.reading, state.result.items);
      return () => {
        disposed = true; generation++; cancelAnimationFrame(raf); cancelAnimationFrame(resizeFrame);
        clearInterval(midnight); window.removeEventListener('resize', resize); painter.dispose();
        if (plan) state.rotation = ((plan.to % TAU) + TAU) % TAU;
      };
    },
  };
}
