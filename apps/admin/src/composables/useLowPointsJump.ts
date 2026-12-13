import { onBeforeUnmount, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { getPoints } from '../api/points';
import type { UiMode } from '../api/contracts';

export const LOW_POINTS_KEY = 'shanshang.low-points-jump.v1';
const COOLDOWN_MS = 30 * 60_000;
export function useLowPointsJump(isMerchant: () => boolean, uiMode: () => UiMode): void {
  const route = useRoute(), router = useRouter();
  let lastJump = 0, running = false, disposed = false, timer: ReturnType<typeof setInterval> | undefined;
  try { lastJump = Number(sessionStorage.getItem(LOW_POINTS_KEY)) || 0; }
  catch (error) { console.warn('[points] 无法读取提醒冷却时间', error); }
  async function check() {
    if (!isMerchant() || running || disposed) return;
    running = true;
    try {
      const info = await getPoints();
      // 被代付商家没有余额，也不提醒充值
      if (disposed || !isMerchant() || info.sponsored || info.balance === null) return;
      if (info.balance >= info.lowPointsWarnThreshold + 50) {
        lastJump = 0;
        try { sessionStorage.removeItem(LOW_POINTS_KEY); }
        catch (error) { console.warn('[points] 无法清除提醒冷却时间', error); }
      }
      const target = uiMode() === 'overseas' ? '/merchant/overseas/points' : '/merchant/points';
      if (!info.lowPointsAlert || route.path === target || Date.now() - lastJump < COOLDOWN_MS) return;
      lastJump = Date.now();
      try { sessionStorage.setItem(LOW_POINTS_KEY, String(lastJump)); }
      catch (error) { console.warn('[points] 无法保存提醒冷却时间', error); }
      await router.push({ path: target, query: { lowPoints: '1' } });
    } catch (error) { console.warn('[points] 无法更新余额提醒', error); }
    finally { running = false; }
  }
  watch(() => route.fullPath, check);
  onMounted(() => { void check(); timer = setInterval(check, 60_000); window.addEventListener('shanshang:points-updated', check); });
  onBeforeUnmount(() => { disposed = true; clearInterval(timer); window.removeEventListener('shanshang:points-updated', check); });
}
