<template>
  <section>
    <div v-show="tab !== 'test'" class="page-head consumer-filters">
      <el-date-picker v-model="dates" type="daterange" value-format="YYYY-MM-DD" start-placeholder="开始日期" end-placeholder="结束日期" :clearable="false" aria-label="结算日期范围" />
      <el-select v-model="kind" clearable placeholder="全部类型" aria-label="订单类型"><el-option label="线上款式" value="online" /><el-option label="角色体验" value="character" /></el-select>
      <el-select v-model="deviceId" clearable filterable placeholder="全部设备" aria-label="订单设备"><el-option v-for="d in devices" :key="d.id" :label="`${d.name} · ${d.code}`" :value="d.id" /></el-select>
      <el-button :icon="Search" :loading="loading" @click="search">查询</el-button>
      <el-button :icon="Download" :loading="exporting" @click="download">导出结算</el-button>
    </div>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <el-alert v-if="readiness" :type="readiness.blockers.length ? 'warning' : 'info'" :closable="false" :title="`线上款式：${readiness.onlineEnabled ? '允许新单' : '关闭新单'}；角色体验：${readiness.characterEnabled ? '允许新单' : '关闭新单'}${readiness.blockers.length ? '；' + readiness.blockers.join('；') : ''}`" />
    <div v-show="tab !== 'test'" class="consumer-totals">
      <div v-for="entry in metrics" :key="entry.label"><span>{{ entry.label }}</span><strong>{{ entry.value }}</strong></div>
    </div>
    <el-tabs v-model="tab">
      <el-tab-pane label="免费测试记录" name="test" lazy><TestAccessRecords /></el-tab-pane>
      <el-tab-pane label="顾客订单" name="orders">
        <el-table class="orders-table" :data="orders" v-loading="loading" stripe>
          <el-table-column prop="orderNo" label="订单号" min-width="260" />
          <el-table-column prop="title" label="内容" min-width="180" />
          <el-table-column prop="deviceId" label="设备ID" width="90" />
          <el-table-column label="付款" width="100"><template #default="{ row }">{{ paymentText(row.paymentStatus) }}</template></el-table-column>
          <el-table-column label="交付" width="120"><template #default="{ row }">{{ fulfillmentText(row.fulfillmentStatus) }}</template></el-table-column>
          <el-table-column label="退款" min-width="150"><template #default="{ row }">{{ refundText(row.refundStatus) }}</template></el-table-column>
          <el-table-column label="创建时间" min-width="170"><template #default="{ row }">{{ time(row.createdAt) }}</template></el-table-column>
          <el-table-column label="操作" width="150" fixed="right"><template #default="{ row }">
            <el-button v-if="canRefund(row)" link type="danger" :icon="RefreshLeft" :loading="refunding === row.orderNo"
              :disabled="!!refunding" @click="refund(row)">{{ row.refundStatus === 'attention' ? '重新申请退款' : '原路退款' }}</el-button>
            <span v-else-if="['requested', 'processing'].includes(row.refundStatus)" class="muted">退款处理中</span>
          </template></el-table-column>
          <template #empty><el-empty description="此条件下暂无顾客订单" /></template>
        </el-table>
        <div class="orders-cards" v-loading="loading" aria-live="polite">
          <el-empty v-if="!orders.length" description="此条件下暂无顾客订单" :image-size="72" />
          <article v-for="row in orders" :key="row.orderNo" class="order-card">
            <header>
              <div>
                <code>{{ row.orderNo }}</code>
                <h3>{{ row.title }}</h3>
              </div>
              <el-tag :type="row.paymentStatus === 'paid' ? 'success' : 'info'" size="small">
                {{ paymentText(row.paymentStatus) }}
              </el-tag>
            </header>
            <div class="order-tags">
              <el-tag effect="plain" size="small">{{ kindText(row.kind) }}</el-tag>
              <el-tag :type="row.fulfillmentStatus === 'completed' ? 'success'
                : row.fulfillmentStatus === 'failed' ? 'danger' : 'info'" effect="plain" size="small">
                {{ fulfillmentText(row.fulfillmentStatus) }}
              </el-tag>
              <el-tag v-if="row.refundStatus !== 'none'"
                :type="row.refundStatus === 'success' ? 'success'
                  : row.refundStatus === 'attention' ? 'danger' : 'warning'" effect="plain" size="small">
                {{ refundText(row.refundStatus) }}
              </el-tag>
            </div>
            <dl>
              <div><dt>金额</dt><dd>{{ money(row.amountFen) }}</dd></div>
              <div><dt>设备</dt><dd>{{ row.deviceId ?? '—' }}</dd></div>
              <div><dt>创建时间</dt><dd>{{ time(row.createdAt) }}</dd></div>
            </dl>
            <footer>
              <el-button v-if="canRefund(row)" type="danger" plain :icon="RefreshLeft"
                :loading="refunding === row.orderNo" :disabled="!!refunding" @click="refund(row)">
                {{ row.refundStatus === 'attention' ? '重新申请退款' : '原路退款' }}
              </el-button>
              <span v-else-if="['requested', 'processing'].includes(row.refundStatus)" class="muted">退款处理中</span>
            </footer>
          </article>
        </div>
        <el-pagination v-model:current-page="page" :disabled="loading" :page-size="20" :total="total" layout="prev, pager, next, total" @current-change="load" />
      </el-tab-pane>
      <el-tab-pane label="按日结算" name="settlement">
        <el-table class="settlement-table" :data="groups" stripe>
          <el-table-column prop="date" label="日期" width="120" /><el-table-column prop="title" label="内容" min-width="180" />
          <el-table-column prop="deviceId" label="设备ID" width="90" />
          <el-table-column label="实收" width="110"><template #default="{ row }">{{ money(row.paidFen) }}</template></el-table-column>
          <el-table-column prop="redirectCount" label="有效导流" width="100" />
          <el-table-column prop="fulfilledCount" label="交付数量" width="100" />
          <el-table-column prop="refundPendingCount" label="待退笔数" width="100" />
          <el-table-column label="已退" width="110"><template #default="{ row }">{{ money(row.refundedFen) }}</template></el-table-column>
          <el-table-column label="净额" width="110"><template #default="{ row }">{{ money(row.netFen) }}</template></el-table-column>
          <template #empty><el-empty description="此条件下暂无结算记录" /></template>
        </el-table>
        <div class="settlement-cards" aria-live="polite">
          <el-empty v-if="!groups.length" description="此条件下暂无结算记录" :image-size="72" />
          <article v-for="group in groups" :key="`${group.date}-${group.kind}-${group.contentId}-${group.deviceId}`"
            class="settlement-card">
            <header>
              <div>
                <time>{{ group.date }}</time>
                <h3>{{ group.title }}</h3>
              </div>
              <el-tag effect="plain" size="small">{{ kindText(group.kind) }}</el-tag>
            </header>
            <p class="settlement-device">设备 ID {{ group.deviceId }}</p>
            <dl>
              <div><dt>实收</dt><dd>{{ money(group.paidFen) }}</dd></div>
              <div><dt>有效导流</dt><dd>{{ group.redirectCount }}</dd></div>
              <div><dt>交付数量</dt><dd>{{ group.fulfilledCount }}</dd></div>
              <div><dt>待退笔数</dt><dd>{{ group.refundPendingCount }}</dd></div>
              <div><dt>已退</dt><dd>{{ money(group.refundedFen) }}</dd></div>
              <div><dt>净额</dt><dd class="net">{{ money(group.netFen) }}</dd></div>
            </dl>
          </article>
        </div>
      </el-tab-pane>
    </el-tabs>
    <p class="muted">{{ tab === 'test' ? '免费测试记录不计入顾客付款、收入或退款。' : '按北京时间统计；收入与退款分别归属渠道确认日期。导流记录为手机确认打开链接次数，不代表外站成交。' }}</p>
  </section>
</template>
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Download, RefreshLeft, Search } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, apiDownload } from '../../api.js';
import TestAccessRecords from '../../components/consumer/TestAccessRecords.vue';
import { consumerOrders, consumerReadiness, consumerSettlement, loadDevices, type Query, type SettlementGroup, type Totals } from '../../consumerApi.ts';
import type { ContentKind, OrderView } from '../../../../../packages/shared/src/consumer.ts';
const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const dates = ref<[string, string]>([new Date(Date.now() - 29 * 86400000 + 8 * 3600000).toISOString().slice(0, 10), today]);
const kind = ref<ContentKind | ''>(''), deviceId = ref<number | undefined>(), page = ref(1), total = ref(0), tab = ref('orders');
const orders = ref<OrderView[]>([]), groups = ref<SettlementGroup[]>([]), devices = ref<{ id: number; name: string; code: string }[]>([]);
const readiness = ref<Awaited<ReturnType<typeof consumerReadiness>> | null>(null);
const totals = ref<Totals>({ paidCount: 0, paidFen: 0, fulfilledCount: 0, redirectCount: 0, refundPendingCount: 0, refundedFen: 0, netFen: 0 });
const loading = ref(false), exporting = ref(false), error = ref('');
const refunding = ref('');
let loadSeq = 0;
const money = (n: number) => `¥${(n / 100).toFixed(2)}`;
const time = (n: number) => new Date(n).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
const kindText = (kind: ContentKind) => kind === 'online' ? '线上款式' : '角色体验';
const paymentText = (s: string) => ({ pending: '待付款', paid: '已付款', closed: '已关闭' }[s] ?? s);
const fulfillmentText = (s: string) => ({ unused: '待使用', connecting: '准备中', active: '体验中', completed: '已交付', cancelled: '已取消', failed: '未完成' }[s] ?? s);
const refundText = (s: string) => ({ none: '无退款', requested: '已申请', processing: '渠道处理中', success: '已原路退回', attention: '需人工处理' }[s] ?? s);
const canRefund = (order: OrderView) => order.paymentStatus === 'paid' && ['none', 'attention'].includes(order.refundStatus);
const metrics = computed(() => [{ label: '实收', value: money(totals.value.paidFen) }, { label: '已退', value: money(totals.value.refundedFen) },
  { label: '净额', value: money(totals.value.netFen) }, { label: '待退笔数', value: String(totals.value.refundPendingCount) },
  { label: '有效导流', value: String(totals.value.redirectCount) }]);
const draftQuery = (): Query => ({ dateFrom: dates.value[0], dateTo: dates.value[1], kind: kind.value || undefined, deviceId: deviceId.value });
const appliedQuery = ref<Query>(draftQuery());
const message = (e: unknown) => e instanceof Error ? e.message : '操作失败';
async function load() {
  const seq = ++loadSeq;
  const q = appliedQuery.value;
  loading.value = true; error.value = '';
  try {
    const [list, report, ready] = await Promise.all([consumerOrders({ ...q, page: page.value, pageSize: 20 }), consumerSettlement(q), consumerReadiness()]);
    if (seq !== loadSeq) return;
    orders.value = list.items; total.value = list.total; groups.value = report.groups; totals.value = report.totals; readiness.value = ready;
  } catch (e) { if (seq === loadSeq) error.value = message(e); }
  finally { if (seq === loadSeq) loading.value = false; }
}
function search() { appliedQuery.value = draftQuery(); page.value = 1; void load(); }
async function download() {
  if (exporting.value) return;
  exporting.value = true;
  try { await apiDownload('admin/consumer-settlement/export', { query: appliedQuery.value, filename: 'consumer-settlement.csv' }); }
  catch (e) { error.value = message(e); }
  finally { exporting.value = false; }
}
async function refund(order: OrderView) {
  if (refunding.value || !canRefund(order)) return;
  refunding.value = order.orderNo;
  try {
    let reason: string;
    try {
      const r = await ElMessageBox.prompt(`订单 ${order.orderNo}，全额退回 ${money(order.amountFen)}。`, '原路退款', {
        inputPlaceholder: '退款原因', inputValidator: value => Boolean(value?.trim()) && value.length <= 80 || '请填写80字以内原因',
        confirmButtonText: '申请退款', cancelButtonText: '取消',
      });
      reason = r.value.trim();
    } catch { return; }
    await api(`admin/consumer-orders/${order.orderNo}/refund`, { method: 'POST', body: { reason } });
    ElMessage.success('退款申请已记录，到账状态以渠道核验为准'); await load();
  } catch (e) { error.value = message(e); }
  finally { refunding.value = ''; }
}
onMounted(async () => {
  await load();
  try { devices.value = await loadDevices(); } catch (e) { error.value = message(e); }
});
</script>
<style scoped>
.consumer-filters {
  display: grid;
  grid-template-columns: minmax(300px, 1.4fr) minmax(150px, .7fr) minmax(170px, .8fr) auto auto;
  align-items: center;
  gap: 12px;
}
.consumer-filters :deep(.el-date-editor) { width: 100%; min-width: 0; max-width: 100%; box-sizing: border-box; }
.consumer-filters .el-select { width: 100%; }
.consumer-filters .el-button { margin: 0; }
.consumer-totals {
  display: grid;
  grid-template-columns: repeat(5, minmax(100px, 1fr));
  gap: 12px;
  padding: 22px 0;
  border-bottom: 1px solid var(--glass-edge);
  margin-bottom: 20px;
}
.consumer-totals > div { display: grid; gap: 8px; min-width: 0; }
.consumer-totals span { color: var(--el-text-color-secondary); font-size: 13px; }
.consumer-totals strong { font-size: 24px; line-height: 1.2; font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.el-alert { margin: 12px 0; }
.el-pagination { margin: 20px 0; }
.muted { line-height: 1.7; }
.orders-cards, .settlement-cards { display: none; }
@media (max-width: 1100px) {
  .consumer-filters { grid-template-columns: minmax(280px, 1.4fr) repeat(2, minmax(150px, .8fr)); }
  .consumer-filters .el-button { width: 100%; }
  .consumer-totals { grid-template-columns: repeat(3, minmax(100px, 1fr)); }
}
@media (max-width: 768px) {
  .consumer-filters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .consumer-filters :deep(.el-date-editor) { grid-column: 1 / -1; }
  .consumer-totals { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px 12px; }
  .consumer-totals > div { padding-left: 12px; border-left: 2px solid var(--glass-hairline); }
  .orders-table, .settlement-table { display: none; }
  .orders-cards, .settlement-cards { display: grid; gap: 12px; min-height: 88px; }
  .order-card, .settlement-card {
    min-width: 0;
    padding: 16px;
    border: 1px solid var(--glass-edge);
    border-radius: 12px;
    background: var(--glass-bg-strong);
    box-shadow: var(--glass-shadow);
  }
  .order-card header, .settlement-card header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .order-card header > div, .settlement-card header > div { min-width: 0; }
  .order-card code {
    display: block;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .order-card h3, .settlement-card h3 {
    margin: 6px 0 0;
    font-size: 16px;
    line-height: 1.45;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .order-card header .el-tag, .settlement-card header .el-tag { flex: none; }
  .order-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
  .order-card dl, .settlement-card dl {
    display: grid;
    gap: 10px;
    margin: 16px 0;
    padding: 14px 0;
    border-top: 1px solid var(--glass-hairline);
    border-bottom: 1px solid var(--glass-hairline);
  }
  .order-card dl > div {
    display: grid;
    grid-template-columns: 76px minmax(0, 1fr);
    align-items: start;
    gap: 12px;
  }
  .order-card dt, .settlement-card dt { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.5; }
  .order-card dd, .settlement-card dd {
    min-width: 0;
    margin: 0;
    font-size: 14px;
    line-height: 1.5;
    text-align: right;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }
  .order-card footer { min-height: 44px; }
  .order-card footer .el-button { width: 100%; min-height: 44px; margin: 0; }
  .settlement-card time { color: var(--el-text-color-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
  .settlement-device { margin: 10px 0 0; color: var(--el-text-color-secondary); font-size: 12px; }
  .settlement-card dl { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0; }
  .settlement-card dl > div {
    display: grid;
    gap: 4px;
    padding: 10px 8px 10px 0;
    border-bottom: 1px solid var(--glass-hairline);
  }
  .settlement-card dd { text-align: left; font-weight: 600; }
  .settlement-card dd.net { color: var(--el-color-primary); }
  .el-pagination { justify-content: center; flex-wrap: wrap; gap: 8px; }
}
@media (max-width: 480px) {
  .consumer-filters { grid-template-columns: minmax(0, 1fr); }
  .consumer-filters :deep(.el-date-editor) { grid-column: auto; }
  .consumer-filters .el-button { width: 100%; min-height: 44px; }
}
</style>
