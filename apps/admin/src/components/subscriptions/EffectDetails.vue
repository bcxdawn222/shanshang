<script setup lang="ts">
import { computed } from 'vue';
import { percent, yuan, type EffectReport } from '../../subscriptionApi.ts';
import StatsChart from '../StatsChart.vue';
const props = defineProps<{ report: EffectReport }>();
const closed = computed(() => props.report.daily.filter(d => d.closed));
const known = computed(() => closed.value.filter(d => d.impressions !== null));
const remaining = computed(() => closed.value.map(d => ({ day: d.day, value: d.remainingFen / 100 })));
const exposure = computed(() => {
  let sum = 0;
  return known.value.map(d => ({ day: d.day, value: sum += d.impressions ?? 0 }));
});
const today = computed(() => props.report.daily.find(d => !d.closed));
const moneyAxis = (value: number) => value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
</script>
<template>
  <div class="effect-details">
    <div class="effect-metrics">
      <div><span>完整日费用</span><strong>{{ yuan(report.totals.costFen) }}</strong><small>所选日期内已结日</small></div>
      <div><span>有效曝光次数</span><strong>{{ report.totals.impressions ?? '未采集' }}</strong><small>采集日期费用 {{ yuan(report.totals.exposureCostFen) }}</small></div>
      <div><span>产品点击率</span><strong>{{ percent(report.totals.ctr) }}</strong><small>有点击曝光 {{ report.totals.clickedImpressions ?? '未采集' }}</small></div>
      <div><span>核销件数</span><strong>{{ report.totals.redeems }}</strong><small>按核销发生日</small></div>
    </div>
    <dl class="unit-costs">
      <div><dt>单次曝光成本</dt><dd>{{ yuan(report.totals.costPerImpressionFen) }}</dd></div>
      <div><dt>单次点击成本</dt><dd>{{ yuan(report.totals.costPerClickFen) }}</dd></div>
      <div><dt>单件核销成本</dt><dd>{{ yuan(report.totals.costPerRedeemFen) }}</dd></div>
      <div><dt>原始点击次数</dt><dd>{{ report.totals.clicks }}</dd></div>
    </dl>
    <p class="effect-note">{{ report.measurement.warning }}</p>
    <p class="effect-note">当前在架款曝光覆盖率 {{ percent(report.coverage.rate) }}（{{ report.coverage.exposedDisplayGarments }} / {{ report.coverage.currentDisplayGarments }} 款）。
      按当前在架款计算所选期间的覆盖，不代表历史在架率或客流触达率。</p>
    <div v-if="today" class="today-effect" aria-label="今日未结日数据">
      <strong>今日未结日</strong><span>预计日成本 {{ yuan(today.plannedCostFen) }}</span>
      <span>曝光 {{ today.impressions ?? '未采集' }}</span><span>点击 {{ today.clicks }}</span><span>核销 {{ today.redeems }}</span>
      <small>今日尚未分摊，不参与完整日单位成本。</small>
    </div>
    <div class="effect-charts">
      <section><h3>订阅剩余金额（元）</h3><StatsChart :data="remaining" label="剩余金额（元）" :integer="false" :format="moneyAxis"
        :show-average="false" empty-text="所选日期暂无已结日剩余金额" /></section>
      <section><h3>所选采集日期累计曝光（次）</h3><StatsChart :data="exposure" label="累计曝光（次）" :show-average="false"
        empty-text="所选完整日期暂无已采集曝光" /></section>
    </div>
    <section class="daily-effect">
      <h3>每日费用与效果</h3>
      <p class="effect-note">费用与效果按同一日期对照，不能据此判断利润或保证成正比；“—”表示分母为零或当日未结算。</p>
      <el-table :data="report.daily" max-height="460" empty-text="所选日期与已开始的订阅周期无交集">
        <el-table-column prop="day" label="日期" width="120" fixed />
        <el-table-column label="状态" width="110"><template #default="{ row }">{{ row.closed ? '已结日' : '今日未结日' }}</template></el-table-column>
        <el-table-column label="日成本" width="110" align="right"><template #default="{ row }">{{ yuan(row.closed ? row.costFen : row.plannedCostFen) }}{{ row.closed ? '' : '（预计）' }}</template></el-table-column>
        <el-table-column label="订阅剩余" width="130" align="right"><template #default="{ row }">{{ yuan(row.remainingFen) }}</template></el-table-column>
        <el-table-column label="曝光次数" width="100" align="right"><template #default="{ row }">{{ row.impressions ?? '未采集' }}</template></el-table-column>
        <el-table-column prop="clicks" label="原始点击" width="100" align="right" />
        <el-table-column label="点击率" width="100" align="right"><template #default="{ row }">{{ percent(row.ctr) }}</template></el-table-column>
        <el-table-column prop="redeems" label="核销件数" width="100" align="right" />
        <el-table-column label="单次曝光成本" width="130" align="right"><template #default="{ row }">{{ yuan(row.costPerImpressionFen) }}</template></el-table-column>
        <el-table-column label="单次点击成本" width="130" align="right"><template #default="{ row }">{{ yuan(row.costPerClickFen) }}</template></el-table-column>
        <el-table-column label="单件核销成本" width="130" align="right"><template #default="{ row }">{{ yuan(row.costPerRedeemFen) }}</template></el-table-column>
      </el-table>
    </section>
  </div>
</template>
<style scoped>
.effect-metrics { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); gap: 20px; padding: 24px 0; }
.effect-metrics > div { min-width: 0; }.effect-metrics span,.effect-metrics small { display: block; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.7; }
.effect-metrics strong { display: block; margin: 12px 0 8px; font-size: 26px; font-weight: 500; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.unit-costs { display: flex; flex-wrap: wrap; gap: 16px 36px; margin: 0 0 24px; padding: 20px 0; border-block: 1px solid var(--glass-edge); }
.unit-costs dt { color: var(--el-text-color-secondary); font-size: 12px; }.unit-costs dd { margin: 8px 0 0; font-variant-numeric: tabular-nums; }
.effect-note { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.8; margin: 8px 0; overflow-wrap: anywhere; }
.today-effect { display: flex; flex-wrap: wrap; align-items: baseline; gap: 12px 24px; padding: 20px 0; margin: 16px 0; border-block: 1px solid var(--glass-edge); font-size: 13px; }
.today-effect small { flex-basis: 100%; color: var(--el-text-color-secondary); }
.effect-charts { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 32px; margin: 32px 0; }
.effect-charts section { min-width: 0; }h3 { font-size: 14px; font-weight: 500; margin: 0 0 20px; }
.daily-effect { border-top: 1px solid var(--glass-edge); padding-top: 24px; }.daily-effect :deep(.el-table) { margin-top: 16px; }
@media(max-width: 768px) { .effect-metrics { grid-template-columns: repeat(2,minmax(0,1fr)); }.effect-metrics strong { font-size: 22px; }
.effect-charts { grid-template-columns: minmax(0,1fr); }.unit-costs { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 20px 10px; } }
</style>
