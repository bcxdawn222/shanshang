<template>
  <section class="orders">
    <div class="tools">
      <el-select v-model="status" placeholder="全部状态" clearable aria-label="订单状态" @change="reset">
        <el-option label="待付款／待核实" value="pending" /><el-option label="已到账" value="paid" /><el-option label="已关闭" value="closed" />
      </el-select>
      <el-select v-if="admin" v-model="merchantId" placeholder="全部商家" filterable clearable aria-label="订单商家" @change="reset">
        <el-option v-for="m in merchants" :key="m.merchantId" :value="m.merchantId" :label="`${m.brandName}（${m.username}）`" />
      </el-select>
      <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
    </div>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <el-table v-loading="loading" :data="items" border stripe empty-text="暂无充值订单">
      <el-table-column label="订单号" prop="orderNo" min-width="275" show-overflow-tooltip />
      <el-table-column v-if="admin" label="商家" prop="brandName" min-width="130" show-overflow-tooltip />
      <el-table-column label="算力套餐" prop="packageName" min-width="130" show-overflow-tooltip />
      <el-table-column label="金额（元）" width="110" align="right"><template #default="{ row }">{{ money(row.amountFen) }}</template></el-table-column>
      <el-table-column label="积分" width="90" align="right"><template #default="{ row }">{{ row.pointsMilli / 1000 }}</template></el-table-column>
      <el-table-column label="状态" width="135"><template #default="{ row }">
        <el-tag :type="row.status === 'paid' ? 'success' : row.status === 'closed' ? 'info' : 'warning'">
          {{ row.status === 'paid' ? '已到账' : row.status === 'closed' ? '已关闭' : row.needsReview ? '待核实' : '待付款' }}
        </el-tag>
      </template></el-table-column>
      <el-table-column label="创建时间" width="180"><template #default="{ row }">{{ time(row.createdAt) }}</template></el-table-column>
      <el-table-column label="操作" width="130" fixed="right"><template #default="{ row }">
        <el-button v-if="row.status !== 'paid'" link type="primary" :loading="syncing === row.orderNo" :disabled="Boolean(syncing)" @click="sync(row)">核验付款</el-button>
        <el-button v-else-if="!admin" link type="primary" @click="$emit('select', row)">查看</el-button>
      </template></el-table-column>
    </el-table>
    <el-pagination v-model:current-page="page" :page-size="20" :total="total" layout="total, prev, pager, next" @current-change="load" />
  </section>
</template>
<script setup lang="ts">
import { Refresh } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { onMounted, onUnmounted, ref } from 'vue';
import { orderList, orderRequest, errorText, money, time, type Merchant, type Order } from '../../rechargeApi';
const props = withDefaults(defineProps<{ admin?: boolean; merchants?: Merchant[] }>(), { admin: false, merchants: () => [] });
const emit = defineEmits<{ changed: []; select: [order: Order] }>();
const items = ref<Order[]>([]);
const page = ref(1), total = ref(0), loading = ref(false), error = ref(''), syncing = ref('');
const status = ref(''), merchantId = ref<number | ''>('');
const base = () => props.admin ? 'admin/points/recharges' : 'merchant/recharge/orders';
const STATUS_RANK: Record<string, number> = { pending: 0, closed: 1, paid: 2 };
let loadSeq = 0;
let disposed = false;
async function load(): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const r = await orderList(base(), { page: page.value, pageSize: 20, status: status.value, ...(props.admin ? { merchantId: merchantId.value } : {}) });
    if (disposed || seq !== loadSeq) return;
    if (r.items.length === 0 && page.value > 1 && r.total > 0) {
      page.value = Math.ceil(r.total / 20);
      return load();
    }
    items.value = r.items; total.value = r.total; error.value = '';
  } catch (e) { if (!disposed && seq === loadSeq) error.value = errorText(e); }
  finally { if (!disposed && seq === loadSeq) loading.value = false; }
}
function reset() { page.value = 1; void load(); }
function pickLatest(a: Order, b?: Order): Order {
  if (!b) return a;
  const ra = STATUS_RANK[a.status] ?? 0;
  const rb = STATUS_RANK[b.status] ?? 0;
  if (rb > ra) return b;
  if (ra > rb) return a;
  return a.qrDataUrl ? a : { ...a, qrDataUrl: b.qrDataUrl };
}
async function sync(row: Order) {
  if (syncing.value || disposed) return;
  syncing.value = row.orderNo;
  try {
    const updated = await orderRequest(`${base()}/${row.orderNo}/sync`, 'POST');
    await load();
    if (disposed) return;
    const latest = pickLatest(updated, items.value.find(o => o.orderNo === row.orderNo));
    if (latest.status === 'paid' && row.status !== 'paid') emit('changed');
    if (!props.admin) emit('select', latest);
    ElMessage.info(latest.status === 'paid' ? '付款已核验，积分已到账' : latest.status === 'closed' ? '订单已关闭' : '尚未确认付款，请稍后核验');
  } catch (e) {
    if (!disposed) ElMessage.error(errorText(e));
    await load();
    if (!disposed) {
      const refreshed = items.value.find(o => o.orderNo === row.orderNo);
      if (refreshed?.status === 'paid' && row.status !== 'paid') emit('changed');
    }
  }
  finally { syncing.value = ''; }
}
defineExpose({ load });
onMounted(load);
onUnmounted(() => { disposed = true; });
</script>
<style scoped>
.tools { display: flex; gap: 12px; flex-wrap: wrap; margin: 16px 0; }
.tools .el-select { width: 200px; max-width: 100%; }
.el-pagination { margin: 16px 0; justify-content: flex-end; max-width: 100%; overflow: auto; }
.el-alert { margin-bottom: 12px; }
</style>
