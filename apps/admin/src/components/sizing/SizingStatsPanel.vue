<template>
  <section class="sizing-stats-panel">
    <div class="sizing-stats-toolbar">
      <el-date-picker
        v-model="range"
        type="daterange"
        value-format="YYYY-MM-DD"
        :clearable="false"
        :range-separator="at('至', 'to')"
        :start-placeholder="at('开始日期', 'Start Date')"
        :end-placeholder="at('结束日期', 'End Date')"
        :aria-label="at('尺码统计日期范围', 'Sizing analytics date range')"
        @change="load"
      />
      <el-button :icon="Refresh" :loading="loading" @click="load">{{ at('刷新', 'Refresh') }}</el-button>
      <span class="sizing-stats-note">{{ at('仅汇总匿名推荐码、置信度与穿搭身形分布，不含任何顾客图像或原始围度。', 'Aggregates anonymous size labels, confidence, and styling body shapes only — zero customer photos or raw measurements.') }}</span>
    </div>

    <el-alert v-if="error" :title="error" type="error" :closable="false" class="mb-12" />

    <div v-loading="loading">
      <div class="sizing-kpi-grid">
        <el-card shadow="never">
          <div class="kpi-label">{{ at('体型尺码推荐总次数', 'Total Sizing Sessions') }}</div>
          <div class="kpi-value">{{ stats?.totalSessions ?? 0 }}</div>
        </el-card>
        <el-card shadow="never">
          <div class="kpi-label">{{ at('补拍侧面提准次数', 'Side-View Boosts') }}</div>
          <div class="kpi-value">{{ stats?.sideViewSessions ?? 0 }}</div>
        </el-card>
        <el-card shadow="never">
          <div class="kpi-label">{{ at('顾客微调身高次数', 'Manual Height Adjustments') }}</div>
          <div class="kpi-value">{{ stats?.manualAdjustedSessions ?? 0 }}</div>
        </el-card>
      </div>

      <div class="sizing-dist-grid">
        <el-card shadow="never">
          <template #header>{{ at('各品类推荐尺码分布', 'Recommended Size Distribution by Category') }}</template>
          <el-table :data="stats?.bySize ?? []" stripe size="small" :empty-text="at('所选日期范围内暂无匿名尺码推荐记录', 'No anonymous sizing records in this date range')">
            <el-table-column :label="at('品类', 'Category')" min-width="110">
              <template #default="{ row }">{{ trCategoryName(row.categoryName) }}</template>
            </el-table-column>
            <el-table-column prop="label" :label="at('推荐码', 'Size')" width="110">
              <template #default="{ row }">
                <el-tag disable-transitions size="small" :type="row.label === 'NONE' ? 'info' : 'primary'">
                  {{ row.label === 'NONE' ? at('无确定码', 'None') : row.label }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="count" :label="at('次数', 'Count')" width="90" align="right" />
          </el-table>
        </el-card>

        <el-card shadow="never">
          <template #header>{{ at('置信度与穿搭身形分布', 'Confidence & Body-Shape Breakdown') }}</template>
          <div class="dist-section">
            <h4>{{ at('推荐置信度', 'Confidence Level') }}</h4>
            <div class="tag-row">
              <el-tag disable-transitions type="success">{{ at('高置信', 'High') }}：{{ stats?.byConfidence?.high ?? 0 }}</el-tag>
              <el-tag disable-transitions type="primary">{{ at('中置信', 'Medium') }}：{{ stats?.byConfidence?.medium ?? 0 }}</el-tag>
              <el-tag disable-transitions type="warning">{{ at('仅供参考', 'Reference') }}：{{ stats?.byConfidence?.low ?? 0 }}</el-tag>
              <el-tag disable-transitions type="info">{{ at('无确定码', 'No Size') }}：{{ stats?.byConfidence?.none ?? 0 }}</el-tag>
            </div>
          </div>
          <div class="dist-section">
            <h4>{{ at('穿搭身形分布', 'Styling Body Shapes') }}</h4>
            <div class="tag-row">
              <el-tag v-for="code in ['H', 'X', 'A', 'O', 'V', 'unknown']" :key="code" disable-transitions effect="plain">
                {{ shapeText(code) }}：{{ stats?.byBodyShape?.[code] ?? 0 }}
              </el-tag>
            </div>
          </div>
        </el-card>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { Refresh } from '@element-plus/icons-vue';
import { loadSizingStats, type SizingStatsReport } from '../../consumerApi.ts';
import { adminLocale, at, trCategoryName } from '../../i18n.ts';

const props = defineProps<{ mode: 'admin' | 'merchant' }>();
const SHAPE_ZH: Record<string, string> = {
  H: 'H 型直筒',
  X: 'X 型沙漏',
  A: 'A 型梨形',
  O: 'O 型圆润',
  V: 'V 型倒三角',
  unknown: '未分类',
};
const SHAPE_EN: Record<string, string> = {
  H: 'H · Rectangle',
  X: 'X · Hourglass',
  A: 'A · Pear',
  O: 'O · Round',
  V: 'V · Inverted Tri.',
  unknown: 'Unclassified',
};
const shapeText = (code: string) => (adminLocale.value === 'en' ? SHAPE_EN[code] : SHAPE_ZH[code]) || code;

const day = (offset: number) => new Date(Date.now() + 8 * 3600000 - offset * 86400000).toISOString().slice(0, 10);
const range = ref<[string, string]>([day(29), day(0)]);
const loading = ref(false);
const error = ref('');
const stats = ref<SizingStatsReport | null>(null);

async function load() {
  if (!range.value?.[0] || !range.value?.[1]) return;
  loading.value = true;
  error.value = '';
  try {
    stats.value = await loadSizingStats(props.mode, { from: range.value[0], to: range.value[1] });
  } catch (e) {
    error.value = e instanceof Error ? e.message : at('尺码分布加载失败', 'Failed to load sizing analytics');
  } finally {
    loading.value = false;
  }
}

onMounted(() => { void load(); });
</script>

<style scoped>
.sizing-stats-panel { display: flex; flex-direction: column; gap: 14px; }
.sizing-stats-toolbar { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
.sizing-stats-note { font-size: 13px; color: #64748b; }
.sizing-kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 14px; }
.kpi-label { font-size: 13px; color: #64748b; }
.kpi-value { font-size: 26px; font-weight: 700; margin-top: 6px; }
.sizing-dist-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 14px; }
.dist-section + .dist-section { margin-top: 16px; }
.dist-section h4 { margin: 0 0 8px; font-size: 14px; }
.tag-row { display: flex; gap: 8px; flex-wrap: wrap; }
.mb-12 { margin-bottom: 12px; }
</style>
