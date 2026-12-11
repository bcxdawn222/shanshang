interface SyncOptions {
  enabled(): boolean;
  busy(): boolean;
  pull(signal: AbortSignal): Promise<void>;
  push(): Promise<void>;
}
interface SyncEnvironment extends EventTarget {
  navigator: { onLine: boolean };
  setInterval(callback: () => void, milliseconds: number): number;
  clearInterval(id: number): void;
}
export interface SyncStatus {
  state: 'idle' | 'syncing' | 'deferred' | 'offline' | 'error';
  lastSuccessAt: number | null;
}
let current: SyncStatus = { state: 'idle', lastSuccessAt: null };
export const getSyncStatus = () => ({ ...current });

/** 资料只在安全页面更新；回传沿用各队列原有幂等语义。 */
export function createDeviceSync(options: SyncOptions, target: SyncEnvironment = window) {
  let disposed = false, running: Promise<void> | null = null, download: AbortController | null = null;
  let abortReason: 'busy' | 'offline' | 'cancel' | null = null;
  let pendingTrigger = false;
  const getAbortReason = (): 'busy' | 'offline' | 'cancel' | null => abortReason;
  function state(value: SyncStatus['state']) {
    current.state = value;
    target.dispatchEvent(new Event('shanshang:sync-status'));
  }
  function trigger(): Promise<void> {
    if (disposed || !options.enabled()) return Promise.resolve();
    if (running) {
      if (abortReason !== null && target.navigator.onLine) pendingTrigger = true;
      return running;
    }
    if (!target.navigator.onLine) { state('offline'); return Promise.resolve(); }
    pendingTrigger = false;
    abortReason = null;
    running = Promise.resolve().then(async () => {
      state('syncing');
      await options.push();
      if (disposed) return;
      const pushAbort = getAbortReason();
      if (pushAbort === 'offline' || !target.navigator.onLine) { state('offline'); return; }
      if (pushAbort === 'cancel' || !options.enabled()) { state('idle'); return; }
      if (options.busy()) { state('deferred'); return; }
      const controller = new AbortController();
      download = controller;
      await options.pull(controller.signal);
      if (disposed) return;
      const pullAbort = getAbortReason();
      if (pullAbort === 'offline' || !target.navigator.onLine) { state('offline'); return; }
      if (pullAbort === 'cancel' || !options.enabled()) { state('idle'); return; }
      if (controller.signal.aborted || options.busy()) { state('deferred'); return; }
      current.lastSuccessAt = Date.now(); state('idle');
    }).catch(error => {
      if (disposed) return;
      const reason = getAbortReason();
      if (reason === 'offline' || !target.navigator.onLine) state('offline');
      else if (reason === 'cancel') state('idle');
      else if (download?.signal.aborted) state('deferred');
      else { state('error'); console.warn('[sync] 自动同步未完成，保留可用资料并等待重试', error); }
    }).finally(() => {
      const reason = getAbortReason();
      const shouldRetry = pendingTrigger;
      pendingTrigger = false;
      abortReason = null;
      download = null; running = null;
      if (!disposed && options.enabled() && target.navigator.onLine
        && (shouldRetry || (reason !== 'cancel' && current.state === 'deferred'))) {
        if (options.busy()) {
          if (current.state !== 'deferred') state('deferred');
        } else {
          void trigger();
        }
      }
    });
    return running;
  }
  const navigation = () => {
    if (options.busy()) {
      if (running && !abortReason) abortReason = 'busy';
      download?.abort();
      return;
    }
    if (current.state === 'deferred') void trigger();
  };
  const online = () => { void trigger(); };
  const offline = () => {
    pendingTrigger = false;
    if (running) abortReason = 'offline';
    download?.abort();
    state('offline');
  };
  target.addEventListener('online', online);
  target.addEventListener('offline', offline);
  target.addEventListener('shanshang:navigation', navigation);
  target.addEventListener('shanshang:sync-request', online);
  const timer = target.setInterval(online, 30_000);
  return { trigger, status: getSyncStatus, cancel() { pendingTrigger = false; if (running) abortReason = 'cancel'; download?.abort(); }, dispose() {
    disposed = true; pendingTrigger = false; abortReason = 'cancel'; download?.abort(); target.clearInterval(timer);
    target.removeEventListener('online', online); target.removeEventListener('offline', offline);
    target.removeEventListener('shanshang:navigation', navigation);
    target.removeEventListener('shanshang:sync-request', online);
  } };
}
