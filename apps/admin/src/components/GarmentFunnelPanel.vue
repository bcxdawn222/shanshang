<template>
  <div class="funnel-panel">
    <div class="page-head">
      <div class="filters">
        <el-date-picker
          v-model="range"
          type="daterange"
          value-format="YYYY-MM-DD"
          range-separator="至"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
          :clearable="false"
          :disabled-date="disabledDate"
          :shortcuts="shortcuts"
          aria-label="统计日期范围"
          class="f-range"
          @change="load"
        />
        <el-select v-if="admin" v-model="merchantId" placeholder="全部商家" clearable filterable aria-label="按商家筛选" class="f-merchant">
          <el-option v-for="m in merchantOptions" :key="m.id" :label="`${m.name}（${m.count}）`" :value="m.id" />
        </el-select>
      </div>
      <div class="actions">
        <el-button :loading="loading && loaded" @click="load">刷新</el-button>
        <el-button type="primary" :loading="exporting" :disabled="!loaded || Boolean(loadError)" @click="onExport">导出 Excel</el-button>
      </div>
    </div>
    <p class="hint">
      列出全部未删除的衣服，没人试的也列。曝光按设备上每次出现算一次；试穿、点击和分类统计同一口径；拍照、核销按衣服记。
      「该换款」：已上架满 {{ thresholds.idleDays }} 天、所选范围内一次试穿都没有（范围不足 {{ thresholds.idleDays }} 天时不判断）。
      「试穿率低」：曝光至少 {{ thresholds.lowRateMinImpressions }} 次、试穿不到曝光的 {{ (thresholds.lowRate * 100).toFixed(0) }}%，多半是图片或款式的问题。
    </p>
    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load" />
    <template v-else>
      <div v-loading="loading && loaded" class="cards" role="group" aria-label="按提示筛选">
        <button v-for="c in CARDS" :key="c.key" type="button" class="card-btn" :class="{ active: hintFilter === c.key, warn: c.warn && counts[c.key] }"
          :aria-pressed="hintFilter === c.key" @click="hintFilter = hintFilter === c.key ? '' : c.key">
          <span>{{ c.label }}</span><strong class="num">{{ loaded ? counts[c.key] : '—' }}</strong>
        </button>
      </div>
      <el-card shadow="never" class="block">
        <el-skeleton v-if="!loaded" :rows="6" animated />
        <el-table v-else :data="rows" border stripe max-height="560" :default-sort="{ prop: 'tryons', order: 'descending' }">
          <el-table-column label="图" width="72">
            <template #default="{ row }">
              <el-image :src="mediaUrl(row.imagePath)" fit="cover" class="thumb" lazy :alt="row.title" />
            </template>
          </el-table-column>
          <el-table-column prop="title" label="款式名" min-width="150" show-overflow-tooltip />
          <el-table-column v-if="admin" prop="brandName" label="商家" min-width="110" show-overflow-tooltip />
          <el-table-column label="品类" min-width="100">
            <template #default="{ row }">{{ GENDER[row.gender] || '' }}{{ row.category ? ` · ${row.category}` : '' }}</template>
          </el-table-column>
          <el-table-column v-for="m in METRICS" :key="m.key" :prop="m.key" :label="m.label" width="84" align="right" class-name="num" sortable />
          <el-table-column prop="tryonRate" label="试穿率" width="96" align="right" class-name="num" sortable :sort-method="byRate">
            <template #default="{ row }">{{ row.tryonRate === null ? '—' : `${(row.tryonRate * 100).toFixed(1)}%` }}</template>
          </el-table-column>
          <el-table-column label="提示" min-width="190">
            <template #default="{ row }">
              <div class="tags">
                <el-tag v-if="row.hint" size="small" :type="row.hint === 'idle' ? 'danger' : 'warning'" disable-transitions>{{ HINT[row.hint] }}</el-tag>
                <el-tag v-if="!row.hasSizeChart" size="small" type="info" disable-transitions>未挂尺码表</el-tag>
                <el-tag v-if="row.status !== 'ready'" size="small" type="info" disable-transitions>{{ STATUS[row.status] || row.status }}</el-tag>
              </div>
            </template>
          </el-table-column>
          <template #empty>
            <el-empty :description="hintFilter ? '没有符合这个提示的衣服' : '还没有衣服'" :image-size="64" />
          </template>
        </el-table>
      </el-card>
    </template>
  </div>
</template>

<script setup>
import { ElMessage } from 'element-plus';
import { computed, onMounted, ref } from 'vue';
import { api, apiDownload, mediaUrl } from '../api.js';
import LoadError from './LoadError.vue';
/**
 * 服饰排行：每件衣服的曝光 → 点击 → 试穿 → 拍照 → 核销，标出该换的款。
 * 总后台看全平台、可按商家筛（导出时带上商家）；商家只看自己的。口径见 server/src/merchandising/garmentFunnel.ts。
 */
const props = defineProps({
  admin: { type: Boolean, default: false },
});
const METRICS = [
  { key: 'impressions', label: '曝光' },
  { key: 'clicks', label: '点击' },
  { key: 'tryons', label: '试穿' },
  { key: 'snapshots', label: '拍照' },
  { key: 'redeems', label: '核销' },
];
const CARDS = [
  { key: '', label: '全部衣服' },
  { key: 'idle', label: '该换款', warn: true },
  { key: 'low_rate', label: '试穿率低', warn: true },
  { key: 'no_chart', label: '未挂尺码表', warn: true },
];
const HINT = { idle: '上架满 7 天没人试，建议换款', low_rate: '曝光多试穿少，检查图片' };
const GENDER = { female: '女装', male: '男装', kid: '童装' };
const STATUS = { reviewing: '审核期', rejected: '已驳回', offline: '已下架' };
const MAX_DAYS = 366;
const DAY_MS = 24 * 3600_000;
const TZ_MS = 8 * 3600_000;
const shanghaiDay = (offset = 0) => new Date(Date.now() + TZ_MS - offset * DAY_MS).toISOString().slice(0, 10);
const daysAgo = (offset) => new Date(Date.now() - offset * DAY_MS);
const shortcuts = [
  { text: '近 7 天', value: () => [daysAgo(6), daysAgo(0)] },
  { text: '近 30 天', value: () => [daysAgo(29), daysAgo(0)] },
  { text: '近 90 天', value: () => [daysAgo(89), daysAgo(0)] },
];
const disabledDate = (d) => d.getTime() > Date.now();

const range = ref([shanghaiDay(29), shanghaiDay(0)]);
const merchantId = ref('');
const hintFilter = ref('');
const loading = ref(false);
const loaded = ref(false);
const loadError = ref('');
const exporting = ref(false);
const report = ref({ items: [], thresholds: { idleDays: 7, lowRateMinImpressions: 50, lowRate: 0.02, judgeIdle: true } });
const thresholds = computed(() => report.value.thresholds);
const base = computed(() => (props.admin ? 'admin/stats/garments' : 'merchant/stats/garments'));

const merchantOptions = computed(() => {
  const map = new Map();
  for (const g of report.value.items) {
    const m = map.get(g.merchantId) ?? { id: g.merchantId, name: g.brandName, count: 0 };
    m.count += 1;
    map.set(g.merchantId, m);
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
});
// 商家筛选在本地做，卡片上的数量跟着变
const scoped = computed(() => report.value.items.filter((g) => !merchantId.value || g.merchantId === merchantId.value));
const matches = (g, key) => (key === 'no_chart' ? !g.hasSizeChart : !key || g.hint === key);
const counts = computed(() => Object.fromEntries(CARDS.map((c) => [c.key, scoped.value.filter((g) => matches(g, c.key)).length])));
const rows = computed(() => scoped.value.filter((g) => matches(g, hintFilter.value)));
const byRate = (a, b) => (a.tryonRate ?? -1) - (b.tryonRate ?? -1);

function query() {
  const [from, to] = range.value || [];
  const q = { from, to };
  if (props.admin && merchantId.value) q.merchantId = merchantId.value;
  return q;
}
function checkRange() {
  const [from, to] = range.value || [];
  if (!from || !to) return false;
  if (Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1 > MAX_DAYS) {
    ElMessage.warning(`日期范围最多 ${MAX_DAYS} 天`);
    return false;
  }
  return true;
}
let loadSeq = 0;
async function load() {
  if (!checkRange()) return;
  const seq = ++loadSeq;
  loading.value = true;
  try {
    // 总后台一次取全平台，商家筛选在本地切换，不用每次重新请求
    const [from, to] = range.value;
    const res = await api(base.value, { query: { from, to } });
    if (seq !== loadSeq) return;
    if (!res || !Array.isArray(res.items) || !res.thresholds) throw new Error('接口数据格式不正确，请刷新重试');
    report.value = res;
    loadError.value = '';
    loaded.value = true;
  } catch (e) {
    if (seq === loadSeq) loadError.value = e.message || '加载失败';
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}
async function onExport() {
  if (exporting.value || !checkRange()) return;
  exporting.value = true;
  try {
    await apiDownload(`${base.value}/export`, { query: query(), filename: '服饰排行.xls' });
  } catch (e) {
    ElMessage.error(e.message || '导出失败');
  } finally {
    exporting.value = false;
  }
}
onMounted(load);
</script>

<style scoped>
.filters {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.f-range {
  width: 260px;
}
.f-merchant {
  width: 200px;
}
.actions {
  display: flex;
  gap: 8px;
}
.actions .el-button + .el-button {
  margin-left: 0;
}
.hint {
  margin: 0 0 16px;
  font-size: 12px;
  line-height: 18px;
  color: var(--el-text-color-secondary);
}
.block {
  margin-bottom: 16px;
}
.cards {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 16px;
}
.card-btn {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: flex-start;
  padding: 14px 18px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 12px;
  background: var(--el-bg-color);
  color: var(--el-text-color-regular);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.card-btn span {
  font-size: 13px;
}
.card-btn strong {
  font-size: 22px;
  color: var(--el-text-color-primary);
}
.card-btn.warn strong {
  color: var(--el-color-warning);
}
.card-btn.active {
  border-color: var(--el-color-primary);
  box-shadow: 0 0 0 1px var(--el-color-primary) inset;
}
.card-btn:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}
.thumb {
  width: 44px;
  height: 58px;
  border-radius: 6px;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.num,
:deep(.num) {
  font-variant-numeric: tabular-nums;
}
@media (max-width: 768px) {
  .cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .f-range,
  .f-merchant {
    width: 100%;
  }
}
</style>
