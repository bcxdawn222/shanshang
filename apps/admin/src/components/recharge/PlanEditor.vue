<template>
  <el-dialog v-model="open" :title="creating ? '新增商业套餐' : '编辑商业套餐'" width="min(720px, 94vw)" class="plan-editor-dialog"
    :close-on-click-modal="!saving" :close-on-press-escape="!saving" :show-close="!saving">
    <el-form v-if="form" label-position="top" :disabled="saving" @submit.prevent="save">
      <el-form-item label="套餐编号"><el-input v-model.trim="form.id" :disabled="!creating" maxlength="40" /></el-form-item>
      <el-form-item label="方案版本">
        <el-radio-group v-model="form.family"><el-radio-button value="park">园区版</el-radio-button><el-radio-button value="standard">标准 / PRO / 团购版</el-radio-button></el-radio-group>
      </el-form-item>
      <el-form-item label="名称"><el-input v-model.trim="form.name" maxlength="80" /></el-form-item>
      <el-form-item v-for="[key, label] in fields" :key="key" :label="label"><el-input v-model="form[key]" maxlength="300" /></el-form-item>
      <el-form-item label="赠送规则"><el-input v-model="form.giftRule" type="textarea" maxlength="300" :rows="2" /></el-form-item>
      <el-form-item label="规则状态">
        <el-radio-group v-model="form.giftStatus"><el-radio value="draft">草稿，待确认</el-radio><el-radio value="recorded">已记录，暂不自动发放</el-radio></el-radio-group>
      </el-form-item>
      <el-form-item label="备注"><el-input v-model="form.note" type="textarea" maxlength="300" :rows="2" /></el-form-item>
      <el-form-item label="允许指定"><el-switch v-model="form.enabled" aria-label="允许指定套餐" /></el-form-item>
      <el-alert v-if="error" type="error" :title="error" :closable="false" />
    </el-form>
    <template #footer><el-button :disabled="saving" @click="open = false">取消</el-button><el-button :icon="Check" type="primary" :loading="saving" @click="save">保存</el-button></template>
  </el-dialog>
</template>
<script setup lang="ts">
import { Check } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { ref } from 'vue';
import { api } from '../../api.js';
import { errorText, type Plan } from '../../rechargeApi';
const props = withDefaults(defineProps<{ existingIds?: string[] }>(), { existingIds: () => [] });
const emit = defineEmits<{ saved: [] }>();
const open = ref(false), creating = ref(false), saving = ref(false), error = ref('');
const form = ref<Plan | null>(null);
const fields = [['softwareFee','软件费'],['deviceFee','设备费'],['advertisingFee','广告费'],['sceneFee','场景费'],['slotRule','格位规则']] as const;
function edit(plan?: Plan) {
  if (saving.value) return;
  creating.value = !plan;
  form.value = plan ? { ...plan } : { id: '', family: 'park', name: '', enabled: false,
    softwareFee: '', deviceFee: '', advertisingFee: '', sceneFee: '', slotRule: '', giftRule: '', giftStatus: 'draft', note: '' };
  error.value = ''; open.value = true;
}
async function save() {
  if (!form.value || saving.value) return;
  saving.value = true;
  error.value = '';
  try {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(form.value.id) || !form.value.name.trim()) throw new Error('请填写套餐编号和名称，编号仅用字母、数字、短横线或下划线');
    if (creating.value && props.existingIds.includes(form.value.id)) throw new Error('该套餐编号已存在，请更换编号或直接编辑原套餐');
    await api('admin/points/plans', { method: creating.value ? 'POST' : 'PUT', body: form.value });
    open.value = false; ElMessage.success('商业套餐已保存'); emit('saved');
  } catch (e) { error.value = errorText(e); }
  finally { saving.value = false; }
}
defineExpose({ edit });
</script>
<style>
.plan-editor-dialog { max-width: calc(100vw - 24px); }
.plan-editor-dialog .el-dialog__body { max-height: 68vh; overflow-y: auto; }
</style>
