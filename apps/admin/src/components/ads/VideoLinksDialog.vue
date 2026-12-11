<template>
  <el-dialog :model-value="modelValue" title="添加视频链接" width="600px"
    class="video-links-dialog" :close-on-click-modal="!saving" :close-on-press-escape="!saving"
    :show-close="!saving" @update:model-value="emit('update:modelValue', $event)" @open="loadDevices">
    <el-form label-position="top" @submit.prevent="submit">
      <el-form-item label="投放列表">
        <el-select v-model="playlistId" aria-label="投放列表" :disabled="saving" style="width: 100%">
          <el-option label="默认列表" value="default" />
          <el-option v-for="device in devices" :key="device.id"
            :label="device.name || device.code" :value="String(device.id)" />
        </el-select>
      </el-form-item>
      <el-form-item label="视频链接">
        <el-input v-model="text" type="textarea" :rows="7" :disabled="saving"
          aria-label="视频链接" placeholder="每行一个 HTTPS MP4 / WebM 视频直链"
          @input="error = ''" />
      </el-form-item>
      <div class="link-count">{{ urls.length }} 条视频</div>
      <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
    </el-form>
    <template #footer>
      <el-button :disabled="saving" @click="emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :disabled="!urls.length" :loading="saving" @click="submit">添加并投放</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../../api.js';

defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: boolean]; added: [] }>();
interface Device { id: number; name: string; code: string; boundAt: number }
function isDevice(value: unknown): value is Device {
  return typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'number' &&
    'name' in value && typeof value.name === 'string' && 'code' in value && typeof value.code === 'string' &&
    'boundAt' in value && typeof value.boundAt === 'number';
}
const devices = ref<Device[]>([]);
const playlistId = ref('default');
const text = ref('');
const saving = ref(false);
const error = ref('');
const urls = computed(() => text.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean));

async function loadDevices() {
  error.value = '';
  try {
    const data: unknown = await api('admin/devices');
    if (typeof data !== 'object' || data === null || !('items' in data) || !Array.isArray(data.items))
      throw new Error('设备列表格式不正确');
    devices.value = data.items.filter(isDevice);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '设备列表加载失败';
  }
}
async function submit() {
  if (saving.value || !urls.value.length) return;
  if (urls.value.length > 100) { error.value = '一次最多添加 100 条视频链接'; return; }
  saving.value = true;
  error.value = '';
  try {
    await api('admin/ads/links', { method: 'POST', body: { urls: urls.value, playlistId: playlistId.value } });
    ElMessage.success(`已添加 ${urls.value.length} 条视频并加入播放列表`);
    text.value = '';
    emit('update:modelValue', false);
    emit('added');
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '添加失败';
  } finally {
    saving.value = false;
  }
}
</script>

<style>
.video-links-dialog { max-width: calc(100% - 32px); }
.video-links-dialog .link-count { margin: -8px 0 16px; color: var(--el-text-color-secondary); }
</style>
