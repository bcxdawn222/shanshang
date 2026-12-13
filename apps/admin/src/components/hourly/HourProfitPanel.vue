<template>
  <div>
    <div class="page-head">
      <el-date-picker v-model="month" type="month" value-format="YYYY-MM" :clearable="false" aria-label="选择月份" @change="load" />
      <span class="muted num">大模型成本价 ¥{{ yuan(report?.costPriceFen ?? 2000) }}/小时</span>
      <el-button link type="primary" :disabled="!report" @click="editCost">修改</el-button>
      <el-button :loading="loading" @click="load">刷新</el-button>
      <el-button :disabled="!report?.merchants.length" @click="onExport">导出</el-button>
    </div>
    <p class="hint">
      收入 = 设备上扫码充值的小时 × 结算单价（应结）+ 线下已收；成本 = 当月实际扣掉的小时 × 成本价，赠送、补偿、活动赠送和演示机用掉的也算。
      收入按卖出算、成本按用掉算：当月卖得多用得少，毛利会显得偏高，「还没用掉的时长」就是以后还要花的大模型钱。
    </p>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="load" />
    <el-skeleton v-else-if="!report" :rows="8" animated />
    <div v-else v-loading="loading">
      <div class="cards">
        <div class="card"><span>收入</span><strong class="num">¥{{ yuan(t.revenueFen) }}</strong>
          <small class="num">应结 ¥{{ yuan(t.settleFen) }} · 线下已收 ¥{{ yuan(t.offlineFen) }}</small></div>
        <div class="card"><span>成本</span><strong class="num">¥{{ yuan(t.costFen) }}</strong>
          <small class="num">用充值 ¥{{ yuan(t.costPaidFen) }} · 用赠送 ¥{{ yuan(t.costGiftFen) }} · 演示 ¥{{ yuan(t.costDemoFen) }}</small></div>
        <div class="card" :class="{ loss: t.grossFen < 0 }"><span>毛利</span><strong class="num">¥{{ yuan(t.grossFen) }}</strong>
          <small class="num">毛利率 {{ rate(t.marginRate) }}</small></div>
        <div class="card"><span>还没用掉的时长</span><strong class="num">{{ report.remaining.giftHours + report.remaining.paidHours }} 小时</strong>
          <small class="num">赠送 {{ report.remaining.giftHours }} · 充值 {{ report.remaining.paidHours }} · 以后要花 ¥{{ yuan(report.remaining.costFen) }}</small></div>
      </div>

      <el-card shadow="never" class="block">
        <template #header>按商家</template>
        <el-table :data="report.merchants" border stripe>
          <template #empty><el-empty :image-size="64" description="这个月没有记录" /></template>
          <el-table-column prop="brandName" label="商家" min-width="120" show-overflow-tooltip />
          <el-table-column label="应结" width="110" align="right" class-name="num">
            <template #default="{ row }">¥{{ yuan(row.settleFen) }}</template>
          </el-table-column>
          <el-table-column label="线下已收" width="110" align="right" class-name="num">
            <template #default="{ row }">¥{{ yuan(row.offlineFen) }}</template>
          </el-table-column>
          <el-table-column label="收入" width="110" align="right" class-name="num" sortable :sort-method="by('revenueFen')">
            <template #default="{ row }">¥{{ yuan(row.revenueFen) }}</template>
          </el-table-column>
          <el-table-column label="用掉（充值 / 赠送 / 演示）" width="190" align="center" class-name="num">
            <template #default="{ row }">{{ row.usedPaid }} / {{ row.usedGift }} / {{ row.usedDemo }}</template>
          </el-table-column>
          <el-table-column label="成本" width="110" align="right" class-name="num" sortable :sort-method="by('costFen')">
            <template #default="{ row }">¥{{ yuan(row.costFen) }}</template>
          </el-table-column>
          <el-table-column label="毛利" width="120" align="right" class-name="num" sortable :sort-method="by('grossFen')">
            <template #default="{ row }"><span :class="{ neg: row.grossFen < 0 }">¥{{ yuan(row.grossFen) }}</span></template>
          </el-table-column>
          <el-table-column label="毛利率" width="90" align="right" class-name="num">
            <template #default="{ row }">{{ rate(row.marginRate) }}</template>
          </el-table-column>
        </el-table>
      </el-card>

      <el-card shadow="never" class="block">
        <template #header>最近 6 个月</template>
        <el-table :data="report.trend" border size="small">
          <el-table-column prop="month" label="月份" width="100" class-name="num" />
          <el-table-column label="收入" align="right" class-name="num"><template #default="{ row }">¥{{ yuan(row.revenueFen) }}</template></el-table-column>
          <el-table-column label="成本" align="right" class-name="num"><template #default="{ row }">¥{{ yuan(row.costFen) }}</template></el-table-column>
          <el-table-column label="毛利" align="right" class-name="num">
            <template #default="{ row }"><span :class="{ neg: row.grossFen < 0 }">¥{{ yuan(row.grossFen) }}</span></template>
          </el-table-column>
        </el-table>
      </el-card>
    </div>
  </div>
</template>

<script setup lang="ts">
// 利润看板：收入（应结 + 线下已收）、成本（实际用掉 × 成本价）、毛利，按商家和最近 6 个月；成本价可改
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import LoadError from '../LoadError.vue';
import { exportCsv } from '../../composables/useCsvExport.js';
import { hourProfit, setCostPrice, type MerchantProfit, type ProfitReport } from '../../api/hourly';

const yuan = (fen: number) => (fen / 100).toFixed(2);
const rate = (v: number | null) => (v === null ? '—' : `${(v * 100).toFixed(1)}%`);
const by = (key: keyof MerchantProfit) => (a: MerchantProfit, b: MerchantProfit) => Number(a[key]) - Number(b[key]);
const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const month = ref(thisMonth());
const report = ref<ProfitReport | null>(null);
const t = computed(() => report.value!.totals);
const loading = ref(false);
const error = ref('');
let seq = 0;
async function load() {
  const mine = ++seq;
  loading.value = true;
  try {
    const res = await hourProfit(month.value);
    if (mine !== seq) return;
    report.value = res;
    error.value = '';
  } catch (e) {
    if (mine === seq) error.value = e instanceof Error && e.message ? e.message : '加载失败';
  } finally {
    if (mine === seq) loading.value = false;
  }
}

async function editCost() {
  const current = yuan(report.value?.costPriceFen ?? 2000);
  const input = await ElMessageBox.prompt('每小时大模型成本（元）。改了以后，所有月份的成本都按新价算。', '修改成本价', {
    inputValue: current, inputPattern: /^(0|[1-9]\d{0,4})(\.\d{1,2})?$/, inputErrorMessage: '请输入金额，最多两位小数',
    confirmButtonText: '保存', cancelButtonText: '取消',
  }).then(r => r.value, () => null);
  if (input === null || input === current) return;
  const fen = Math.round(Number(input) * 100);
  if (fen <= 0) { ElMessage.error('成本价必须大于 0'); return; }
  try {
    await setCostPrice(fen);
    ElMessage.success('成本价已更新');
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error && e.message ? e.message : '保存失败');
  }
}

function onExport() {
  exportCsv(`利润_${month.value}`, [
    { label: '商家', value: 'brandName' },
    { label: '应结（元）', value: (r: MerchantProfit) => yuan(r.settleFen) },
    { label: '线下已收（元）', value: (r: MerchantProfit) => yuan(r.offlineFen) },
    { label: '收入（元）', value: (r: MerchantProfit) => yuan(r.revenueFen) },
    { label: '用充值（小时）', value: 'usedPaid' },
    { label: '用赠送（小时）', value: 'usedGift' },
    { label: '演示（小时）', value: 'usedDemo' },
    { label: '成本（元）', value: (r: MerchantProfit) => yuan(r.costFen) },
    { label: '毛利（元）', value: (r: MerchantProfit) => yuan(r.grossFen) },
    { label: '毛利率', value: (r: MerchantProfit) => rate(r.marginRate) },
  ], report.value?.merchants ?? []);
}

onMounted(load);
</script>

<style scoped>
.page-head { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 12px; }
.hint { margin: 0 0 12px; font-size: 12px; line-height: 1.8; color: var(--el-text-color-secondary); }
.muted { color: var(--el-text-color-secondary); font-size: 13px; }
.cards { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
.card { display: flex; flex-direction: column; gap: 6px; padding: 14px 18px; border: 1px solid var(--el-border-color-lighter);
  border-radius: 12px; background: var(--el-bg-color); }
.card span { font-size: 13px; color: var(--el-text-color-regular); }
.card strong { font-size: 22px; color: var(--el-text-color-primary); }
.card small { font-size: 12px; color: var(--el-text-color-secondary); }
.card.loss strong, .neg { color: var(--el-color-danger); }
.block { margin-bottom: 16px; }
:deep(.num), .num { font-variant-numeric: tabular-nums; }
@media (max-width: 900px) { .cards { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
