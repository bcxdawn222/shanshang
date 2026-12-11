<template>
  <section class="recharge-section">
    <div class="title-row"><h3>算力充值</h3><el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button></div>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <template v-if="info">
      <p class="price">39元 / 小时 <span>预充值 · 仅按实际试穿时长扣费</span></p>
      <el-alert v-if="!info.onlineAvailable" title="在线支付尚未接入，请联系平台管理员" type="warning" :closable="false" show-icon />
      <div class="package-row">
        <el-button v-for="p in info.packages" :key="p.id" :icon="Wallet" type="primary"
          :disabled="!info.onlineAvailable" :loading="creating === p.id" @click="create(p.id)">
          {{ p.name }} · ¥{{ money(p.amountFen) }} / {{ p.pointsMilli / 1000 }}积分
        </el-button>
        <span v-if="!info.packages.length" class="muted">暂无可购买的算力套餐</span>
      </div>
      <template v-if="info.plan">
        <h3>已指定商业套餐：{{ info.plan.name }}</h3>
        <el-descriptions :column="1" border>
          <el-descriptions-item label="方案">{{ info.plan.family === 'park' ? '园区版' : '标准 / PRO / 团购版' }}</el-descriptions-item>
          <el-descriptions-item v-for="[key, label] in feeFields" :key="key" :label="label">{{ info.plan[key] || '未注明' }}</el-descriptions-item>
          <el-descriptions-item label="赠送规则">{{ info.plan.giftRule || '未注明' }}（{{ info.plan.giftStatus === 'draft' ? '草稿，待确认' : '已记录，待发放条件确认' }}）</el-descriptions-item>
        </el-descriptions>
      </template>
    </template>
    <h3>充值订单</h3>
    <Orders ref="orders" @select="show" @changed="$emit('paid')" />
    <el-dialog v-model="dialog" title="微信扫码充值" width="min(440px, 94vw)" @closed="stopPolling">
      <template v-if="current">
        <div class="payment">
          <div class="amount">¥{{ money(current.amountFen) }}</div>
          <p>{{ current.packageName }} · {{ current.pointsMilli / 1000 }}积分</p>
          <img v-if="current.status === 'pending' && current.qrDataUrl && current.expiresAt > clock"
            :src="current.qrDataUrl" width="240" height="240" alt="微信支付二维码" />
          <el-result v-else-if="current.status === 'paid'" icon="success" title="积分已到账" />
          <el-alert v-else :title="current.status === 'closed' ? '订单已关闭' : current.expiresAt <= clock ? '付款码已到期，请核验订单结果' : '付款码暂未取得，请核验原订单'"
            type="warning" :closable="false" />
          <p class="order-no">{{ current.orderNo }}</p>
          <p v-if="current.status === 'pending'">有效至 {{ time(current.expiresAt) }}</p>
          <p v-if="paymentError" class="danger">{{ paymentError }}</p>
        </div>
      </template>
      <template #footer>
        <el-button @click="dialog = false">关闭</el-button>
        <el-button v-if="current && current.status !== 'paid'" :icon="Refresh" type="primary" :loading="checking" @click="check">核验付款</el-button>
      </template>
    </el-dialog>
  </section>
</template>
<script setup lang="ts">
import { Refresh, Wallet } from '@element-plus/icons-vue';
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import Orders from './Orders.vue';
import { rechargeInfo, orderRequest, errorText, money, time, type RechargeInfo, type Order } from '../../rechargeApi';
const emit = defineEmits<{ paid: [] }>();
const info = ref<RechargeInfo | null>(null), error = ref(''), loading = ref(false), creating = ref('');
const orders = ref<InstanceType<typeof Orders>>();
const current = ref<Order | null>(null), dialog = ref(false), checking = ref(false), paymentError = ref(''), clock = ref(Date.now());
let timer: ReturnType<typeof setTimeout> | undefined;
let pollToken = 0;
let infoSeq = 0;
let disposed = false;
const STATUS_RANK: Record<string, number> = { pending: 0, closed: 1, paid: 2 };
const feeFields = [['softwareFee', '软件费'], ['deviceFee', '设备费'], ['advertisingFee', '广告费'], ['sceneFee', '场景费'], ['slotRule', '格位']] as const;
async function load() {
  const seq = ++infoSeq;
  loading.value = true;
  try {
    const res = await rechargeInfo();
    if (disposed || seq !== infoSeq) return;
    info.value = res; error.value = '';
  }
  catch (e) { if (!disposed && seq === infoSeq) error.value = errorText(e); }
  finally { if (!disposed && seq === infoSeq) loading.value = false; }
}
function stopPolling() {
  pollToken += 1;
  if (timer) clearTimeout(timer);
  timer = undefined;
}
function update(order: Order) {
  if (disposed) return;
  const previous = current.value;
  if (previous && previous.orderNo === order.orderNo) {
    const prevRank = STATUS_RANK[previous.status] ?? 0;
    const nextRank = STATUS_RANK[order.status] ?? 0;
    if (nextRank < prevRank) return;
    if (order.status === 'pending' && !order.qrDataUrl && previous.qrDataUrl) {
      order = { ...order, qrDataUrl: previous.qrDataUrl };
    }
  }
  current.value = order;
  if (order.status === 'paid' && previous?.status !== 'paid') {
    stopPolling(); orders.value?.load(); emit('paid');
  } else if (order.status === 'closed') {
    stopPolling();
    if (previous?.status !== 'closed') orders.value?.load();
  }
}
function schedulePoll(token: number, orderNo: string) {
  if (disposed || token !== pollToken || !dialog.value || current.value?.orderNo !== orderNo || current.value.status !== 'pending') return;
  timer = setTimeout(async () => {
    timer = undefined;
    clock.value = Date.now();
    if (disposed || token !== pollToken || !dialog.value || current.value?.orderNo !== orderNo || current.value.status !== 'pending') return;
    try {
      const next = await orderRequest(`merchant/recharge/orders/${orderNo}`);
      if (disposed || token !== pollToken || current.value?.orderNo !== orderNo) return;
      update(next);
      paymentError.value = '';
    } catch (e) {
      if (!disposed && token === pollToken && current.value?.orderNo === orderNo) paymentError.value = errorText(e);
    }
    schedulePoll(token, orderNo);
  }, 3000);
}
function show(order: Order) {
  if (disposed) return;
  stopPolling(); paymentError.value = '';
  if (current.value && current.value.orderNo === order.orderNo) {
    const prevRank = STATUS_RANK[current.value.status] ?? 0;
    const nextRank = STATUS_RANK[order.status] ?? 0;
    if (nextRank < prevRank) order = current.value;
    else if (order.status === 'pending' && !order.qrDataUrl && current.value.qrDataUrl) {
      order = { ...order, qrDataUrl: current.value.qrDataUrl };
    }
  }
  current.value = order; dialog.value = true; clock.value = Date.now();
  if (order.status !== 'pending') return;
  schedulePoll(pollToken, order.orderNo);
}
async function create(packageId: string) {
  if (creating.value || disposed) return;
  creating.value = packageId;
  try {
    const created = await orderRequest('merchant/recharge/orders', 'POST', { packageId });
    if (disposed) return;
    show(created);
    await orders.value?.load();
  }
  catch (e) { if (!disposed) ElMessage.error(errorText(e)); }
  finally { creating.value = ''; }
}
async function check() {
  if (!current.value || checking.value || disposed) return;
  const orderNo = current.value.orderNo;
  checking.value = true;
  try {
    const next = await orderRequest(`merchant/recharge/orders/${orderNo}/sync`, 'POST');
    if (disposed) return;
    if (current.value?.orderNo === orderNo) {
      update(next);
      paymentError.value = '';
      const finalStatus = current.value.status;
      ElMessage.info(finalStatus === 'paid' ? '付款已核验，积分已到账' : finalStatus === 'closed' ? '订单已关闭' : '尚未确认付款，请稍后核验');
    } else if (next.status === 'paid') {
      orders.value?.load();
      emit('paid');
      ElMessage.success('付款已核验，积分已到账');
    }
  } catch (e) {
    if (!disposed && current.value?.orderNo === orderNo) paymentError.value = errorText(e);
  } finally {
    checking.value = false;
  }
}
watch(dialog, (open) => {
  if (!open) stopPolling();
});
onMounted(load);
onUnmounted(() => { disposed = true; stopPolling(); });
</script>
<style scoped>
.recharge-section { padding: 20px 0; border-top: 1px solid var(--el-border-color); }
.title-row { display: flex; align-items: center; justify-content: space-between; }
h3 { font-size: 16px; font-weight: 600; overflow-wrap: anywhere; }
.price { font-size: 20px; }
.price span { display: inline-block; font-size: 14px; color: var(--el-text-color-secondary); }
.package-row { display: flex; gap: 12px; flex-wrap: wrap; margin: 18px 0; }
.package-row .el-button { margin: 0; max-width: 100%; height: auto; min-height: 36px; white-space: normal; }
.payment { text-align: center; }
.amount { font-size: 28px; font-variant-numeric: tabular-nums; }
.payment img { display: block; margin: 16px auto; max-width: 100%; }
.order-no { overflow-wrap: anywhere; font-size: 12px; }
.danger { color: var(--el-color-danger); }
</style>
