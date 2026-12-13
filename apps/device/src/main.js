import disableDevtool from 'disable-devtool';
import { initAntiDevtool } from '../../../packages/shared/src/antiDevtool.ts';
import './style.css';
import './glass.css';
import './apple.css';
import './floating.css';
import './views/tryon.css';
import { API_BASE, assertIdentityStorage, clearIdentity, errorMessage, loadIdentity, loadNativeIdentity, logoSrc, request, saveIdentity, setToken } from './api.js';
import { button, h } from './dom.js';
import { invalidateGarments, loadGarments } from './garments.js';
import { invalidateCatalog, loadCatalog } from './consumerApi.ts';
import { applyServerIdleAd, getDeviceConfig, getIdleAdSettings, setDeviceConfig, setDeviceDefaultLocale, setDeviceSizingEnabled } from './config.js';
import {
  L,
  applyDeviceDefaultLocale,
  isEn,
  resetToDeviceDefaultLocale,
  toggleLocale,
} from './i18n.ts';
import { clearSizingSession } from './views/sizingSession.ts';
import { refreshIdleSettings, startIdleWatch } from './idle.js';
import { getPlaylist, refreshPlaylist } from './playlist.js';
import { createDeviceSync } from './deviceSync.ts';
import { flushDiagnostics } from './diagnosticQueue.ts';
import { createRouter } from './router.js';
import { createPointsExperience } from './views/devicePoints';
import { createHoursExperience } from './views/deviceHours';
import { acceptHeartbeatPoints, resetPoints } from './pointsState';
import { createShortDisconnect } from './shortDisconnect';
import { flushSegments } from './segments.js';
import { flushEvents } from './events.js';
import { homeEntry } from './views/home.js';
import { isPlayerActive, playerEntry } from './views/player.js';
import { isTryonActive } from './views/tryon.js';
import { isConsumerActive } from './views/consumerCatalog.ts';
import { isCharacterActive } from './views/character.ts';
import { collectDeviceRuntime } from './devicePerformance.ts';
import { startAutoUpdateWatch } from './updateManager.ts';
import { acceptHeartbeatPower, initPowerControl } from './powerControl.ts';
import { initAfterHours, isAfterHours } from './afterHours.ts';

const POLL_MS = 5000; // 未绑定时轮询绑定状态
const BOUND_POLL_MS = 60_000; // 已绑定后低频确认没被停用
const RETRY_MS = 15000;
const HEARTBEAT_MS = 10_000;
const EVENTS_MS = 10_000; // 埋点批量上报间隔（满 50 条时 trackEvent 会提前上报）

void initAntiDevtool(disableDevtool, {
  isProd: Boolean(import.meta.env?.PROD),
  apiBase: API_BASE,
  app: 'device',
});

const view = document.getElementById('view');
const brand = document.getElementById('brand');
const langToggle = document.getElementById('lang-toggle');
const router = createRouter(view);

function syncLangToggleButton() {
  if (!langToggle) return;
  langToggle.textContent = isEn() ? 'ZH' : 'EN';
  langToggle.setAttribute('aria-label', isEn() ? 'Switch to Chinese' : '切换为英文');
}
if (langToggle) {
  langToggle.addEventListener('click', () => {
    toggleLocale();
  });
}
window.addEventListener('shanshang:locale-change', () => {
  syncLangToggleButton();
  if (mode === 'bound') router.rerender();
});
{
  const initialCfg = getDeviceConfig();
  applyDeviceDefaultLocale(initialCfg.locale?.defaultLocale, initialCfg.locale?.defaultUnit, { force: true });
  syncLangToggleButton();
}

let identity = null;
let assignedMerchantId;
let mode = null; // null | 'pending' | 'bound' | 'disabled' | 'unauthenticated' | 'error'
let heartbeatTimer = null;
let heartbeatInFlight = false;
let lastHeartbeatTick = null;
let eventsTimer = null;
let idleWatch = null;
let tickTimer = null;
let tickInFlight = false;
let tickQueued = false;
let voiceRuntime = null;
let voiceWidget = null;
let voiceLoad = 0;
let voiceConfigOwner = '';
let exhaustedDay = '';
const voiceOwner = () => `${identity?.token || ''}:${assignedMerchantId ?? ''}`;
const isVoiceActive = () => voiceRuntime?.isVoiceActive() === true;
const pointsExperience = createPointsExperience(() => mode !== 'bound' || isAfterHours() || isTryonActive() || isConsumerActive() || isCharacterActive());
const networkRecovery = createShortDisconnect();
const hoursExperience = createHoursExperience(() => mode === 'bound' && !isAfterHours());
window.addEventListener('pagehide', () => { pointsExperience.dispose(); hoursExperience.dispose(); networkRecovery.dispose(); });
function destroyVoice() {
  voiceLoad++;
  voiceWidget?.destroy();
  voiceWidget = null;
}
async function syncVoice() {
  if (import.meta.env.VITE_PRODUCT_EDITION === 'buyout') return;
  const cfg = getDeviceConfig().voiceAgent;
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const allowed = mode === 'bound' && document.visibilityState !== 'hidden'
    && voiceConfigOwner === voiceOwner() && cfg?.enabled === true && exhaustedDay !== day
    && localStorage.getItem('shanshang.voice-agent-enabled.v1') === '1';
  if (!allowed) { destroyVoice(); return; }
  if (voiceWidget) { voiceWidget.update(cfg); return; }
  const owner = voiceOwner(), load = ++voiceLoad;
  let runtime;
  try { runtime = await import('./voice/VoiceAgentWidget.ts'); }
  catch (error) { console.warn('[voice] 助手未能加载，等待下次配置刷新', error); return; }
  if (load !== voiceLoad || owner !== voiceOwner() || mode !== 'bound' || document.visibilityState === 'hidden') return;
  voiceRuntime = runtime;
  voiceWidget = runtime.createVoiceAgentWidget({ nav: router, config: cfg, onExhausted() {
    exhaustedDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
    destroyVoice();
  } });
}

// 设备界面统一白底，旧配置和心跳中的黑色主题不再改变显示。

function applyBackground() {
  document.body.classList.add('theme-white');
  document.body.classList.remove('theme-black');
}

function applyConfig(raw) {
  if (!raw) return;
  const cfg = setDeviceConfig(raw);
  applyDeviceDefaultLocale(cfg.locale?.defaultLocale, cfg.locale?.defaultUnit);
  syncLangToggleButton();
  voiceConfigOwner = voiceOwner();
  void syncVoice();
  applyBackground();
  const name = cfg.platformName || '闪裳Live';
  document.title = name;
  brand.replaceChildren(
    h('img', { class: 'brand-logo', src: logoSrc(cfg.logoUrl), alt: '', draggable: 'false' }),
    h('span', { class: 'brand-name' }, name),
  );
}

// 页面不可见时暂停背景 / 待机装饰动画（只切样式类，不影响任何业务计时）
function syncPaused() {
  document.body.classList.toggle('is-paused', document.visibilityState === 'hidden');
}
document.addEventListener('visibilitychange', syncPaused);
syncPaused();

/** 试穿中不下载广告素材，免得和实时画面抢带宽；下一轮再补 */
const inTryon = () => document.body.classList.contains('mode-tryon') && !isPlayerActive();
let lastData = '';
const sync = createDeviceSync({
  enabled: () => mode === 'bound',
  busy: () => inTryon() || isTryonActive() || isCharacterActive() || isConsumerActive()
    || isVoiceActive() || document.body.classList.contains('mode-device-admin'),
  push: async () => { await Promise.all([heartbeat(), flushEvents(), flushDiagnostics()]); },
  pull: async signal => {
    const [config, garments, catalog] = await Promise.all([
      request('device/config', { signal }), loadGarments({ force: true, signal }), loadCatalog({ force: true, signal }),
    ]);
    if (config.status !== 200) throw new Error(errorMessage(config.data, '配置同步失败'));
    if (signal.aborted) return;
    applyConfig(config.data);
    await refreshPlaylist({ signal, strict: true });
    if (signal.aborted) return;
    const fingerprint = JSON.stringify([config.data, garments, catalog, getPlaylist().version]);
    if (fingerprint !== lastData) {
      lastData = fingerprint;
      window.dispatchEvent(new Event('shanshang:data-sync'));
    }
  },
});
window.addEventListener('pagehide', () => sync.cancel());
if (import.meta.env.VITE_PRODUCT_EDITION !== 'buyout') {
  let activityNotice = false;
  window.addEventListener('shanshang:voice-activity', () => {
    activityNotice = true;
    window.dispatchEvent(new Event('shanshang:navigation'));
    activityNotice = false;
  });
  window.addEventListener('shanshang:navigation', () => {
    if (!activityNotice) voiceRuntime?.advanceGeneration();
  });
  window.addEventListener('shanshang:voice-preference', () => void syncVoice());
  window.addEventListener('storage', () => void syncVoice());
  document.addEventListener('visibilitychange', () => void syncVoice());
  window.addEventListener('pagehide', destroyVoice);
}

// ───────── 空闲：无操作进入待机播放；试穿页的 cleanup 负责 disconnect + 结算离屏 ─────────

function goIdle() {
  // 每日休眠期间不进待机播放（不放广告和声音）
  if (mode !== 'bound' || isAfterHours() || isPlayerActive() || isTryonActive() || isConsumerActive() || isCharacterActive() || isVoiceActive()
    || document.body.classList.contains('mode-device-admin') || document.querySelector('.glass-modal:not([hidden])')) return;
  clearSizingSession();
  resetToDeviceDefaultLocale();
  router.reset(homeEntry);
  router.push(playerEntry);
}

// ───────── 心跳：在线状态 + 背景切换 + 顺带补传计费队列 ─────────

/** 待机视频设置存在本机，键与 idle.js 一致（壳编号优先） */
function idleAdKey() {
  const id = loadIdentity();
  return id?.shellCode || id?.code || '';
}
/** 心跳上报本机当前的待机视频设置，后台据此显示「设备当前」 */
function currentIdleAd() {
  const key = idleAdKey();
  if (!key) return undefined;
  const { enabled, seconds, volume } = getIdleAdSettings(key);
  return { enabled, seconds, volume };
}
async function heartbeat(fromTimer = false) {
  if (heartbeatInFlight) return;
  const tokenUsed = identity?.token;
  if (!tokenUsed) return;
  heartbeatInFlight = true;
  let uiDelayMs = 0;
  if (fromTimer) {
    const tick = performance.now();
    uiDelayMs = lastHeartbeatTick === null ? 0 : tick - lastHeartbeatTick - HEARTBEAT_MS;
    lastHeartbeatTick = tick;
  }
  let responseReceived = false;
  try {
    const { status, data } = await request('device/heartbeat', {
      method: 'POST', body: { runtime: collectDeviceRuntime(uiDelayMs), idleAd: currentIdleAd() },
    });
    if (!identity || identity.token !== tokenUsed) return;
    responseReceived = true;
    networkRecovery.heartbeatRecovered();
    if (status === 401) {
      setMode('unauthenticated', showInvalidIdentity);
    } else if (status === 200) {
      acceptHeartbeatPoints(data);
      acceptHeartbeatPower(data);
      // 后台改了待机视频设置：写进本机并让待机计时马上换成新设置
      if (applyServerIdleAd(idleAdKey(), data?.idleAd)) refreshIdleSettings();
      applyBackground();
      if (typeof data?.sizingEnabled === 'boolean' && setDeviceSizingEnabled(data.sizingEnabled)) {
        window.dispatchEvent(new Event('shanshang:sizing-toggle'));
      }
      if (typeof data?.defaultLocale === 'string' || typeof data?.defaultUnit === 'string') {
        if (setDeviceDefaultLocale(data.defaultLocale, data.defaultUnit)) {
          applyDeviceDefaultLocale(data.defaultLocale, data.defaultUnit);
        }
      }
      if (typeof data?.status === 'string') {
        const prevMode = mode;
        const nextDelay = applyDeviceState({
          code: data.code || identity.code,
          status: data.status,
          merchantId: 'merchantId' in data ? data.merchantId : assignedMerchantId,
        });
        if (mode !== prevMode && !tickInFlight) scheduleTick(nextDelay);
      }
    }
  } catch (error) {
    if (!responseReceived) networkRecovery.heartbeatFailed();
    console.warn('[heartbeat] 失败', error?.message || error);
  } finally {
    heartbeatInFlight = false;
  }
  if (mode === 'bound') void flushSegments();
}

function startHeartbeat() {
  if (heartbeatTimer) return;
  // 定时关机遇到试穿 / 角色体验时等结束再关
  initPowerControl({ busy: () => isTryonActive() || isCharacterActive() });
  // 每日休眠：顾客正在用时不打断；进入时回首页（播放器随之停止），结束时直接回到待机播放
  initAfterHours({
    busy: () => isTryonActive() || isCharacterActive() || isConsumerActive() || isVoiceActive(),
    enter: () => {
      clearSizingSession();
      router.reset(homeEntry);
    },
    leave: () => goIdle(),
    openMaintenance: () => window.dispatchEvent(new Event('shanshang:open-maintenance')),
    hint: to => L(`休息中，${to} 开始营业`, `Closed for the night. Opens at ${to}`),
  });
  lastHeartbeatTick = performance.now();
  void heartbeat(false);
  heartbeatTimer = setInterval(() => void heartbeat(true), HEARTBEAT_MS);
}

// ───────── 埋点：每 10 秒批量上报一次本地队列；页面卸载时 keepalive 补发 ─────────

function startEvents() {
  if (eventsTimer) return;
  eventsTimer = setInterval(() => {
    if (mode === 'bound') void flushEvents();
  }, EVENTS_MS);
  window.addEventListener('pagehide', () => {
    if (mode === 'bound') void flushEvents({ keepalive: true });
  });
}

// ───────── 未绑定 / 停用 / 错误提示页 ─────────

function renderMessage(lines) {
  router.clear();
  const notice = h(
    'div',
    { class: 'notice' },
    lines.map(({ text, cls }) => h(cls === 'code' ? 'div' : 'p', { class: cls }, text)),
  );
  view.replaceChildren(notice);
  return notice;
}

function showPending(code) {
  renderMessage([
    { text: L('设备尚未绑定', 'Device Not Bound') },
    { text: code, cls: 'code' },
    { text: L('请平台管理员在「总后台 → 设备管理 → 绑定设备」录入上方设备码', 'Please enter the code above in Admin Console -> Devices -> Bind Device'), cls: 'hint' },
    { text: L(`当前地址：${location.origin}`, `URL: ${location.origin}`), cls: 'hint' },
    ...(identity?.shellCode ? [{ text: L(`广告机标识：${identity.shellCode}`, `Kiosk ID: ${identity.shellCode}`), cls: 'hint' }] : []),
  ]);
}

function showDisabled(code) {
  renderMessage([
    { text: L('设备已停用', 'Device Disabled'), cls: 'error' },
    { text: code, cls: 'code' },
    { text: L('管理员已关闭此设备的使用权限，开启后将自动恢复', 'This device has been disabled by an administrator and will resume once re-enabled'), cls: 'hint' },
  ]);
}

function showError(message) {
  renderMessage([{ text: message, cls: 'error' }, { text: L('稍后自动重试', 'Retrying automatically…'), cls: 'hint' }]);
}

function showInvalidIdentity() {
  if (!identity) return;
  const notice = renderMessage([
    { text: '设备凭证暂时无法验证，已保留原设备码', cls: 'error' },
    { text: identity.code, cls: 'code' },
    { text: `当前地址：${location.origin}`, cls: 'hint' },
    { text: '正在重试连接，请管理员核对设备记录和访问地址', cls: 'hint' },
  ]);
  if (identity.native) return;
  const reset = button('重新登记设备', () => {
    if (!window.confirm('重新登记会生成新设备码，需要管理员重新绑定。确定继续？')) return;
    try {
      clearIdentity();
      if (typeof Event === 'function') window.dispatchEvent(new Event('shanshang:device-identity-changed'));
      identity = null;
      destroyVoice();
      setToken(null);
      mode = null;
      reset.disabled = true;
      renderMessage([{ text: '正在重新登记…' }]);
    } catch {
      showError('无法清除旧设备凭证，请允许此浏览器保存网站数据后重试');
    }
  });
  notice.append(reset);
}

function enterBound() {
  destroyVoice();
  voiceConfigOwner = '';
  sync.cancel();
  invalidateGarments();
  invalidateCatalog();
  lastData = '';
  void flushSegments();
  void flushEvents(); // 开机 / 重新绑定后补报上次留下的埋点
  startEvents();
  router.reset(homeEntry);
  void sync.trigger();
  if (!idleWatch) idleWatch = startIdleWatch(goIdle);
  else idleWatch.reset(true);
}

// ───────── 注册 / 绑定轮询（沿用原流程） ─────────

/** 当前页面优先复用已取得的凭证；保存失败重试时不能再次注册。 */
async function ensureIdentity() {
  const existing = loadIdentity();
  if (!identity) identity = await loadNativeIdentity(existing) || existing;
  if (identity) {
    if (!identity.native && (existing?.token !== identity.token || existing?.code !== identity.code)) saveIdentity(identity);
    return identity;
  }
  assertIdentityStorage();
  const { status, data } = await request('device/register', { method: 'POST', token: null });
  if (status !== 201 || !data?.token) throw new Error(errorMessage(data, `设备注册失败（${status}）`));
  identity = { code: data.code, token: data.token };
  saveIdentity(identity);
  return identity;
}

function setMode(next, render) {
  if (next !== 'bound') resetPoints();
  if (mode === next && next !== 'error') return;
  if (next !== 'bound') {
    sync.cancel();
    invalidateGarments();
    invalidateCatalog();
    lastData = '';
  }
  mode = next;
  if (next !== 'bound') destroyVoice();
  render();
}

function applyDeviceState(data) {
  applyBackground();
  if (data.status === 'bound') {
    if (assignedMerchantId !== data.merchantId) {
      if (assignedMerchantId !== undefined && typeof Event === 'function') {
        window.dispatchEvent(new Event('shanshang:device-identity-changed'));
      }
      assignedMerchantId = data.merchantId;
      mode = null;
    }
    setMode('bound', enterBound);
    return BOUND_POLL_MS;
  }
  if (data.status === 'disabled') {
    setMode('disabled', () => showDisabled(data.code));
  } else {
    setMode('pending', () => showPending(data.code));
  }
  return POLL_MS;
}

function scheduleTick(delay) {
  if (tickTimer !== null) clearTimeout(tickTimer);
  tickTimer = setTimeout(() => {
    tickTimer = null;
    void tick();
  }, delay);
}

function triggerStatusCheck() {
  if (tickInFlight) {
    tickQueued = true;
    return;
  }
  if (tickTimer !== null) {
    clearTimeout(tickTimer);
    tickTimer = null;
  }
  void tick();
}

window.addEventListener('shanshang:device-access-denied', () => {
  destroyVoice();
  voiceConfigOwner = '';
  triggerStatusCheck();
});

async function tick() {
  if (tickInFlight) {
    tickQueued = true;
    return;
  }
  tickInFlight = true;
  let delay = POLL_MS;
  try {
    identity = await ensureIdentity();
    const tokenUsed = identity.token;
    setToken(tokenUsed);
    startHeartbeat();
    const { status, data } = await request('device/status');
    if (!identity || identity.token !== tokenUsed) {
      delay = 1000;
      return;
    }
    if (status === 401) {
      setMode('unauthenticated', showInvalidIdentity);
      delay = RETRY_MS;
    } else if (status !== 200) {
      throw new Error(errorMessage(data, `查询设备状态失败（${status}）`));
    } else {
      delay = applyDeviceState(data);
    }
  } catch (error) {
    if (mode === 'bound') {
      // 已在使用中：网络抖动不打断用户，下次再确认
      delay = RETRY_MS;
    } else {
      mode = 'error';
      showError(error instanceof TypeError ? '网络异常，正在重新连接…' : error.message);
      delay = RETRY_MS;
    }
  } finally {
    tickInFlight = false;
    if (tickQueued) {
      tickQueued = false;
      scheduleTick(0);
    } else {
      scheduleTick(delay);
    }
  }
}

applyBackground();
renderMessage([{ text: '正在连接…' }]);
startAutoUpdateWatch(() => (
  !isTryonActive()
  && !isConsumerActive()
  && !isCharacterActive()
  && !document.querySelector('.glass-modal:not([hidden])')
  && !document.querySelector('.sizing-scene')
));
tick();
