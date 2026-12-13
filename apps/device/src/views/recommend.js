import { mergeWeights, recommend, seededRng } from '@shanshang/shared';
import { button, h, toast } from '../dom.js';
import { trackEvent } from '../events.js';
import { loadFunConfig, todayStr } from '../fun.js';
import { loadGarments } from '../garments.js';
import { getDeviceSessionId } from '../session.js';
import { garmentGrid } from './browse.js';
import { genderLabel, genderOptions, isShort, pickGrid, runAsync, shortText } from './funKit.js';
import { pageShell } from './layout.js';
import { getRecommendControl, registerRecommendControl } from '../voice/controls.ts';
import { L, trRecommendOption } from '../i18n.ts';

/**
 * AI智趣推荐（FUN-06~08）：性别 → 场合 → 感觉 → recommend()（规则算法）。
 * 设备会话内记录“问题 → 已推荐服饰”，同一问题再问时排除；候选耗尽提示并重置该问题。
 * 设备会话变化（离开待机）时整份记录清空。每次展示调用 trackEvent('ai_recommend')。
 */
const COUNT = 6;
const exhaustedText = () => L('已经为你推荐完全部搭配', 'You have seen all matching looks');

let memory = { sessionId: null, asked: new Map() };

function questionMemory(questionKey) {
  const sid = getDeviceSessionId();
  if (memory.sessionId !== sid) memory = { sessionId: sid, asked: new Map() };
  if (!memory.asked.has(questionKey)) memory.asked.set(questionKey, { seen: new Set(), round: 0 });
  return memory.asked.get(questionKey);
}

/** 纯逻辑：给定问题算下一批，并更新会话记录。返回 { items, reset } */
function nextBatch(garments, { gender, occasion, feeling, questionKey }) {
  const mem = questionMemory(questionKey);
  const weights = mergeWeights(occasion, feeling);
  const run = () => {
    mem.round += 1;
    const rng = seededRng(todayStr(), getDeviceSessionId(), questionKey, mem.round);
    return recommend(garments, { gender, weights, rng, count: COUNT, exclude: mem.seen });
  };
  let result = run();
  let reset = false;
  if (result.exhausted) {
    reset = true;
    mem.seen.clear();
    result = run();
  }
  for (const g of result.items) mem.seen.add(g.id);
  return { items: result.items, reset };
}

export function openRecommend(nav) {
  nav.push({
    render(root, nav2) {
      const body = pageShell(root, nav2, {
        title: () => L('AI智趣推荐', 'AI Stylist'),
        subtitle: () => L('第 1 步 · 为谁挑选？', 'Step 1 · Who is this for?'),
      });
      body.append(pickGrid(genderOptions().map((g) => ({ ...g, onTap: () => pickOccasion(nav2, g.key) })), 3));
    },
  });
}

function pickOccasion(nav, gender) {
  nav.push({
    render(root, nav2) {
      const body = pageShell(root, nav2, {
        title: () => L('AI智趣推荐', 'AI Stylist'),
        subtitle: () => `${genderLabel(gender)} · ${L('第 2 步 · 要去什么场合？', 'Step 2 · What is the occasion?')}`,
      });
      return runAsync(body, loadFunConfig, (cfg) => {
        body.replaceChildren(
          pickGrid(
            cfg.recommendOptions.occasions.map((o) => ({ label: trRecommendOption(o.label), onTap: () => pickFeeling(nav2, gender, o) })),
            2,
          ),
        );
      });
    },
  });
}

function pickFeeling(nav, gender, occasion) {
  nav.push({
    render(root, nav2) {
      const body = pageShell(root, nav2, {
        title: () => L('AI智趣推荐', 'AI Stylist'),
        subtitle: () => `${genderLabel(gender)} · ${trRecommendOption(occasion.label)} · ${L('第 3 步 · 想要什么感觉？', 'Step 3 · What vibe do you want?')}`,
      });
      return runAsync(body, loadFunConfig, (cfg) => {
        body.replaceChildren(
          pickGrid(
            cfg.recommendOptions.feelings.map((f) => ({ label: trRecommendOption(f.label), onTap: () => nav2.push(resultEntry(gender, occasion, f)) })),
            2,
          ),
        );
      });
    },
  });
}

/** 先解析完整配置，省略选项按不限处理，仍复用同一去重记录和埋点。 */
export async function recommendControlled(nav, args, isCurrent = () => true) {
  const [cfg, garments] = await Promise.all([loadFunConfig(), loadGarments()]);
  if (!isCurrent()) return false;
  const resolve = (list, key) => {
    if (key === undefined) return { key: '', label: '不限' };
    const option = list.find(value => value.key === key);
    if (!option) throw new Error('推荐选项已不可用');
    return option;
  };
  const occasion = resolve(cfg.recommendOptions.occasions, args.occasion);
  const feeling = resolve(cfg.recommendOptions.feelings, args.feeling);
  const control = getRecommendControl();
  const prior = control?.context();
  if (args.refresh && control && prior.gender === args.gender
    && (prior.occasion || '') === occasion.key && (prior.feeling || '') === feeling.key) {
    control.refresh(garments);
  } else {
    const questionKey = `${args.gender}:${occasion.key}:${feeling.key}`;
    const result = nextBatch(garments, { gender: args.gender, occasion, feeling, questionKey });
    if (result.items.length) trackEvent('ai_recommend', { garmentIds: result.items.map(g => g.id), questionKey });
    nav.push(resultEntry(args.gender, occasion, feeling, result));
  }
  return true;
}

function resultEntry(gender, occasion, feeling, initial = null) {
  const questionKey = `${gender}:${occasion.key}:${feeling.key}`;
  // 结果挂在 entry 上：从试穿页返回不会换一批，也不重复上报
  const state = { result: initial, sessionId: initial ? getDeviceSessionId() : null };

  return {
    render(root, nav) {
      const body = pageShell(root, nav, {
        title: () => L('AI智趣推荐', 'AI Stylist'),
        subtitle: () => `${genderLabel(gender)} · ${trRecommendOption(occasion.label)} · ${trRecommendOption(feeling.label)}`,
      });

      const show = ({ items, reset }) => {
        if (reset && items.length) toast(L(`${exhaustedText()}，重新为你挑选`, `${exhaustedText()}, starting a fresh round`));
        body.replaceChildren(
          items.length
            ? h(
                'p',
                { class: 'fun-section-title' },
                reset
                  ? `${exhaustedText()} · ${L('已重新挑选', 'Fresh picks ready')}`
                  : isShort(items)
                    ? shortText()
                    : L(`为你推荐 ${items.length} 件 · 点击试穿`, `${items.length} picks for you · Tap to try on`),
              )
            : h('p', { class: 'page-msg' }, L(`暂无可推荐的${genderLabel(gender)}服饰`, `No ${genderLabel(gender)} outfits available right now`)),
          items.length ? garmentGrid(items, nav, { sourceKey: 'ai' }) : null,
          items.length ? button(L('换一批', 'Refresh Picks'), () => void refresh(), 'btn btn-primary fun-more') : null,
        );
      };

      let stop = null;
      const refresh = () => {
        stop?.();
        stop = runAsync(
          body,
          loadGarments,
          (garments) => {
            const result = nextBatch(garments, { gender, occasion, feeling, questionKey });
            state.result = result;
            state.sessionId = getDeviceSessionId();
            if (result.items.length) {
              trackEvent('ai_recommend', { garmentIds: result.items.map((g) => g.id), questionKey });
            }
            show(result);
          },
        );
      };

      if (state.result && state.sessionId === getDeviceSessionId()) show({ ...state.result, reset: false });
      else refresh();
      const unregister = import.meta.env.VITE_PRODUCT_EDITION !== 'buyout' ? registerRecommendControl({
        context: () => ({ gender, ...(occasion.key ? { occasion: occasion.key } : {}), ...(feeling.key ? { feeling: feeling.key } : {}) }),
        refresh(garments) {
          stop?.();
          const result = nextBatch(garments, { gender, occasion, feeling, questionKey });
          state.result = result;
          state.sessionId = getDeviceSessionId();
          if (result.items.length) trackEvent('ai_recommend', { garmentIds: result.items.map(g => g.id), questionKey });
          show(result);
        },
      }) : () => {};
      return () => { unregister(); stop?.(); };
    },
  };
}
