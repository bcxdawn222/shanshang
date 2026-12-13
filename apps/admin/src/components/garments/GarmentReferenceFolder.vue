<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { FolderOpened } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { apiUpload } from '../../api.js';
import { matchReferenceFiles } from './pairFiles.ts';
import { at, errText } from '../../i18n';

const props = defineProps<{ items: { id: number; title: string }[]; disabled: boolean }>();
const emit = defineEmits<{ changed: []; busy: [value: boolean] }>();
const open = ref(false);
const input = ref<HTMLInputElement>();
const busy = ref(false);
const stopping = ref(false);
const issues = ref<string[]>([]);
const queue = ref<{ id: number; title: string; file: File; status: 'pending' | 'success' | 'failed'; message: string }[]>([]);
const pending = computed(() => queue.value.filter(item => item.status === 'pending').length);
const succeeded = computed(() => queue.value.filter(item => item.status === 'success').length);
const failed = computed(() => queue.value.filter(item => item.status === 'failed').length);
const started = computed(() => queue.value.some(item => item.status !== 'pending'));
const locked = computed(() => busy.value || succeeded.value > 0);
let activeController: AbortController | null = null;
let disposed = false;

function select(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  const result = matchReferenceFiles(props.items, Array.from(event.target.files || []));
  event.target.value = '';
  issues.value = result.issues;
  queue.value = result.pairs.map(item => ({ ...item, status: 'pending', message: '' }));
}
function stop() {
  stopping.value = true;
  activeController?.abort();
}
async function upload(retry = false) {
  if (busy.value) return;
  busy.value = true;
  stopping.value = false;
  emit('busy', true);
  let changed = false;
  try {
    for (const item of queue.value) {
      if (stopping.value || disposed) break;
      if (item.status !== (retry ? 'failed' : 'pending')) continue;
      item.message = '';
      const body = new FormData();
      body.append('image', item.file);
      const controller = new AbortController();
      activeController = controller;
      try {
        await apiUpload(`merchant/garments/${item.id}/tryon-reference`, body, { method: 'PUT', signal: controller.signal });
        item.status = 'success';
        changed = true;
      } catch (error) {
        item.status = 'failed';
        item.message = stopping.value || disposed ? at('已停止', 'Stopped') : errText(error, '上传失败', 'Upload failed');
        if (stopping.value || disposed) break;
      } finally {
        if (activeController === controller) activeController = null;
      }
    }
  } finally {
    busy.value = false;
    activeController = null;
    if (!disposed) {
      emit('busy', false);
      if (changed) emit('changed');
    }
  }
}
function close(done: () => void) {
  if (busy.value) { ElMessage.warning(at('请先停止当前批次上传', 'Stop the current batch first')); return; }
  done();
}
function reset() {
  queue.value = [];
  issues.value = [];
  stopping.value = false;
  if (input.value) input.value.value = '';
}
function onClosed() {
  void nextTick(() => {
    if (!disposed && !open.value) reset();
  });
}
watch(open, value => {
  if (value) reset();
});
onBeforeUnmount(() => {
  disposed = true;
  stopping.value = true;
  activeController?.abort();
});
</script>

<template>
  <el-button :icon="FolderOpened" :disabled="disabled" @click="open = true">{{ at('识别图文件夹上传', 'Upload Reference Folder') }}</el-button>
  <el-dialog v-model="open" :title="at('批量上传识别图', 'Batch Upload Reference Images')" width="640px" append-to-body
    class="reference-folder-dialog" :before-close="close" :show-close="!busy"
    :close-on-click-modal="false" :close-on-press-escape="!busy" @closed="onClosed">
    <input ref="input" hidden type="file" webkitdirectory multiple :aria-label="at('识别图文件夹', 'Reference image folder')" @change="select" />
    <el-button :icon="FolderOpened" :disabled="locked" @click="input?.click()">{{ at('选择识别图文件夹', 'Choose Reference Folder') }}</el-button>
    <p>{{ at('文件名须与当前分类的款式名一致；仅更新识别图，不改变设备展示图。', 'File names must match item names in this category. Only reference images are updated; display images on devices stay the same.') }}</p>
    <p v-if="queue.length" role="status">{{ at(`已匹配 ${queue.length} 款；成功 ${succeeded} 张，失败 ${failed} 张`, `${queue.length} matched · ${succeeded} done · ${failed} failed`) }}</p>
    <ul v-if="issues.length" class="issues" role="alert"><li v-for="issue in issues" :key="issue">{{ issue }}</li></ul>
    <el-table v-if="queue.length" :data="queue" max-height="280">
      <el-table-column prop="title" :label="at('款式', 'Item')" min-width="100" />
      <el-table-column :label="at('识别图', 'Reference Image')" min-width="150"><template #default="{ row }">{{ row.file.name }}</template></el-table-column>
      <el-table-column :label="at('结果', 'Result')" min-width="100"><template #default="{ row }">{{ row.message || (row.status === 'success' ? at('已更新', 'Updated') : row.status === 'failed' ? at('失败', 'Failed') : at('待上传', 'Pending')) }}</template></el-table-column>
    </el-table>
    <template #footer>
      <el-button v-if="busy" type="warning" plain @click="stop">{{ at('停止上传', 'Stop') }}</el-button>
      <el-button :disabled="busy" @click="open = false">{{ started ? at('完成', 'Done') : at('取消', 'Cancel') }}</el-button>
      <el-button v-if="failed && !busy" @click="upload(true)">{{ at('重试失败项', 'Retry Failed') }}</el-button>
      <el-button v-if="pending > 0" type="primary" :loading="busy" :disabled="!pending" @click="upload()">
        {{ at(`上传 ${pending} 张识别图`, `Upload ${pending} Reference Image(s)`) }}
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
p, .issues { font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.issues { max-height: 140px; overflow: auto; color: var(--el-color-warning); }
</style>
<style>.reference-folder-dialog { max-width: calc(100vw - 24px); }.reference-folder-dialog .el-dialog__body { max-height: 65vh; overflow-y: auto; }</style>
