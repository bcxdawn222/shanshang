/**
 * 设备配置（GET /api/device/config）的本地副本。
 * 存一份到 localStorage：断网开机时待机画面仍能显示平台名，空闲/试穿上限仍按上次下发的值。
 */
import {
  DEFAULT_CHARACTER_SECONDS,
  MAX_CHARACTER_SECONDS,
  isCalibration,
  isCharacterSeconds,
  isLocale,
  isUnitSystem,
} from '../../../packages/shared/src/consumer.ts';
const STORAGE_KEY = 'shanshang.config.v1';
const DEFAULTS = Object.freeze({
  platformName: '闪裳Live',
  logoUrl: '',
  background: 'white',
  tryonMaxMinutes: 5,
  idleMinutes: 4,
  maintenancePinConfigured: false,
  voiceAgent: Object.freeze({ enabled: false, devTextInput: false, maxAudioSeconds: 15, maxTextLength: 200 }),
  sizing: Object.freeze({ enabled: false, calibration: null }),
  locale: Object.freeze({ defaultLocale: 'zh', defaultUnit: 'metric' }),
  contact: Object.freeze({
    companyName: '',
    phone: '',
    address: '',
    companyIntro: '',
    agencyText: '',
    wechatQrUrl: '',
  }),
});

function intIn(value, min, max, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

function normalize(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const voice = c.voiceAgent && typeof c.voiceAgent === 'object' && c.voiceAgent.enabled === true
    ? c.voiceAgent : {};
  const sizingRaw = c.sizing && typeof c.sizing === 'object' ? c.sizing : {};
  const localeRaw = c.locale && typeof c.locale === 'object' ? c.locale : {};
  const contactRaw = c.contact && typeof c.contact === 'object' ? c.contact : {};
  const defaultLocale = isLocale(localeRaw.defaultLocale) ? localeRaw.defaultLocale : 'zh';
  const defaultUnit = isUnitSystem(localeRaw.defaultUnit)
    ? localeRaw.defaultUnit
    : (defaultLocale === 'en' ? 'imperial' : 'metric');
  return {
    platformName: typeof c.platformName === 'string' && c.platformName.trim() ? c.platformName : DEFAULTS.platformName,
    logoUrl: typeof c.logoUrl === 'string' ? c.logoUrl : '',
    background: 'white',
    tryonMaxMinutes: intIn(c.tryonMaxMinutes, 1, 30, DEFAULTS.tryonMaxMinutes),
    idleMinutes: intIn(c.idleMinutes, 1, 60, DEFAULTS.idleMinutes),
    maintenancePinConfigured: c.maintenancePinConfigured === true,
    voiceAgent: {
      enabled: voice.enabled === true,
      devTextInput: voice.enabled === true && voice.devTextInput === true,
      maxAudioSeconds: intIn(voice.maxAudioSeconds, 1, 15, 15),
      maxTextLength: intIn(voice.maxTextLength, 1, 200, 200),
    },
    sizing: {
      enabled: sizingRaw.enabled === true,
      calibration: isCalibration(sizingRaw.calibration) ? sizingRaw.calibration : null,
    },
    locale: { defaultLocale, defaultUnit },
    contact: {
      companyName: typeof contactRaw.companyName === 'string' ? contactRaw.companyName.trim() : '',
      phone: typeof contactRaw.phone === 'string' ? contactRaw.phone.trim() : '',
      address: typeof contactRaw.address === 'string' ? contactRaw.address.trim() : '',
      companyIntro: typeof contactRaw.companyIntro === 'string' ? contactRaw.companyIntro.trim() : '',
      agencyText: typeof contactRaw.agencyText === 'string' ? contactRaw.agencyText.trim() : '',
      wechatQrUrl: typeof contactRaw.wechatQrUrl === 'string' ? contactRaw.wechatQrUrl.trim() : '',
    },
  };
}

function load() {
  try {
    return normalize(JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'));
  } catch {
    return { ...DEFAULTS };
  }
}

let state = load();

export function getDeviceConfig() {
  return state;
}

export function setDeviceConfig(cfg) {
  state = normalize(cfg);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* 存不下不影响使用 */
  }
  return state;
}

export function setDeviceSizingEnabled(enabled) {
  const next = Boolean(enabled);
  if (state.sizing?.enabled === next) return false;
  state = { ...state, sizing: { enabled: next, calibration: state.sizing?.calibration ?? null } };
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
  return true;
}

export function setDeviceSizingCalibration(calibration) {
  state = { ...state, sizing: { enabled: state.sizing?.enabled === true, calibration: isCalibration(calibration) ? calibration : null } };
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
  return state.sizing.calibration;
}

function homeSizingKey(deviceCode) {
  return `shanshang.home-sizing.v1.${deviceCode || 'default'}`;
}

export function getHomeSizingPreference(deviceCode) {
  try {
    const raw = localStorage.getItem(homeSizingKey(deviceCode));
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
  } catch (error) {
    console.warn('[config] 无法读取首页体型尺码开关', error);
  }
  return null;
}

export function saveHomeSizingPreference(deviceCode, enabled) {
  const next = Boolean(enabled);
  try {
    localStorage.setItem(homeSizingKey(deviceCode), next ? '1' : '0');
  } catch (error) {
    console.warn('[config] 无法保存首页体型尺码开关', error);
  }
  return next;
}

/** 首页是否展示「体型尺码」入口：默认直接对外展示，支持设备设置里一键开关并持久化到本机。 */
export function isHomeSizingVisible(deviceCode) {
  const localPref = getHomeSizingPreference(deviceCode);
  if (localPref !== null) return localPref;
  return true;
}

export function setDeviceDefaultLocale(defaultLocale, defaultUnit) {
  const nextLocale = isLocale(defaultLocale) ? defaultLocale : (state.locale?.defaultLocale || 'zh');
  const nextUnit = isUnitSystem(defaultUnit) ? defaultUnit : (state.locale?.defaultUnit || (nextLocale === 'en' ? 'imperial' : 'metric'));
  if (state.locale?.defaultLocale === nextLocale && state.locale?.defaultUnit === nextUnit) return false;
  state = { ...state, locale: { defaultLocale: nextLocale, defaultUnit: nextUnit } };
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
  return true;
}

export const MAX_TRYON_SECONDS = 40;

function secondsKey(deviceCode, list = false) {
  if (!deviceCode) throw new Error('设备身份尚未就绪，无法保存时长');
  return `shanshang.${list ? 'flash' : 'tryon'}-seconds.v1.${deviceCode}`;
}

export function getTryonSeconds(deviceCode, list = false) {
  if (!deviceCode) return MAX_TRYON_SECONDS;
  try {
    return intIn(localStorage.getItem(secondsKey(deviceCode, list)), 1, MAX_TRYON_SECONDS, MAX_TRYON_SECONDS);
  } catch (error) {
    console.warn('[config] 无法读取本机试穿时长', error);
    return MAX_TRYON_SECONDS;
  }
}

export function saveTryonSeconds(deviceCode, value, list = false) {
  const key = secondsKey(deviceCode, list);
  if (!Number.isInteger(value) || value < 1 || value > MAX_TRYON_SECONDS) {
    throw new Error(`请输入 1～${MAX_TRYON_SECONDS} 之间的整数`);
  }
  localStorage.setItem(key, String(value));
  if (localStorage.getItem(key) !== String(value)) {
    throw new Error('未能保存时长，请检查设备存储权限');
  }
}

export const MAX_IDLE_AD_SECONDS = 3600;

export function getCharacterSeconds(deviceCode) {
  if (!deviceCode) return DEFAULT_CHARACTER_SECONDS;
  try {
    const value = Number(localStorage.getItem(`shanshang.character-seconds.v1.${deviceCode}`));
    return isCharacterSeconds(value) ? value : DEFAULT_CHARACTER_SECONDS;
  } catch (error) {
    console.warn('[config] 无法读取角色体验时长', error);
    return DEFAULT_CHARACTER_SECONDS;
  }
}

export function saveCharacterSeconds(deviceCode, seconds) {
  if (!deviceCode) throw new Error('设备身份尚未就绪，无法保存时长');
  if (!isCharacterSeconds(seconds)) throw new Error(`角色体验请输入 1～${MAX_CHARACTER_SECONDS} 之间的整数`);
  const key = `shanshang.character-seconds.v1.${deviceCode}`;
  localStorage.setItem(key, String(seconds));
  if (localStorage.getItem(key) !== String(seconds)) throw new Error('未能保存时长，请检查设备存储权限');
}

export function getIdleAdSettings(deviceCode) {
  const defaultSeconds = state.idleMinutes * 60;
  try {
    const saved = deviceCode && JSON.parse(localStorage.getItem(`shanshang.idle-ads.v1.${deviceCode}`) || 'null');
    if (saved && typeof saved.enabled === 'boolean') {
      return {
        enabled: saved.enabled,
        seconds: intIn(saved.seconds, 1, MAX_IDLE_AD_SECONDS, defaultSeconds),
        volume: intIn(saved.volume, 0, 100, 0),
      };
    }
  } catch (error) {
    console.warn('[config] 无法读取轮播设置', error);
  }
  return { enabled: true, seconds: defaultSeconds, volume: 0 };
}

/** @param {string} deviceCode @param {{ enabled: boolean, seconds: number, volume: number }} value */
export function saveIdleAdSettings(deviceCode, value) {
  if (!deviceCode) throw new Error('设备身份尚未就绪，无法保存轮播设置');
  if (!Number.isInteger(value.seconds) || value.seconds < 1 || value.seconds > MAX_IDLE_AD_SECONDS) {
    throw new Error(`请输入 1～${MAX_IDLE_AD_SECONDS} 之间的整数`);
  }
  if (!Number.isInteger(value.volume) || value.volume < 0 || value.volume > 100) {
    throw new Error('广告音量须为 0～100 之间的整数');
  }
  localStorage.setItem(`shanshang.idle-ads.v1.${deviceCode}`, JSON.stringify(value));
}

/**
 * 后台下发的待机视频设置（心跳 idleAd）。后台每保存一次 updatedAt 就变，变了才覆盖本机；
 * 之后现场在维护设置里改的照样生效，直到后台再改（谁后改听谁的）。返回是否写入了本机。
 * @param {string} deviceCode
 * @param {unknown} server
 */
export function applyServerIdleAd(deviceCode, server) {
  if (!deviceCode || !server || typeof server !== 'object') return false;
  const { enabled, seconds, volume, updatedAt } = /** @type {Record<string, unknown>} */ (server);
  if (typeof enabled !== 'boolean' || typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return false;
  const key = `shanshang.idle-ads.server-at.v1.${deviceCode}`;
  if (localStorage.getItem(key) === String(updatedAt)) return false;
  try {
    saveIdleAdSettings(deviceCode, { enabled, seconds: Number(seconds), volume: Number(volume) });
  } catch (error) {
    console.warn('[config] 后台下发的待机设置无效，已忽略', error);
    return false;
  }
  localStorage.setItem(key, String(updatedAt));
  return true;
}
