// 记住用户上次的选择（页签、筛选、搜索词、上次打开的页面），按账号存在浏览器里。
// 换账号互不影响；读不到或值不合法时用页面默认值。
import { watch, type Ref } from 'vue';
import { store } from '../store.js';

const keyOf = (name: string): string | null => {
  const id = (store.account as { id?: number } | null)?.id;
  return id ? `shanshang.ui.v1.${id}.${name}` : null;
};

export function loadRemembered(name: string): unknown {
  try {
    const key = keyOf(name);
    const raw = key ? localStorage.getItem(key) : null;
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function saveRemembered(name: string, value: unknown): void {
  try {
    const key = keyOf(name);
    if (key) localStorage.setItem(key, JSON.stringify(value));
  } catch { /* 隐私模式或存满时不记 */ }
}

/**
 * 让一个 ref 记住上次的值：先用存下的值（合法才用），之后每次变化都存。
 * allowed：允许的取值列表，或校验函数；不传时只要类型和默认值一样就接受。
 */
export function remember<T>(name: string, r: Ref<T>, allowed?: readonly unknown[] | ((v: unknown) => boolean)): Ref<T> {
  const saved = loadRemembered(name);
  const ok = saved !== undefined && (Array.isArray(allowed)
    ? allowed.includes(saved)
    : typeof allowed === 'function' ? allowed(saved) : typeof saved === typeof r.value);
  if (ok) r.value = saved as T;
  watch(r, v => saveRemembered(name, v));
  return r;
}

/** 数字或空（如按商家、按品类筛选） */
export const idOrEmpty = (v: unknown) => v === null || v === '' || (typeof v === 'number' && Number.isInteger(v) && v > 0);
