<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { mediaUrl } from '../../api.js';
import { at, overseasError } from '../../i18n';
import { formatMoney, providerLabel } from '../../api/contracts';
import { orderRequest, rechargeInfo, type Package, type RechargeInfo } from '../../rechargeApi';
import { usePaymentPoll } from '../../composables/usePaymentPoll';
import PaymentOrderPanel from './PaymentOrderPanel.vue';
const emit = defineEmits<{ paid: [] }>();
const info = ref<RechargeInfo | null>(null), loading = ref(false), creating = ref(''), error = ref(''), open = ref(false);
const { order, error: pollError, checking, start, stop, update, check } = usePaymentPoll(id => orderRequest(`merchant/recharge/orders/${id}`), () => { emit('paid'); window.dispatchEvent(new Event('shanshang:points-updated')); });
let disposed = false;
async function load() {
  loading.value = true;
  try { const value = await rechargeInfo(); if (!disposed) { info.value = value; error.value = ''; } }
  catch (e) { if (!disposed) error.value = overseasError(e); }
  finally { if (!disposed) loading.value = false; }
}
async function create(pack: Package) {
  if (creating.value) return;
  creating.value = pack.id; error.value = '';
  try {
    const value = await orderRequest('merchant/recharge/orders', 'POST', { packageId: pack.id });
    if (!disposed) { start(value); open.value = true; }
  } catch (e) { if (!disposed) error.value = overseasError(e); }
  finally { creating.value = ''; }
}
async function simulate() {
  if (!order.value || checking.value) return;
  checking.value = true;
  try { update(await orderRequest(`merchant/recharge/orders/${order.value.orderNo}/mock-pay`, 'POST')); }
  catch (e) { pollError.value = overseasError(e); }
  finally { checking.value = false; }
}
onMounted(load); onBeforeUnmount(() => { disposed = true; });
</script>
<template>
  <el-card shadow="never">
    <template #header><div class="heading"><h2>{{ at('充值积分', 'Recharge points') }}</h2><el-button :loading="loading" @click="load">{{ at('刷新', 'Refresh') }}</el-button></div></template>
    <el-alert v-if="error" type="error" :title="overseasError(error)" :closable="false" />
    <div v-loading="loading">
      <template v-if="info">
        <el-alert v-if="info.state === 'unconfigured'" type="info" :closable="false" :title="at('支付通道与价格待厂家配置', 'Payment channel & pricing pending vendor setup')" />
        <div v-if="info.packages.length" class="packages"><el-card v-for="pack in info.packages" :key="pack.id" shadow="never">
          <h3>{{ pack.name }}</h3><strong>{{ pack.pointsMilli / 1000 }} {{ at('积分', 'points') }}</strong>
          <p>{{ formatMoney(pack.amountMinor ?? pack.amountFen, pack.currency ?? 'CNY') }}</p><p>{{ providerLabel(pack.provider ?? 'wechat') }}</p>
          <el-button type="primary" :loading="creating === pack.id" :disabled="Boolean(creating)" @click="create(pack)">{{ at('选择并付款', 'Select & pay') }}</el-button>
        </el-card></div>
        <div v-if="info.qrUrl || info.contact" class="manual"><img v-if="info.qrUrl" :src="mediaUrl(info.qrUrl)" :alt="at('人工收款二维码', 'Manual payment QR code')" width="160" height="160" /><p>{{ at('人工充值联系', 'Manual recharge contact') }}: {{ info.contact || at('请联系管理员', 'Contact your administrator') }}</p></div>
      </template>
    </div>
    <el-dialog v-model="open" :title="at('积分充值订单', 'Points recharge order')" width="min(560px, 94vw)" @closed="stop">
      <PaymentOrderPanel v-if="order" :order="order" :busy="checking" :error="pollError" @check="check" @simulate="simulate" />
      <el-alert v-if="order?.status === 'paid'" type="success" :closable="false" :title="at('积分已到账，余额已刷新', 'Points credited. Your balance has been refreshed.')" />
      <el-alert v-if="order?.needsReview" type="warning" :closable="false" :title="at('订单需人工处理，请联系管理员', 'This order needs manual review. Contact your administrator.')" />
      <template #footer><el-button @click="open = false">{{ at('关闭', 'Close') }}</el-button></template>
    </el-dialog>
  </el-card>
</template>
<style scoped>
.heading { display: flex; justify-content: space-between; align-items: center; }h2 { font-size: 20px; margin: 0; }.packages { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 16px; margin-top: 16px; }
strong { font-size: 24px; }.manual { display: flex; flex-wrap: wrap; gap: 24px; align-items: center; margin-top: 16px; }.manual img { object-fit: contain; }
</style>
