<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../../api.js';

interface MerchantRow {
  id: number;
  status: string;
  pointsPayerId: number | null;
  coDisplayMerchantId: number | null;
  trainMinutes: { min: number; max: number } | null;
  merchant: { brandName: string };
}
const open = defineModel<boolean>({ required: true });
const props = defineProps<{ merchant: MerchantRow | null }>();
const emit = defineEmits<{ saved: [] }>();

const brandName = ref('');
const payerId = ref<number | null>(null);
const coDisplayId = ref<number | null>(null);
const customTrain = ref(false);
const trainMin = ref(40);
const trainMax = ref(40);
const approved = ref<MerchantRow[]>([]);
const loadingPayers = ref(false);
const busy = ref(false);

// 代付只允许一层：可选的代付方是已审核、自己没有代付方、不是本商家的商家
const payerOptions = computed(() => approved.value.filter(m => m.id !== props.merchant?.id && m.pointsPayerId === null));
// 本商家正在给别人代付时，自己不能再设代付方
const sponsoring = computed(() => approved.value.filter(m => m.pointsPayerId === props.merchant?.id).map(m => m.merchant.brandName));
const coDisplayOptions = computed(() => approved.value.filter(m => m.id !== props.merchant?.id));
const trainInvalid = computed(() => customTrain.value && trainMin.value > trainMax.value);

watch(open, async value => {
  if (!value || !props.merchant) return;
  brandName.value = props.merchant.merchant.brandName;
  payerId.value = props.merchant.pointsPayerId;
  coDisplayId.value = props.merchant.coDisplayMerchantId ?? null;
  customTrain.value = props.merchant.trainMinutes !== null;
  trainMin.value = props.merchant.trainMinutes?.min ?? 40;
  trainMax.value = props.merchant.trainMinutes?.max ?? 40;
  loadingPayers.value = true;
  try { approved.value = (await api('admin/merchants', { query: { status: 'approved' } })).items; }
  catch (error) { ElMessage.error(error instanceof Error ? error.message : '商家列表加载失败'); }
  finally { loadingPayers.value = false; }
});

async function save() {
  if (!props.merchant || busy.value) return;
  const name = brandName.value.trim();
  if (!name) { ElMessage.error('请填写品牌名'); return; }
  if (trainInvalid.value) { ElMessage.error('最短时间不能大于最长时间'); return; }
  busy.value = true;
  try {
    await api(`admin/merchants/${props.merchant.id}`, {
      method: 'PATCH',
      body: {
        brandName: name,
        pointsPayerId: payerId.value,
        coDisplayMerchantId: coDisplayId.value,
        trainMinutes: customTrain.value ? { min: trainMin.value, max: trainMax.value } : null,
      },
    });
    ElMessage.success('商家信息已更新');
    open.value = false;
    emit('saved');
  } catch (error) { ElMessage.error(error instanceof Error ? error.message : '保存失败'); }
  finally { busy.value = false; }
}
</script>
<template>
  <el-dialog v-model="open" title="编辑商家" width="480px" :show-close="!busy"
    :close-on-click-modal="!busy" :close-on-press-escape="!busy" class="merchant-edit">
    <el-form label-width="110px">
      <el-form-item label="品牌名">
        <el-input v-model="brandName" maxlength="40" show-word-limit :disabled="busy" aria-label="品牌名" />
      </el-form-item>
      <el-form-item label="同时显示">
        <el-select v-model="coDisplayId" :loading="loadingPayers" :disabled="busy" style="width: 100%" aria-label="同时显示哪个商家的服饰">
          <el-option label="不显示其他商家" :value="null" />
          <el-option v-for="m in coDisplayOptions" :key="m.id" :label="m.merchant.brandName" :value="m.id" />
        </el-select>
        <p class="hint">这个商家的设备上同时显示所选商家的服饰（本商家的排前面），按设备时长扣，不另收钱。</p>
      </el-form-item>
      <el-form-item label="积分代付方">
        <el-select v-model="payerId" :loading="loadingPayers" :disabled="busy || sponsoring.length > 0" style="width: 100%"
          aria-label="积分代付方">
          <el-option label="不代付" :value="null" />
          <el-option v-for="m in payerOptions" :key="m.id" :label="m.merchant.brandName" :value="m.id" />
        </el-select>
        <p v-if="sponsoring.length" class="hint">正在为 {{ sponsoring.join('、') }} 代付，不能再设代付方</p>
        <p v-else class="hint">设了代付方后，这个商家服饰的试穿扣代付方积分，服饰是否展示看代付方余额；本商家不能充值，也看不到余额。</p>
      </el-form-item>
      <el-form-item label="训练等待">
        <el-radio-group v-model="customTrain" :disabled="busy">
          <el-radio :value="false">跟随平台</el-radio>
          <el-radio :value="true">自定义</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item v-if="customTrain" label="最短 / 最长">
        <el-input-number v-model="trainMin" :min="1" :max="240" :precision="0" :disabled="busy" aria-label="最短分钟" />
        <span class="sep">至</span>
        <el-input-number v-model="trainMax" :min="1" :max="240" :precision="0" :disabled="busy" aria-label="最长分钟" />
        <span class="sep">分钟</span>
        <p v-if="trainInvalid" class="hint error">最短时间不能大于最长时间</p>
        <p v-else class="hint">只影响之后上传的服饰</p>
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="busy" @click="open = false">取消</el-button>
      <el-button type="primary" :loading="busy" :disabled="trainInvalid" @click="save">保存</el-button>
    </template>
  </el-dialog>
</template>
<style scoped>
.hint { margin: 6px 0 0; font-size: 12px; line-height: 1.6; color: var(--el-text-color-secondary); }
.hint.error { color: var(--el-color-danger); }
.sep { margin: 0 8px; color: var(--el-text-color-secondary); }
</style>
