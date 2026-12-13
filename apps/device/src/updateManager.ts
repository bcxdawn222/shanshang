export const UPDATE_DELAY_OPTIONS = [0, 1, 3, 7, 14, 30] as const;
export type UpdateDelayDays = (typeof UPDATE_DELAY_OPTIONS)[number];

export interface UpdatePreferences {
  autoUpdate: boolean;
  delayDays: UpdateDelayDays;
}

export interface ShellUpdateStatus {
  state: 'idle' | 'checking' | 'available' | 'deferred' | 'downloading' | 'downloaded' | 'installing' | 'up-to-date' | 'disabled' | 'error';
  currentVersion: string | null;
  availableVersion: string | null;
  progress: number | null;
  deferUntil?: number | null;
  releaseNotes?: string;
  message: string;
  updatedAt: string | null;
}

export interface WebUpdateStatus {
  state: 'idle' | 'checking' | 'up-to-date' | 'available' | 'deferred' | 'error';
  currentBuildId: string;
  remoteBuildId: string | null;
  deferUntil: number | null;
  message: string;
  checkedAt: number | null;
}

export interface UpdateSnapshot {
  prefs: UpdatePreferences;
  shellVersion: string | null;
  shellSupported: boolean;
  shell: ShellUpdateStatus;
  web: WebUpdateStatus;
}

export interface UpdateBridge {
  getShellAppVersion?: () => Promise<string>;
  getUpdateStatus?: () => Promise<ShellUpdateStatus>;
  checkForUpdates?: (options?: { manual?: boolean }) => Promise<ShellUpdateStatus>;
  installDownloadedUpdate?: () => Promise<{ restarting?: boolean }>;
  getUpdatePreferences?: () => Promise<UpdatePreferences>;
  saveUpdatePreferences?: (prefs: UpdatePreferences) => Promise<UpdatePreferences>;
  setUpdateInstallIdle?: (isIdle: boolean) => Promise<unknown>;
  onUpdateStatus?: (listener: (status: ShellUpdateStatus) => void) => () => void;
}

function getUpdateBridge(): UpdateBridge | undefined {
  return (window as { MagicMirrorKiosk?: UpdateBridge }).MagicMirrorKiosk;
}

const PREFS_KEY = 'shanshang.update-prefs.v1';
const DELAY_SET = new Set<number>(UPDATE_DELAY_OPTIONS);
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const WEB_CHECK_INITIAL_MS = 20_000;
const WEB_CHECK_INTERVAL_MS = 30 * 60_000;
const IDLE_POLL_MS = 15_000;

export function normalizeUpdatePrefs(value: unknown): UpdatePreferences {
  const src = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const autoUpdate = src.autoUpdate !== false;
  const raw = Number(src.delayDays);
  const delayDays = (Number.isInteger(raw) && DELAY_SET.has(raw) ? raw : 0) as UpdateDelayDays;
  return { autoUpdate, delayDays };
}

export function parseBuildTimestampMs(buildId: string): number {
  const match = /-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-/.exec(String(buildId || ''));
  if (!match) return 0;
  const [, y, m, d, hh, mm, ss] = match;
  const ms = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss));
  return Number.isFinite(ms) ? ms : 0;
}

export function extractHtmlBuildInfo(html: string): { buildId: string; entrySrc: string } {
  const metaMatch = /<meta\s+name=["']build-id["']\s+content=["']([^"']+)["']/i.exec(html);
  const scriptMatch = /<script[^>]+type=["']module["'][^>]+src=["']([^"']+)["']/i.exec(html);
  return {
    buildId: metaMatch?.[1]?.trim() || '',
    entrySrc: scriptMatch?.[1]?.trim() || '',
  };
}

function readCurrentWebBuildInfo(): { buildId: string; entrySrc: string } {
  if (typeof document === 'undefined') return { buildId: '', entrySrc: '' };
  const buildId = document.querySelector('meta[name="build-id"]')?.getAttribute('content')?.trim() || '';
  const entrySrc = document.querySelector('script[type="module"][src]')?.getAttribute('src')?.trim() || '';
  return { buildId, entrySrc };
}

function loadLocalPrefs(): UpdatePreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? normalizeUpdatePrefs(JSON.parse(raw)) : { autoUpdate: true, delayDays: 0 };
  } catch {
    return { autoUpdate: true, delayDays: 0 };
  }
}

function saveLocalPrefs(prefs: UpdatePreferences): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore private storage restrictions
  }
}

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  if (pa.length !== 3 || pb.length !== 3 || pa.some(Number.isNaN) || pb.some(Number.isNaN)) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

const currentWebInfo = readCurrentWebBuildInfo();
const listeners = new Set<(snap: UpdateSnapshot) => void>();

let state: UpdateSnapshot = {
  prefs: loadLocalPrefs(),
  shellVersion: null,
  shellSupported: false,
  shell: {
    state: 'idle',
    currentVersion: null,
    availableVersion: null,
    progress: null,
    deferUntil: null,
    releaseNotes: '',
    message: '',
    updatedAt: null,
  },
  web: {
    state: 'idle',
    currentBuildId: currentWebInfo.buildId,
    remoteBuildId: null,
    deferUntil: null,
    message: '',
    checkedAt: null,
  },
};

let pendingAutoWebReload = false;
let isIdleFn: () => boolean = () => false;
let webCheckPromise: Promise<WebUpdateStatus> | null = null;
let watchStarted = false;

function emit(): void {
  const snap = getUpdateSnapshot();
  for (const listener of listeners) {
    try {
      listener(snap);
    } catch {
      // keep listeners isolated
    }
  }
}

export function getUpdateSnapshot(): UpdateSnapshot {
  return {
    prefs: { ...state.prefs },
    shellVersion: state.shellVersion,
    shellSupported: state.shellSupported,
    shell: { ...state.shell },
    web: { ...state.web },
  };
}

export function subscribeUpdateSnapshot(listener: (snap: UpdateSnapshot) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function hasPendingUpdate(): boolean {
  return state.web.state === 'available' ||
    state.shell.state === 'available' ||
    state.shell.state === 'downloaded';
}

export async function syncNativeUpdateState(): Promise<UpdateSnapshot> {
  const bridge = getUpdateBridge();
  if (!bridge) return getUpdateSnapshot();
  try {
    if (typeof bridge.getShellAppVersion === 'function') {
      const version = await bridge.getShellAppVersion();
      if (typeof version === 'string' && version.trim()) {
        state.shellVersion = version.trim();
        state.shellSupported = compareSemver(state.shellVersion, '1.0.10') >= 0 &&
          typeof bridge.getUpdatePreferences === 'function';
      }
    }
    if (typeof bridge.getUpdatePreferences === 'function') {
      const nativePrefs = normalizeUpdatePrefs(await bridge.getUpdatePreferences());
      state.prefs = nativePrefs;
      saveLocalPrefs(nativePrefs);
    }
    if (typeof bridge.getUpdateStatus === 'function') {
      const nativeStatus = await bridge.getUpdateStatus();
      if (nativeStatus && typeof nativeStatus === 'object') {
        state.shell = { ...state.shell, ...nativeStatus };
      }
    }
  } catch (error) {
    console.warn('[update] 同步客户端更新状态失败', error);
  }
  emit();
  return getUpdateSnapshot();
}

export async function saveUpdatePreferences(patch: Partial<UpdatePreferences>): Promise<UpdatePreferences> {
  const next = normalizeUpdatePrefs({ ...state.prefs, ...patch });
  state.prefs = next;
  saveLocalPrefs(next);
  if (!next.autoUpdate) pendingAutoWebReload = false;
  const bridge = getUpdateBridge();
  if (typeof bridge?.saveUpdatePreferences === 'function') {
    try {
      const saved = normalizeUpdatePrefs(await bridge.saveUpdatePreferences(next));
      state.prefs = saved;
      saveLocalPrefs(saved);
    } catch (error) {
      console.warn('[update] 同步客户端更新偏好失败', error);
    }
  }
  emit();
  return { ...state.prefs };
}

export async function checkForWebUpdate(options: { manual?: boolean } = {}): Promise<WebUpdateStatus> {
  const manual = options.manual === true;
  if (webCheckPromise) return webCheckPromise;
  webCheckPromise = (async () => {
    state.web = { ...state.web, state: 'checking', message: '' };
    emit();
    try {
      const baseUrl = import.meta.env.BASE_URL || '/';
      const response = await fetch(baseUrl, { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const html = await response.text();
      const remote = extractHtmlBuildInfo(html);
      const nowMs = Date.now();
      const hasBuildChange = Boolean(
        currentWebInfo.buildId && remote.buildId && remote.buildId !== currentWebInfo.buildId,
      );
      const hasEntryChange = Boolean(
        !currentWebInfo.buildId && currentWebInfo.entrySrc && remote.entrySrc && remote.entrySrc !== currentWebInfo.entrySrc,
      );
      if (!hasBuildChange && !hasEntryChange) {
        pendingAutoWebReload = false;
        state.web = {
          state: 'up-to-date',
          currentBuildId: currentWebInfo.buildId,
          remoteBuildId: remote.buildId || currentWebInfo.buildId || null,
          deferUntil: null,
          message: '',
          checkedAt: nowMs,
        };
        emit();
        return { ...state.web };
      }

      const remoteTs = parseBuildTimestampMs(remote.buildId);
      const delayMs = state.prefs.delayDays * MS_PER_DAY;
      if (!manual && state.prefs.autoUpdate && delayMs > 0 && remoteTs > 0 && nowMs < remoteTs + delayMs) {
        pendingAutoWebReload = false;
        state.web = {
          state: 'deferred',
          currentBuildId: currentWebInfo.buildId,
          remoteBuildId: remote.buildId || null,
          deferUntil: remoteTs + delayMs,
          message: '',
          checkedAt: nowMs,
        };
        emit();
        return { ...state.web };
      }

      state.web = {
        state: 'available',
        currentBuildId: currentWebInfo.buildId,
        remoteBuildId: remote.buildId || null,
        deferUntil: null,
        message: '',
        checkedAt: nowMs,
      };
      emit();

      if (!manual && state.prefs.autoUpdate) {
        if (isIdleFn()) {
          window.location.reload();
        } else {
          pendingAutoWebReload = true;
        }
      }
      return { ...state.web };
    } catch (error) {
      state.web = {
        ...state.web,
        state: 'error',
        message: error instanceof Error ? error.message : '检查网页更新失败',
        checkedAt: Date.now(),
      };
      emit();
      return { ...state.web };
    }
  })().finally(() => { webCheckPromise = null; });
  return webCheckPromise;
}

export async function checkAllUpdates(options: { manual?: boolean } = {}): Promise<UpdateSnapshot> {
  const manual = options.manual === true;
  await syncNativeUpdateState();
  const tasks: Promise<unknown>[] = [checkForWebUpdate({ manual })];
  const bridge = getUpdateBridge();
  if (state.shellSupported && typeof bridge?.checkForUpdates === 'function') {
    tasks.push(
      bridge.checkForUpdates({ manual }).then((next) => {
        if (next && typeof next === 'object') {
          state.shell = { ...state.shell, ...next };
          emit();
        }
      }).catch((error) => {
        state.shell = {
          ...state.shell,
          state: 'error',
          message: error instanceof Error ? error.message : '检查客户端更新失败',
        };
        emit();
      }),
    );
  }
  await Promise.allSettled(tasks);
  return getUpdateSnapshot();
}

export function applyWebHotUpdate(): void {
  pendingAutoWebReload = false;
  window.location.reload();
}

export async function applyShellUpdateNow(): Promise<void> {
  const bridge = getUpdateBridge();
  if (typeof bridge?.installDownloadedUpdate !== 'function') {
    throw new Error('当前环境不支持客户端原地更新');
  }
  await bridge.installDownloadedUpdate();
}

export function startAutoUpdateWatch(isIdle: () => boolean): void {
  isIdleFn = isIdle;
  if (watchStarted) return;
  watchStarted = true;

  const bridge = getUpdateBridge();
  if (typeof bridge?.onUpdateStatus === 'function') {
    bridge.onUpdateStatus((status) => {
      if (!status || typeof status !== 'object') return;
      state.shell = { ...state.shell, ...status };
      emit();
    });
  }
  void syncNativeUpdateState();

  const reportIdle = () => {
    const idle = Boolean(isIdleFn());
    if (typeof bridge?.setUpdateInstallIdle === 'function') {
      void bridge.setUpdateInstallIdle(idle).catch(() => {});
    }
    if (idle && pendingAutoWebReload && state.prefs.autoUpdate) {
      pendingAutoWebReload = false;
      window.location.reload();
    }
  };

  setTimeout(() => {
    reportIdle();
    void checkForWebUpdate({ manual: false });
  }, WEB_CHECK_INITIAL_MS);

  setInterval(() => {
    void checkForWebUpdate({ manual: false });
  }, WEB_CHECK_INTERVAL_MS);

  setInterval(reportIdle, IDLE_POLL_MS);
}
