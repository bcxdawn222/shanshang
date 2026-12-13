// 设备入口 /mc/ 与接口 /sl/api/ 独立配置，开发时使用 /api/。
export const API_BASE = import.meta.env.VITE_DEVICE_API_BASE
  || new URL('../api/', new URL(import.meta.env.BASE_URL, location.origin)).pathname;

export const STORAGE_KEY = 'shanshang.device';
const STORAGE_ERROR = '无法保存设备凭证，请允许此浏览器保存网站数据，关闭自动清理后重试';
const REQUEST_TIMEOUT_MS = 20_000;

let currentToken = null;

export function setToken(token) {
  currentToken = token || null;
  if (typeof globalThis !== 'undefined') globalThis.__shanshangDeviceToken = currentToken;
}

export function prepareDeviceRequest(path, token = undefined) {
  const auth = token === undefined ? currentToken : token;
  /** @type {Record<string, string>} */
  const headers = {};
  if (auth) headers.Authorization = `Bearer ${auth}`;
  return { url: API_BASE + path.replace(/^\//, ''), headers, auth };
}

export function notifyDeviceAccessDenied(status, data, auth) {
  if (status === 403 && data?.error?.code === 'DEVICE_NOT_BOUND' && auth
    && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
    window.dispatchEvent(new Event('shanshang:device-access-denied'));
  }
}

export function loadIdentity() {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    return v?.code && v?.token ? v : null;
  } catch {
    return null;
  }
}

export function saveIdentity(identity) {
  try {
    const value = JSON.stringify(identity);
    localStorage.setItem(STORAGE_KEY, value);
    if (localStorage.getItem(STORAGE_KEY) !== value) throw new Error(STORAGE_ERROR);
  } catch {
    throw new Error(STORAGE_ERROR);
  }
}

/** 注册前确认可读写，避免服务端已建档但本机一直无法保存。 */
export function assertIdentityStorage() {
  const key = `${STORAGE_KEY}.probe`;
  try {
    localStorage.setItem(key, 'ok');
    const readable = localStorage.getItem(key) === 'ok';
    localStorage.removeItem(key);
    if (!readable) throw new Error(STORAGE_ERROR);
  } catch {
    throw new Error(STORAGE_ERROR);
  }
}

export function clearIdentity() {
  localStorage.removeItem(STORAGE_KEY);
}

/** 外壳在浏览器之外持久保存凭证；旧网页身份首次接入时一并迁入。 */
export async function loadNativeIdentity(previous) {
  const bridge = window.MagicMirrorKiosk;
  if (typeof bridge?.getShanshangIdentity !== 'function') return null;
  let timer;
  const native = await Promise.race([
    Promise.resolve(bridge.getShanshangIdentity(previous)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('读取客户端身份超时，请稍后重试')), 10_000);
    }),
  ]).finally(() => clearTimeout(timer));
  if (!native || typeof native.token !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(native.token) ||
      typeof native.shellCode !== 'string' || !/^[A-F0-9]{10}$/.test(native.shellCode)) {
    throw new Error('客户端身份返回格式不正确，请更新广告机客户端');
  }
  const { status, data } = await request('device/register', { method: 'POST', token: null,
    body: { installationToken: native.token, shellCode: native.shellCode } });
  if (![200, 201].includes(status) || typeof data?.code !== 'string' ||
      !/^[A-Z0-9]{8}$/.test(data.code) || data.token !== native.token) {
    throw new Error(errorMessage(data, `读取固定设备身份失败（${status}）`));
  }
  const identity = { code: data.code, token: native.token, native: true, shellCode: native.shellCode };
  try {
    saveIdentity(identity);
  } catch {
    console.warn('[identity] 浏览器无法保存，继续使用广告机客户端的持久凭证');
  }
  return identity;
}

/**
 * 统一请求。默认带当前设备令牌；有 body 时才发 JSON（Fastify 对空 JSON body 会报 400）。
 * form：传 FormData 时按 multipart 发送（Content-Type 由浏览器带 boundary 自动生成）。
 * 返回 { status, data, headers }，网络异常时抛 TypeError，由调用方决定怎么提示。
 */
/**
 * @param {string} path
 * @param {{method?: string, body?: unknown, form?: FormData, token?: string|null, keepalive?: boolean, timeoutMs?: number, signal?: AbortSignal}} options
 */
export async function request(path, { method = 'GET', body, form, token, keepalive = false, timeoutMs = REQUEST_TIMEOUT_MS, signal } = {}) {
  const { url, headers, auth } = prepareDeviceRequest(path, token);
  const init = { method, headers, keepalive };
  if (form !== undefined) {
    init.body = form;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    let data = null;
    try {
      data = await res.json();
    } catch (parseError) {
      if (signal?.aborted || controller.signal.aborted) throw parseError;
    }
    notifyDeviceAccessDenied(res.status, data, auth);
    return { status: res.status, data, headers: res.headers };
  } catch (error) {
    if (signal?.aborted) throw new DOMException('同步已暂停', 'AbortError');
    if (controller.signal.aborted) throw new Error('请求超时，请检查网络后重试');
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    clearTimeout(timer);
  }
}

export function errorMessage(data, fallback) {
  return data?.error?.message || fallback;
}

/** 服务端返回的媒体相对路径（media/garments/xxx.jpg）由 /api/media/... 提供；完整 URL 或站内绝对路径原样返回 */
export function mediaUrl(path) {
  if (!path) return '';
  if (/^(https?:)?\/\//i.test(path) || path.startsWith('/')) return path;
  return API_BASE + String(path).replace(/^\//, '');
}

/** 平台 Logo：后台配置了 logoUrl 用配置的，否则用默认 S 图标（ACC-05，public/logo.png） */
export function logoSrc(logoUrl) {
  return logoUrl ? mediaUrl(logoUrl) : `${import.meta.env.BASE_URL}logo.png`;
}
