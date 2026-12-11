<template>
  <div class="stats-panel">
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
          class="f-range"
          @change="load"
        />
        <template v-if="admin">
          <el-select v-model="filter.merchantId" placeholder="全部商家" clearable filterable class="f-merchant" @change="load">
            <el-option v-for="m in merchants" :key="m.merchantId" :label="`${m.brandName}（${m.username}）`" :value="m.merchantId" />
          </el-select>
          <el-select v-model="filter.deviceId" placeholder="全部设备" clearable filterable class="f-device" @change="load">
            <el-option v-for="d in devices" :key="d.id" :label="d.name || d.code" :value="d.id" />
          </el-select>
        </template>
      </div>
      <div class="actions">
        <el-button :loading="loading && loaded" @click="load">刷新</el-button>
        <el-button type="primary" :loading="exporting" @click="onExport">导出 Excel</el-button>
      </div>
    </div>

    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load" />
    <template v-else>
    <!-- 指标卡：点击切换下方趋势图的指标，当前指标高亮；首次加载显示骨架 -->
    <el-row v-loading="loading && loaded" :gutter="16" class="block metrics">
      <el-col v-for="c in CARDS" :key="c.key" :xs="24" :sm="8" :lg="4">
        <el-card
          shadow="never"
          class="card stat-card"
          :class="{ active: metric === c.key }"
          role="button"
          tabindex="0"
          :aria-pressed="metric === c.key"
          :aria-label="`${c.label}，查看按日趋势`"
          @click="metric = c.key"
          @keydown.enter.prevent="metric = c.key"
          @keydown.space.prevent="metric = c.key"
        >
          <div class="stat-title">{{ c.label }}</div>
          <el-skeleton v-if="!loaded" animated class="stat-skeleton">
            <template #template>
              <el-skeleton-item variant="text" style="width: 64%; height: 24px" />
            </template>
          </el-skeleton>
          <div v-else class="stat-value">{{ c.duration ? fmtDuration(totals[c.key]) : totals[c.key] ?? 0 }}</div>
        </el-card>
      </el-col>
    </el-row>

    <el-card shadow="never" class="block trend-panel">
      <template #header>
        <div class="chart-head">
          <span>每日趋势（北京时间）</span>
          <el-radio-group v-model="metric" size="small" class="metric-switch">
            <el-radio-button v-for="c in CARDS" :key="c.key" :value="c.key">{{ c.label }}</el-radio-button>
          </el-radio-group>
        </div>
      </template>
      <el-skeleton v-if="!loaded" animated>
        <template #template>
          <el-skeleton-item variant="text" style="width: 160px; margin-bottom: 12px" />
          <el-skeleton-item variant="rect" style="width: 100%; height: 220px" />
        </template>
      </el-skeleton>
      <div v-else class="trend-charts">
        <section>
          <h3 v-if="!admin">每日{{ current.label }}</h3>
          <StatsChart
            :data="chartData"
            :label="current.label"
            :integer="!current.duration"
            :format="current.duration ? fmtDuration : String"
            empty-text="所选日期范围内暂无数据，可调整日期或筛选条件"
          />
        </section>
        <section v-if="!admin" class="daily-tryon">
          <h3>每日 AI 推荐次数</h3>
          <StatsChart
            :data="data.daily.map((d) => ({ day: d.day, value: d.recommendCount }))"
            label="AI 推荐次数"
            kind="bar"
            empty-text="所选日期范围内暂无推荐数据"
          />
        </section>
      </div>
    </el-card>

    <el-card v-if="admin" shadow="never" class="block">
      <template #header>按商家</template>
      <el-skeleton v-if="!loaded" :rows="4" animated />
      <el-table v-else :data="data.byMerchant || []" border stripe>
        <el-table-column label="商家" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">{{ row.brandName || `商家 #${row.merchantId}` }}<span class="muted">（{{ row.username }}）</span></template>
        </el-table-column>
        <el-table-column v-for="c in CARDS" :key="c.key" :label="c.label" min-width="110" align="right" class-name="num">
          <template #default="{ row }">{{ c.duration ? fmtDuration(row[c.key]) : row[c.key] }}</template>
        </el-table-column>
        <template #empty>
          <el-empty description="所选范围内暂无商家数据" :image-size="64" />
        </template>
      </el-table>
    </el-card>

    <el-card shadow="never" class="block garment-breakdown">
      <template #header>按服饰</template>
      <el-skeleton v-if="!loaded" :rows="4" animated />
      <el-table v-else :data="data.byGarment" :max-height="admin ? undefined : 360" border stripe>
        <el-table-column label="服饰" min-width="160" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.garmentTitle || `服饰 #${row.garmentId}` }}
            <el-tag v-if="row.garmentDeleted" size="small" type="info">已删除</el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="admin" prop="brandName" label="品牌" min-width="120" show-overflow-tooltip />
        <el-table-column v-for="c in GARMENT_COLS" :key="c.key" :label="c.label" min-width="110" align="right" class-name="num">
          <template #default="{ row }">{{ c.duration ? fmtDuration(row[c.key]) : row[c.key] }}</template>
        </el-table-column>
        <template #empty>
          <el-empty description="所选范围内暂无服饰数据" :image-size="64" />
        </template>
      </el-table>
    </el-card>
    </template>
  </div>
</template>

<script setup>
import { ElMessage } from 'element-plus';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api, apiDownload } from '../api.js';
import { fmtDuration } from '../store.js';
import LoadError from './LoadError.vue';
import StatsChart from './StatsChart.vue';

const props = defineProps({
  // true：总后台全局统计（可按商家、设备筛选）；false：商家看自己
  admin: { type: Boolean, default: false },
});

const CARDS = [
  { key: 'brandClicks', label: '品牌点击次数' },
  { key: 'brandDwellMs', label: '品牌停留时长', duration: true },
  { key: 'tryonCount', label: '服饰试穿次数' },
  { key: 'tryonMs', label: '服饰试穿时长', duration: true },
  { key: 'redeemCount', label: '核销件数' },
  { key: 'recommendCount', label: '被 AI 推荐次数' },
];
// 品牌点击 / 停留是品牌级指标，不按服饰拆分
const GARMENT_COLS = CARDS.filter((c) => !c.key.startsWith('brand'));
const MAX_DAYS = 366;
const DAY_MS = 24 * 3600_000;

/** 北京时间的今天 YYYY-MM-DD，offset 为往前推的天数 */
function shanghaiDay(offset = 0) {
  return new Date(Date.now() + 8 * 3600_000 - offset * DAY_MS).toISOString().slice(0, 10);
}

const range = ref([shanghaiDay(29), shanghaiDay(0)]);
// ACC-07：从商家列表“数据”跳来时带 ?merchantId=，作为初始商家筛选（仅总后台）
const route = useRoute();
function queryMerchantId() {
  const id = Number(route.query.merchantId);
  return props.admin && Number.isInteger(id) && id > 0 ? id : '';
}
const filter = reactive({ merchantId: queryMerchantId(), deviceId: '' });
const metric = ref('tryonCount');
const loading = ref(false);
// 首次请求结束前显示骨架；之后刷新用遮罩，避免布局跳动
const loaded = ref(false);
const loadError = ref('');
const exporting = ref(false);
const data = ref({ totals: {}, daily: [], byGarment: [], byMerchant: [] });
const merchants = ref([]);
const devices = ref([]);

const totals = computed(() => data.value.totals || {});
const current = computed(() => CARDS.find((c) => c.key === metric.value));
const chartData = computed(() => data.value.daily.map((d) => ({ day: d.day, value: d[metric.value] })));
const disabledDate = (d) => d.getTime() > Date.now();

const base = computed(() => (props.admin ? 'admin/stats' : 'merchant/stats'));
function query() {
  const [from, to] = range.value || [];
  const q = { from, to };
  if (props.admin) Object.assign(q, filter);
  return q;
}

function checkRange() {
  const [from, to] = range.value || [];
  if (!from || !to) return false;
  const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
  if (days > MAX_DAYS) {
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
    const res = await api(base.value, { query: query() });
    if (seq !== loadSeq) return;
    data.value = res;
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
    await apiDownload(`${base.value}/export`, { query: query(), filename: '数据统计.xls' });
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    exporting.value = false;
  }
}

// 已在统计页时再次带不同 merchantId 进入（组件复用），同步筛选并重新加载；离开本页时不触发
const statsPath = route.path;
watch(
  () => route.query.merchantId,
  () => {
    if (route.path !== statsPath) return;
    const id = queryMerchantId();
    if (id === filter.merchantId) return;
    filter.merchantId = id;
    load();
  },
);

onMounted(async () => {
  load();
  if (props.admin) {
    try {
      const [m, d] = await Promise.all([api('admin/points/merchants'), api('admin/devices')]);
      merchants.value = m.items;
      devices.value = d.items;
    } catch (e) {
      ElMessage.error(e.message);
    }
  }
});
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
.f-device {
  width: 180px;
}
.actions {
  display: flex;
  gap: 8px;
}
.actions .el-button + .el-button {
  margin-left: 0;
}
.block {
  margin-bottom: 16px;
}
.card {
  margin-bottom: 16px;
}
/* 指标卡：可点击切换趋势图指标；当前指标用主色描边标示（真实选中状态） */
.stat-card {
  cursor: pointer;
  transition: border-color 0.15s ease;
}
.stat-card :deep(.el-card__body) {
  padding: 16px 20px;
}
.stat-card:hover {
  border-color: var(--el-border-color-light);
}
.stat-card.active {
  border-color: var(--el-color-primary);
}
.stat-card:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}
.stat-title {
  font-size: 13px;
  line-height: 20px;
  color: var(--el-text-color-secondary);
}
.stat-card.active .stat-title {
  color: var(--el-color-primary);
}
.stat-value {
  margin-top: 4px;
  font-size: 24px;
  line-height: 32px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.stat-skeleton {
  margin-top: 4px;
  height: 32px;
  display: flex;
  align-items: center;
}
.chart-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
}
.metric-switch {
  flex-wrap: wrap;
  font-weight: 400;
}
:deep(.num) {
  font-variant-numeric: tabular-nums;
}
@media (max-width: 767px) {
  .filters,
  .f-range,
  .f-merchant,
  .f-device {
    width: 100%;
  }
  /* 日期区间选择器在窄屏占满一行 */
  .f-range :deep(.el-range-input) {
    min-width: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .stat-card {
    transition: none;
  }
}
</style>
