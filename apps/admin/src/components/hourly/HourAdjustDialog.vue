<template>
  <el-dialog v-model="open" title="调整时长" width="480px" :show-close="!saving"
    :close-on-click-modal="!saving" :close-on-press-escape="!saving">
    <el-form label-width="84px" @submit.prevent>
      <el-form-item label="设备">{{ device?.code }} · {{ device?.brandName }}</el-form-item>
      <el-form-item label="当前">赠送 {{ device?.giftHours ?? 0 }} 小时，充值 {{ device?.paidHours ?? 0 }} 小时</el-form-item>
      <el-form-item label="类型">
        <el-radio-group v-model="form.kind" :disabled="saving">
          <el-radio-button v-for="(text, key) in ADJUST_KIND_TEXT" :key="key" :value="key">{{ text }}</el-radio-button>
        </el-radio-group>
        <div class="tip">{{ KIND_TIP[form.kind] }}</div>
      </el-form-item>
      <template v-if="form.kind === 'correction'">
        <el-form-item label="调哪个">
          <el-radio-group v-model="form.bucket" :disabled="saving">
            <el-radio value="paid">充值时长</el-radio>
            <el-radio value="gift">赠送时长</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="加 / 减">
          <el-radio-group v-model="form.sign" :disabled="saving">
            <el-radio :value="1">增加</el-radio>
            <el-radio :value="-1">扣减</el-radio>
          </el-radio-group>
        </el-form-item>
      </template>
      <el-form-item label="小时数">
        <el-input-number v-model="form.hours" :min="1" :max="1000" :precision="0" :disabled="saving" aria-label="小时数" />
      </el-form-item>
      <template v-if="form.kind === 'offline'">
        <el-form-item label="收到金额" required>
          <el-input v-model="form.amount" :disabled="saving" placeholder="实际收到多少钱" aria-label="收到金额（元）">
            <template #append>元</template>
          </el-input>
          <div class="tip">按 28 元/小时默认算好，实际收的不一样就改</div>
        </el-form-item>
        <el-form-item label="收款方式" required>
          <el-select v-model="form.payMethod" placeholder="请选择" :disabled="saving" aria-label="收款方式" class="wide">
            <el-option v-for="(text, key) in PAY_METHOD_TEXT" :key="key" :label="text" :value="key" />
          </el-select>
        </el-form-item>
        <el-form-item label="凭证号">
          <el-input v-model.trim="form.voucherNo" maxlength="64" :disabled="saving" placeholder="选填：转账单号等；同一个凭证号只能登记一次"
            aria-label="凭证号" />
        </el-form-item>
      </template>
      <el-form-item label="原因" required>
        <el-input v-model="form.note" type="textarea" :rows="2" maxlength="200" show-word-limit :disabled="saving"
          placeholder="必填，会记入流水和操作日志" aria-label="调整原因" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="saving" @click="open = false">取消</el-button>
      <el-button type="primary" :loading="saving" @click="submit">确定</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
// 人工调整时长：线下收款充值 / 补偿 / 活动赠送 / 纠错；提交前二次确认
import { computed, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  ADJUST_KIND_TEXT, PAY_METHOD_TEXT, adjustHours,
  type AdjustBody, type AdjustKind, type HourBucket, type HourDevice, type PayMethod,
} from '../../api/hourly';

const props = defineProps<{ modelValue: boolean; device: HourDevice | null }>();
const emit = defineEmits<{ (e: 'update:modelValue', v: boolean): void; (e: 'saved', device: HourDevice): void }>();
const open = computed({ get: () => props.modelValue, set: v => emit('update:modelValue', v) });

const KIND_TIP: Record<AdjustKind, string> = {
  offline: '商家已经把钱付给你们了。加到充值时长，算「已收」，不进应结，不会重复收钱。',
  compensation: '比如设备故障、试穿失败的补偿。加到赠送时长，不收钱，计入成本。只能加。',
  promo: '活动送的。加到赠送时长，不收钱，单独统计。只能加。',
  correction: '加错了、扣错了用这个改，可加可减，要选调赠送还是充值。',
};
const DEFAULT_PRICE_FEN = 2800;
const AMOUNT = /^(0|[1-9]\d{0,6})(\.\d{1,2})?$/;

const saving = ref(false);
const form = reactive({
  kind: 'offline' as AdjustKind, bucket: 'paid' as HourBucket, sign: 1 as 1 | -1, hours: 1,
  amount: '', payMethod: '' as PayMethod | '', voucherNo: '', note: '',
});
// 金额没手动改过时，跟着小时数按 28 元/小时算
let amountTouched = false;
const suggested = () => ((form.hours * DEFAULT_PRICE_FEN) / 100).toFixed(2);
watch(() => form.hours, () => { if (!amountTouched) form.amount = suggested(); });
watch(() => form.amount, v => { if (v !== suggested()) amountTouched = true; });
watch(open, v => {
  if (!v) return;
  Object.assign(form, { kind: 'offline', bucket: 'paid', sign: 1, hours: 1, amount: '', payMethod: '', voucherNo: '', note: '' });
  amountTouched = false;
  form.amount = suggested();
});

function body(): AdjustBody | string {
  const note = form.note.trim();
  if (!note) return '请填写调整原因';
  if (form.kind === 'offline') {
    const amount = form.amount.trim();
    if (!AMOUNT.test(amount) || Number(amount) <= 0) return '请填写实际收到的金额（最多两位小数）';
    if (!form.payMethod) return '请选收款方式';
    return { kind: 'offline', hours: form.hours, note, amountFen: Math.round(Number(amount) * 100), payMethod: form.payMethod,
      ...(form.voucherNo ? { voucherNo: form.voucherNo } : {}) };
  }
  if (form.kind === 'correction') return { kind: 'correction', bucket: form.bucket, hours: form.sign * form.hours, note };
  return { kind: form.kind, hours: form.hours, note };
}

function summary(b: AdjustBody): string {
  const code = props.device?.code ?? '';
  if (b.kind === 'offline') {
    return `给「${code}」登记线下收款 ¥${((b.amountFen ?? 0) / 100).toFixed(2)}（${PAY_METHOD_TEXT[b.payMethod!]}），加 ${b.hours} 小时充值时长？`;
  }
  if (b.kind === 'correction') {
    return `纠错：给「${code}」${b.hours > 0 ? '增加' : '扣减'} ${Math.abs(b.hours)} 小时${b.bucket === 'paid' ? '充值' : '赠送'}时长？`;
  }
  return `给「${code}」加 ${b.hours} 小时赠送时长（${ADJUST_KIND_TEXT[b.kind]}）？`;
}

async function submit() {
  const device = props.device;
  if (!device || saving.value) return;
  const b = body();
  if (typeof b === 'string') { ElMessage.error(b); return; }
  const ok = await ElMessageBox.confirm(`${summary(b)}原因：${b.note}`, '确认调整', { type: 'warning' }).then(() => true, () => false);
  if (!ok) return;
  saving.value = true;
  try {
    const res = await adjustHours(device.deviceId, b);
    emit('saved', res.device);
    ElMessage.success('时长已调整');
    open.value = false;
  } catch (e) {
    ElMessage.error(e instanceof Error && e.message ? e.message : '调整失败');
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.wide { width: 100%; }
.tip { width: 100%; margin-top: 4px; font-size: 12px; line-height: 1.6; color: var(--el-text-color-secondary); }
</style>
