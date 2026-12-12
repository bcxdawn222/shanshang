<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { Delete, Picture } from '@element-plus/icons-vue';
import { ElMessage, type FormInstance } from 'element-plus';
import { apiUpload } from '../../api.js';
import { object } from '../../merchantApi.ts';
import { droppedFiles } from './uploadFiles.ts';
import { confirmImageQuality, photoTips } from './imageQuality.ts';
import { at, errText, fmtDateTime, trCategoryName, trDict } from '../../i18n';
import GarmentPairFolders from './GarmentPairFolders.vue';
import { pairGarmentFiles, type GarmentPair } from './pairFiles.ts';

interface DictionaryItem { id: number; name: string }
interface Dictionaries {
  genders?: Record<string, string>; setTypes?: Record<string, string>;
  category?: DictionaryItem[]; color?: DictionaryItem[]; scene?: DictionaryItem[];
}
interface UploadItem {
  file: File; preview: string; progress: number;
  status: 'pending' | 'uploading' | 'success' | 'failed'; message: string;
  reference?: File; referencePreview?: string;
}
const props = defineProps<{ dicts: Dictionaries; availableSlots: number | null; collectionKey?: string;
  placement?: 'display' | 'warehouse'; publishAt?: number; initialFiles?: File[] }>();
const emit = defineEmits<{ uploaded: [] }>();
const dialog = defineModel<boolean>({ required: true });
const mode = ref<'paired' | 'pairedFolder'>('paired');
const singleGarment = computed(() => mode.value === 'paired' && queue.value.length <= 1);
const formRef = ref<FormInstance>();
const fileInput = ref<HTMLInputElement>();
const referenceInput = ref<HTMLInputElement>();
const queue = ref<UploadItem[]>([]);
const uploading = ref(false);
const stopping = ref(false);
const displays = ref<File[]>([]);
const references = ref<File[]>([]);
const pairIssues = ref<string[]>([]);
const statusText = (s: UploadItem['status']) => ({
  pending: at('待上传', 'Pending'), uploading: at('上传中', 'Uploading'), success: at('已成功', 'Done'), failed: at('失败', 'Failed'),
})[s];
const form = reactive({
  title: '', gender: 'female', setType: '', categoryId: null as number | null,
  suitPrice: '', topPrice: '', bottomPrice: '', discountText: '', shopLocation: '',
});
const required = (message: string) => ({ required: true, message, trigger: 'change' });
const optionalPrice = (_rule: unknown, value: string, callback: (err?: Error) => void) => {
  const raw = String(value ?? '').trim();
  if (!raw) return callback();
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 999999.99 || !/^\d+(\.\d{1,2})?$/.test(raw)) {
    return callback(new Error(at('请输入 0 ~ 999999.99 的有效金额（最多两位小数）', 'Enter an amount from 0 to 999999.99 (up to 2 decimals)')));
  }
  callback();
};
const rules = computed(() => ({
  gender: [required(at('请选择性别', 'Select a gender'))],
  suitPrice: [{ validator: optionalPrice, trigger: 'blur' }],
  topPrice: [{ validator: optionalPrice, trigger: 'blur' }],
  bottomPrice: [{ validator: optionalPrice, trigger: 'blur' }],
}));
const pending = computed(() => queue.value.filter(item => item.status === 'pending').length);
const succeeded = computed(() => queue.value.filter(item => item.status === 'success').length);
const failed = computed(() => queue.value.filter(item => item.status === 'failed').length);
const started = computed(() => queue.value.some(item => item.status !== 'pending'));
const locked = computed(() => uploading.value || succeeded.value > 0);
let activeController: AbortController | null = null;
let disposed = false;
let dropSeq = 0;

function clearImages() {
  for (const item of queue.value) {
    URL.revokeObjectURL(item.preview);
    if (item.referencePreview) URL.revokeObjectURL(item.referencePreview);
  }
  queue.value = [];
  if (fileInput.value) fileInput.value.value = '';
}
function clearSelection() {
  dropSeq += 1;
  clearImages();
  displays.value = [];
  references.value = [];
  pairIssues.value = [];
  if (referenceInput.value) referenceInput.value.value = '';
}
function reset() {
  clearSelection();
  mode.value = 'paired';
  stopping.value = false;
  Object.assign(form, { title: '', gender: 'female', setType: '', categoryId: null,
    suitPrice: '', topPrice: '', bottomPrice: '', discountText: '', shopLocation: '' });
  formRef.value?.clearValidate();
}
function onClosed() {
  void nextTick(() => {
    if (!disposed && !dialog.value) reset();
  });
}
function selectFiles(event: Event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  dropSeq += 1;
  displays.value = Array.from(input.files ?? []);
  input.value = '';
  rebuildPairs();
}
function validImage(file: File) {
  return /\.(jpe?g|png|webp)$/i.test(file.name) && file.size > 0 && file.size <= 10 * 1024 * 1024;
}
function selectReference(event: Event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  references.value = Array.from(input.files ?? []);
  input.value = '';
  rebuildPairs();
}
function rebuildPairs() {
  if (displays.value.length === 1 && references.value.length === 1
    && validImage(displays.value[0]) && validImage(references.value[0])) {
    pairIssues.value = [];
    setPairs([{ display: displays.value[0], reference: references.value[0] }]);
  } else {
    const result = pairGarmentFiles(displays.value, references.value);
    pairIssues.value = result.issues;
    setPairs(result.pairs);
  }
}
function setPairs(pairs: GarmentPair[]) {
  clearImages();
  queue.value = pairs.map(pair => ({ file: pair.display, reference: pair.reference,
    preview: URL.createObjectURL(pair.display),
    referencePreview: pair.reference ? URL.createObjectURL(pair.reference) : undefined,
    progress: 0, status: 'pending', message: '' }));
}
async function drop(event: DragEvent) {
  if (locked.value || !dialog.value || !event.dataTransfer) return;
  const seq = ++dropSeq;
  try {
    const files = await droppedFiles(event.dataTransfer);
    if (disposed || seq !== dropSeq || locked.value || !dialog.value || mode.value !== 'paired') return;
    displays.value = files;
    rebuildPairs();
  } catch (error) {
    if (!disposed && seq === dropSeq) ElMessage.error(errText(error, '无法读取拖入的文件', 'Could not read the dropped files'));
  }
}
watch(dialog, value => {
  if (!value) return;
  reset();
  if (['male', 'female', 'kid'].includes(props.collectionKey || '')) form.gender = props.collectionKey!;
  if (props.initialFiles?.length) {
    mode.value = 'paired';
    displays.value = props.initialFiles;
    rebuildPairs();
  }
});
function close(done: () => void) {
  if (uploading.value) {
    ElMessage.warning(at('请先停止上传，当前图片处理完成后即可关闭', 'Stop the upload first; you can close once the current image finishes'));
    return;
  }
  done();
}
function requestStop() {
  if (!stopping.value) {
    stopping.value = true;
    return;
  }
  activeController?.abort();
}
async function submit() {
  if (uploading.value || !pending.value) return;
  uploading.value = true;
  stopping.value = false;
  let changed = false;
  let failedThisRun = 0;
  let targetCollectionKey = props.collectionKey;
  let targetPlacement = props.placement || 'display';
  let targetPublishAt = props.publishAt;
  try {
    if (!(await formRef.value?.validate().catch(() => false))) return;
    // 图片偏小、横图等先提醒一次，确认后照传；展示图和试穿图都查
    const toCheck = queue.value.filter(item => item.status === 'pending').flatMap(item => [
      { label: item.file.name, file: item.file },
      ...(item.reference ? [{ label: `${item.reference.name}${at('（试穿图）', ' (try-on image)')}`, file: item.reference }] : []),
    ]);
    if (!(await confirmImageQuality(toCheck))) return;
    dropSeq += 1;
    targetCollectionKey = props.collectionKey;
    targetPlacement = props.placement || 'display';
    targetPublishAt = props.publishAt;
    for (const item of queue.value) {
      if (stopping.value || disposed) break;
      if (item.status !== 'pending') continue;
      const body = new FormData();
      for (const key of ['gender', 'setType', 'categoryId', 'suitPrice', 'topPrice', 'bottomPrice', 'discountText', 'shopLocation'] as const)
        body.append(key, String(form[key] ?? ''));
      body.append('title', (singleGarment.value && form.title) || item.file.name.replace(/\.[^.]+$/, '').slice(0, 40));
      body.append('image', item.file);
      if (item.reference) body.append('tryonReference', item.reference);
      if (targetCollectionKey) body.append('collectionKey',
        ['male', 'female', 'kid'].includes(targetCollectionKey) ? form.gender : targetCollectionKey);
      body.append('placement', targetPlacement);
      // 展示格位满了（包括训练包、扩容到期后）自动存进仓库，单张上传也一样
      body.append('overflowToWarehouse', 'true');
      if (targetPublishAt) body.append('publishAt', String(targetPublishAt));
      item.status = 'uploading';
      const controller = new AbortController();
      activeController = controller;
      try {
        const result = object(await apiUpload('merchant/garments', body,
          { onProgress: (value: number) => { item.progress = value; }, signal: controller.signal }));
        const garment = object(result.garment);
        item.status = 'success';
        item.progress = 100;
        if (garment.placement === 'warehouse' && targetPlacement !== 'warehouse')
          item.message = at('展示格位已满，已存入仓库', 'Display slots are full; saved to the warehouse');
        changed = true;
      } catch (error) {
        item.status = 'failed';
        item.message = errText(error, '上传失败', 'Upload failed');
        failedThisRun++;
      } finally {
        if (activeController === controller) activeController = null;
      }
    }
  } finally {
    uploading.value = false;
    activeController = null;
    if (changed && !disposed) emit('uploaded');
  }
  if (disposed) return;
  if (failedThisRun) {
    ElMessage.error(at(`${failedThisRun} 张上传失败，请检查原因后点击“重试失败项”`, `${failedThisRun} upload(s) failed. Check the reasons, then click "Retry Failed".`));
  }
  if (singleGarment.value && succeeded.value) {
    if (queue.value[0]?.message) ElMessage.warning(queue.value[0].message);
    else ElMessage.success(targetPublishAt ? at('上新文件已保存', 'Release files saved')
      : targetPlacement === 'warehouse' ? at('已存入仓库', 'Saved to the warehouse') : at('上传成功，进入训练周期', 'Uploaded; training has started'));
    dialog.value = false;
  }
}
function retryFailed() {
  if (uploading.value || !failed.value) return;
  for (const item of queue.value) {
    if (item.status !== 'failed') continue;
    item.status = 'pending';
    item.progress = 0;
    item.message = '';
  }
  void submit();
}
function removeImage(index: number) {
  const [item] = queue.value.splice(index, 1);
  if (item) {
    URL.revokeObjectURL(item.preview);
    displays.value = displays.value.filter(file => file !== item.file);
    references.value = references.value.filter(file => file !== item.file && file !== item.reference);
  }
  if (item?.referencePreview) URL.revokeObjectURL(item.referencePreview);
}
onBeforeUnmount(() => {
  disposed = true;
  stopping.value = true;
  activeController?.abort();
  clearSelection();
});
</script>

<template>
  <el-dialog v-model="dialog" :title="at('上传服饰', 'Upload Garments')" width="680px" class="garment-upload"
    :close-on-click-modal="false" :close-on-press-escape="!uploading" :show-close="!uploading"
    :before-close="close" @closed="onClosed">
    <el-radio-group v-model="mode" :disabled="locked" :aria-label="at('上传方式', 'Upload mode')" @change="clearSelection">
      <el-radio-button value="paired">{{ at('展示图＋试穿图', 'Display + Try-on Image') }}</el-radio-button>
      <el-radio-button value="pairedFolder">{{ at('双图文件夹', 'Paired Folders') }}</el-radio-button>
    </el-radio-group>
    <div class="file-tools">
      <input ref="fileInput" hidden type="file" accept="image/jpeg,image/png,image/webp"
        multiple
        :aria-label="at('选择服饰图片', 'Choose garment images')" @change="selectFiles" />
      <span class="muted">{{ at('JPG / PNG / WebP，每张不超过 10MB。拍图要求：', 'JPG / PNG / WebP, up to 10 MB each. Photo tips: ') }}{{ photoTips() }}</span>
    </div>
    <div v-if="mode === 'paired'" class="paired-images">
      <input ref="referenceInput" hidden type="file" multiple accept="image/jpeg,image/png,image/webp"
        :aria-label="at('选择纯衣物试穿图', 'Choose garment-only try-on images')" @change="selectReference" />
      <div class="image-field">
        <img v-if="queue[0]" :src="queue[0].preview" :alt="at('展示图预览', 'Display image preview')" class="preview" />
        <el-button :icon="Picture" :disabled="locked" @click="fileInput?.click()">{{ at('模特展示图', 'Model Display Image') }}</el-button>
      </div>
      <div class="image-field">
        <img v-if="queue[0]" :src="queue[0].referencePreview || queue[0].preview" :alt="at('试穿图预览', 'Try-on image preview')" class="preview" />
        <el-button :icon="Picture" :disabled="locked" @click="referenceInput?.click()">{{ at('纯衣物试穿图', 'Garment-only Try-on Image') }}</el-button>
      </div>
    </div>
    <GarmentPairFolders v-else-if="mode === 'pairedFolder'" :disabled="locked" @paired="setPairs" />
    <div v-if="mode === 'paired'" class="drop-zone" @dragover.prevent @drop.prevent="drop">{{ at('拖入图片或文件夹', 'Drop images or folders here') }}</div>
    <p v-for="issue in pairIssues" :key="issue" class="warning" role="alert">{{ issue }}</p>
    <p v-if="publishAt" class="notice">{{ at('上新时间：', 'Release time: ') }}{{ fmtDateTime(publishAt) }}</p>
    <p v-if="singleGarment && queue[0]?.message" class="file-error" role="alert">{{ queue[0].message }}</p>
    <div v-if="queue.length" class="queue-summary" role="status">
      {{ at(`已选择 ${queue.length} 张 · 成功 ${succeeded} · 失败 ${failed} · 待上传 ${pending}`,
        `${queue.length} selected · ${succeeded} done · ${failed} failed · ${pending} pending`) }}
    </div>
    <p v-if="availableSlots !== null && pending > availableSlots" class="warning">
      {{ at(`展示区剩余 ${availableSlots} 个格位，超出部分将存入仓库。`, `${availableSlots} display slot(s) left; the rest will go to the warehouse.`) }}
    </p>
    <el-table v-if="!singleGarment && queue.length" :data="queue" max-height="240" class="upload-queue">
      <el-table-column :label="at('图片', 'Image')" min-width="160">
        <template #default="{ row }">
          <img :src="row.preview" :alt="at('服饰预览', 'Garment preview')" class="queue-preview" loading="lazy" />
          <img v-if="row.referencePreview" :src="row.referencePreview" :alt="at('配对试穿图', 'Paired try-on image')" class="queue-preview" loading="lazy" />
          <span class="queue-name">{{ row.file.name }}</span>
          <span v-if="row.message" :class="row.status === 'failed' ? 'file-error' : 'muted'">{{ row.message }}</span>
        </template>
      </el-table-column>
      <el-table-column :label="at('进度', 'Progress')" width="110">
        <template #default="{ row }">
          <el-progress v-if="row.status === 'uploading'" :percentage="row.progress" :stroke-width="6" />
          <span v-else :class="{ 'file-error': row.status === 'failed' }">{{ statusText(row.status as UploadItem['status']) }}</span>
        </template>
      </el-table-column>
      <el-table-column width="48">
        <template #default="{ $index }">
          <el-button v-if="!locked && mode !== 'pairedFolder'" link :icon="Delete" :aria-label="at('移除此图片', 'Remove this image')" :title="at('移除此图片', 'Remove this image')"
            @click="removeImage($index)" />
        </template>
      </el-table-column>
    </el-table>
    <h3 v-if="!singleGarment" class="fields-title">{{ at('整批服饰属性', 'Batch Attributes') }}</h3>
    <el-form ref="formRef" :model="form" :rules="rules" :validate-on-rule-change="false"
      :disabled="locked" :label-width="at('90px', '120px')" class="upload-fields">
      <el-form-item v-if="singleGarment" :label="at('款式名', 'Name')" prop="title">
        <el-input v-model.trim="form.title" :aria-label="at('服饰名称', 'Garment name')" maxlength="40" :placeholder="at('如：法式碎花连衣裙', 'e.g. French floral dress')" />
      </el-form-item>
      <el-form-item :label="at('性别', 'Gender')" prop="gender">
        <el-radio-group v-model="form.gender">
          <el-radio v-for="(label, key) in dicts.genders" :key="key" :value="key">{{ trDict('gender', key, label) }}</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item :label="at('类型', 'Type')" prop="setType">
        <el-radio-group v-model="form.setType">
          <el-radio value="">{{ at('不指定', 'Any') }}</el-radio>
          <el-radio v-for="(label, key) in dicts.setTypes" :key="key" :value="key"
            :disabled="collectionKey === 'suit' && key !== 'suit'">{{ trDict('setType', key, label) }}</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item :label="at('品类', 'Category')" prop="categoryId">
        <el-select v-model="form.categoryId" clearable :aria-label="at('品类', 'Category')" :placeholder="at('选填', 'Optional')">
          <el-option v-for="d in dicts.category" :key="d.id" :label="trCategoryName(d.name)" :value="d.id" />
        </el-select>
      </el-form-item>
      <el-form-item :label="at('套装零售价', 'Set Price')" prop="suitPrice">
        <el-input v-model="form.suitPrice" type="number" min="0" max="999999.99" step="0.01"
          :aria-label="at('套装零售价（元）', 'Set price (CNY)')" :placeholder="at('选填', 'Optional')"><template #append>{{ at('元', 'CNY') }}</template></el-input>
      </el-form-item>
      <el-form-item :label="at('上装零售价', 'Top Price')" prop="topPrice">
        <el-input v-model="form.topPrice" type="number" min="0" max="999999.99" step="0.01"
          :aria-label="at('上装零售价（元）', 'Top price (CNY)')" :placeholder="at('选填', 'Optional')"><template #append>{{ at('元', 'CNY') }}</template></el-input>
      </el-form-item>
      <el-form-item :label="at('下装零售价', 'Bottom Price')" prop="bottomPrice">
        <el-input v-model="form.bottomPrice" type="number" min="0" max="999999.99" step="0.01"
          :aria-label="at('下装零售价（元）', 'Bottom price (CNY)')" :placeholder="at('选填', 'Optional')"><template #append>{{ at('元', 'CNY') }}</template></el-input>
      </el-form-item>
      <el-form-item :label="at('折扣说明', 'Discount Note')">
        <el-input v-model.trim="form.discountText" maxlength="60" :placeholder="at('选填，如：凭此码 9 折', 'Optional, e.g. 10% off with this code')" />
      </el-form-item>
      <el-form-item :label="at('店铺位置', 'Store Location')">
        <el-input v-model.trim="form.shopLocation" maxlength="60" :placeholder="at('选填，留空用账号概览里的店铺位置', 'Optional; defaults to the store location in your profile')" />
      </el-form-item>
    </el-form>
    <p class="notice">{{ at('上传后进入训练等待；可在“图片查看”或“查看仓库”中勾选服饰申请提前通过，由平台管理员审核。', 'After upload, garments wait for training. To go live sooner, select them in "View Images" or "View Warehouse" and request early approval; the platform admin reviews each request.') }}</p>
    <template #footer>
      <el-button v-if="uploading" type="warning" plain @click="requestStop">{{ stopping ? at('立即中止当前图片', 'Abort Current Image') : at('停止后续上传', 'Stop Remaining Uploads') }}</el-button>
      <el-button v-else @click="dialog = false">{{ started ? at('完成', 'Done') : at('取消', 'Cancel') }}</el-button>
      <el-button v-if="!uploading && failed" :disabled="uploading" @click="retryFailed">{{ at(`重试失败项（${failed}）`, `Retry Failed (${failed})`) }}</el-button>
      <el-button type="primary" :loading="uploading" :disabled="!pending" @click="submit">
        {{ singleGarment ? at('上传', 'Upload') : started ? at(`上传剩余 ${pending} 张`, `Upload Remaining ${pending}`) : at(`上传 ${pending} 张`, `Upload ${pending}`) }}
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.file-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 16px 0; }
.drop-zone { border: 1px dashed var(--el-border-color); border-radius: 8px; padding: 20px; text-align: center; color: var(--el-text-color-secondary); margin-bottom: 16px; }
.muted, .notice { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.6; }
.preview { display: block; max-width: 160px; max-height: 160px; margin-bottom: 16px; border-radius: 8px; }
.upload-fields { margin-top: 20px; }
.fields-title { margin: 20px 0 0; font-size: 14px; font-weight: 600; }
.queue-summary { margin-bottom: 8px; font-size: 13px; }
.warning { color: var(--el-color-warning); font-size: 13px; }
.paired-images { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
.image-field { display: flex; flex-direction: column; align-items: center; justify-content: end; padding: 8px; border: 1px solid var(--el-border-color); border-radius: 8px; }
.image-field .preview { width: 100%; height: 150px; object-fit: contain; }
.queue-preview { display: block; width: 48px; height: 56px; object-fit: contain; }
.queue-name { overflow-wrap: anywhere; }
.file-error { display: block; color: var(--el-color-danger); font-size: 12px; overflow-wrap: anywhere; }
.notice { margin: 0; }
</style>

<style>
.garment-upload { max-width: calc(100vw - 24px); }
.garment-upload .el-dialog__body { max-height: 68vh; overflow-y: auto; }
@media (max-width: 480px) {
  .garment-upload { margin-top: 4vh; }
  .garment-upload .el-form-item__label { width: 72px !important; }
}
</style>
