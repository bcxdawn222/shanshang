<template>
  <div>
    <div class="page-head">
      <el-date-picker v-model="month" type="month" value-format="YYYY-MM" :clearable="false" aria-label="选择月份" @change="load" />
      <el-select v-model="merchantId" clearable filterable placeholder="全部商家" aria-label="按商家筛选" class="filter">
        <el-option v-for="m in merchantOptions" :key="m.id" :label="`${m.name}（${m.count}）`" :value="m.id" />
      </el-select>
      <el-checkbox v-model="onlyLow">只看没用满</el-checkbox>
      <el-button :loading="loading" @click="load">刷新</el-button>
      <el-button :disabled="!rows.length" @click="onExport">导出</el-button>
    </div>
    <p v-if="data" class="hint">
      {{ scopeText }}本月一共扣了 <b class="num">{{ stat.windows }}</b> 小时，平均每小时实际用 <b class="num">{{ minutes(stat.avgUsedMs) }}</b> 分钟；
      实际用了不到 {{ minutes(data.summary.lowUseMs) }} 分钟的有 <b class="num">{{ stat.low }}</b> 小时{{ stat.windows ? `（占 ${pct(stat.low / stat.windows)}）` : '' }}。
      开始试穿就扣满 1 小时；这里的「实际用」按服务端记录的试穿会话算，没结束的会话算到最后一次心跳。
    </p>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="load" />
    <el-table v-else v-loading="loading" :data="rows" border stripe max-height="560">
      <template #empty><el-empty :image-size="80" :description="onlyLow ? '没有没用满的小时' : '这个月还没扣过时长'" /></template>
      <el-table-column label="开始" width="130" class-name="num" sortable :sort-method="(a, b) => a.startedAt - b.startedAt">
        <template #default="{ row }">{{ fmtTime(row.startedAt) }}</template>
      </el-table-column>
      <el-table-column label="设备" min-width="130" show-overflow-tooltip>
        <template #default="{ row }">{{ row.name || row.code }}<span class="muted">（{{ row.code }}）</span></template>
      </el-table-column>
      <el-table-column prop="brandName" label="商家" min-width="110" show-overflow-tooltip />
      <el-table-column label="扣的是" width="90" align="center">
        <template #default="{ row }">{{ BUCKET[row.bucket] ?? row.bucket }}</template>
      </el-table-column>
      <el-table-column prop="tryonCount" label="试穿次数" width="96" align="center" class-name="num" sortable />
      <el-table-column label="实际用（分钟）" width="190" sortable :sort-method="(a, b) => a.usedMs - b.usedMs">
        <template #default="{ row }">
          <div class="use">
            <el-progress :percentage="Math.round((row.usedMs / HOUR_MS) * 100)" :stroke-width="8" :show-text="false"
              :status="row.lowUse ? 'warning' : undefined" class="bar" />
            <span class="num">{{ minutes(row.usedMs) }}</span>
          </div>
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<script setup lang="ts">
// 使用明细：每扣一小时一行，看这一小时里试了几次、实际用了多久，判断时长是不是用得满
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import LoadError from '../LoadError.vue';
import { fmtTime } from '../../store.js';
import { exportCsv } from '../../composables/useCsvExport.js';
import { hourUsage, type UsageSummary, type UsageWindowRow } from '../../api/hourly';

const HOUR_MS = 60 * 60_000;
const BUCKET: Record<string, string> = { gift: '赠送', paid: '充值', demo: '演示机' };
const minutes = (ms: number) => Math.round(ms / 60_000);
const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const month = ref(thisMonth());
const merchantId = ref<number | ''>('');
const onlyLow = ref(false);
const data = ref<{ items: UsageWindowRow[]; summary: UsageSummary } | null>(null);
const loading = ref(false);
const error = ref('');

const merchantOptions = computed(() => {
  const map = new Map<number, { id: number; name: string; count: number }>();
  for (const r of data.value?.items ?? []) {
    if (r.merchantId === null) continue;
    const m = map.get(r.merchantId) ?? { id: r.merchantId, name: r.brandName, count: 0 };
    m.count += 1;
    map.set(r.merchantId, m);
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
});
// 商家筛选在本地做，汇总跟着变
const scoped = computed(() => (data.value?.items ?? []).filter(r => merchantId.value === '' || r.merchantId === merchantId.value));
const rows = computed(() => scoped.value.filter(r => !onlyLow.value || r.lowUse));
const stat = computed(() => {
  const list = scoped.value;
  const used = list.reduce((s, r) => s + r.usedMs, 0);
  return { windows: list.length, avgUsedMs: list.length ? used / list.length : 0, low: list.filter(r => r.lowUse).length };
});
const scopeText = computed(() => {
  const m = merchantOptions.value.find(x => x.id === merchantId.value);
  return m ? `「${m.name}」` : '';
});

let seq = 0;
async function load() {
  const mine = ++seq;
  loading.value = true;
  try {
    const res = await hourUsage(month.value);
    if (mine !== seq) return;
    data.value = res;
    error.value = '';
  } catch (e) {
    if (mine === seq) error.value = e instanceof Error && e.message ? e.message : '加载失败';
  } finally {
    if (mine === seq) loading.value = false;
  }
}

function onExport() {
  if (!rows.value.length) { ElMessage.info('没有可导出的记录'); return; }
  exportCsv(`使用明细_${month.value}`, [
    { label: '开始', value: (r: UsageWindowRow) => fmtTime(r.startedAt) },
    { label: '设备码', value: 'code' },
    { label: '设备名', value: 'name' },
    { label: '商家', value: 'brandName' },
    { label: '扣的是', value: (r: UsageWindowRow) => BUCKET[r.bucket] ?? r.bucket },
    { label: '试穿次数', value: 'tryonCount' },
    { label: '实际用（分钟）', value: (r: UsageWindowRow) => minutes(r.usedMs) },
    { label: '没用满', value: (r: UsageWindowRow) => (r.lowUse ? '是' : '') },
  ], rows.value);
}

onMounted(load);
</script>

<style scoped>
.page-head { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 12px; }
.filter { width: 200px; }
.hint { margin: 0 0 12px; font-size: 12px; line-height: 1.8; color: var(--el-text-color-secondary); }
.muted { color: var(--el-text-color-secondary); font-size: 12px; }
.use { display: flex; align-items: center; gap: 8px; }
.bar { flex: 1; }
:deep(.num), .num { font-variant-numeric: tabular-nums; }
@media (max-width: 768px) { .filter { width: 100%; } }
</style>
