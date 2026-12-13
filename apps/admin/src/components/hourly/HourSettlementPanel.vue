<template>
  <div>
    <div class="page-head">
      <el-date-picker v-model="month" type="month" value-format="YYYY-MM" clearable placeholder="全部月份" aria-label="账单月份" @change="load" />
      <el-select v-model="status" clearable placeholder="全部状态" aria-label="按状态筛选" class="filter" @change="load">
        <el-option label="逾期" value="overdue" />
        <el-option v-for="(text, key) in SETTLEMENT_STATUS_TEXT" :key="key" :label="text" :value="key" />
      </el-select>
      <el-button :loading="loading" @click="load">刷新</el-button>
      <el-button :loading="generating" @click="generate">生成上月结算单</el-button>
      <el-button :disabled="!data?.items.length" @click="onExport">导出</el-button>
    </div>
    <p class="hint">
      每月 5 日自动给上个月有扫码充值的商家出结算单：充值小时 × 结算单价（出单时的价格）。线下已收的钱已经到你们手里，不进结算单。
      15 日当天结束前还没确认到账就算逾期，这个商家暂停新充值，确认到账后马上恢复。
    </p>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="load" />
    <template v-else>
      <div v-if="data" class="cards">
        <div class="card"><span>待付款</span><strong class="num">¥{{ yuan(data.summary.unpaidFen) }}</strong></div>
        <div class="card" :class="{ warn: data.summary.overdueCount }"><span>逾期</span>
          <strong class="num">{{ data.summary.overdueCount }} 张 · ¥{{ yuan(data.summary.overdueFen) }}</strong></div>
        <div class="card"><span>已到账</span><strong class="num">¥{{ yuan(data.summary.paidFen) }}</strong></div>
      </div>
      <el-table v-loading="loading" :data="data?.items ?? []" border stripe>
        <template #empty><el-empty :image-size="80" description="没有结算单" /></template>
        <el-table-column prop="month" label="账单月" width="90" class-name="num" />
        <el-table-column prop="brandName" label="商家" min-width="120" show-overflow-tooltip />
        <el-table-column label="充值小时 × 单价" width="140" align="right" class-name="num">
          <template #default="{ row }">{{ row.rechargeHours }} × ¥{{ yuan(row.settlePriceFen) }}</template>
        </el-table-column>
        <el-table-column label="金额" width="110" align="right" class-name="num">
          <template #default="{ row }"><b>¥{{ yuan(row.amountFen) }}</b></template>
        </el-table-column>
        <el-table-column label="付款截止" width="110" align="center" class-name="num">
          <template #default="{ row }">{{ dueText(row.dueAt) }}</template>
        </el-table-column>
        <el-table-column label="状态" width="100" align="center">
          <template #default="{ row }">
            <el-tag v-if="row.overdue" type="danger" disable-transitions>逾期</el-tag>
            <el-tag v-else :type="TAG[row.status]" disable-transitions>{{ SETTLEMENT_STATUS_TEXT[row.status] }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="记录" min-width="200">
          <template #default="{ row }">
            <div v-if="row.paidAt" class="muted">{{ fmtTime(row.paidAt) }} 到账{{ row.paidNote ? `：${row.paidNote}` : '' }}</div>
            <div v-if="row.invoicedAt" class="muted">{{ fmtTime(row.invoicedAt) }} 开票：{{ row.invoiceNo }}</div>
            <div v-if="row.voidNote" class="muted">作废：{{ row.voidNote }}</div>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="170" fixed="right">
          <template #default="{ row }">
            <template v-if="row.status === 'unpaid'">
              <el-button link type="primary" :disabled="busy === row.id" @click="act(row, 'paid')">确认到账</el-button>
              <el-button link type="danger" :disabled="busy === row.id" @click="act(row, 'void')">作废</el-button>
            </template>
            <el-button v-else-if="row.status === 'paid'" link type="primary" :disabled="busy === row.id" @click="act(row, 'invoiced')">标记开票</el-button>
          </template>
        </el-table-column>
      </el-table>
    </template>
  </div>
</template>

<script setup lang="ts">
// 月度结算单：确认到账、开票、作废都要二次确认；作废和开票要填原因 / 发票号
import { onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import LoadError from '../LoadError.vue';
import { fmtTime } from '../../store.js';
import { exportCsv } from '../../composables/useCsvExport.js';
import {
  SETTLEMENT_STATUS_TEXT, generateSettlements, listSettlements, settlementAction,
  type Settlement, type SettlementStatus, type SettlementSummary,
} from '../../api/hourly';

const TAG: Record<SettlementStatus, 'warning' | 'success' | 'info' | 'primary'> = { unpaid: 'warning', paid: 'success', invoiced: 'primary', void: 'info' };
const yuan = (fen: number) => (fen / 100).toFixed(2);
// 截止时间是 16 日 0 点（北京时间），显示成「15 日」
const dueText = (ms: number) => new Date(ms + 8 * 3600_000 - 1).toISOString().slice(0, 10);
const lastMonth = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const month = ref<string | null>(null);
const status = ref('');
const data = ref<{ items: Settlement[]; summary: SettlementSummary } | null>(null);
const loading = ref(false);
const generating = ref(false);
const busy = ref<number | null>(null);
const error = ref('');
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

let seq = 0;
async function load() {
  const mine = ++seq;
  loading.value = true;
  try {
    const res = await listSettlements({ month: month.value ?? undefined, status: status.value || undefined });
    if (mine !== seq) return;
    data.value = res;
    error.value = '';
  } catch (e) {
    if (mine === seq) error.value = errText(e, '加载失败');
  } finally {
    if (mine === seq) loading.value = false;
  }
}

async function generate() {
  const m = lastMonth();
  const ok = await ElMessageBox.confirm(`生成 ${m} 的结算单？已经生成过的不会重复生成。`, '生成结算单', { type: 'info' })
    .then(() => true, () => false);
  if (!ok) return;
  generating.value = true;
  try {
    const created = await generateSettlements(m);
    ElMessage.success(created ? `新生成 ${created} 张` : '没有新的结算单（已生成过，或上月没有扫码充值）');
    load();
  } catch (e) {
    ElMessage.error(errText(e, '生成失败'));
  } finally {
    generating.value = false;
  }
}

async function act(row: Settlement, action: 'paid' | 'invoiced' | 'void') {
  const what = `「${row.brandName}」${row.month} 的结算单 ¥${yuan(row.amountFen)}`;
  let body: Record<string, string> | null = null;
  if (action === 'paid') {
    body = await ElMessageBox.prompt(`确认${what}已经到账？确认后不再算逾期，暂停的充值马上恢复。`, '确认到账', {
      inputPlaceholder: '备注，选填：转账单号等', confirmButtonText: '确认到账', cancelButtonText: '取消',
    }).then(r => ({ note: r.value ?? '' }), () => null);
  } else if (action === 'invoiced') {
    body = await ElMessageBox.prompt(`给${what}标记已开票`, '标记开票', {
      inputPlaceholder: '发票号', inputValidator: v => (v && v.trim() ? true : '请填写发票号'), confirmButtonText: '保存', cancelButtonText: '取消',
    }).then(r => ({ invoiceNo: r.value.trim() }), () => null);
  } else {
    body = await ElMessageBox.prompt(`作废${what}？作废后不能恢复。`, '作废结算单', {
      type: 'warning', inputPlaceholder: '作废原因', inputValidator: v => (v && v.trim() ? true : '请填写作废原因'),
      confirmButtonText: '作废', cancelButtonText: '取消',
    }).then(r => ({ note: r.value.trim() }), () => null);
  }
  if (!body) return;
  busy.value = row.id;
  try {
    await settlementAction(row.id, action, body);
    ElMessage.success('已保存');
    load();
  } catch (e) {
    ElMessage.error(errText(e, '保存失败'));
  } finally {
    busy.value = null;
  }
}

function onExport() {
  exportCsv('结算单', [
    { label: '账单月', value: 'month' },
    { label: '商家', value: 'brandName' },
    { label: '充值小时', value: 'rechargeHours' },
    { label: '结算单价（元）', value: (r: Settlement) => yuan(r.settlePriceFen) },
    { label: '金额（元）', value: (r: Settlement) => yuan(r.amountFen) },
    { label: '付款截止', value: (r: Settlement) => dueText(r.dueAt) },
    { label: '状态', value: (r: Settlement) => (r.overdue ? '逾期' : SETTLEMENT_STATUS_TEXT[r.status]) },
    { label: '到账备注', value: 'paidNote' },
    { label: '发票号', value: 'invoiceNo' },
  ], data.value?.items ?? []);
}

onMounted(load);
</script>

<style scoped>
.page-head { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 12px; }
.filter { width: 140px; }
.hint { margin: 0 0 12px; font-size: 12px; line-height: 1.8; color: var(--el-text-color-secondary); }
.muted { color: var(--el-text-color-secondary); font-size: 12px; }
.cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
.card { display: flex; flex-direction: column; gap: 6px; padding: 14px 18px; border: 1px solid var(--el-border-color-lighter);
  border-radius: 12px; background: var(--el-bg-color); }
.card span { font-size: 13px; color: var(--el-text-color-regular); }
.card strong { font-size: 20px; color: var(--el-text-color-primary); }
.card.warn strong { color: var(--el-color-danger); }
:deep(.num), .num { font-variant-numeric: tabular-nums; }
@media (max-width: 768px) { .cards { grid-template-columns: 1fr; } .filter { width: 100%; } }
</style>
