<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { Delete, Picture, Refresh, Search } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, apiUpload, mediaUrl } from '../../api.js';
import { deleteGarments, requestGarmentReview, type Garment } from '../../merchandisingApi.ts';
import GarmentReferenceFolder from './GarmentReferenceFolder.vue';
import GarmentImages from './GarmentImages.vue';

const open = defineModel<boolean>({ required: true });
const props = defineProps<{ items: Garment[]; title: string; placement: 'display' | 'warehouse'; initialStatus?: string }>();
const emit = defineEmits<{ changed: [] }>();
const keyword = ref('');
const status = ref('');
const busy = ref(false);
const selected = ref<number[]>([]);
const reviewMessage = ref('');
const referenceInput = ref<HTMLInputElement>();
const referenceTarget = ref<Garment | null>(null);
const imageTarget = ref<Garment | null>(null);
const statuses: Record<string, string> = { reviewing: '训练中', ready: '审核通过', rejected: '未通过', offline: '已下架' };
const isAdminOffline = (item: Garment) => item.status === 'offline' && item.offlineBy === 'admin';
const statusLabel = (item: Garment) => isAdminOffline(item) ? '平台下架' : (statuses[item.status] || item.status);
const shown = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  return props.items.filter(item => (!status.value || item.status === status.value)
    && (!kw || `${item.title} ${item.category} ${item.color}`.toLowerCase().includes(kw)));
});
const previewUrls = computed(() => shown.value.map(g => mediaUrl(g.imagePath)));
const canRequest = (item: Garment) => item.status === 'reviewing' && item.advanceReviewRequestedAt === null;
const pendingSelection = computed(() => shown.value.filter(item => canRequest(item) && selected.value.includes(item.id)));
const selectedItems = computed(() => shown.value.filter(item => selected.value.includes(item.id)));

let disposed = false;
let referenceController: AbortController | null = null;
function resetFilters(nextStatus = '') {
  keyword.value = '';
  status.value = nextStatus;
  selected.value = [];
  reviewMessage.value = '';
}
function onClosed() {
  void nextTick(() => {
    if (!disposed && !open.value) resetFilters('');
  });
}
watch(open, (isOpen) => {
  if (isOpen) resetFilters(props.initialStatus || '');
});
watch(() => props.initialStatus, (nextStatus) => {
  if (open.value) status.value = nextStatus || '';
});
watch(shown, (list) => {
  const visible = new Set(list.map(item => item.id));
  if (selected.value.some(id => !visible.has(id))) {
    selected.value = selected.value.filter(id => visible.has(id));
  }
});
async function removeSelected() {
  if (busy.value || disposed || !selectedItems.value.length) return;
  const ids = selectedItems.value.map(item => item.id);
  busy.value = true;
  try {
    const confirmed = await ElMessageBox.confirm(`删除选中的 ${ids.length} 件服饰及图片？无法恢复。`,
      '批量删除服饰', { type: 'warning' }).catch(() => false);
    if (!confirmed || disposed) return;
    let deleted = 0;
    const skipped: { id: number; reason: string }[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      if (disposed) return;
      const result = await deleteGarments(ids.slice(i, i + 100));
      deleted += result.ok.length;
      skipped.push(...result.skipped);
    }
    if (disposed) return;
    reviewMessage.value = `已删除 ${deleted} 件` + (skipped.length
      ? `；${skipped.map(value => `#${value.id}：${value.reason}`).join('；')}` : '');
    selected.value = [];
    emit('changed');
  } catch (error) {
    if (disposed) return;
    emit('changed');
    ElMessage.error(error instanceof Error ? error.message : '批量删除失败');
  } finally { busy.value = false; }
}
function toggleSelection(id: number) {
  selected.value = selected.value.includes(id) ? selected.value.filter(value => value !== id) : [...selected.value, id];
}
async function advanceReview() {
  if (busy.value || disposed || !pendingSelection.value.length) return;
  const ids = pendingSelection.value.map(item => item.id);
  busy.value = true;
  reviewMessage.value = '';
  try {
    const confirmed = await ElMessageBox.confirm(`为选中的 ${ids.length} 件服饰申请提前通过？提交后由平台管理员审核。`,
      '申请提前通过', { type: 'info' }).catch(() => false);
    if (!confirmed || disposed) return;
    const result: { ok: number[]; skipped: { id: number; reason: string }[] } = { ok: [], skipped: [] };
    for (let i = 0; i < ids.length; i += 100) {
      if (disposed) return;
      const part = await requestGarmentReview(ids.slice(i, i + 100));
      result.ok.push(...part.ok);
      result.skipped.push(...part.skipped);
    }
    if (disposed) return;
    reviewMessage.value = `已申请 ${result.ok.length} 件，等待管理员审核` + (result.skipped.length
      ? `；${result.skipped.map(item => `#${item.id}：${item.reason}`).join('；')}` : '');
    selected.value = [];
    emit('changed');
  } catch (error) {
    if (disposed) return;
    emit('changed');
    ElMessage.error(error instanceof Error ? error.message : '提前申请失败');
  }
  finally { busy.value = false; }
}
async function action(item: Garment, kind: string) {
  if (busy.value || disposed) return;
  busy.value = true;
  try {
    if (kind === 'delete') {
      const confirmed = await ElMessageBox.confirm(`删除「${item.title}」？原图会被删除，无法恢复。`, '删除服饰', { type: 'warning' }).catch(() => false);
      if (!confirmed || disposed) return;
    }
    if (kind === 'move') await api(`merchant/garments/${item.id}/placement`, {
      method: 'PATCH', body: { placement: props.placement === 'display' ? 'warehouse' : 'display' },
    });
    else if (kind === 'delete') await api(`merchant/garments/${item.id}`, { method: 'DELETE' });
    else await api(`merchant/garments/${item.id}/${kind}`, { method: 'POST' });
    if (disposed) return;
    ElMessage.success('操作成功');
    emit('changed');
  } catch (error) { if (!disposed) ElMessage.error(error instanceof Error ? error.message : '操作失败'); }
  finally { busy.value = false; }
}
function chooseReference(item: Garment) {
  if (busy.value) return;
  referenceTarget.value = item;
  referenceInput.value?.click();
}
async function replaceReference(event: Event) {
  const input = event.target;
  const item = referenceTarget.value;
  if (!(input instanceof HTMLInputElement) || !item || !input.files?.length || busy.value || disposed) return;
  const file = input.files[0];
  input.value = '';
  if (!/\.(jpe?g|png|webp)$/i.test(file.name) || !file.size || file.size > 10 * 1024 * 1024) {
    referenceTarget.value = null;
    ElMessage.error('请选择不超过 10MB 的有效 JPG、PNG 或 WebP 图片');
    return;
  }
  const myController = new AbortController();
  referenceController = myController;
  busy.value = true;
  try {
    const body = new FormData();
    body.append('image', file);
    await apiUpload(`merchant/garments/${item.id}/tryon-reference`, body, { method: 'PUT', signal: myController.signal });
    if (disposed) return;
    ElMessage.success('试穿参考图已更新');
    emit('changed');
  } catch (error) {
    if (!disposed) ElMessage.error(error instanceof Error ? error.message : '参考图更新失败');
  } finally {
    referenceTarget.value = null;
    if (referenceController === myController) referenceController = null;
    busy.value = false;
  }
}
async function resetReference(item: Garment) {
  if (busy.value || disposed) return;
  busy.value = true;
  try {
    const confirmed = await ElMessageBox.confirm(`恢复「${item.title}」的展示图作为试穿参考图？`, '恢复试穿参考图', { type: 'warning' })
      .catch(() => false);
    if (!confirmed || disposed) return;
    await api(`merchant/garments/${item.id}/tryon-reference`, { method: 'DELETE' });
    if (disposed) return;
    ElMessage.success('已恢复展示图');
    emit('changed');
  } catch (error) {
    if (!disposed) ElMessage.error(error instanceof Error ? error.message : '恢复失败');
  } finally { busy.value = false; }
}
onBeforeUnmount(() => {
  disposed = true;
  referenceController?.abort();
});
</script>
<template>
  <el-dialog v-model="open" :title="title" width="1080px" class="catalog-gallery"
    :show-close="!busy" :close-on-click-modal="!busy" :close-on-press-escape="!busy"
    @closed="onClosed">
    <div class="gallery-tools">
      <el-input v-model="keyword" clearable :prefix-icon="Search" placeholder="名称 / 品类 / 颜色" aria-label="搜索当前分类服饰" />
      <el-select v-model="status" aria-label="服饰状态" placeholder="全部状态" clearable>
        <el-option v-for="(name,key) in statuses" :key="key" :label="name" :value="key" />
      </el-select>
      <span class="muted">{{ shown.length }} 件</span>
      <GarmentReferenceFolder :items="props.items" :disabled="busy" @busy="busy = $event" @changed="emit('changed')" />
    </div>
    <div class="gallery-review-tools">
      <el-button :disabled="busy || !shown.length" @click="selected = shown.map(item => item.id)">全选图片</el-button>
      <el-button :disabled="busy || !shown.some(canRequest)"
        @click="selected = shown.filter(canRequest).map(item => item.id)">全选待申请</el-button>
      <el-button :disabled="busy || !selected.length" @click="selected = []">清空选择</el-button>
      <el-button type="success" :loading="busy" :disabled="!pendingSelection.length" @click="advanceReview">
        申请提前通过（{{ pendingSelection.length }}）
      </el-button>
      <el-button type="danger" :icon="Delete" :loading="busy" :disabled="!selectedItems.length" @click="removeSelected">
        批量删除（{{ selectedItems.length }}）
      </el-button>
      <p v-if="reviewMessage" role="status">{{ reviewMessage }}</p>
    </div>
    <input ref="referenceInput" hidden type="file" accept="image/jpeg,image/png,image/webp"
      aria-label="选择试穿参考图" @change="replaceReference" />
    <div v-loading="busy" class="gallery-grid">
      <article v-for="(item, index) in shown" :key="item.id" class="gallery-item">
        <el-image :src="mediaUrl(item.imagePath)" :preview-src-list="previewUrls"
          :initial-index="index" preview-teleported loading="lazy" fit="contain" :alt="item.title" class="gallery-image" />
        <div class="gallery-info">
          <el-checkbox :model-value="selected.includes(item.id)" :disabled="busy"
            @change="toggleSelection(item.id)"
            :aria-label="`选择 ${item.title}`">选择图片</el-checkbox>
          <h3>{{ item.title }}</h3>
          <p v-if="item.category || item.color">{{ [item.category, item.color].filter(Boolean).join(' · ') }}</p>
          <p v-if="item.suitPriceFen !== null">套装 ¥{{ (item.suitPriceFen / 100).toFixed(2) }}</p>
          <p v-if="item.topPriceFen !== null">上装 ¥{{ (item.topPriceFen / 100).toFixed(2) }}</p>
          <p v-if="item.bottomPriceFen !== null">下装 ¥{{ (item.bottomPriceFen / 100).toFixed(2) }}</p>
          <div class="reference-preview">
            <span>识别图 / 试穿参考图</span>
            <el-image v-if="item.tryonReferencePath" :src="mediaUrl(item.tryonReferencePath)" fit="contain"
              :preview-src-list="[mediaUrl(item.tryonReferencePath)]" preview-teleported loading="lazy" alt="当前试穿参考图" />
            <span v-else class="muted">使用展示图</span>
          </div>
          <el-tag size="small" :type="item.status === 'ready' ? 'success' : item.status === 'rejected' || isAdminOffline(item) ? 'danger' : 'info'">{{ statusLabel(item) }}</el-tag>
          <p v-if="isAdminOffline(item)">平台已下架，需联系管理员恢复</p>
          <p v-if="item.status === 'reviewing' && item.advanceReviewRequestedAt !== null">已申请，等待管理员审核</p>
          <p v-if="item.status === 'reviewing'">预计 {{ new Date(item.availableAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) }} 完成审核</p>
          <p v-if="item.reviewNote">{{ item.reviewNote }}</p>
          <div class="gallery-actions">
            <el-button link type="primary" :icon="Picture" :disabled="busy" @click="imageTarget = item">补全双图</el-button>
            <el-button link type="primary" :disabled="busy" @click="action(item, 'move')">{{ placement === 'display' ? '移入仓库' : '移到展示区' }}</el-button>
            <el-button v-if="placement === 'display' && item.status !== 'rejected' && !isAdminOffline(item)" link :disabled="busy" @click="action(item, item.status === 'offline' ? 'online' : 'offline')">{{ item.status === 'offline' ? '上架' : '下架' }}</el-button>
            <el-button link type="primary" :icon="Picture" :disabled="busy" @click="chooseReference(item)">替换参考图</el-button>
            <el-button v-if="item.tryonReferencePath" link :icon="Refresh" :disabled="busy" @click="resetReference(item)">恢复展示图</el-button>
            <el-button link type="danger" :icon="Delete" :disabled="busy" :aria-label="`删除${item.title}`" title="删除服饰" @click="action(item, 'delete')" />
          </div>
        </div>
      </article>
    </div>
    <el-empty v-if="!shown.length" description="当前分类暂无服饰" :image-size="80" />
    <GarmentImages v-model="imageTarget" @changed="emit('changed')" />
  </el-dialog>
</template>
<style scoped>
.gallery-review-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 16px; }
.gallery-review-tools .el-button { margin: 0; }
.gallery-review-tools p { flex-basis: 100%; margin: 0; font-size: 13px; overflow-wrap: anywhere; }
.gallery-tools { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-bottom: 20px; }
.gallery-tools .el-input { max-width: 260px; }.gallery-tools .el-select { width: 140px; }
.gallery-grid { display: grid; grid-template-columns: repeat(auto-fill,minmax(180px,1fr)); gap: 16px; }
.gallery-item { border: 1px solid var(--glass-edge); border-radius: 8px; overflow: hidden; min-width: 0; }
.gallery-image { display: block; width: 100%; aspect-ratio: 3/4; background: var(--el-fill-color-light); }
.gallery-info { padding: 12px; }.gallery-info h3 { font-size: 14px; margin: 0 0 8px; overflow-wrap: anywhere; }
.gallery-info p { font-size: 12px; line-height: 1.6; color: var(--el-text-color-secondary); margin: 6px 0; overflow-wrap: anywhere; }
.reference-preview { display: flex; align-items: center; gap: 8px; min-height: 28px; font-size: 12px; color: var(--el-text-color-secondary); }
.reference-preview .el-image { width: 28px; height: 28px; border: 1px solid var(--glass-edge); border-radius: 4px; background: var(--el-fill-color-light); }
.gallery-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.gallery-actions .el-button { margin: 0; }.muted { color: var(--el-text-color-secondary); font-size: 12px; }
</style>
<style>.catalog-gallery { max-width: calc(100vw - 24px); }.catalog-gallery .el-dialog__body { max-height: 70vh; overflow-y: auto; }</style>
