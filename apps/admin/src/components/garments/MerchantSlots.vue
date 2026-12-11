<script setup lang="ts">
import { ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../../api.js';
const open = defineModel<boolean>({ required: true });
const props = defineProps<{ merchant: { id: number; merchant: { brandName: string; slotQuota: number } } | null }>();
const emit = defineEmits<{ saved: [] }>();
const unlimited = ref(false);
const quota = ref(18);
const busy = ref(false);
watch(open, value => {
  if (!value || !props.merchant) return;
  unlimited.value = props.merchant.merchant.slotQuota === 0;
  quota.value = props.merchant.merchant.slotQuota || 18;
});
async function save() {
  if (!props.merchant || busy.value) return;
  busy.value = true;
  try {
    await api(`admin/merchants/${props.merchant.id}/slots`, {
      method: 'PUT', body: { quota: unlimited.value ? 0 : quota.value },
    });
    ElMessage.success('展示格位已更新');
    open.value = false;
    emit('saved');
  } catch (error) { ElMessage.error(error instanceof Error ? error.message : '格位设置失败'); }
  finally { busy.value = false; }
}
</script>
<template>
  <el-dialog v-model="open" title="展示格位设置" width="400px" :show-close="!busy"
    :close-on-click-modal="!busy" :close-on-press-escape="!busy" class="merchant-slots">
    <p>{{ merchant?.merchant.brandName }}</p>
    <el-form label-width="100px">
      <el-form-item label="数量不限"><el-switch v-model="unlimited" aria-label="展示格位不限" :disabled="busy" /></el-form-item>
      <el-form-item label="展示格位"><el-input-number v-model="quota" :min="1" :max="1000000" :precision="0"
        aria-label="展示格位数量" :disabled="busy || unlimited" /></el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="busy" @click="open = false">取消</el-button>
      <el-button type="primary" :loading="busy" @click="save">保存</el-button>
    </template>
  </el-dialog>
</template>
<style>.merchant-slots { max-width: calc(100vw - 24px); }</style>
