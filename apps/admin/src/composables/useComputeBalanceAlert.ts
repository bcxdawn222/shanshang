import { ElMessageBox } from 'element-plus';
import { onBeforeUnmount, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { COMPUTE_UPDATED_EVENT, getComputeBalance } from '../api/compute';
import { at } from '../i18n.ts';

export const COMPUTE_ALERT_KEY = 'shanshang.compute-low-balance.v1';
const COOLDOWN_MS = 30 * 60_000;
const POLL_MS = 5 * 60_000;

/** 总后台：算力账户余额不高于阈值时弹窗提醒，30 分钟内不重复弹出；回到阈值以上后冷却清零 */
export function useComputeBalanceAlert(isAdmin: () => boolean, canOpenPoints: () => boolean): void {
  const router = useRouter();
  let lastShown = 0, running = false, disposed = false, timer: ReturnType<typeof setInterval> | undefined;
  try { lastShown = Number(sessionStorage.getItem(COMPUTE_ALERT_KEY)) || 0; }
  catch (error) { console.warn('[compute] 无法读取提醒冷却时间', error); }
  function remember(value: number) {
    lastShown = value;
    try { value ? sessionStorage.setItem(COMPUTE_ALERT_KEY, String(value)) : sessionStorage.removeItem(COMPUTE_ALERT_KEY); }
    catch (error) { console.warn('[compute] 无法保存提醒冷却时间', error); }
  }
  async function check() {
    if (!isAdmin() || running || disposed) return;
    running = true;
    try {
      const info = await getComputeBalance();
      if (disposed || !isAdmin() || !info.configured || info.balance === null) return;
      if (!info.lowAlert) { if (lastShown) remember(0); return; }
      if (Date.now() - lastShown < COOLDOWN_MS) return;
      remember(Date.now());
      const go = canOpenPoints();
      const balance = info.balance.toLocaleString(), threshold = info.warnThreshold.toLocaleString();
      const ok = await ElMessageBox.confirm(
        at(`算力账户当前剩余 ${balance} 积分，已低于提醒阈值 ${threshold}。余额用完后所有设备都无法试穿，请尽快充值。`,
          `The compute account has ${balance} points left, below the alert threshold of ${threshold}. All devices stop working when it runs out. Please top up soon.`),
        at('算力余额不足', 'Low Compute Balance'),
        { type: 'warning', showCancelButton: go, closeOnClickModal: false,
          confirmButtonText: go ? at('查看余额', 'View') : at('知道了', 'OK'), cancelButtonText: at('稍后提醒', 'Later') },
      ).then(() => true, () => false);
      if (ok && go && !disposed) await router.push({ path: '/admin/points', query: { tab: 'compute' } });
    } catch (error) { console.warn('[compute] 无法检查余额', error); }
    finally { running = false; }
  }
  onMounted(() => { void check(); timer = setInterval(check, POLL_MS); window.addEventListener(COMPUTE_UPDATED_EVENT, check); });
  onBeforeUnmount(() => { disposed = true; clearInterval(timer); window.removeEventListener(COMPUTE_UPDATED_EVENT, check); });
}
