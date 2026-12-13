// 接口地址按构建 base 计算（不能按当前页面路径，history 路由下层级不固定）：
// 线上 /sl/admin/ → /sl/api/，开发时 / → /api/
const API_BASE = new URL('../api/', new URL(import.meta.env.BASE_URL, location.origin)).pathname;
const REQUEST_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 120_000;

/**
 * 服务端返回的媒体相对路径（media/garments/xxx.jpg）转成可访问地址；
 * 已是绝对路径或完整 URL 的（如快照图片 /sl/s/<token>/image）原样返回
 */
export function mediaUrl(path) {
  if (!path) return '';
  return /^(https?:)?\/\//.test(path) || path.startsWith('/') ? path : API_BASE + path;
}

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function fetchWithTimeout(url, init, timeoutMs, readResponse, externalSignal) {
  if (externalSignal?.aborted) throw new ApiError(0, 'ABORTED', '已取消请求');
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const result = await readResponse(response);
    if (timedOut) throw new ApiError(0, 'TIMEOUT', '请求超时，请检查网络后重试');
    if (externalSignal?.aborted) throw new ApiError(0, 'ABORTED', '已取消请求');
    return result;
  } catch (error) {
    if (timedOut) throw new ApiError(0, 'TIMEOUT', '请求超时，请检查网络后重试');
    if (externalSignal?.aborted) throw new ApiError(0, 'ABORTED', '已取消请求');
    throw error;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/*
 * 会话失效（401）统一处理：由 main.js 注入回调（清账号、跳登录），避免 api.js 反向依赖 router。
 * 登录、退出、查询当前账号这类接口本来就可能 401，不触发跳转。
 */
let unauthorizedHandler = null;
let sessionEpoch = 0;
export function bumpSessionEpoch() {
  sessionEpoch += 1;
  return sessionEpoch;
}
export function onUnauthorized(fn) {
  unauthorizedHandler = fn;
}
function checkUnauthorized(status, path, reqEpoch, aborted = false) {
  if (
    status === 401 &&
    unauthorizedHandler &&
    !aborted &&
    reqEpoch === sessionEpoch &&
    !/^\/?auth\/(?:me|logout|(?:admin|merchant)\/login)(?:[/?#]|$)/.test(path)
  ) {
    unauthorizedHandler();
  }
}

/**
 * 统一请求：带 Cookie，服务端错误格式 { error: { code, message } }。
 * @param {string} path
 * @param {{method?: string, body?: unknown, query?: Record<string, string|number|boolean|null|undefined>, signal?: AbortSignal, timeoutMs?: number}} options
 * @returns {Promise<unknown>}
 */
export async function api(path, { method = 'GET', body, query, signal, timeoutMs } = {}) {
  const reqEpoch = sessionEpoch;
  let url = API_BASE + path.replace(/^\//, '');
  if (query) {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ''));
    if ([...qs].length) url += `?${qs}`;
  }
  const init = { method, credentials: 'same-origin', headers: {} };
  if (body instanceof FormData) {
    // 文件上传：Content-Type 由浏览器带 boundary 自动生成
    init.body = body;
  } else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  try {
    return await fetchWithTimeout(
      url,
      init,
      timeoutMs ?? (body instanceof FormData ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS),
      async res => {
        const text = await res.text();
        let data = null;
        if (text) {
          try {
            data = JSON.parse(text);
          } catch {
            if (res.ok) {
              throw new ApiError(res.status, 'INVALID_RESPONSE', '服务端返回的数据格式不正确，请重试');
            }
          }
        }
        if (!res.ok) {
          checkUnauthorized(res.status, path, reqEpoch, Boolean(signal?.aborted));
          const fallback = res.status === 413 ? '文件过大，服务器拒绝接收' : `请求失败（${res.status}）`;
          throw new ApiError(res.status, data?.error?.code ?? 'HTTP_ERROR', data?.error?.message ?? fallback);
        }
        return data;
      },
      signal,
    );
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(0, 'NETWORK', '网络异常，请检查连接');
  }
}

/**
 * 下载文件（如导出 Excel）：带 Cookie，文件名取响应头 Content-Disposition（优先 filename*），
 * 失败时按 { error: { code, message } } 抛 ApiError
 * @param {string} path
 * @param {{query?: Record<string, string|number|boolean|null|undefined>, filename?: string, signal?: AbortSignal}} options
 */
export async function apiDownload(path, { query, filename = 'download', signal } = {}) {
  const reqEpoch = sessionEpoch;
  let url = API_BASE + path.replace(/^\//, '');
  if (query) {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ''));
    if ([...qs].length) url += `?${qs}`;
  }
  let download;
  try {
    download = await fetchWithTimeout(
      url,
      { credentials: 'same-origin' },
      DOWNLOAD_TIMEOUT_MS,
      async res => {
        if (!res.ok) {
          checkUnauthorized(res.status, path, reqEpoch, Boolean(signal?.aborted));
          const data = await res.json().catch(() => null);
          const fallback = res.status === 413 ? '文件过大，服务器拒绝接收' : `请求失败（${res.status}）`;
          throw new ApiError(res.status, data?.error?.code ?? 'HTTP_ERROR', data?.error?.message ?? fallback);
        }
        return { disposition: res.headers.get('content-disposition') ?? '', blob: await res.blob() };
      },
      signal,
    );
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(0, 'NETWORK', '网络异常，请检查连接');
  }
  const cd = download.disposition;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  const plain = /filename="([^"]+)"/i.exec(cd);
  const name = star ? decodeURIComponent(star[1]) : plain ? plain[1] : filename;
  const href = URL.createObjectURL(download.blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/**
 * 带进度的上传（fetch 拿不到上传进度，这里用 XMLHttpRequest）。
 * onProgress(0~100)；signal 可中途取消。错误格式与 api() 一致。
 * @param {string} path
 * @param {FormData} body
 * @param {{method?: string, onProgress?: (percent: number) => void, signal?: AbortSignal, timeoutMs?: number}} options
 */
export function apiUpload(path, body, { method = 'POST', onProgress, signal, timeoutMs = UPLOAD_TIMEOUT_MS } = {}) {
  if (signal?.aborted) return Promise.reject(new ApiError(0, 'ABORTED', '已取消上传'));
  const reqEpoch = sessionEpoch;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, API_BASE + path.replace(/^\//, ''));
    xhr.withCredentials = true;
    xhr.timeout = timeoutMs;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(Math.min(Math.round((e.loaded / e.total) * 100), 100));
    };
    xhr.onload = () => {
      let data = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        // 非 JSON（如 nginx 的 413 页面）
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data);
      checkUnauthorized(xhr.status, path, reqEpoch, Boolean(signal?.aborted));
      const fallback = xhr.status === 413 ? '文件过大，服务器拒绝接收' : `请求失败（${xhr.status}）`;
      reject(new ApiError(xhr.status, data?.error?.code ?? 'HTTP_ERROR', data?.error?.message ?? fallback));
    };
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK', '网络异常，请检查连接'));
    xhr.onabort = () => reject(new ApiError(0, 'ABORTED', '已取消上传'));
    xhr.ontimeout = () => reject(new ApiError(0, 'TIMEOUT', '上传超时，请检查网络后重试'));
    if (signal) {
      const abort = () => xhr.abort();
      signal.addEventListener('abort', abort, { once: true });
      xhr.onloadend = () => signal.removeEventListener('abort', abort);
    }
    xhr.send(body);
  });
}
