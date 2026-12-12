<template>
  <div>
    <div class="page-head">
      <span class="muted">图片 JPG / PNG / WebP 不超过 10MB；视频 MP4 / WebM 不限制文件大小。素材需加入“播放列表”才会在设备播放</span>
      <div class="head-actions">
        <el-input
          v-model="keyword"
          class="search"
          clearable
          :prefix-icon="Search"
          placeholder="名称 / 类型"
          aria-label="名称 / 类型"
        />
        <el-button @click="load">刷新</el-button>
        <el-button :icon="Link" @click="linksOpen = true">添加视频链接</el-button>
        <el-button type="primary" :disabled="!uploadLimits" @click="openUpload">{{ at('上传素材', 'Upload media') }}</el-button>
      </div>
    </div>

    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load" />
    <el-table v-else v-loading="loading" :data="filtered" border stripe>
      <template #empty>
        <el-empty :image-size="80" :description="emptyText('暂无素材')" />
      </template>
      <el-table-column label="预览" width="200">
        <template #default="{ row }">
          <el-image
            v-if="row.type === 'image'"
            :src="mediaUrl(row.url)"
            :preview-src-list="[mediaUrl(row.url)]"
            preview-teleported
            loading="lazy"
            fit="cover"
            class="thumb"
            :alt="row.name"
          />
          <video v-else :src="mediaUrl(row.url)" controls muted preload="metadata" class="thumb" :aria-label="row.name" />
        </template>
      </el-table-column>
      <el-table-column label="类型" width="80" align="center">
        <template #default="{ row }">
          <el-tag :type="row.type === 'video' ? 'primary' : 'success'" size="small">{{ TYPE_TEXT[row.type] || row.type }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="name" label="名称" min-width="160" show-overflow-tooltip />
      <el-table-column prop="sizeBytes" label="大小" width="100" align="right" class-name="num" sortable>
        <template #default="{ row }">{{ row.source === 'link' ? '视频链接' : fmtSize(row.sizeBytes) }}</template>
      </el-table-column>
      <el-table-column prop="createdAt" label="上传时间" width="160" align="center" class-name="num" sortable>
        <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="90" fixed="right">
        <template #default="{ row }">
          <el-button link type="danger" :loading="removingId === row.id" :disabled="removingId !== null" @click="remove(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog v-model="dialog.open" title="上传素材" width="520px" :close-on-click-modal="false" :before-close="beforeClose" @closed="resetForm">
      <el-form ref="formRef" :model="form" :rules="rules" label-width="80px" @submit.prevent="submit">
        <el-form-item label="名称" prop="name">
          <el-input v-model.trim="form.name" maxlength="60" show-word-limit placeholder="如：双十一主视觉 15 秒" :disabled="dialog.uploading" />
        </el-form-item>
        <el-form-item label="文件" prop="file">
          <div class="file-box">
            <input
              ref="fileInput"
              type="file"
              :accept="ACCEPT"
              aria-label="素材文件"
              :disabled="dialog.uploading"
              @change="onFile"
            />
            <div v-if="uploadLimits" class="muted">
              {{ at(`图片上限 ${formatAdLimit(uploadLimits.image)}，视频上限 ${formatAdLimit(uploadLimits.video)}`,
                `Image limit: ${formatAdLimit(uploadLimits.image)} · Video limit: ${formatAdLimit(uploadLimits.video)}`) }}
            </div>
            <div v-if="form.file" class="muted">{{ TYPE_TEXT[form.type] }} · {{ fmtSize(form.file.size) }}</div>
            <img v-if="preview && form.type === 'image'" :src="preview" alt="预览" class="preview" loading="lazy" decoding="async" />
            <video v-else-if="preview" :src="preview" controls muted class="preview" aria-label="视频预览" />
          </div>
        </el-form-item>
        <el-form-item v-if="dialog.uploading || dialog.progress" label="进度">
          <el-progress :percentage="dialog.progress" :status="dialog.progress === 100 ? 'success' : undefined" style="width: 100%" />
          <div v-if="dialog.progress === 100 && dialog.uploading" class="muted hint">上传完成，服务器处理中…</div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="cancel">{{ dialog.uploading ? '取消上传' : '取消' }}</el-button>
        <el-button type="primary" :loading="dialog.uploading" @click="submit">上传</el-button>
      </template>
    </el-dialog>
    <VideoLinksDialog v-model="linksOpen" @added="load" />
  </div>
</template>

<script setup>
import { Link, Search } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { api, apiUpload, mediaUrl } from '../../api.js';
import { at } from '../../i18n';
import { adFileTooLarge, adUploadError, formatAdLimit, readAdUploadLimits } from '../../api/adUpload';
import LoadError from '../../components/LoadError.vue';
import VideoLinksDialog from '../../components/ads/VideoLinksDialog.vue';
import { useListQuery } from '../../composables/useListQuery.js';
import { fmtTime } from '../../store.js';

const TYPE_TEXT = { image: '图片', video: '视频' };
const MB = 1024 * 1024;
// 前端校验口径（接口约定 Phase 4 §1），服务端仍会按文件头再校验
const RULES = {
  image: { mimes: ['image/jpeg', 'image/png', 'image/webp'], exts: ['jpg', 'jpeg', 'png', 'webp'] },
  video: { mimes: ['video/mp4', 'video/webm'], exts: ['mp4', 'webm'] },
};
const ACCEPT = [...RULES.image.mimes, ...RULES.video.mimes].join(',');

const items = ref([]);
const linksOpen = ref(false);
// 本地搜索；关键字同步到 URL
const { keyword, filtered, emptyText } = useListQuery(items, ['name', (r) => TYPE_TEXT[r.type]]);
const loading = ref(false);
const uploadLimits = ref(null);
const removingId = ref(null);
// 列表加载失败的原因；非空时表格位置显示 LoadError
const loadError = ref('');
let loadSeq = 0;

function fmtSize(bytes) {
  const n = Number(bytes || 0);
  if (n >= MB) return `${(n / MB).toFixed(1)} MB`;
  return `${Math.max(Math.round(n / 1024), 1)} KB`;
}

async function load() {
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const res = await api('admin/ads/assets');
    if (seq !== loadSeq) return;
    uploadLimits.value = readAdUploadLimits(res.uploadLimits);
    items.value = res.items;
    loadError.value = '';
  } catch (e) {
    if (seq === loadSeq) loadError.value = e.message || '加载失败';
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

async function remove(row) {
  if (removingId.value !== null) return;
  const ok = await ElMessageBox.confirm(`删除素材「${row.name}」？删除后不可恢复。`, '删除素材', {
    type: 'warning',
    confirmButtonClass: 'el-button--danger',
  }).catch(() => false);
  if (!ok) return;
  removingId.value = row.id;
  try {
    await api(`admin/ads/assets/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch (e) {
    ElMessage.error(e.code === 'ASSET_IN_USE' ? '素材正在播放列表中使用，请先移除' : e.message);
  } finally {
    removingId.value = null;
  }
}

// ---------- 上传 ----------
const formRef = ref();
const fileInput = ref();
const preview = ref('');
const dialog = reactive({ open: false, uploading: false, progress: 0 });
const form = reactive({ name: '', file: null, type: '' });
const rules = {
  name: [{ required: true, message: '请填写名称', trigger: 'blur' }],
  file: [{ required: true, message: '请选择文件', trigger: 'change' }],
};
let controller = null;

function openUpload() {
  dialog.open = true;
}

function detectType(file) {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return Object.keys(RULES).find((t) => RULES[t].mimes.includes(file.type) && RULES[t].exts.includes(ext)) ?? '';
}

function onFile(e) {
  const file = e.target.files?.[0] ?? null;
  if (preview.value) URL.revokeObjectURL(preview.value);
  preview.value = '';
  form.file = null;
  form.type = '';
  dialog.progress = 0;
  if (file) {
    const type = detectType(file);
    if (!type) {
      e.target.value = '';
      ElMessage.warning(at('仅支持图片 JPG / PNG / WebP，视频 MP4 / WebM', 'Use JPG, PNG, WebP, MP4, or WebM files'));
    } else if (uploadLimits.value && file.size > uploadLimits.value[type]) {
      e.target.value = '';
      ElMessage.warning(adFileTooLarge(type, uploadLimits.value[type]));
    } else {
      form.file = file;
      form.type = type;
      preview.value = URL.createObjectURL(file);
      // 名称留空时默认取文件名
      if (!form.name) form.name = file.name.replace(/\.[^.]+$/, '').slice(0, 60);
    }
  }
  formRef.value?.validateField('file').catch(() => {});
}

function resetForm() {
  Object.assign(form, { name: '', file: null, type: '' });
  Object.assign(dialog, { uploading: false, progress: 0 });
  if (preview.value) URL.revokeObjectURL(preview.value);
  preview.value = '';
  if (fileInput.value) fileInput.value.value = '';
  formRef.value?.clearValidate();
}

function cancel() {
  if (dialog.uploading) controller?.abort();
  else dialog.open = false;
}

// 上传中点 × 或 Esc：先确认再取消
async function beforeClose(done) {
  if (!dialog.uploading) return done();
  const ok = await ElMessageBox.confirm('正在上传，确定取消？', '取消上传', { type: 'warning' }).catch(() => false);
  if (ok) {
    controller?.abort();
    done();
  }
}

async function submit() {
  if (dialog.uploading) return;
  if (!(await formRef.value.validate().catch(() => false))) return;
  const fd = new FormData();
  // 文本字段放在文件前，服务端流式读取时先拿到 name
  fd.append('name', form.name);
  fd.append('file', form.file);
  const myController = new AbortController();
  controller = myController;
  Object.assign(dialog, { uploading: true, progress: 0 });
  let uploaded = false;
  try {
    await apiUpload('admin/ads/assets', fd, {
      onProgress: (p) => { if (controller === myController) dialog.progress = p; },
      signal: myController.signal,
      timeoutMs: form.type === 'video' ? 600_000 : 120_000,
    });
    uploaded = true;
  } catch (e) {
    if (e.code === 'ABORTED') ElMessage.info(adUploadError(e));
    else ElMessage.error(adUploadError(e));
    if (controller === myController) dialog.progress = 0;
  } finally {
    if (controller === myController) {
      dialog.uploading = false;
      controller = null;
    }
  }
  if (uploaded) {
    ElMessage.success(at('上传成功', 'Upload complete'));
    dialog.open = false;
    await load();
  }
}

onMounted(load);
onBeforeUnmount(() => {
  controller?.abort();
  if (preview.value) URL.revokeObjectURL(preview.value);
});
</script>

<style scoped>
.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
/* 间距统一交给 gap，去掉 Element Plus 相邻按钮的默认左外边距 */
.head-actions .el-button + .el-button {
  margin-left: 0;
}
/* 数字、时间列等宽数字，便于纵向比对 */
:deep(.num) {
  font-variant-numeric: tabular-nums;
}
.search {
  width: 240px;
}
@media (max-width: 768px) {
  .head-actions,
  .search {
    width: 100%;
  }
}
.thumb {
  display: block;
  width: 168px;
  height: 96px;
  border-radius: 8px;
  background: #000;
  object-fit: contain;
}
/* 表单内容区行高随控件变成 42px，说明文字单独收回 20px */
.file-box,
.hint {
  line-height: 20px;
}
.file-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.preview {
  max-width: 360px;
  max-height: 200px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: #000;
}
</style>
