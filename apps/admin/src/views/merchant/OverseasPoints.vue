<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { at, overseasError } from '../../i18n';
import { getLedger, getPoints, type ConsumptionItem, type PointsInfo } from '../../api/points';
import { fmtPoints } from '../../store.js';
import ConsumptionSummary from '../../components/points/ConsumptionSummary.vue';
import ConsumptionTable from '../../components/points/ConsumptionTable.vue';
import OverseasRecharge from '../../components/overseas/OverseasRecharge.vue';
const info = ref<PointsInfo | null>(null), items = ref<ConsumptionItem[]>([]), loading = ref(false), error = ref('');
const page = ref(1), total = ref(0), view = ref<'sessions' | 'raw'>('sessions');
let disposed = false, generation = 0;
async function load() {
  const token = ++generation; loading.value = true;
  try {
    const [balance, ledger] = await Promise.all([getPoints(), getLedger('merchant', { view: view.value, page: page.value, pageSize: 20 })]);
    if (!disposed && token === generation) { info.value = balance; items.value = ledger.items; total.value = ledger.total; error.value = ''; }
  } catch (e) { if (!disposed && token === generation) error.value = overseasError(e); }
  finally { if (!disposed && token === generation) loading.value = false; }
}
function changeView() { page.value = 1; void load(); }
onMounted(load); onBeforeUnmount(() => { disposed = true; });
</script>
<template>
  <section class="points-page">
    <header><h1>{{ at('积分看板与充值', 'Points & Recharge') }}</h1><el-button :loading="loading" @click="load">{{ at('刷新', 'Refresh') }}</el-button></header>
    <el-alert v-if="error" type="error" :title="overseasError(error)" :closable="false" />
    <el-alert v-if="info?.lowPointsAlert" class="low-points" type="warning" show-icon :closable="false" :title="at(`积分仅剩 ${fmtPoints(info.balance)}，请尽快充值`, `Only ${fmtPoints(info.balance)} points remaining. Please recharge soon.`)" />
    <el-card v-if="info" shadow="never"><span>{{ at('当前剩余积分', 'Current point balance') }}</span><strong class="balance">{{ fmtPoints(info.balance) }}</strong><p v-if="info.hidden">{{ at('余额不足，设备服饰展示已暂停', 'Insufficient points. Garment display on devices is paused.') }}</p></el-card>
    <ConsumptionSummary :summary="info?.summary" />
    <OverseasRecharge @paid="load" />
    <el-card shadow="never"><template #header><div class="heading"><h2>{{ at('积分消耗明细', 'Consumption details') }}</h2><el-radio-group v-model="view" @change="changeView"><el-radio-button value="sessions">{{ at('单次试穿', 'Try-on sessions') }}</el-radio-button><el-radio-button value="raw">{{ at('原始流水', 'Raw ledger') }}</el-radio-button></el-radio-group></div></template>
      <ConsumptionTable :items="items" :loading="loading" />
      <el-pagination v-model:current-page="page" :page-size="20" :total="total" layout="total, prev, pager, next" @current-change="load" />
    </el-card>
  </section>
</template>
<style scoped>
.points-page { display: grid; gap: 16px; }header, .heading { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; }h1 { margin: 0; font-size: 24px; }h2 { margin: 0; font-size: 20px; }.balance { display: block; font-size: 32px; margin-top: 8px; font-variant-numeric: tabular-nums; }.el-pagination { margin-top: 16px; }.low-points { border: 2px solid var(--el-color-warning); }
</style>
