<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { apiUpload } from '../../api.js';
import { droppedFiles } from '../garments/uploadFiles';
import { at, overseasError } from '../../i18n';
import { record, invalid, type Gender } from '../../api/contracts';
const props = defineProps<{ gender: Gender; title: string }>();
const emit = defineEmits<{ uploaded: [] }>();
interface UploadItem { id: string; file: File; preview: string; progress: number; state: 'pending' | 'uploading' | 'success' | 'failed'; error: string }
const queue = ref<UploadItem[]>([]), input = ref<HTMLInputElement>(), busy = ref(false), reading = ref(false), error = ref(''), dragging = ref(false);
const pending = computed(() => queue.value.filter(item => item.state === 'pending'));
const finished = computed(() => queue.value.filter(item => item.state === 'success').length);
let disposed = false;
const controller = new AbortController();
function add(files: File[]) {
  const images = files.filter(file => /\.(jpe?g|png|webp)$/i.test(file.name));
  if (!images.length) { error.value = at('文件夹中没有 JPG、PNG 或 WebP 图片', 'No JPG, PNG or WebP images found in this folder.'); return; }
  error.value = '';
  for (const file of images) queue.value.push({ id: crypto.randomUUID(), file, preview: URL.createObjectURL(file), progress: 0, state: 'pending', error: '' });
}
function choose(event: Event) {
  if (event.target instanceof HTMLInputElement && event.target.files) { add(Array.from(event.target.files)); event.target.value = ''; }
}
async function drop(event: DragEvent) {
  dragging.value = false;
  if (!event.dataTransfer || busy.value || reading.value) return;
  reading.value = true;
  try { const files = await droppedFiles(event.dataTransfer); if (!disposed) add(files); }
  catch (e) { error.value = overseasError(e); }
  finally { reading.value = false; }
}
async function upload(item: UploadItem) {
  item.state = 'uploading'; item.error = ''; item.progress = 0;
  const body = new FormData();
  body.append('image', item.file); body.append('title', item.file.name.replace(/\.[^.]+$/, '').slice(0, 40));
  body.append('gender', props.gender); body.append('collectionKey', props.gender);
  body.append('placement', 'display'); body.append('overflowToWarehouse', 'true');
  try {
    const result: unknown = await apiUpload('merchant/garments', body, { signal: controller.signal, onProgress: percent => { item.progress = percent; } });
    if (!record(result) || !record(result.garment) || typeof result.garment.id !== 'number') invalid();
    item.state = 'success'; item.progress = 100;
  } catch (e) { item.state = 'failed'; item.error = overseasError(e); }
}
async function submit(item?: UploadItem) {
  if (busy.value) return;
  busy.value = true;
  try { for (const next of item ? [item] : pending.value) { if (disposed) break; await upload(next); } }
  finally { busy.value = false; if (!disposed) emit('uploaded'); }
}
onBeforeUnmount(() => { disposed = true; controller.abort(); queue.value.forEach(item => URL.revokeObjectURL(item.preview)); });
</script>
<template>
  <el-card shadow="never" class="folder-card">
    <h2>{{ title }}</h2>
    <div class="drop-zone" :class="{ dragging }" @dragover.prevent="dragging = true" @dragleave.prevent="dragging = false" @drop.prevent="drop">
      <strong>{{ at('拖入整个文件夹', 'Drop a whole folder here') }}</strong>
      <p>{{ at('自动归入当前服饰分类', 'Images are assigned to this category automatically') }}</p>
      <input ref="input" class="file-input" type="file" webkitdirectory multiple accept="image/jpeg,image/png,image/webp" :aria-label="title" @change="choose" />
      <el-button :disabled="busy || reading" @click="input?.click()">{{ reading ? at('读取文件夹…', 'Reading folder…') : at('选择文件夹', 'Choose folder') }}</el-button>
    </div>
    <p role="status">{{ queue.length }} {{ at('张图片', 'images') }} · {{ finished }} {{ at('已提交', 'submitted') }} · {{ pending.length }} {{ at('待提交', 'ready') }}</p>
    <el-alert v-if="error" :title="overseasError(error)" type="warning" :closable="false" />
    <div v-if="queue.length" class="previews">
      <div v-for="item in queue" :key="item.id" class="preview">
        <img :src="item.preview" :alt="item.file.name" width="56" height="72" loading="lazy" />
        <div class="preview-detail"><span>{{ item.file.name }}</span>
          <el-progress :percentage="item.progress" :status="item.state === 'failed' ? 'exception' : item.state === 'success' ? 'success' : undefined" />
          <small v-if="item.error" role="alert">{{ overseasError(item.error) }}</small>
          <el-button v-if="item.state === 'failed'" link type="primary" :disabled="busy" @click="submit(item)">{{ at('重试这张', 'Retry image') }}</el-button>
        </div>
      </div>
    </div>
    <el-button class="submit" type="primary" :loading="busy" :disabled="!pending.length || reading" @click="submit()">{{ at('提交服饰', 'Submit Garments') }}</el-button>
  </el-card>
</template>
<style scoped>
h2 { font-size: 20px; margin: 0 0 16px; }.drop-zone { border: 2px dashed var(--el-border-color); border-radius: 12px; padding: 24px 16px; text-align: center; }
.dragging { border-color: var(--el-color-primary); background: var(--el-color-primary-light-9); }.file-input { display: none; }
p { color: var(--el-text-color-secondary); font-size: 14px; }.submit { width: 100%; margin-top: 16px; }.previews { max-height: 280px; overflow-y: auto; }
.preview { display: flex; gap: 12px; margin: 12px 0; }.preview img { object-fit: cover; border-radius: 8px; }.preview-detail { flex: 1; min-width: 0; }
.preview-detail span { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }small { color: var(--el-color-danger); }
</style>
