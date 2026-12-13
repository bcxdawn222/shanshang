import { computed, onBeforeUnmount, ref, unref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { loadRemembered, saveRemembered } from './useRemember';

// 按 'a.b.c' 取嵌套字段
const pick = (row, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), row);

function toText(v) {
  if (v == null) return '';
  if (Array.isArray(v)) return v.map(toText).join(' ');
  return String(v);
}

/**
 * 一次拉全量的列表：前端本地关键字搜索 + 筛选条件同步到 URL。
 *
 * rows    ref / computed，原始行
 * fields  要搜索的字段：字符串路径（如 'merchant.brandName'）或 (row) => 值
 * filters 页面已有的筛选状态，{ 名称: ref } 或 { 名称: { ref, values } }；
 *         ref 的初始值视为默认值（默认值不写进 URL），values 为允许的取值（防止 URL 里的脏值被带进请求）
 *
 * 关键字写在 route.query.q；用 router.replace，不产生历史记录。
 * 必须在 setup 里、首次加载之前调用，这样刷新 / 返回时先从 URL 恢复再请求。
 */
export function useListQuery(rows, fields, filters = {}) {
  const route = useRoute();
  const router = useRouter();
  const path = route.path;

  const entries = Object.entries(filters).map(([key, f]) => {
    const r = f && 'ref' in f && !('value' in f) ? f.ref : f;
    const values = f && Array.isArray(f.values) ? f.values : null;
    return { key, ref: r, values, def: r.value };
  });

  // 从 URL 恢复；URL 里一个参数都没有（从菜单点进来）时，恢复上次在本页的选择
  const memo = `list:${path}`;
  const fromUrl = typeof route.query.q === 'string' || entries.some((e) => typeof route.query[e.key] === 'string');
  const saved = fromUrl ? null : loadRemembered(memo);
  const source = saved && typeof saved === 'object' ? saved : route.query;
  const q = source.q;
  const keyword = ref(typeof q === 'string' ? q : '');
  for (const { key, ref: r, values } of entries) {
    const v = source[key];
    if (typeof v === 'string' && (!values || values.includes(v))) r.value = v;
  }
  const restored = Boolean(saved && typeof saved === 'object');

  let focusTimer = null;

  function applyFromRoute() {
    if (route.path !== path) return;
    const nextQ = typeof route.query.q === 'string' ? route.query.q : '';
    if (keyword.value !== nextQ) keyword.value = nextQ;
    for (const { key, ref: r, values, def } of entries) {
      const v = route.query[key];
      const next = typeof v === 'string' && (!values || values.includes(v)) ? v : def;
      if (r.value !== next) r.value = next;
    }
  }

  // 同步到 URL：保留其他 query，只覆盖本页管理的键
  function syncUrl() {
    if (route.path !== path) return; // 已离开本页
    const query = { ...route.query };
    const kw = keyword.value.trim();
    if (kw) query.q = kw;
    else delete query.q;
    for (const e of entries) {
      if (e.ref.value === e.def) delete query[e.key];
      else query[e.key] = String(e.ref.value ?? '');
    }
    const same =
      Object.keys(query).length === Object.keys(route.query).length &&
      Object.keys(query).every((k) => route.query[k] === query[k]);
    if (same) return;
    // Shell 在 fullPath 变化后会把焦点移到 el-main；这里只是改 query，焦点还给原控件，避免打字时输入框失焦
    const active = document.activeElement;
    router.replace({ query }).finally(() => {
      clearTimeout(focusTimer);
      focusTimer = setTimeout(() => {
        if (active && active !== document.activeElement && document.contains(active)) active.focus({ preventScroll: true });
      });
    });
  }

  // 关键字防抖后再写 URL（过滤本身是即时的）；筛选项立即写
  let timer = null;
  watch(keyword, () => {
    clearTimeout(timer);
    timer = setTimeout(syncUrl, 300);
  });
  watch(() => entries.map((e) => e.ref.value), syncUrl);
  watch(() => route.query, applyFromRoute);
  // 记住本页的筛选和搜索词（按账号）
  watch([keyword, () => entries.map((e) => e.ref.value)], () => {
    if (route.path !== path) return;
    saveRemembered(memo, Object.fromEntries([['q', keyword.value.trim()], ...entries.map((e) => [e.key, String(e.ref.value ?? '')])]));
  });
  // 恢复了上次的选择：同步进 URL，刷新和分享链接都一致
  if (restored) syncUrl();
  onBeforeUnmount(() => {
    clearTimeout(timer);
    clearTimeout(focusTimer);
  });

  const terms = computed(() => keyword.value.trim().toLowerCase().split(/\s+/).filter(Boolean));

  // 大小写不敏感的包含匹配；空格分隔的多个词要全部命中（可分别命中不同字段）
  const filtered = computed(() => {
    const list = unref(rows) || [];
    const words = terms.value;
    if (!words.length) return list;
    return list.filter((row) => {
      const hay = fields
        .map((f) => toText(typeof f === 'function' ? f(row) : pick(row, f)))
        .join('\n')
        .toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  });

  // 表格空状态：有搜索词时提示没有匹配
  const emptyText = (fallback) => (terms.value.length ? `没有匹配“${keyword.value.trim()}”的结果` : fallback);

  return { keyword, filtered, emptyText };
}
