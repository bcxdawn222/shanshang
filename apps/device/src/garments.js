import { errorMessage, request } from './api.js';

/** 设备服饰清单，短时缓存，层级间来回切换不重复拉取；客户端按性别/类型/品牌/品类筛选 */
const TTL_MS = 60_000;
let cache = null;

export async function loadGarments({ force = false, signal } = {}) {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache.items;
  let result;
  try { result = await request('device/garments', { signal }); }
  catch (error) { if (!force && cache) return cache.items; throw error; }
  const { status, data } = result;
  if (status !== 200) throw new Error(errorMessage(data, `获取服饰失败（${status}）`));
  if (signal?.aborted) throw new DOMException('资料同步已暂停', 'AbortError');
  if (!Array.isArray(data?.items)) throw new Error('服饰列表格式不正确');
  const items = data.items;
  cache = { at: Date.now(), items };
  return items;
}

export function invalidateGarments() {
  cache = null;
}

export const isBanquet = (g) => Array.isArray(g.scenes) && g.scenes.some((s) => String(s).includes('宴会'));

/** 按 key 分组，保持首次出现顺序 */
export function groupBy(list, keyFn) {
  const map = new Map();
  for (const item of list) {
    const key = keyFn(item);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return map;
}
