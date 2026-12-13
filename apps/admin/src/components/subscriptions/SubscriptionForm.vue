<script setup lang="ts">
import { computed, ref } from 'vue';
import { beijingDay, saveSubscription, yuan, type Subscription } from '../../subscriptionApi.ts';
const props = defineProps<{ item?: Subscription }>();
const emit = defineEmits<{ saved: [item: Subscription]; close: [] }>();
const amount = ref(props.item ? (props.item.amountFen / 100).toFixed(2) : '');
const months = ref<1 | 3 | 12>(props.item?.cycleMonths ?? 3);
const start = ref(props.item?.startDay ?? beijingDay());
const saving = ref(false), error = ref('');
const fen = computed(() => /^\d{1,7}(\.\d{1,2})?$/.test(amount.value) ? Math.round(Number(amount.value) * 100) : 0);
const valid = computed(() => fen.value > 0 && fen.value <= 100000000 && Boolean(start.value));
const amountHint = computed(() => {
  if (!amount.value) return '';
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(amount.value)) return '请输入正数金额，最多保留两位小数';
  if (fen.value <= 0 || fen.value > 100000000) return '金额需在 0.01 元至 1,000,000 元之间';
  return '';
});
const preview = computed(() => {
  if (!valid.value) return '';
  const from = new Date(`${start.value}T00:00:00Z`);
  const to = new Date(from);
  to.setUTCDate(1); to.setUTCMonth(to.getUTCMonth() + months.value);
  const last = new Date(to); last.setUTCMonth(last.getUTCMonth() + 1); last.setUTCDate(0);
  to.setUTCDate(Math.min(from.getUTCDate(), last.getUTCDate()));
  const days = Math.round((to.getTime() - from.getTime()) / 86400000);
  return `${days} 天 · 月均 ${yuan(fen.value / months.value)} · 日均约 ${yuan(fen.value / days)}`;
});
async function save() {
  if (!valid.value || saving.value) return;
  saving.value = true; error.value = '';
  try { emit('saved', await saveSubscription({ amountFen: fen.value, cycleMonths: months.value, startDay: start.value }, props.item?.id)); }
  catch (err) { error.value = err instanceof Error ? err.message : '保存失败，请重试'; }
  finally { saving.value = false; }
}
</script>
<template>
  <el-dialog :model-value="true" :title="item ? '更正订阅成本' : '录入订阅成本'" width="480px"
    class="subscription-dialog" :close-on-click-modal="!saving" :close-on-press-escape="!saving" :show-close="!saving" @close="emit('close')">
    <el-form label-position="top" @submit.prevent="save">
      <p class="form-note">商户自填成本，仅用于效果分析，不作为收款凭据，不扣积分或钱包。</p>
      <el-form-item label="订阅总额（元）">
        <el-input v-model.trim="amount" aria-label="订阅总额（元）" inputmode="decimal" maxlength="10" placeholder="请输入实际订阅费用" :disabled="saving" />
        <p v-if="amountHint" class="form-error">{{ amountHint }}</p>
      </el-form-item>
      <el-form-item label="订阅周期">
        <el-radio-group v-model="months" aria-label="订阅周期" :disabled="saving">
          <el-radio-button :value="1">月</el-radio-button><el-radio-button :value="3">季</el-radio-button><el-radio-button :value="12">年</el-radio-button>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="开始日期">
        <el-date-picker v-model="start" type="date" value-format="YYYY-MM-DD" aria-label="开始日期" :clearable="false" :disabled="saving" />
      </el-form-item>
      <p class="cost-preview" aria-live="polite">{{ preview || '填写金额后自动折算月均和日均' }}</p>
      <p v-if="item" class="form-note">保存后会重新计算此周期的费用对照，原记录保留更正审计。</p>
      <p v-if="error" role="alert" class="form-error">{{ error }}</p>
      <div class="form-actions"><el-button :disabled="saving" @click="emit('close')">取消</el-button>
        <el-button type="primary" native-type="submit" :disabled="!valid" :loading="saving">保存</el-button></div>
    </el-form>
  </el-dialog>
</template>
<style scoped>
.form-note { margin: 0 0 20px; color: var(--el-text-color-secondary); line-height: 1.7; font-size: 13px; }
.cost-preview { font-size: 13px; line-height: 1.8; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.form-error { color: var(--el-color-danger); line-height: 1.6; }.form-actions { display: flex; justify-content: flex-end; padding-top: 16px; }
:deep(.el-date-editor) { width: 100%; }
</style>
<style>.subscription-dialog { max-width: calc(100vw - 24px); }</style>
