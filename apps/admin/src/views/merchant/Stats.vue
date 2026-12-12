<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Download, Refresh, View } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { apiDownload, mediaUrl } from '../../api.js';
import { getCategoryReport, type CategoryItem, type CategoryReport } from '../../merchandisingApi.ts';
import StatsChart from '../../components/StatsChart.vue';
import LoadError from '../../components/LoadError.vue';
import SubscriptionPanel from '../../components/subscriptions/SubscriptionPanel.vue';
import SizingStatsPanel from '../../components/sizing/SizingStatsPanel.vue';
import DeviceUsagePanel from '../../components/DeviceUsagePanel.vue';
import GarmentFunnelPanel from '../../components/GarmentFunnelPanel.vue';
import { at, trCategoryName, trCollection } from '../../i18n.ts';

const router = useRouter();
const route = useRoute();
const view = computed({
  get: () => (['subscription', 'sizing', 'devices', 'garments'].includes(String(route.query.view)) ? String(route.query.view) : 'categories'),
  set: value => { void router.replace({ query: { ...route.query, view: value } }); },
});
const day = (offset: number) => new Date(Date.now() + 8 * 3600000 - offset * 86400000).toISOString().slice(0, 10);
const range = ref<[string, string]>([day(29), day(0)]);
const report = ref<CategoryReport>();
const selected = ref('male');
const current = computed(() => report.value?.groups.find(group => group.key === selected.value));
const detail = ref<CategoryItem>();
const loading = ref(false);
const exporting = ref(false);
const error = ref('');
let loadSeq = 0;
async function load() {
  if (!range.value?.[0] || !range.value?.[1]) return;
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const res = await getCategoryReport(range.value[0], range.value[1]);
    if (seq !== loadSeq) return;
    report.value = res; error.value = '';
  }
  catch (err) { if (seq === loadSeq) { error.value = err instanceof Error ? err.message : at('统计加载失败', 'Failed to load stats'); report.value = undefined; } }
  finally { if (seq === loadSeq) loading.value = false; }
}
async function download() {
  if (exporting.value || !report.value || error.value || !range.value?.[0] || !range.value?.[1]) return;
  exporting.value = true;
  try { await apiDownload('merchant/stats/categories/export', { query: { from: range.value[0], to: range.value[1] }, filename: at('分类统计.xls', 'Category stats.xls') }); }
  catch (err) { ElMessage.error(err instanceof Error ? err.message : at('导出失败', 'Export failed')); }
  finally { exporting.value = false; }
}
watch(view, (next) => {
  if (next === 'categories' && !report.value && !loading.value) void load();
});
onMounted(() => {
  if (view.value === 'categories') void load();
});
</script>
<template>
  <div class="category-stats">
    <el-tabs v-model="view" class="stats-views" :aria-label="at('统计视图', 'Analytics Views')">
      <el-tab-pane :label="at('分类统计', 'Categories')" name="categories" /><el-tab-pane :label="at('服饰排行', 'Garment Ranking')" name="garments" /><el-tab-pane :label="at('设备使用', 'Device Usage')" name="devices" /><el-tab-pane :label="at('订阅效果', 'Subscriptions')" name="subscription" /><el-tab-pane :label="at('尺码需求分布', 'Size Demand')" name="sizing" />
    </el-tabs>
    <SubscriptionPanel v-if="view === 'subscription'" />
    <DeviceUsagePanel v-else-if="view === 'devices'" />
    <GarmentFunnelPanel v-else-if="view === 'garments'" />
    <SizingStatsPanel v-else-if="view === 'sizing'" mode="merchant" />
    <template v-else>
    <div class="report-toolbar">
      <el-date-picker v-model="range" type="daterange" value-format="YYYY-MM-DD" :clearable="false"
        :range-separator="at('至', 'to')" :start-placeholder="at('开始日期', 'Start date')" :end-placeholder="at('结束日期', 'End date')" :aria-label="at('统计日期范围', 'Reporting date range')" @change="load" />
      <div class="report-actions">
        <el-button :icon="Refresh" :loading="loading" @click="load">{{ at('刷新', 'Refresh') }}</el-button>
        <el-button type="primary" :icon="Download" :loading="exporting" :disabled="!report || Boolean(error)" @click="download">{{ at('导出 Excel', 'Export to Excel') }}</el-button>
      </div>
    </div>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="load" />
    <el-skeleton v-else-if="!report" :rows="10" animated />
    <div v-else v-loading="loading">
      <div class="category-metrics" role="group" :aria-label="at('分类使用次数', 'Uses by category')">
        <button v-for="group in report.groups" :key="group.key" type="button" :aria-pressed="selected === group.key"
          :class="{ active: selected === group.key }" @click="selected = group.key">
          <span>{{ at(group.label, trCollection(group.key)) }}<small>{{ at('试穿次数', 'Try-ons') }}</small></span><strong>{{ group.count }}</strong>
        </button>
      </div>
      <section class="report-detail">
        <h2>{{ current?.label }}{{ at('明细', 'Breakdown') }}</h2>
        <el-table :data="current?.items || []" max-height="390" :empty-text="at('所选日期范围内暂无记录', 'No records in the selected date range')">
          <el-table-column :label="at('缩略图', 'Thumbnail')" width="90"><template #default="{ row }">
            <el-image v-if="row.imagePath" :src="mediaUrl(row.imagePath)" fit="contain" :alt="row.title" class="report-thumb" />
            <span v-else class="muted">{{ at('已删除', 'Deleted') }}</span>
          </template></el-table-column>
          <el-table-column prop="title" :label="at('款式名', 'Style name')" min-width="160" show-overflow-tooltip />
          <el-table-column :label="at('分类', 'Category')" min-width="100">
            <template #default="{ row }">{{ trCategoryName(row.category) }}</template>
          </el-table-column>
          <el-table-column prop="tryonCount" :label="at('试穿次数', 'Try-ons')" width="100" align="right" />
          <el-table-column prop="clickCount" :label="at('点击次数', 'Clicks')" width="100" align="right" />
          <el-table-column :label="at('占比', 'Share')" width="100" align="right"><template #default="{ row }">{{ (row.share * 100).toFixed(1) }}%</template></el-table-column>
          <el-table-column :label="at('查看详情', 'View details')" width="110"><template #default="{ row }">
            <el-button link :icon="View" type="primary" @click="detail = row">{{ at('详情', 'Details') }}</el-button>
          </template></el-table-column>
        </el-table>
      </section>
      <div class="report-charts">
        <section><h2>{{ at('每日试穿趋势', 'Daily try-on trends') }}</h2>
          <StatsChart :data="report.daily.map(item => ({ day: item.day, value: item.tryonCount }))" :label="at('试穿次数', 'Try-ons')" />
        </section>
        <section><h2>{{ at('营业时段分布', 'Activity by business hour') }}</h2>
          <StatsChart :data="report.hourly.map(item => ({ day: `${String(item.hour).padStart(2,'0')}:00`, value: item.value }))"
            kind="bar" :label="at('试穿开始次数', 'Try-ons started')" :average-label="at('时均', 'Hourly average')" :x-label="(value: string) => value" />
        </section>
      </div>
    </div>
    </template>
    <el-dialog :model-value="Boolean(detail)" :title="at('款式统计详情', 'Style stats')" width="520px" class="stats-detail-dialog" @close="detail = undefined">
      <template v-if="detail">
        <el-image v-if="detail.imagePath" :src="mediaUrl(detail.imagePath)" fit="contain" :alt="detail.title" class="detail-photo" />
        <el-descriptions :column="1" border>
          <el-descriptions-item :label="at('款式', 'Style')">{{ detail.title }}</el-descriptions-item>
          <el-descriptions-item :label="at('分类', 'Category')">{{ detail.category }}</el-descriptions-item>
          <el-descriptions-item :label="at('试穿次数', 'Try-ons')">{{ detail.tryonCount }}</el-descriptions-item>
          <el-descriptions-item :label="at('点击次数', 'Clicks')">{{ detail.clickCount }}</el-descriptions-item>
          <el-descriptions-item :label="at('占比', 'Share')">{{ (detail.share * 100).toFixed(1) }}%</el-descriptions-item>
        </el-descriptions>
        <el-button class="detail-link" type="primary" :disabled="detail.deleted"
          @click="router.push({ path: '/merchant/garments', query: { garmentId: detail.garmentId } })">{{ at('查看服饰', 'View garment') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>
<style scoped>
.report-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 28px; }
.report-toolbar :deep(.el-date-editor) { max-width: 360px; }.report-actions { display: flex; gap: 8px; }.report-actions .el-button { margin: 0; }
.category-metrics { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 16px; margin-bottom: 28px; }
.category-metrics button { width: 100%; min-height: 112px; box-sizing: border-box;
  min-width: 0; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; padding: 18px 20px;
  text-align: left; font: inherit; background: var(--glass-bg); color: var(--el-text-color-primary);
  border: 1px solid var(--glass-edge); border-radius: 8px; cursor: pointer; }
.category-metrics button.active { border-color: var(--el-color-primary); }.category-metrics button:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
.category-metrics small { display: block; font-size: 12px; color: var(--el-text-color-secondary); margin-top: 8px; }
.category-metrics strong { max-width: 100%; font-size: 36px; line-height: 1; font-weight: 500; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
h2 { margin: 0 0 20px; font-size: 15px; font-weight: 500; }
.report-detail { border-top: 1px solid var(--glass-edge); padding-top: 32px; }
.report-thumb { width: 42px; height: 56px; border-radius: 4px; }.muted { color: var(--el-text-color-secondary); font-size: 12px; }
.report-charts { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 32px; margin-top: 40px; padding-top: 32px; border-top: 1px solid var(--glass-edge); }
.report-charts section { min-width: 0; }.detail-photo { width: 100%; height: 220px; margin-bottom: 16px; }.detail-link { margin-top: 20px; }
@media(max-width: 768px) { .category-metrics { grid-template-columns: repeat(2,minmax(0,1fr)); gap: 10px; }
 .category-metrics button { min-height: 104px; padding: 14px 12px; gap: 8px; }.category-metrics strong { font-size: 28px; }
 .report-charts { grid-template-columns: minmax(0,1fr); }.report-toolbar :deep(.el-date-editor) { width: 100%; min-width: 0; max-width: 100%; } }
</style>
<style>.stats-detail-dialog { max-width: calc(100vw - 24px); }</style>
