<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Download, Edit, Plus, Refresh } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { apiDownload } from '../../api.js';
import { beijingDay, getEffect, getSubscriptions, subscriptionState, yuan,
  type EffectReport, type Subscription } from '../../subscriptionApi.ts';
import EffectDetails from './EffectDetails.vue';
import SubscriptionForm from './SubscriptionForm.vue';
import LoadError from '../LoadError.vue';
const items = ref<Subscription[]>([]), selected = ref<number>();
const report = ref<EffectReport>(), range = ref<[string, string]>();
const loading = ref(false), exporting = ref(false), ready = ref(false), error = ref('');
const form = ref(false), editing = ref<Subscription>();
const current = computed(() => items.value.find(s => s.id === selected.value));
let generation = 0, disposed = false, midnightTimer: ReturnType<typeof setTimeout>;
let lastDay = beijingDay();
async function loadEffect(ticket?: number) {
  const seq = typeof ticket === 'number' ? ticket : ++generation;
  const id = selected.value;
  if (!id) {
    if (!disposed && seq === generation) { report.value = undefined; loading.value = false; }
    return;
  }
  loading.value = true; error.value = ''; report.value = undefined;
  try {
    const result = await getEffect(id, range.value);
    if (disposed || seq !== generation) return;
    report.value = result;
    if (!range.value && result.range) range.value = [result.range.from, result.range.to];
  } catch (err) { if (!disposed && seq === generation) error.value = err instanceof Error ? err.message : '报表加载失败'; }
  finally { if (!disposed && seq === generation) loading.value = false; }
}
async function reload(preferred = selected.value) {
  const ticket = ++generation;
  loading.value = true; error.value = '';
  try {
    const list = await getSubscriptions();
    if (disposed || ticket !== generation) return;
    items.value = list; ready.value = true;
    selected.value = list.find(s => s.id === preferred)?.id ?? list.find(s => s.startDay <= beijingDay())?.id ?? list.at(-1)?.id;
    await loadEffect(ticket);
  } catch (err) {
    if (!disposed && ticket === generation) {
      error.value = err instanceof Error ? err.message : '订阅加载失败';
      report.value = undefined;
      loading.value = false;
    }
  }
}
function retryLoad() {
  if (range.value) {
    const spanDays = Math.round((Date.parse(`${range.value[1]}T00:00:00Z`) - Date.parse(`${range.value[0]}T00:00:00Z`)) / 86400000) + 1;
    if (!Number.isFinite(spanDays) || spanDays > 366 || spanDays < 1) range.value = undefined;
  }
  void reload();
}
function choose(id: number) { selected.value = id; range.value = undefined; void loadEffect(); }
function open(item?: Subscription) { editing.value = item; form.value = true; }
async function saved(item: Subscription) {
  form.value = false; range.value = undefined; ElMessage.success('订阅成本已保存'); await reload(item.id);
}
async function download() {
  if (!selected.value || exporting.value) return;
  exporting.value = true;
  try { await apiDownload(`merchant/subscriptions/${selected.value}/effect/export`, {
    query: { from: range.value?.[0], to: range.value?.[1] }, filename: '订阅效果.xls',
  }); } catch (err) { ElMessage.error(err instanceof Error ? err.message : '导出失败'); }
  finally { exporting.value = false; }
}
function midnight() {
  clearTimeout(midnightTimer);
  midnightTimer = setTimeout(() => { refreshDay(); midnight(); },
    86400000 - ((Date.now() + 28800000) % 86400000) + 100);
}
function refreshDay() {
  const next = beijingDay();
  if (range.value?.[1] === lastDay) {
    const fromMs = Date.parse(`${range.value[0]}T00:00:00Z`);
    const nextMs = Date.parse(`${next}T00:00:00Z`);
    const maxFromMs = nextMs - 365 * 86400000;
    const clampedFrom = fromMs < maxFromMs ? new Date(maxFromMs).toISOString().slice(0, 10) : range.value[0];
    range.value = [clampedFrom, next];
  }
  lastDay = next; void reload();
}
function onVisible() {
  if (document.visibilityState === 'visible' && lastDay !== beijingDay()) {
    refreshDay(); midnight();
  }
}
onMounted(() => { void reload(); midnight(); document.addEventListener('visibilitychange', onVisible); });
onBeforeUnmount(() => { disposed = true; generation++; clearTimeout(midnightTimer); document.removeEventListener('visibilitychange', onVisible); });
</script>
<template>
  <div class="subscription-panel">
    <div class="subscription-toolbar">
      <div><h2>订阅费用与经营效果</h2><p>商户自填成本 · 按北京时间完整日分摊</p></div>
      <div class="subscription-actions">
        <el-button :icon="Refresh" :loading="loading" @click="reload()">刷新</el-button>
        <el-button type="primary" :icon="Plus" @click="open()">录入订阅</el-button>
      </div>
    </div>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="retryLoad" />
    <el-skeleton v-else-if="!ready" :rows="8" animated />
    <el-empty v-else-if="!items.length" description="尚未录入订阅费用" :image-size="80">
      <p class="empty-note">填写订阅金额与周期，即可查看每天的费用与店铺效果。</p>
      <el-button type="primary" :icon="Plus" @click="open()">录入订阅</el-button>
    </el-empty>
    <template v-if="items.length">
      <div class="subscription-filters">
        <el-select :model-value="selected" aria-label="选择订阅周期" @change="choose">
          <el-option v-for="s in items" :key="s.id" :value="s.id" :label="`${s.startDay} · ${yuan(s.amountFen)} · ${subscriptionState(s)}`" />
        </el-select>
        <el-date-picker v-model="range" type="daterange" value-format="YYYY-MM-DD" range-separator="至"
          :clearable="false" start-placeholder="开始日期" end-placeholder="结束日期" aria-label="效果日期范围" @change="loadEffect()" />
        <el-button :icon="Download" :loading="exporting" :disabled="!report || loading" @click="download">导出 Excel</el-button>
      </div>
      <div v-if="report" v-loading="loading">
        <section class="subscription-summary">
          <div class="cycle-heading"><span>{{ subscriptionState(report.subscription) }} · {{ report.subscription.startDay }} 至 {{ report.subscription.endDay }}（结束日不含）</span>
            <el-button link type="primary" :icon="Edit" @click="open(current)">更正</el-button></div>
          <dl class="subscription-values">
            <div><dt>订阅总额</dt><dd>{{ yuan(report.cost.totalFen) }}</dd></div>
            <div><dt>月均成本</dt><dd>{{ yuan(report.cost.monthlyAverageFen) }}</dd></div>
            <div><dt>日均成本（约）</dt><dd>{{ yuan(report.cost.dailyAverageFen) }}</dd></div>
            <div><dt>已分摊</dt><dd>{{ yuan(report.cost.consumedFen) }}</dd></div>
            <div><dt>订阅剩余金额</dt><dd>{{ yuan(report.cost.remainingFen) }}</dd></div>
            <div><dt>剩余天数</dt><dd>{{ report.cost.remainingDays }} / {{ report.cost.totalDays }} 天</dd></div>
          </dl>
          <el-progress :percentage="Math.round(report.cost.consumedFen / report.cost.totalFen * 100)"
            :stroke-width="5" :show-text="false" aria-label="订阅费用已分摊比例" />
          <p class="summary-note">已过 {{ report.cost.elapsedDays }} 个完整日。每天金额可能相差 1 分，到期累计等于录入总额，不扣积分或钱包。</p>
        </section>
        <EffectDetails :report="report" />
      </div>
      <el-skeleton v-else-if="loading && !error" :rows="8" animated />
      <section class="subscription-history">
        <h3>订阅历史</h3>
        <el-table :data="items" max-height="280">
          <el-table-column label="开始日期" prop="startDay" width="120" />
          <el-table-column label="结束日期（不含）" prop="endDay" width="150" />
          <el-table-column label="总额" min-width="130"><template #default="{ row }">{{ yuan(row.amountFen) }}</template></el-table-column>
          <el-table-column label="周期" width="90"><template #default="{ row }">{{ row.cycleMonths }} 个月</template></el-table-column>
          <el-table-column label="状态" width="100"><template #default="{ row }">{{ subscriptionState(row) }}</template></el-table-column>
          <el-table-column label="操作" width="150"><template #default="{ row }">
            <el-button link type="primary" @click="choose(row.id)">查看</el-button><el-button link :icon="Edit" @click="open(row)">更正</el-button>
          </template></el-table-column>
        </el-table>
      </section>
    </template>
    <SubscriptionForm v-if="form" :item="editing" @close="form = false" @saved="saved" />
  </div>
</template>
<style scoped>
.subscription-toolbar { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 16px; margin-bottom: 24px; }
h2 { margin: 0; font-size: 17px; font-weight: 500; }.subscription-toolbar p { font-size: 12px; color: var(--el-text-color-secondary); margin-bottom: 0; line-height: 1.7; }
.subscription-actions { display: flex; gap: 8px; align-items: center; }.subscription-actions .el-button { margin: 0; }
.subscription-filters { display: flex; flex-wrap: wrap; gap: 12px; margin: 24px 0; }
.subscription-filters :deep(.el-select) { width: 300px; }.subscription-filters :deep(.el-date-editor) { max-width: 360px; }
.subscription-summary { padding: 24px 0; border-block: 1px solid var(--glass-edge); }
.cycle-heading { display: flex; justify-content: space-between; flex-wrap: wrap; align-items: baseline; gap: 8px; font-size: 13px; line-height: 1.7; }
.subscription-values { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 24px; margin: 24px 0; }
.subscription-values div { min-width: 0; }.subscription-values dt { font-size: 12px; color: var(--el-text-color-secondary); }
.subscription-values dd { margin: 10px 0 0; font-size: 22px; line-height: 1.4; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.summary-note,.empty-note { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.8; }
.empty-note { max-width: 320px; margin: 0 0 20px; }.subscription-history { margin-top: 32px; padding-top: 24px; border-top: 1px solid var(--glass-edge); }
h3 { margin: 0 0 20px; font-weight: 500; font-size: 14px; }
@media(max-width:768px) { .subscription-values { grid-template-columns: repeat(2,minmax(0,1fr)); gap: 20px 12px; }
.subscription-values dd { font-size: 20px; }.subscription-filters { display: grid; grid-template-columns: minmax(0,1fr); }
.subscription-filters :deep(.el-select),.subscription-filters :deep(.el-date-editor) { min-width: 0; width: 100%; max-width: 100%; }
.subscription-filters .el-button { justify-self: start; } }
</style>
