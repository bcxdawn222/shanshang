<template>
  <section class="character-ads-page">
    <div class="page-head">
      <span class="muted">
        在设备“角色体验”页面以浮窗展示。支持图片 JPG / PNG / WebP（≤10MB）和视频 MP4 / WebM（不限制文件大小）；多条启用素材按排序自动轮播
      </span>
      <div class="head-actions">
        <el-input
          v-model="keyword"
          class="search"
          clearable
          :prefix-icon="Search"
          placeholder="名称 / 类型"
          aria-label="名称 / 类型"
        />
        <el-button :loading="loading" @click="load">刷新</el-button>
        <el-button
          type="danger"
          plain
          :disabled="!selectedIds.length || batchDeleting"
          :loading="batchDeleting"
          @click="batchRemove"
        >
          批量删除{{ selectedIds.length ? `（${selectedIds.length}）` : '' }}
        </el-button>
        <el-button type="primary" :icon="Plus" :disabled="!uploadLimits" @click="openUpload">{{ at('上传素材', 'Upload media') }}</el-button>
      </div>
    </div>

    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load" />
    <div v-else class="list-shell">
      <el-table
        v-if="!isMobile"
        ref="tableRef"
        v-loading="loading"
        class="desktop-table"
        :data="filtered"
        row-key="id"
        border
        stripe
        @selection-change="onSelectionChange"
      >
        <template #empty>
          <el-empty :image-size="80" :description="emptyText('暂无角色体验广告浮窗素材')" />
        </template>
        <el-table-column type="selection" width="48" align="center" />
        <el-table-column label="预览" width="200">
          <template #default="{ row }">
            <el-image
              v-if="row.type === 'image'"
              :src="mediaUrl(row.url)"
              :preview-src-list="[mediaUrl(row.url)]"
              preview-teleported
              loading="lazy"
              fit="contain"
              class="thumb"
              :alt="row.name"
            />
            <video v-else :src="mediaUrl(row.url)" controls muted preload="metadata" class="thumb" :aria-label="row.name" />
          </template>
        </el-table-column>
        <el-table-column label="类型" width="80" align="center">
          <template #default="{ row }">
            <el-tag :type="row.type === 'video' ? 'primary' : 'success'" size="small">
              {{ TYPE_TEXT[row.type] || row.type }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="name" label="名称" min-width="160" show-overflow-tooltip />
        <el-table-column label="展示规则" width="150" class-name="num">
          <template #default="{ row }">
            <div>{{ row.type === 'image' ? `${row.seconds} 秒` : '播完即切' }}</div>
            <div class="muted sub">{{ fmtSize(row.sizeBytes) }}</div>
          </template>
        </el-table-column>
        <el-table-column prop="sort" label="排序" width="84" align="right" class-name="num" sortable />
        <el-table-column label="启用" width="90" align="center">
          <template #default="{ row }">
            <el-switch
              :model-value="Boolean(row.enabled)"
              :loading="togglingIds.includes(row.id)"
              :disabled="removingId === row.id || batchDeleting"
              :aria-label="`启用 ${row.name}`"
              @change="(val: string | number | boolean) => toggleEnabled(row, Boolean(val))"
            />
          </template>
        </el-table-column>
        <el-table-column prop="createdAt" label="上传时间" width="160" align="center" class-name="num" sortable>
          <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="130" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" :disabled="removingId === row.id || batchDeleting" @click="openEdit(row)">编辑</el-button>
            <el-button link type="danger" :loading="removingId === row.id" :disabled="removingId !== null || batchDeleting" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div v-else v-loading="loading" class="mobile-cards" aria-live="polite">
        <el-empty v-if="!filtered.length" :description="emptyText('暂无角色体验广告浮窗素材')" :image-size="72" />
        <article v-for="row in filtered" :key="row.id" class="mobile-card">
          <div class="mobile-card-head">
            <el-checkbox
              :model-value="selectedIds.includes(row.id)"
              @change="(checked: string | number | boolean) => toggleMobileSelect(row.id, Boolean(checked))"
            >
              <span class="mobile-title">{{ row.name }}</span>
            </el-checkbox>
            <el-switch
              :model-value="Boolean(row.enabled)"
              :loading="togglingIds.includes(row.id)"
              :disabled="removingId === row.id || batchDeleting"
              :aria-label="`启用 ${row.name}`"
              @change="(val: string | number | boolean) => toggleEnabled(row, Boolean(val))"
            />
          </div>
          <div class="mobile-card-body">
            <el-image
              v-if="row.type === 'image'"
              :src="mediaUrl(row.url)"
              :preview-src-list="[mediaUrl(row.url)]"
              preview-teleported
              loading="lazy"
              fit="contain"
              class="mobile-thumb"
              :alt="row.name"
            />
            <video v-else :src="mediaUrl(row.url)" controls muted preload="metadata" class="mobile-thumb" :aria-label="row.name" />
            <div class="mobile-meta">
              <el-tag :type="row.type === 'video' ? 'primary' : 'success'" size="small">
                {{ TYPE_TEXT[row.type] || row.type }}
              </el-tag>
              <span>{{ row.type === 'image' ? `停留 ${row.seconds} 秒` : '播完即切' }}</span>
              <span class="muted">{{ fmtSize(row.sizeBytes) }} · 排序 {{ row.sort }}</span>
              <span class="muted">{{ fmtTime(row.createdAt) }}</span>
            </div>
          </div>
          <div class="mobile-card-actions">
            <el-button type="primary" plain :disabled="removingId === row.id || batchDeleting" @click="openEdit(row)">编辑</el-button>
            <el-button type="danger" plain :loading="removingId === row.id" :disabled="removingId !== null || batchDeleting" @click="remove(row)">删除</el-button>
          </div>
        </article>
      </div>
    </div>

    <el-dialog
      v-model="uploadDialog.open"
      title="上传角色广告浮窗素材"
      width="min(540px, 94vw)"
      :close-on-click-modal="false"
      :before-close="beforeCloseUpload"
      @closed="resetUpload"
    >
      <el-form ref="uploadFormRef" :model="uploadForm" :rules="uploadRules" label-width="90px" @submit.prevent="submitUpload">
        <el-form-item label="名称" prop="name">
          <el-input
            v-model.trim="uploadForm.name"
            maxlength="60"
            show-word-limit
            placeholder="如：春季联名活动浮窗"
            :disabled="uploadDialog.uploading"
          />
        </el-form-item>
        <el-form-item label="文件" prop="file">
          <div class="file-box">
            <input
              ref="fileInput"
              type="file"
              :accept="ACCEPT"
              aria-label="广告素材文件"
              :disabled="uploadDialog.uploading"
              @change="onFile"
            />
            <div v-if="uploadLimits" class="muted">
              {{ at(`图片上限 ${formatAdLimit(uploadLimits.image)}，视频上限 ${formatAdLimit(uploadLimits.video)}`,
                `Image limit: ${formatAdLimit(uploadLimits.image)} · Video limit: ${formatAdLimit(uploadLimits.video)}`) }}
            </div>
            <div v-if="uploadForm.file" class="muted">
              {{ TYPE_TEXT[uploadForm.type] }} · {{ fmtSize(uploadForm.file.size) }}
            </div>
            <img
              v-if="preview && uploadForm.type === 'image'"
              :src="preview"
              alt="预览"
              class="preview"
              loading="lazy"
              decoding="async"
            />
            <video v-else-if="preview" :src="preview" controls muted class="preview" aria-label="视频预览" />
          </div>
        </el-form-item>
        <el-form-item v-if="uploadForm.type !== 'video'" label="停留时长" prop="seconds">
          <el-input-number
            v-model="uploadForm.seconds"
            :min="1"
            :max="120"
            :step="1"
            :precision="0"
            aria-label="停留时长"
            :disabled="uploadDialog.uploading"
          />
          <span class="unit">秒（多条轮播时图片停留时长）</span>
        </el-form-item>
        <el-form-item label="排序" prop="sort">
          <el-input-number
            v-model="uploadForm.sort"
            :min="-9999"
            :max="9999"
            :step="1"
            :precision="0"
            aria-label="排序"
            :disabled="uploadDialog.uploading"
          />
          <span class="unit">数字小的排在前面</span>
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="uploadForm.enabled" :disabled="uploadDialog.uploading" />
        </el-form-item>
        <el-form-item v-if="uploadDialog.uploading || uploadDialog.progress" label="进度">
          <el-progress
            :percentage="uploadDialog.progress"
            :status="uploadDialog.progress === 100 ? 'success' : undefined"
            style="width: 100%"
          />
          <div v-if="uploadDialog.progress === 100 && uploadDialog.uploading" class="muted hint">
            上传完成，服务器处理中…
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="cancelUpload">{{ uploadDialog.uploading ? '取消上传' : '取消' }}</el-button>
        <el-button type="primary" :loading="uploadDialog.uploading" @click="submitUpload">上传</el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="editDialog.open"
      title="编辑角色广告浮窗"
      width="min(480px, 94vw)"
      :close-on-click-modal="false"
      :close-on-press-escape="!editDialog.saving"
      :show-close="!editDialog.saving"
    >
      <el-form ref="editFormRef" :model="editForm" :rules="editRules" label-width="90px" @submit.prevent="submitEdit">
        <el-form-item label="名称" prop="name">
          <el-input v-model.trim="editForm.name" maxlength="60" show-word-limit :disabled="editDialog.saving" />
        </el-form-item>
        <el-form-item v-if="editForm.type === 'image'" label="停留时长" prop="seconds">
          <el-input-number
            v-model="editForm.seconds"
            :min="1"
            :max="120"
            :step="1"
            :precision="0"
            aria-label="停留时长"
            :disabled="editDialog.saving"
          />
          <span class="unit">秒</span>
        </el-form-item>
        <el-form-item label="排序" prop="sort">
          <el-input-number
            v-model="editForm.sort"
            :min="-9999"
            :max="9999"
            :step="1"
            :precision="0"
            aria-label="排序"
            :disabled="editDialog.saving"
          />
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="editForm.enabled" :disabled="editDialog.saving" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="editDialog.saving" @click="editDialog.open = false">取消</el-button>
        <el-button type="primary" :loading="editDialog.saving" @click="submitEdit">保存</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { Plus, Search } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox, type FormInstance } from 'element-plus';
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { api, apiUpload, mediaUrl } from '../../api.js';
import { at } from '../../i18n';
import { adFileTooLarge, adUploadError, formatAdLimit, readAdUploadLimits } from '../../api/adUpload';
import LoadError from '../../components/LoadError.vue';
import { useListQuery } from '../../composables/useListQuery.js';
import { fmtTime } from '../../store.js';
import { isCharacterFloatingAd, isRecord, type CharacterFloatingAd } from '../../../../../packages/shared/src/consumer.ts';

const TYPE_TEXT: Record<string, string> = { image: '图片', video: '视频' };
const MB = 1024 * 1024;
const RULES = {
  image: { mimes: ['image/jpeg', 'image/png', 'image/webp'], exts: ['jpg', 'jpeg', 'png', 'webp'] },
  video: { mimes: ['video/mp4', 'video/webm'], exts: ['mp4', 'webm'] },
} as const;
const ACCEPT = [...RULES.image.mimes, ...RULES.video.mimes].join(',');

const items = ref<CharacterFloatingAd[]>([]);
const { keyword, filtered, emptyText } = useListQuery(items, ['name', (r: CharacterFloatingAd) => TYPE_TEXT[r.type] || r.type]);
const loading = ref(false);
const uploadLimits = ref<ReturnType<typeof readAdUploadLimits> | null>(null);
const loadError = ref('');
const togglingIds = ref<number[]>([]);
const removingId = ref<number | null>(null);
const selectedIds = ref<number[]>([]);
const batchDeleting = ref(false);
const tableRef = ref<{ clearSelection(): void } | null>(null);
const mobileQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(max-width: 768px)') : null;
const isMobile = ref(mobileQuery?.matches ?? false);
const onViewportChange = (e: MediaQueryListEvent) => {
  isMobile.value = e.matches;
  selectedIds.value = [];
};
let loadSeq = 0;

watch(filtered, (rows: CharacterFloatingAd[]) => {
  const visible = new Set(rows.map((r: CharacterFloatingAd) => r.id));
  if (selectedIds.value.some(id => !visible.has(id))) {
    selectedIds.value = selectedIds.value.filter(id => visible.has(id));
  }
});

const msg = (e: unknown, fallback = '操作失败') => (e instanceof Error ? e.message : fallback);

function fmtSize(bytes?: number) {
  const n = Number(bytes || 0);
  if (n >= MB) return `${(n / MB).toFixed(1)} MB`;
  return `${Math.max(Math.round(n / 1024), 1)} KB`;
}

async function load() {
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const res: unknown = await api('admin/character-ads');
    if (seq !== loadSeq) return;
    if (!isRecord(res) || !Array.isArray(res.items) || !res.items.every(isCharacterFloatingAd)) {
      throw new Error('接口返回格式不正确');
    }
    uploadLimits.value = readAdUploadLimits(res.uploadLimits);
    items.value = res.items;
    selectedIds.value = [];
    tableRef.value?.clearSelection();
    loadError.value = '';
  } catch (e) {
    if (seq === loadSeq) loadError.value = msg(e, '加载失败');
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

function onSelectionChange(rows: CharacterFloatingAd[]) {
  selectedIds.value = rows.map(row => row.id);
}

function toggleMobileSelect(id: number, checked: boolean) {
  if (checked) {
    if (!selectedIds.value.includes(id)) selectedIds.value = [...selectedIds.value, id];
  } else {
    selectedIds.value = selectedIds.value.filter(item => item !== id);
  }
}

async function toggleEnabled(row: CharacterFloatingAd, enabled: boolean) {
  if (togglingIds.value.includes(row.id) || removingId.value === row.id || batchDeleting.value) return;
  togglingIds.value = [...togglingIds.value, row.id];
  try {
    await api(`admin/character-ads/${row.id}`, { method: 'PATCH', body: { enabled } });
    row.enabled = enabled;
    ElMessage.success(enabled ? '已启用' : '已停用');
  } catch (e) {
    ElMessage.error(msg(e));
  } finally {
    togglingIds.value = togglingIds.value.filter(id => id !== row.id);
  }
}

async function remove(row: CharacterFloatingAd) {
  if (removingId.value !== null || batchDeleting.value) return;
  const ok = await ElMessageBox.confirm(`删除角色广告浮窗「${row.name}」？删除后不可恢复。`, '删除素材', {
    type: 'warning',
    confirmButtonClass: 'el-button--danger',
  }).catch(() => false);
  if (!ok) return;
  removingId.value = row.id;
  try {
    await api(`admin/character-ads/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch (e) {
    ElMessage.error(msg(e));
  } finally {
    removingId.value = null;
  }
}

async function batchRemove() {
  if (!selectedIds.value.length || batchDeleting.value || removingId.value !== null) return;
  const ids = [...selectedIds.value];
  const ok = await ElMessageBox.confirm(`删除选中的 ${ids.length} 条角色广告浮窗素材？删除后不可恢复。`, '批量删除', {
    type: 'warning',
    confirmButtonClass: 'el-button--danger',
  }).catch(() => false);
  if (!ok) return;
  batchDeleting.value = true;
  let completedChunks = 0;
  try {
    for (let i = 0; i < ids.length; i += 100) {
      await api('admin/character-ads/batch-delete', { method: 'POST', body: { ids: ids.slice(i, i + 100) } });
      completedChunks += 1;
    }
    ElMessage.success(`已删除 ${ids.length} 条素材`);
    await load();
  } catch (e) {
    ElMessage.error(msg(e));
    if (completedChunks > 0) await load();
  } finally {
    batchDeleting.value = false;
  }
}

// ---------- 上传 ----------
const uploadFormRef = ref<FormInstance>();
const fileInput = ref<HTMLInputElement | null>(null);
const preview = ref('');
const uploadDialog = reactive({ open: false, uploading: false, progress: 0 });
const uploadForm = reactive<{
  name: string;
  file: File | null;
  type: '' | 'image' | 'video';
  seconds: number;
  sort: number;
  enabled: boolean;
}>({ name: '', file: null, type: '', seconds: 8, sort: 0, enabled: true });

const uploadRules = {
  name: [{ required: true, message: '请填写名称', trigger: 'blur' }],
  file: [{ required: true, message: '请选择文件', trigger: 'change' }],
};
let controller: AbortController | null = null;

function openUpload() {
  uploadDialog.open = true;
}

function detectType(file: File): '' | 'image' | 'video' {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if ((RULES.image.mimes as readonly string[]).includes(file.type) && (RULES.image.exts as readonly string[]).includes(ext)) return 'image';
  if ((RULES.video.mimes as readonly string[]).includes(file.type) && (RULES.video.exts as readonly string[]).includes(ext)) return 'video';
  return '';
}

function onFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  if (preview.value) URL.revokeObjectURL(preview.value);
  preview.value = '';
  uploadForm.file = null;
  uploadForm.type = '';
  uploadDialog.progress = 0;
  if (file) {
    const type = detectType(file);
    if (!type) {
      input.value = '';
      ElMessage.warning(at('仅支持图片 JPG / PNG / WebP，视频 MP4 / WebM', 'Use JPG, PNG, WebP, MP4, or WebM files'));
    } else if (uploadLimits.value && file.size > uploadLimits.value[type]) {
      input.value = '';
      ElMessage.warning(adFileTooLarge(type, uploadLimits.value[type]));
    } else {
      uploadForm.file = file;
      uploadForm.type = type;
      preview.value = URL.createObjectURL(file);
      if (!uploadForm.name) uploadForm.name = file.name.replace(/\.[^.]+$/, '').slice(0, 60);
    }
  }
  uploadFormRef.value?.validateField('file').catch(() => {});
}

function resetUpload() {
  Object.assign(uploadForm, { name: '', file: null, type: '', seconds: 8, sort: 0, enabled: true });
  Object.assign(uploadDialog, { uploading: false, progress: 0 });
  if (preview.value) URL.revokeObjectURL(preview.value);
  preview.value = '';
  if (fileInput.value) fileInput.value.value = '';
  uploadFormRef.value?.clearValidate();
}

function cancelUpload() {
  if (uploadDialog.uploading) controller?.abort();
  else uploadDialog.open = false;
}

async function beforeCloseUpload(done: () => void) {
  if (!uploadDialog.uploading) return done();
  const ok = await ElMessageBox.confirm('正在上传，确定取消？', '取消上传', { type: 'warning' }).catch(() => false);
  if (ok) {
    controller?.abort();
    done();
  }
}

async function submitUpload() {
  if (uploadDialog.uploading || !uploadFormRef.value) return;
  if (!(await uploadFormRef.value.validate().catch(() => false))) return;
  if (!uploadForm.file) return;
  const fd = new FormData();
  fd.append('name', uploadForm.name);
  fd.append('seconds', String(uploadForm.seconds));
  fd.append('sort', String(uploadForm.sort));
  fd.append('enabled', String(uploadForm.enabled));
  fd.append('file', uploadForm.file);
  const myController = new AbortController();
  controller = myController;
  Object.assign(uploadDialog, { uploading: true, progress: 0 });
  let uploaded = false;
  try {
    await apiUpload('admin/character-ads', fd, {
      onProgress: (p: number) => { if (controller === myController) uploadDialog.progress = p; },
      signal: myController.signal,
      timeoutMs: uploadForm.type === 'video' ? 600_000 : 120_000,
    });
    uploaded = true;
  } catch (e: unknown) {
    const code = isRecord(e) && typeof e.code === 'string' ? e.code : '';
    if (code === 'ABORTED') ElMessage.info(adUploadError(e));
    else ElMessage.error(adUploadError(e));
    if (controller === myController) uploadDialog.progress = 0;
  } finally {
    if (controller === myController) {
      uploadDialog.uploading = false;
      controller = null;
    }
  }
  if (uploaded) {
    ElMessage.success(at('上传成功', 'Upload complete'));
    uploadDialog.open = false;
    await load();
  }
}

// ---------- 编辑 ----------
const editFormRef = ref<FormInstance>();
const editDialog = reactive({ open: false, saving: false, id: 0 });
const editForm = reactive<{ name: string; type: 'image' | 'video'; seconds: number; sort: number; enabled: boolean }>({
  name: '',
  type: 'image',
  seconds: 8,
  sort: 0,
  enabled: true,
});
const editRules = {
  name: [{ required: true, message: '请填写名称', trigger: 'blur' }],
};

function openEdit(row: CharacterFloatingAd) {
  if (editDialog.saving) return;
  editDialog.id = row.id;
  Object.assign(editForm, {
    name: row.name,
    type: row.type,
    seconds: row.seconds,
    sort: row.sort,
    enabled: row.enabled !== false,
  });
  editDialog.open = true;
  nextTick(() => editFormRef.value?.clearValidate());
}

async function submitEdit() {
  if (editDialog.saving || !editFormRef.value) return;
  if (!(await editFormRef.value.validate().catch(() => false))) return;
  editDialog.saving = true;
  let saved = false;
  try {
    await api(`admin/character-ads/${editDialog.id}`, {
      method: 'PATCH',
      body: {
        name: editForm.name,
        ...(editForm.type === 'image' ? { seconds: editForm.seconds } : {}),
        sort: editForm.sort,
        enabled: editForm.enabled,
      },
    });
    saved = true;
    ElMessage.success('已保存');
    editDialog.open = false;
  } catch (e) {
    ElMessage.error(msg(e));
  } finally {
    editDialog.saving = false;
  }
  if (saved) await load();
}

onMounted(() => {
  mobileQuery?.addEventListener('change', onViewportChange);
  void load();
});
onBeforeUnmount(() => {
  mobileQuery?.removeEventListener('change', onViewportChange);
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
.head-actions .el-button + .el-button {
  margin-left: 0;
}
:deep(.num) {
  font-variant-numeric: tabular-nums;
}
.search {
  width: 240px;
}
.thumb {
  display: block;
  width: 168px;
  height: 96px;
  border-radius: 8px;
  background: #14161a;
  object-fit: contain;
}
.sub {
  font-size: 12px;
}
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
  max-width: 340px;
  max-height: 200px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: #14161a;
  object-fit: contain;
}
.unit {
  margin-left: 10px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}
.mobile-cards {
  display: none;
}
@media (max-width: 768px) {
  .head-actions,
  .search {
    width: 100%;
  }
  .desktop-table {
    display: none;
  }
  .mobile-cards {
    display: grid;
    gap: 12px;
    min-height: 88px;
  }
  .mobile-card {
    min-width: 0;
    padding: 14px;
    border: 1px solid var(--glass-edge);
    border-radius: 12px;
    background: var(--glass-bg-strong);
    box-shadow: var(--glass-shadow);
    display: grid;
    gap: 12px;
  }
  .mobile-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .mobile-title {
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .mobile-card-body {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    min-width: 0;
  }
  .mobile-thumb {
    flex: 0 0 112px;
    width: 112px;
    height: 76px;
    border-radius: 8px;
    background: #14161a;
    object-fit: contain;
  }
  .mobile-meta {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    font-size: 13px;
  }
  .mobile-card-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .mobile-card-actions .el-button {
    width: 100%;
    margin: 0;
  }
}
</style>
