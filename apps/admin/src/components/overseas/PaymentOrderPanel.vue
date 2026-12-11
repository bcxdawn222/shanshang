<script setup lang="ts">
import { at, overseasError } from '../../i18n';
import { formatMoney, providerLabel, type PaymentProviderId } from '../../api/contracts';
import { fmtTime } from '../../store.js';
interface PaymentView {
  orderNo: string; provider?: PaymentProviderId; currency?: string; amountMinor?: number; amountFen?: number;
  status: 'pending' | 'paid' | 'closed'; qrDataUrl: string | null; checkoutUrl?: string | null; expiresAt: number; needsReview: boolean;
}
defineProps<{ order: PaymentView; busy: boolean; error: string }>();
defineEmits<{ check: []; simulate: [] }>();
</script>
<template>
  <div class="payment-panel">
    <strong>{{ formatMoney(order.amountMinor ?? order.amountFen ?? 0, order.currency ?? 'CNY') }}</strong>
    <p>{{ order.provider ? providerLabel(order.provider) : at('微信支付', 'WeChat Pay') }}</p>
    <template v-if="order.status === 'pending'">
      <img v-if="order.qrDataUrl" :src="order.qrDataUrl" :alt="at('付款二维码', 'Payment QR code')" width="240" height="240" />
      <p v-if="order.checkoutUrl"><a :href="order.checkoutUrl" target="_blank" rel="noopener noreferrer">{{ at('打开支付收银台', 'Open payment checkout') }}</a></p>
      <p>{{ at('有效至', 'Expires at') }} {{ fmtTime(order.expiresAt) }}</p>
      <el-alert v-if="order.provider === 'mock'" type="warning" :closable="false" :title="at('测试订单，不会真实扣款', 'Test order — no real payment is charged')" />
      <el-button v-if="order.provider === 'mock'" type="warning" :loading="busy" @click="$emit('simulate')">{{ at('模拟付款', 'Simulate Payment') }}</el-button>
      <el-button :loading="busy" @click="$emit('check')">{{ at('刷新付款状态', 'Refresh payment status') }}</el-button>
    </template>
    <el-result v-else-if="order.status === 'paid'" icon="success" :title="at('付款成功', 'Payment successful')" />
    <el-alert v-else type="warning" :closable="false" :title="at('订单已关闭，请重新下单', 'Order closed. Please create a new order.')" />
    <small>{{ order.orderNo }}</small>
    <el-alert v-if="error" type="error" :closable="false" :title="overseasError(error)" />
  </div>
</template>
<style scoped>
.payment-panel { text-align: center; display: grid; justify-items: center; gap: 12px; }strong { font-size: 24px; }
p { margin: 0; }small { overflow-wrap: anywhere; }.payment-panel .el-button { margin: 0; }
</style>
