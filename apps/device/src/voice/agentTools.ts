import { loadGarments } from '../garments.js';
import { loadFunConfig } from '../fun.js';
import { h, button } from '../dom.js';
import { glassModal } from '../glass.js';
import { recommendControlled } from '../views/recommend.js';
import { enterHomeTryon } from '../views/browse.js';
import {
  getBrowseControl, getGeneration, getRecommendControl, getTryonControl, onGenerationChange,
  type Ack, type Command, type PageContext, type RecommendArgs,
} from './controls.ts';

const KEY = /^[a-z][a-z0-9_]{0,31}$/;
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const keys = (v: Record<string, unknown>, allowed: string[]) => Object.keys(v).every(key => allowed.includes(key));
type Parsed =
  | { tool: 'recommend_garments'; args: RecommendArgs }
  | { tool: 'try_on_garment'; args: { garmentId: number } }
  | { tool: 'tryon_step'; args: { direction: 'next' | 'prev' } }
  | { tool: 'take_snapshot'; args: Record<string, never> };

export function parseTool(command: Command, context: PageContext): Parsed | null {
  const v = command.args;
  if (!object(v)) return null;
  if (command.tool === 'recommend_garments' && keys(v, ['gender', 'occasion', 'feeling', 'refresh'])
    && (v.gender === 'female' || v.gender === 'male' || v.gender === 'kid') && typeof v.refresh === 'boolean'
    && (v.occasion === undefined || typeof v.occasion === 'string' && KEY.test(v.occasion) && context.occasionKeys.includes(v.occasion))
    && (v.feeling === undefined || typeof v.feeling === 'string' && KEY.test(v.feeling) && context.feelingKeys.includes(v.feeling))) {
    return { tool: command.tool, args: { gender: v.gender, refresh: v.refresh,
      ...(typeof v.occasion === 'string' ? { occasion: v.occasion } : {}),
      ...(typeof v.feeling === 'string' ? { feeling: v.feeling } : {}) } };
  }
  if (command.tool === 'try_on_garment' && keys(v, ['garmentId'])
    && typeof v.garmentId === 'number' && Number.isSafeInteger(v.garmentId) && v.garmentId > 0) {
    return { tool: command.tool, args: { garmentId: v.garmentId } };
  }
  if (command.tool === 'tryon_step' && keys(v, ['direction']) && (v.direction === 'next' || v.direction === 'prev')) {
    return { tool: command.tool, args: { direction: v.direction } };
  }
  if (command.tool === 'take_snapshot' && !Object.keys(v).length) return { tool: command.tool, args: {} };
  return null;
}

export async function currentPageContext(): Promise<PageContext> {
  const config = await loadFunConfig();
  const optionKeys = (list: { key: unknown }[]) => list
    .map(option => option.key).filter((key): key is string => typeof key === 'string' && KEY.test(key)).slice(0, 16);
  const base: PageContext = { page: 'other', visibleGarmentIds: [],
    occasionKeys: optionKeys(config.recommendOptions.occasions), feelingKeys: optionKeys(config.recommendOptions.feelings) };
  const tryon = getTryonControl();
  if (tryon) {
    const state = tryon.context();
    if (!state.currentGarmentId) return base;
    return { ...base, page: 'tryon', visibleGarmentIds: state.visibleGarmentIds,
      tryon: { currentGarmentId: state.currentGarmentId, canSnapshot: state.canSnapshot } };
  }
  const browse = getBrowseControl();
  const recommendation = getRecommendControl();
  if (recommendation) return { ...base, page: 'recommend_result',
    visibleGarmentIds: browse?.visibleGarmentIds() ?? [], recommend: recommendation.context() };
  if (browse) return { ...base, visibleGarmentIds: browse.visibleGarmentIds() };
  if (document.querySelector('.demo-home')) return { ...base, page: 'home',
    visibleGarmentIds: (await loadGarments()).slice(0, 12).map(item => item.id) };
  if (document.querySelector('.pick-grid')) return { ...base, page: 'recommend' };
  return base;
}

interface Navigation { push(entry: { render: (...args: never[]) => unknown }): void }
interface Options {
  nav: Navigation;
  context?: typeof currentPageContext;
  now?: () => number;
}

export function createAgentTools({ nav, context = currentPageContext, now = Date.now }: Options) {
  let lastSwitch = -Infinity;
  let dismiss: (() => void) | undefined;
  let disposed = false;
  async function execute(command: Command, report: (ack: Ack) => Promise<void>): Promise<void> {
    const reject = (reason: Ack['reason']) => report({ status: 'rejected', reason });
    if (disposed || command.generation !== getGeneration()) return reject('STALE_GENERATION');
    const page = await context();
    if (disposed || command.generation !== getGeneration()) return reject('STALE_GENERATION');
    const parsed = parseTool(command, page);
    if (!parsed) return reject('INVALID_ARGS');
    if (parsed.tool === 'recommend_garments') {
      if (parsed.args.refresh && page.page !== 'recommend_result') return reject('PAGE_MISMATCH');
      let ok;
      try { ok = await recommendControlled(nav, parsed.args, () => !disposed && command.generation === getGeneration()); }
      catch { return report({ status: 'failed', reason: 'EXEC_ERROR' }); }
      return report(ok ? { status: 'completed' } : { status: 'rejected', reason: 'STALE_GENERATION' });
    }
    const tryon = getTryonControl();
    if (parsed.tool === 'take_snapshot') {
      if (page.page !== 'tryon' || !tryon) return reject('PAGE_MISMATCH');
      const state = tryon.context();
      if (!state.canSnapshot || state.isBusy || !tryon.openSnapshot()) {
        return report({ status: 'busy', reason: 'SNAPSHOT_UNAVAILABLE' });
      }
      return report({ status: 'confirmed_pending' });
    }
    let id: number;
    if (parsed.tool === 'try_on_garment') id = parsed.args.garmentId;
    else {
      if (!tryon || page.page !== 'tryon') return reject('PAGE_MISMATCH');
      const ids = page.visibleGarmentIds, current = ids.indexOf(page.tryon.currentGarmentId);
      if (!ids.length || current < 0) return reject('NOT_VISIBLE');
      id = ids[(current + (parsed.args.direction === 'next' ? 1 : -1) + ids.length) % ids.length];
    }
    if (!page.visibleGarmentIds.includes(id)) return reject('NOT_VISIBLE');
    let garments: Awaited<ReturnType<typeof loadGarments>>;
    try { garments = await loadGarments(); }
    catch { return report({ status: 'failed', reason: 'EXEC_ERROR' }); }
    const garment = garments.find(item => item.id === id);
    if (disposed || command.generation !== getGeneration()) return reject('STALE_GENERATION');
    if (!garment) return reject('NOT_VISIBLE');
    if (page.page === 'tryon' && tryon) {
      if (now() - lastSwitch < 5000) return report({ status: 'busy', reason: 'THROTTLED' });
      const selection = tryon.select(id);
      if (selection.status === 'busy') return report({ status: 'busy', reason: 'SWITCHING' });
      lastSwitch = now();
      await report({ status: 'accepted' });
      const result = await selection.completed.catch(() => 'failed');
      return report(result === 'completed' ? { status: 'completed' } : { status: 'failed', reason: 'EXEC_ERROR' });
    }
    const browse = getBrowseControl();
    if (page.page !== 'home' && (!browse || !browse.visibleGarmentIds().includes(id))) return reject('PAGE_MISMATCH');
    await report({ status: 'confirmed_pending' });
    if (disposed || command.generation !== getGeneration()) {
      return report({ status: 'rejected', reason: 'USER_CANCELLED' });
    }
    await new Promise<void>((resolve, rejectPromise) => {
      let finished = false;
      const finish = (accepted: boolean, reason: Ack['reason'] = 'USER_CANCELLED') => {
        if (finished) return;
        finished = true;
        clearTimeout(timer); unregister(); modal.close(); modal.el.remove(); dismiss = undefined;
        const action = async () => {
          if (!accepted) return report({ status: 'rejected', reason });
          if (disposed || command.generation !== getGeneration() || browse && !browse.root.isConnected) {
            return report({ status: 'rejected', reason: 'USER_CANCELLED' });
          }
          try {
            if (browse) browse.enter(id);
            else enterHomeTryon(nav, garments, id);
          } catch { return report({ status: 'failed', reason: 'EXEC_ERROR' }); }
          await report({ status: 'completed' });
        };
        void action().then(resolve, rejectPromise);
      };
      const modal = glassModal({ title: `开始试穿「${garment.title}」？`, variant: 'light', class: 'voice-confirm',
        onClose: () => finish(false), children: h('div', { class: 'voice-confirm-actions' },
          button('取消', () => finish(false), 'btn btn-ghost'),
          button('开始试穿', () => finish(true), 'btn btn-primary')) });
      const timer = setTimeout(() => finish(false, 'CONFIRM_TIMEOUT'), 15000);
      const unregister = onGenerationChange(() => finish(false));
      dismiss = () => finish(false);
      document.body.append(modal.el);
      modal.open();
    });
  }
  return { execute, cancel() { dismiss?.(); }, destroy() { disposed = true; dismiss?.(); } };
}
