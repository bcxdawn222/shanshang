<template>
  <el-button :icon="FolderOpened" @click="open = true">文件夹导入</el-button>
  <el-dialog v-model="open" title="导入角色文件夹" width="min(700px,94vw)" :close-on-click-modal="false" :show-close="!working" :close-on-press-escape="!working" @closed="reset">
    <el-form label-position="top">
      <el-form-item label="角色文件夹"><input ref="folderInput" type="file" webkitdirectory multiple accept="image/jpeg,image/png,image/webp" :disabled="working" @change="select" /></el-form-item>
      <el-form-item label="未匹配文件夹的分类"><el-select v-model="fallback" :disabled="working"><el-option label="请选择" value="" /><el-option v-for="c in CHARACTER_CATEGORIES" :key="c.value" :label="c.label" :value="c.value" /></el-select></el-form-item>
      <el-form-item label="素材来源与使用授权说明"><el-input v-model.trim="source" maxlength="500" :disabled="working" /></el-form-item>
      <el-form-item label="分配设备"><el-select v-model="deviceIds" multiple filterable :disabled="working"><el-option v-for="d in devices" :key="d.id" :label="`${d.name} · ${d.code}`" :value="d.id" /></el-select></el-form-item>
      <el-form-item label="导入后上架"><el-switch v-model="enabled" :disabled="working" /></el-form-item>
    </el-form>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <el-progress v-if="rows.length" :percentage="Math.round(rows.filter(r => r.done).length / rows.length * 100)" />
    <el-table :data="rows" max-height="320">
      <el-table-column label="图片" min-width="180"><template #default="{ row }">{{ row.file.webkitRelativePath || row.file.name }}</template></el-table-column>
      <el-table-column label="分类" width="90"><template #default="{ row }">{{ label(row.category || fallback) }}</template></el-table-column>
      <el-table-column label="状态" min-width="140"><template #default="{ row }">{{ row.done ? '已导入' : row.error || '待导入' }}</template></el-table-column>
    </el-table>
    <template #footer>
      <el-button v-if="working" type="warning" plain @click="stop">停止导入</el-button>
      <el-button :disabled="working" @click="open = false">关闭</el-button>
      <el-button type="primary" :icon="Upload" :loading="working" @click="run">导入未完成项</el-button>
    </template>
  </el-dialog>
</template>
<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { FolderOpened, Upload } from '@element-plus/icons-vue';
import { api } from '../../api.js';
import { saveContent } from '../../consumerApi.ts';
import { CHARACTER_CATEGORIES, type Category } from '../../../../../packages/shared/src/consumer.ts';
defineProps<{ devices: { id: number; name: string; code: string }[] }>();
const emit = defineEmits<{ imported: [] }>();
interface Row { file: File; category: Category | ''; id?: number; done: boolean; error: string }
const open = ref(false), working = ref(false), source = ref(''), fallback = ref<Category | ''>('');
const enabled = ref(true), deviceIds = ref<number[]>([]), rows = ref<Row[]>([]), error = ref('');
const folderInput = ref<HTMLInputElement | null>(null);
let controller: AbortController | null = null;
let stopped = false;
let disposed = false;
const label = (key: string) => CHARACTER_CATEGORIES.find(c => c.value === key)?.label || '未匹配';
function select(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  rows.value = Array.from(event.target.files || []).filter(file => /\.(jpg|jpeg|png|webp)$/i.test(file.name)).map(file => {
    const folders = file.webkitRelativePath.split('/').slice(0, -1);
    const category = CHARACTER_CATEGORIES.find(c => folders.some(folder => folder === c.value || folder === c.label ||
      c.aliases.some(alias => alias === folder)))?.value || '';
    return { file, category, done: false, error: '' };
  });
  event.target.value = '';
}
function stop() {
  stopped = true;
  controller?.abort();
}
function reset() {
  rows.value = [];
  error.value = '';
  source.value = '';
  fallback.value = '';
  deviceIds.value = [];
  enabled.value = true;
  if (folderInput.value) folderInput.value.value = '';
}
async function run() {
  if (working.value) return;
  if (!source.value || !rows.value.length) { error.value = '请选择图片文件夹并填写素材授权来源'; return; }
  if (rows.value.some(r => !r.category && !fallback.value)) { error.value = '存在未匹配的文件夹，请选择分类'; return; }
  working.value = true; error.value = ''; stopped = false;
  let importedAny = false;
  try {
    for (const row of rows.value.filter(r => !r.done)) {
      if (stopped || disposed) break;
      row.error = '';
      if (row.file.size > 10 * 1024 * 1024) {
        row.error = '图片不能超过 10MB';
        continue;
      }
      const currentController = new AbortController();
      controller = currentController;
      try {
        if (!row.id) {
          const item = await saveContent('character', { title: row.file.name.replace(/\.[^.]+$/, '').slice(0, 80),
            category: row.category || fallback.value, sourceNote: source.value, deviceIds: deviceIds.value,
            enabled: enabled.value, sort: 0 });
          row.id = item.id;
          importedAny = true;
          if (stopped || disposed) break;
        }
        const data = new FormData(); data.append('file', row.file);
        await api(`admin/characters/${row.id}/image`, { method: 'POST', body: data, signal: currentController.signal });
        row.done = true;
        importedAny = true;
      } catch (e) {
        row.error = stopped || disposed ? '已停止' : (e instanceof Error ? e.message : '导入失败');
        if (stopped || disposed) break;
      } finally {
        if (controller === currentController) controller = null;
      }
    }
    if (importedAny && !disposed) emit('imported');
  } finally {
    working.value = false;
    controller = null;
  }
}
onBeforeUnmount(() => {
  disposed = true;
  stopped = true;
  controller?.abort();
});
</script>
