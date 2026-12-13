<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { boostConfig, boostOrder, type BoostConfig, type OverseasGarment } from '../../api/overseas';
import { formatMoney, providerLabel } from '../../api/contracts';
import { mediaUrl } from '../../api.js';
import { at, overseasError } from '../../i18n';
import { usePaymentPoll } from '../../composables/usePaymentPoll';
import PaymentOrderPanel from './PaymentOrderPanel.vue';
const props = defineProps<{ modelValue: boolean; garments: OverseasGarment[] }>();
const emit = defineEmits<{ 'update:modelValue': [value: boolean]; paid: [] }>();
const config = ref<BoostConfig | null>(null), loading = ref(false), creating = ref(false), error = ref('');
const { order, error: pollError, checking, start, stop, update, check } = usePaymentPoll(id => boostOrder(`/${id}`), () => emit('paid'));
const canOrder = computed(() => config.value && (config.value.configured || config.value.mockEnabled));
const total = computed(() => config.value?.configured && config.value.priceMinor !== null && config.value.currency
  ? formatMoney(config.value.priceMinor * props.garments.length, config.value.currency) : at('测试模拟订单', 'Simulated test order'));
let generation = 0;
watch(() => props.modelValue, async open => {
  const token = ++generation; stop();
  if (!open) return;
  order.value = null; config.value = null; error.value = ''; loading.value = true;
  try { const value = await boostConfig(); if (token === generation) config.value = value; }
  catch (e) { if (token === generation) error.value = overseasError(e); }
  finally { if (token === generation) loading.value = false; }
});
async function create() {
  if (creating.value || !canOrder.value || !props.garments.length) return;
  const token = generation; creating.value = true; error.value = '';
  try { const value = await boostOrder('', props.garments.map(g => g.id), 'POST'); if (token === generation) start(value); }
  catch (e) { if (token === generation) error.value = overseasError(e); }
  finally { creating.value = false; }
}
async function simulate() {
  if (!order.value || checking.value) return;
  checking.value = true;
  try { update(await boostOrder(`/${order.value.orderNo}/mock-pay`, undefined, 'POST')); }
  catch (e) { pollError.value = overseasError(e); }
  finally { checking.value = false; }
}
</script>
<template>
  <el-dialog :model-value="modelValue" :title="at('加速训练', 'Fast-Track Training')" width="min(620px, 94vw)" destroy-on-close @update:model-value="emit('update:modelValue', $event)">
    <p>{{ at('付费后自动进入 3–5 分钟训练，不扣积分。仅缩短等待，不会延长现有训练时间。', 'After payment, training completes in 3–5 minutes. No points are deducted, and existing training is never extended.') }}</p>
    <div class="selected"><div v-for="garment in garments" :key="garment.id"><img :src="mediaUrl(garment.imagePath)" :alt="garment.title" width="48" height="64" />{{ garment.title }}</div></div>
    <el-alert v-if="error" type="error" :title="overseasError(error)" :closable="false" />
    <div v-loading="loading">
      <template v-if="config && !order">
        <el-alert v-if="!canOrder" type="info" :closable="false" :title="at('金额与支付通道待厂家确认后开启', 'Available after the vendor confirms pricing and payment setup.')" />
        <template v-else><p>{{ total }} · {{ providerLabel(config.configured ? config.provider : 'mock') }}</p>
          <el-button type="primary" :loading="creating" :disabled="!garments.length || garments.length > 50" @click="create">{{ at('生成付款订单', 'Create payment order') }}</el-button></template>
      </template>
      <PaymentOrderPanel v-if="order" :order="order" :busy="checking" :error="pollError" @check="check" @simulate="simulate" />
      <el-alert v-if="order?.status === 'paid'" type="success" :closable="false" :title="at(`已生效 ${order.appliedCount} 件，跳过 ${order.skippedCount} 件`, `Applied to ${order.appliedCount} garments; ${order.skippedCount} skipped`)" />
      <el-alert v-if="order?.needsReview" class="review-alert" type="warning" show-icon :closable="false" :title="at('部分或全部服饰已失效无需加速，请联系管理员/客服人工处理', 'Some or all garments no longer need acceleration. Contact an administrator or support for manual resolution.')" />
    </div>
    <template #footer><el-button @click="emit('update:modelValue', false)">{{ at('关闭', 'Close') }}</el-button></template>
  </el-dialog>
</template>
<style scoped>
.selected { display: flex; flex-wrap: wrap; gap: 16px; max-height: 220px; overflow: auto; margin: 16px 0; }.selected div { display: grid; gap: 4px; font-size: 12px; max-width: 128px; }
img { object-fit: cover; border-radius: 8px; }.review-alert { margin-top: 16px; }
</style>
