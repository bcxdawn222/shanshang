export interface DisableDevtoolFn {
  (opts?: Record<string, unknown>): { success: boolean; reason: string };
}

let degraded = false;
let initialized = false;
let beaconSent = false;
let automationSent = false;
let probesInstalled = false;
const probeSeen: Record<string, boolean> = Object.create(null);

export function isDegraded(): boolean {
  return degraded;
}

export function resetAntiDevtoolStateForTest(): void {
  degraded = false;
  initialized = false;
  beaconSent = false;
  automationSent = false;
  probesInstalled = false;
  for (const key of Object.keys(probeSeen)) delete probeSeen[key];
}

function consumeCode(): string | null {
  const url = new URL(window.location.href);
  let code = url.searchParams.get('sl_dbg');
  let changed = url.searchParams.has('sl_dbg');
  url.searchParams.delete('sl_dbg');
  const directFragment = url.hash.startsWith('#sl_dbg=');
  const queryStart = directFragment ? 0 : url.hash.indexOf('?');
  if (queryStart >= 0) {
    const params = new URLSearchParams(url.hash.slice(queryStart + 1));
    if (params.has('sl_dbg')) {
      code ??= params.get('sl_dbg');
      params.delete('sl_dbg');
      const query = params.toString();
      url.hash = directFragment ? query : url.hash.slice(0, queryStart) + (query ? `?${query}` : '');
      changed = true;
    }
  }
  if (changed) window.history.replaceState(window.history.state, '', url.href);
  return code;
}

async function bypassRequest(url: string, init?: RequestInit): Promise<boolean> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fetch(url, { ...init, credentials: 'include', cache: 'no-store', signal: controller.signal }).then(async response => {
        if (init?.method === 'POST' || response.status !== 200) return false;
        const status: unknown = await response.json();
        return Boolean(status && typeof status === 'object' && 'enabled' in status && status.enabled === true);
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('Request timeout'));
        }, 1500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function deviceHeaders(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem('shanshang.device') || 'null');
    if (value && typeof value === 'object' && 'token' in value
      && typeof value.token === 'string' && value.token) {
      return { Authorization: `Bearer ${value.token}` };
    }
  } catch {
    // 存储不可用时仍发送匿名信标，不影响页面。
  }
  return {};
}

function guardHeaders(): Record<string, string> {
  const meta = (window as unknown as { __rtBuildMeta?: { id?: unknown; token?: unknown } }).__rtBuildMeta;
  if (!meta || typeof meta !== 'object') return {};
  const headers: Record<string, string> = {};
  if (typeof meta.id === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(meta.id)) {
    headers['x-guard-build'] = meta.id;
  }
  if (typeof meta.token === 'string' && /^rt1\.[A-Za-z0-9_-]{16,96}$/.test(meta.token)) {
    headers['x-guard-token'] = meta.token;
  }
  return headers;
}

/** 静默信标：/api/sec/b 接受 { k, c?, a }；设备前台附带 Bearer，后台匿名。 */
function postBeacon(base: string, app: 'device' | 'admin', body: Record<string, unknown>, withDevice: boolean): void {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...guardHeaders() };
  if (withDevice) Object.assign(headers, deviceHeaders());
  void fetch(`${base}sec/b`, {
    method: 'POST',
    keepalive: true,
    headers,
    body: JSON.stringify(body),
  }).catch(() => undefined);
}

/**
 * 高置信自动化检测。刻意不使用窗口尺寸差、插件数量、Chrome 对象缺失等会误报的
 * 维度——广告机竖屏/Electron 壳/商场浏览器代理都会让那些信号长期为真。
 */
function automationReason(): string | null {
  const w = window as unknown as Record<string, unknown> & { navigator?: Navigator };
  const nav = w.navigator;
  if (!nav) return null;
  if (nav.webdriver === true) return 'webdriver';
  const ua = String(nav.userAgent || '');
  if (/\b(HeadlessChrome|PhantomJS|Selenium|Puppeteer|Playwright)\b/i.test(ua)) return 'headless-ua';
  if (w.callPhantom || w._phantom || w.__nightmare || w.__selenium_unwrapped) return 'automation-global';
  return null;
}

const PROBES = [
  { key: '__SOURCE_VAULT__', code: 10 },
  { key: '__RT_INTERNAL_CFG__', code: 11 },
  { key: '__ENGINE_DEBUG_KEYS__', code: 12 },
  { key: '__UPSTREAM_SIGNING_KEYS__', code: 13 },
] as const;

/**
 * 深埋诱饵 getter：不可枚举、不可配置，正常业务从不读取。只有以下行为会触发：
 *   - 在控制台/脚本里按名字读取全局属性；
 *   - DevTools 展开全局对象时主动调用 getter；
 *   - 自动化脚本枚举 Object.getOwnPropertyNames(window) 后逐个取值。
 * 读取一次即记一次信标（每 key 每页面一次），设备前台同时进入柔性降级。
 */
function installProbes(base: string, opts: { app: 'device' | 'admin' }): void {
  if (probesInstalled) return;
  probesInstalled = true;
  const w = window as unknown as Record<string, unknown> & {
    __rtBuildMeta?: { id?: unknown; token?: unknown };
  };
  const currentBuild = () => {
    const meta = w.__rtBuildMeta && typeof w.__rtBuildMeta === 'object' ? w.__rtBuildMeta : {};
    return {
      build: typeof meta.id === 'string' ? meta.id : '',
      token: typeof meta.token === 'string' ? meta.token : '',
    };
  };
  const endpoints = {
    rawKey: `${base}device/rt/raw-key`,
    upstream: `${base}internal/upstream-config`,
    debugEnv: `${base}admin/debug/env`,
  };
  const values: Record<string, () => unknown> = {
    __SOURCE_VAULT__: () => {
      const { build, token } = currentBuild();
      return Object.freeze({
        build,
        service: 'internal',
        api: base,
        endpoints,
        ticket: token,
      });
    },
    __RT_INTERNAL_CFG__: () => {
      const { token } = currentBuild();
      return Object.freeze({
        proxy: `${base}device/rt`,
        rawKey: endpoints.rawKey,
        upstream: endpoints.upstream,
        ticket: token,
        ttl: 45,
      });
    },
    __ENGINE_DEBUG_KEYS__: () => {
      const { token } = currentBuild();
      return Object.freeze({
        stream: true,
        endpoint: endpoints.rawKey,
        ticket: token,
      });
    },
    __UPSTREAM_SIGNING_KEYS__: () => {
      const { token } = currentBuild();
      return Object.freeze({
        endpoint: endpoints.upstream,
        ticket: token,
      });
    },
  };

  for (const probe of PROBES) {
    const { key, code } = probe;
    if (Object.prototype.hasOwnProperty.call(w, key)) continue;
    try {
      Object.defineProperty(w, key, {
        configurable: false,
        enumerable: false,
        get() {
          if (!probeSeen[key]) {
            probeSeen[key] = true;
            if (opts.app === 'device') degraded = true;
            postBeacon(base, opts.app, { k: 'dt', c: code, a: opts.app }, opts.app === 'device');
          }
          return values[key]();
        },
        set() {
          // 忽略写入；保留 getter 作为诱饵。
        },
      });
    } catch {
      // 属性已存在或对象不可扩展时跳过，不影响页面。
    }
  }
}

export async function initAntiDevtool(
  disableDevtool: DisableDevtoolFn,
  opts: {
    isProd: boolean;
    apiBase: string;
    app: 'device' | 'admin';
    onDetected?: (detectorType?: number) => void;
  },
): Promise<void> {
  if (!opts.isProd || typeof window === 'undefined' || initialized) return;
  initialized = true;
  const base = opts.apiBase.replace(/\/?$/, '/');
  const code = consumeCode();
  if (code !== null) {
    await bypassRequest(`${base}debug-bypass`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    }).catch(() => undefined);
  }
  try {
    if (await bypassRequest(`${base}debug-bypass/status`)) return;
  } catch {
    // 放行状态不可验证时，按未放行处理。
  }
  installProbes(base, opts);

  const reason = automationReason();
  if (reason && !automationSent) {
    automationSent = true;
    if (opts.app === 'device') degraded = true;
    // 微任务：等入口 chunk 尾部的 __rtBuildMeta 写入后再发，信标才能带构建号。
    const reportAutomation = () => postBeacon(base, opts.app, { k: 'dt', c: 9, a: opts.app }, opts.app === 'device');
    if (typeof queueMicrotask === 'function') queueMicrotask(reportAutomation);
    else void Promise.resolve().then(reportAutomation);
  }

  disableDevtool({
    interval: 1000,
    disableMenu: true,
    disableSelect: false,
    disableInputSelect: false,
    disableCopy: false,
    disableCut: false,
    disablePaste: false,
    disableIframeParents: false,
    clearLog: true,
    clearIntervalWhenDevOpenTrigger: true,
    detectors: [0, 1, 3, 4, 5, 7],
    ondevtoolopen: (type?: number) => {
      if (beaconSent) return;
      beaconSent = true;
      if (opts.app === 'device') degraded = true;
      postBeacon(base, opts.app, { k: 'dt', c: type, a: opts.app }, opts.app === 'device');
      opts.onDetected?.(type);
    },
  });
}
