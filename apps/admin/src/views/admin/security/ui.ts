import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { EventAction, Level, SecurityMode } from './types';

export const MODE_LABELS: Record<SecurityMode, string> = { observe: '观察', enforce: '自动防护', off: '关闭' };
export const LEVEL_LABELS: Record<Level, string> = { D: '高危', S: '异常', A: '提示' };
export const LEVEL_COLORS: Record<Level, 'danger' | 'warning' | 'info'> = { D: 'danger', S: 'warning', A: 'info' };
export const SIGNAL_LABELS: Record<string, string> = {
  'hp.path': '诱饵路径访问', 'hp.canary': '诱饵凭证使用', 'rt.mismatch': '设备身份不符',
  'rt.forged': '票据校验失败', 'rt.model': '未授权的生成类型', 'rt.ref': '参考图不在授权范围',
  'rt.fields': '请求内容不符合要求', 'rt.no_bearer': '未携带设备身份', 'rt.epoch': '旧票据已失效',
  'scan.path': '异常路径访问', 'enum.c': '连续查询不存在的内容', 'auth.limited': '登录尝试过多',
  'dbg.fail': '临时放行校验失败', 'beacon.devtool': '页面环境异常', 'dev.multi_ip': '设备出口变更',
  'usage.gap': '使用时长存在缺口', 'reg.limited': '登记尝试过多', 'hw.change': '设备特征变更',
};
export const ACTION_LABELS: Record<EventAction, string> = {
  logged: '已记录', rejected: '已拒绝', limited: '已限流', degraded: '暂缓连接',
  blocked: '已拦截', would_block: '观察中', skipped_allow: '白名单放行', skipped_protected: '活跃设备保护',
};
export const signalLabel = (signal: string): string => SIGNAL_LABELS[signal] || '其他事件';
export const errorMessage = (error: unknown): string => error instanceof Error ? error.message : '操作失败，请重试';
export const time = (value: number | null): string => value === null ? '-' : new Date(value).toLocaleString('zh-CN', { hour12: false });
export const duration = (ms: number): string => `${(ms / 60_000).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} 分钟`;
export const count = (value: number): string => value.toLocaleString('zh-CN');

export function useSecurityResource<T>(loader: (signal: AbortSignal) => Promise<T>) {
  const data = shallowRef<T>(), loading = ref(false), error = ref('');
  let controller: AbortController | undefined;
  let sequence = 0;
  async function refresh() {
    controller?.abort();
    const current = new AbortController(), seq = ++sequence;
    controller = current;
    loading.value = true;
    error.value = '';
    try {
      const result = await loader(current.signal);
      if (seq === sequence) data.value = result;
    } catch (failure) {
      if (seq === sequence && !current.signal.aborted) error.value = errorMessage(failure);
    } finally {
      if (seq === sequence) loading.value = false;
    }
  }
  onMounted(refresh);
  onBeforeUnmount(() => { sequence++; controller?.abort(); });
  return { data, loading, error, refresh };
}

export async function confirmAction(message: string, title: string, confirmButtonText = '确认'): Promise<boolean> {
  try {
    await ElMessageBox.confirm(message, title, { type: 'warning', confirmButtonText, cancelButtonText: '取消',
      distinguishCancelAndClose: true });
    return true;
  } catch (reason) {
    if (reason === 'cancel' || reason === 'close') return false;
    throw reason;
  }
}

export async function performAction(action: () => Promise<unknown>, success: string): Promise<boolean> {
  try {
    await action();
    ElMessage.success(success);
    return true;
  } catch (error) {
    ElMessage.error(errorMessage(error));
    return false;
  }
}
