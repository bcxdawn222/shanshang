<template>
  <div class="usage-panel">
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
        <el-button type="primary" :loading="exporting" :disabled="!loaded || Boolean(loadError)" @click="onExport">导出 Excel</el-button>
      </div>
    </div>
    <p class="hint">
      设备从待机广告进入使用、到再次回到待机算 1 人次，有点选、试穿、拍照等操作才算；不识别人脸或身份，同一人隔一会儿再用会算 2 次。{{ admin ? '所属商家按设备当前的分配筛选。' : '只统计当前分配给你的设备。' }}
    </p>

    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load" />
    <template v-else>
      <el-row v-loading="loading && loaded" :gutter="16" class="block">
        <el-col v-for="c in CARDS" :key="c.key" :xs="12" :sm="8" :lg="4">
          <el-card shadow="never" class="card stat-card">
            <div class="stat-title">{{ c.label }}</div>
            <el-skeleton v-if="!loaded" animated class="stat-skeleton">
              <template #template>
                <el-skeleton-item variant="text" style="width: 64%; height: 24px" />
              </template>
            </el-skeleton>
            <div v-else class="stat-value">{{ cell(c, totals) }}</div>
          </el-card>
        </el-col>
      </el-row>

      <el-card v-if="loaded && multiDay" shadow="never" class="block">
        <template #header>
          <div class="chart-head">
            <span>每日趋势（北京时间）</span>
            <el-radio-group v-model="metric" size="small" class="metric-switch">
              <el-radio-button v-for="c in TREND" :key="c.key" :value="c.key">{{ c.label }}</el-radio-button>
            </el-radio-group>
          </div>
        </template>
        <StatsChart
          :data="chartData"
          :label="current.label"
          :integer="!current.duration"
          :format="current.duration ? fmtDuration : String"
          empty-text="所选日期范围内暂无使用记录"
        />
      </el-card>

      <el-card shadow="never" class="block">
        <template #header>按设备</template>
        <el-skeleton v-if="!loaded" :rows="4" animated />
        <el-table v-else :data="deviceRows" border stripe>
          <el-table-column label="设备" min-width="160" show-overflow-tooltip>
            <template #default="{ row }">
              {{ row.deviceName || `设备 #${row.deviceId}` }}<span v-if="row.deviceCode" class="muted">（{{ row.deviceCode }}）</span>
            </template>
          </el-table-column>
          <el-table-column v-if="admin" label="所属商家" min-width="120" show-overflow-tooltip>
            <template #default="{ row }">{{ row.merchantId == null ? '未分配' : row.brandName || `商家 #${row.merchantId}` }}</template>
          </el-table-column>
          <el-table-column
            v-for="c in CARDS"
            :key="c.key"
            :prop="c.key"
            :label="c.label"
            min-width="104"
            align="right"
            class-name="num"
            sortable
          >
            <template #default="{ row }">{{ cell(c, row) }}</template>
          </el-table-column>
          <el-table-column prop="lastUsedAt" label="最后使用" min-width="116" sortable>
            <template #default="{ row }">{{ fmtTime(row.lastUsedAt) }}</template>
          </el-table-column>
          <template #empty>
            <el-empty :description="admin ? '所选范围内没有设备' : '还没有分配给你的设备'" :image-size="64" />
          </template>
        </el-table>
      </el-card>

      <el-card v-if="loaded && multiDay" shadow="never" class="block">
        <template #header>按日</template>
        <el-table :data="dailyRows" border stripe max-height="420">
          <el-table-column prop="day" label="日期" min-width="110" />
          <el-table-column v-for="c in CARDS" :key="c.key" :label="c.label" min-width="104" align="right" class-name="num">
            <template #default="{ row }">{{ cell(c, row) }}</template>
          </el-table-column>
        </el-table>
      </el-card>
    </template>
  </div>
</template>

<script setup>
import { ElMessage } from 'element-plus';
import { computed, onMounted, reactive, ref } from 'vue';
import { api, apiDownload } from '../api.js';
import { fmtDuration } from '../store.js';
import LoadError from './LoadError.vue';
import StatsChart from './StatsChart.vue';

/**
 * 设备使用统计（人次）：总后台看全部设备，可按所属商家（设备当前分配）和设备筛选；商家只看分配给自己的设备。
 * 口径见 docs/02-业务设计/数据统计埋点.md「3. 设备使用」。默认看今天，选多天时显示每日趋势和按日明细。
 */
const props = defineProps({
  admin: { type: Boolean, default: false },
});

const CARDS = [
  { key: 'sessions', label: '使用人次' },
  { key: 'tryonSessions', label: '试穿人次' },
  { key: 'tryonCount', label: '试穿次数' },
  { key: 'perSession', label: '人均试穿件数' },
  { key: 'tryonMs', label: '试穿时长', duration: true },
  { key: 'snapshotCount', label: '拍照次数' },
];
// 人均是比值，不画趋势
const TREND = CARDS.filter((c) => c.key !== 'perSession');
const MAX_DAYS = 366;
const DAY_MS = 24 * 3600_000;
const TZ_MS = 8 * 3600_000;

/** 北京时间的日期 YYYY-MM-DD，offset 为往前推的天数 */
function shanghaiDay(offset = 0) {
  return new Date(Date.now() + TZ_MS - offset * DAY_MS).toISOString().slice(0, 10);
}
const daysAgo = (offset) => new Date(Date.now() - offset * DAY_MS);
const shortcuts = [
  { text: '今天', value: () => [daysAgo(0), daysAgo(0)] },
  { text: '昨天', value: () => [daysAgo(1), daysAgo(1)] },
  { text: '近 7 天', value: () => [daysAgo(6), daysAgo(0)] },
  { text: '近 30 天', value: () => [daysAgo(29), daysAgo(0)] },
];

const range = ref([shanghaiDay(0), shanghaiDay(0)]);
const filter = reactive({ merchantId: '', deviceId: '' });
const metric = ref('sessions');
const loading = ref(false);
// 首次请求结束前显示骨架；之后刷新用遮罩，避免布局跳动
const loaded = ref(false);
const loadError = ref('');
const exporting = ref(false);
const data = ref({ totals: {}, daily: [], byDevice: [], byDayDevice: [] });
const merchants = ref([]);
const devices = ref([]);

const totals = computed(() => data.value.totals || {});
const multiDay = computed(() => data.value.daily.length > 1);
const current = computed(() => TREND.find((c) => c.key === metric.value));
const chartData = computed(() => data.value.daily.map((d) => ({ day: d.day, value: d[metric.value] })));
const deviceRows = computed(() => data.value.byDevice.map((r) => ({ ...r, perSession: ratio(r) })));
const dailyRows = computed(() => [...data.value.daily].reverse());
const disabledDate = (d) => d.getTime() > Date.now();
const base = computed(() => (props.admin ? 'admin/stats/devices' : 'merchant/stats/devices'));

/** 人均试穿件数 = 试穿次数 ÷ 试穿人次，保留 1 位小数 */
function ratio(r) {
  return r?.tryonSessions ? Math.round((r.tryonCount / r.tryonSessions) * 10) / 10 : 0;
}
function cell(c, row) {
  if (c.key === 'perSession') return ratio(row).toFixed(1);
  const v = row?.[c.key] ?? 0;
  return c.duration ? fmtDuration(v) : v;
}
/** 毫秒时间戳 → 北京时间 MM-DD HH:mm */
const fmtTime = (ms) => (ms ? new Date(ms + TZ_MS).toISOString().slice(5, 16).replace('T', ' ') : '—');

function query() {
  const [from, to] = range.value || [];
  const q = { from, to };
  if (props.admin && filter.merchantId) q.merchantId = filter.merchantId;
  if (props.admin && filter.deviceId) q.deviceId = filter.deviceId;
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
    await apiDownload(`${base.value}/export`, { query: query(), filename: '设备使用统计.xls' });
  } catch (e) {
    ElMessage.error(e.message || '导出失败');
  } finally {
    exporting.value = false;
  }
}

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
.hint {
  margin: 0 0 16px;
  font-size: 12px;
  line-height: 18px;
  color: var(--el-text-color-secondary);
}
.block {
  margin-bottom: 16px;
}
.card {
  margin-bottom: 16px;
}
.stat-card :deep(.el-card__body) {
  padding: 16px 20px;
}
.stat-title {
  font-size: 13px;
  line-height: 20px;
  color: var(--el-text-color-secondary);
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
.muted {
  color: var(--el-text-color-secondary);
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
  .f-range :deep(.el-range-input) {
    min-width: 0;
  }
}
</style>
