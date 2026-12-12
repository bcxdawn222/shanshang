<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { Delete, Picture, Refresh, Search } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, apiUpload, mediaUrl } from '../../api.js';
import { deleteGarments, requestGarmentReview, type Garment } from '../../merchandisingApi.ts';
import GarmentReferenceFolder from './GarmentReferenceFolder.vue';
import GarmentImages from './GarmentImages.vue';
import { at, confirmButtons, errText, fmtClock, trCategoryName, zhOnly } from '../../i18n';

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
const statuses = computed<Record<string, string>>(() => ({
  reviewing: at('训练中', 'Training'), ready: at('审核通过', 'Approved'), rejected: at('未通过', 'Rejected'), offline: at('已下架', 'Offline'),
}));
// 批量操作被跳过的原因是服务端给的中文：英文界面只列编号
const skipText = (list: { id: number; reason: string }[]) => list.map((v) => {
  const reason = zhOnly(v.reason);
  return reason ? at(`#${v.id}：${reason}`, `#${v.id}: ${reason}`) : `#${v.id}`;
}).join(at('；', '; '));
const isAdminOffline = (item: Garment) => item.status === 'offline' && item.offlineBy === 'admin';
const statusLabel = (item: Garment) => isAdminOffline(item) ? at('平台下架', 'Removed by platform') : (statuses.value[item.status] || item.status);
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
    const confirmed = await ElMessageBox.confirm(at(`删除选中的 ${ids.length} 件服饰及图片？无法恢复。`,
      `Delete ${ids.length} selected garment(s) and their images? This cannot be undone.`),
      at('批量删除服饰', 'Delete Garments'), { type: 'warning', ...confirmButtons() }).catch(() => false);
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
    reviewMessage.value = at(`已删除 ${deleted} 件`, `Deleted ${deleted}`) + (skipped.length
      ? `${at('；', '; ')}${skipText(skipped)}` : '');
    selected.value = [];
    emit('changed');
  } catch (error) {
    if (disposed) return;
    emit('changed');
    ElMessage.error(errText(error, '批量删除失败', 'Batch delete failed'));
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
    const confirmed = await ElMessageBox.confirm(at(`为选中的 ${ids.length} 件服饰申请提前通过？提交后由平台管理员审核。`,
      `Request early approval for ${ids.length} selected garment(s)? The platform admin will review the request.`),
      at('申请提前通过', 'Request Early Approval'), { type: 'info', ...confirmButtons() }).catch(() => false);
    if (!confirmed || disposed) return;
    const result: { ok: number[]; skipped: { id: number; reason: string }[] } = { ok: [], skipped: [] };
    for (let i = 0; i < ids.length; i += 100) {
      if (disposed) return;
      const part = await requestGarmentReview(ids.slice(i, i + 100));
      result.ok.push(...part.ok);
      result.skipped.push(...part.skipped);
    }
    if (disposed) return;
    reviewMessage.value = at(`已申请 ${result.ok.length} 件，等待管理员审核`, `Requested ${result.ok.length}; awaiting admin review`) + (result.skipped.length
      ? `${at('；', '; ')}${skipText(result.skipped)}` : '');
    selected.value = [];
    emit('changed');
  } catch (error) {
    if (disposed) return;
    emit('changed');
    ElMessage.error(errText(error, '提前申请失败', 'Request failed'));
  }
  finally { busy.value = false; }
}
async function action(item: Garment, kind: string) {
  if (busy.value || disposed) return;
  busy.value = true;
  try {
    if (kind === 'delete') {
      const confirmed = await ElMessageBox.confirm(at(`删除「${item.title}」？原图会被删除，无法恢复。`,
        `Delete "${item.title}"? The original image will be deleted and cannot be recovered.`),
        at('删除服饰', 'Delete Garment'), { type: 'warning', ...confirmButtons() }).catch(() => false);
      if (!confirmed || disposed) return;
    }
    if (kind === 'move') await api(`merchant/garments/${item.id}/placement`, {
      method: 'PATCH', body: { placement: props.placement === 'display' ? 'warehouse' : 'display' },
    });
    else if (kind === 'delete') await api(`merchant/garments/${item.id}`, { method: 'DELETE' });
    else await api(`merchant/garments/${item.id}/${kind}`, { method: 'POST' });
    if (disposed) return;
    ElMessage.success(at('操作成功', 'Done'));
    emit('changed');
  } catch (error) { if (!disposed) ElMessage.error(errText(error, '操作失败', 'Operation failed')); }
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
    ElMessage.error(at('请选择不超过 10MB 的有效 JPG、PNG 或 WebP 图片', 'Choose a valid JPG, PNG or WebP image up to 10 MB'));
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
    ElMessage.success(at('试穿参考图已更新', 'Try-on reference updated'));
    emit('changed');
  } catch (error) {
    if (!disposed) ElMessage.error(errText(error, '参考图更新失败', 'Failed to update the reference image'));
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
    const confirmed = await ElMessageBox.confirm(at(`恢复「${item.title}」的展示图作为试穿参考图？`,
      `Use the display image of "${item.title}" as the try-on reference again?`),
      at('恢复试穿参考图', 'Restore Try-on Reference'), { type: 'warning', ...confirmButtons() })
      .catch(() => false);
    if (!confirmed || disposed) return;
    await api(`merchant/garments/${item.id}/tryon-reference`, { method: 'DELETE' });
    if (disposed) return;
    ElMessage.success(at('已恢复展示图', 'Display image restored'));
    emit('changed');
  } catch (error) {
    if (!disposed) ElMessage.error(errText(error, '恢复失败', 'Restore failed'));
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
      <el-input v-model="keyword" clearable :prefix-icon="Search" :placeholder="at('名称 / 品类 / 颜色', 'Name / category / color')" :aria-label="at('搜索当前分类服饰', 'Search garments in this category')" />
      <el-select v-model="status" :aria-label="at('服饰状态', 'Garment status')" :placeholder="at('全部状态', 'All statuses')" clearable>
        <el-option v-for="(name,key) in statuses" :key="key" :label="name" :value="key" />
      </el-select>
      <span class="muted">{{ shown.length }} {{ at('件', 'items') }}</span>
      <GarmentReferenceFolder :items="props.items" :disabled="busy" @busy="busy = $event" @changed="emit('changed')" />
    </div>
    <div class="gallery-review-tools">
      <el-button :disabled="busy || !shown.length" @click="selected = shown.map(item => item.id)">{{ at('全选图片', 'Select All') }}</el-button>
      <el-button :disabled="busy || !shown.some(canRequest)"
        @click="selected = shown.filter(canRequest).map(item => item.id)">{{ at('全选待申请', 'Select Eligible') }}</el-button>
      <el-button :disabled="busy || !selected.length" @click="selected = []">{{ at('清空选择', 'Clear Selection') }}</el-button>
      <el-button type="success" :loading="busy" :disabled="!pendingSelection.length" @click="advanceReview">
        {{ at(`申请提前通过（${pendingSelection.length}）`, `Request Early Approval (${pendingSelection.length})`) }}
      </el-button>
      <el-button type="danger" :icon="Delete" :loading="busy" :disabled="!selectedItems.length" @click="removeSelected">
        {{ at(`批量删除（${selectedItems.length}）`, `Delete Selected (${selectedItems.length})`) }}
      </el-button>
      <p v-if="reviewMessage" role="status">{{ reviewMessage }}</p>
    </div>
    <input ref="referenceInput" hidden type="file" accept="image/jpeg,image/png,image/webp"
      :aria-label="at('选择试穿参考图', 'Choose try-on reference image')" @change="replaceReference" />
    <div v-loading="busy" class="gallery-grid">
      <article v-for="(item, index) in shown" :key="item.id" class="gallery-item">
        <el-image :src="mediaUrl(item.imagePath)" :preview-src-list="previewUrls"
          :initial-index="index" preview-teleported loading="lazy" fit="contain" :alt="item.title" class="gallery-image" />
        <div class="gallery-info">
          <el-checkbox :model-value="selected.includes(item.id)" :disabled="busy"
            @change="toggleSelection(item.id)"
            :aria-label="at(`选择 ${item.title}`, `Select ${item.title}`)">{{ at('选择图片', 'Select') }}</el-checkbox>
          <h3>{{ item.title }}</h3>
          <p v-if="item.category || item.color">{{ [trCategoryName(item.category), item.color].filter(Boolean).join(' · ') }}</p>
          <p v-if="item.suitPriceFen !== null">{{ at('套装', 'Set') }} ¥{{ (item.suitPriceFen / 100).toFixed(2) }}</p>
          <p v-if="item.topPriceFen !== null">{{ at('上装', 'Top') }} ¥{{ (item.topPriceFen / 100).toFixed(2) }}</p>
          <p v-if="item.bottomPriceFen !== null">{{ at('下装', 'Bottom') }} ¥{{ (item.bottomPriceFen / 100).toFixed(2) }}</p>
          <div class="reference-preview">
            <span>{{ at('识别图 / 试穿参考图', 'Try-on reference') }}</span>
            <el-image v-if="item.tryonReferencePath" :src="mediaUrl(item.tryonReferencePath)" fit="contain"
              :preview-src-list="[mediaUrl(item.tryonReferencePath)]" preview-teleported loading="lazy" :alt="at('当前试穿参考图', 'Current try-on reference')" />
            <span v-else class="muted">{{ at('使用展示图', 'Using display image') }}</span>
          </div>
          <el-tag size="small" :type="item.status === 'ready' ? 'success' : item.status === 'rejected' || isAdminOffline(item) ? 'danger' : 'info'">{{ statusLabel(item) }}</el-tag>
          <p v-if="isAdminOffline(item)">{{ at('平台已下架，需联系管理员恢复', 'Removed by the platform; contact the admin to restore it') }}</p>
          <p v-if="item.status === 'reviewing' && item.advanceReviewRequestedAt !== null">{{ at('已申请，等待管理员审核', 'Requested; awaiting admin review') }}</p>
          <p v-if="item.status === 'reviewing'">{{ at(`预计 ${fmtClock(item.availableAt)} 完成审核`, `Expected to finish by ${fmtClock(item.availableAt)}`) }}</p>
          <p v-if="item.reviewNote">{{ item.reviewNote }}</p>
          <div class="gallery-actions">
            <el-button link type="primary" :icon="Picture" :disabled="busy" @click="imageTarget = item">{{ at('补全双图', 'Complete Images') }}</el-button>
            <el-button link type="primary" :disabled="busy" @click="action(item, 'move')">{{ placement === 'display' ? at('移入仓库', 'Move to Warehouse') : at('移到展示区', 'Move to Display') }}</el-button>
            <el-button v-if="placement === 'display' && item.status !== 'rejected' && !isAdminOffline(item)" link :disabled="busy" @click="action(item, item.status === 'offline' ? 'online' : 'offline')">{{ item.status === 'offline' ? at('上架', 'Go Live') : at('下架', 'Take Offline') }}</el-button>
            <el-button link type="primary" :icon="Picture" :disabled="busy" @click="chooseReference(item)">{{ at('替换参考图', 'Replace Reference') }}</el-button>
            <el-button v-if="item.tryonReferencePath" link :icon="Refresh" :disabled="busy" @click="resetReference(item)">{{ at('恢复展示图', 'Use Display Image') }}</el-button>
            <el-button link type="danger" :icon="Delete" :disabled="busy" :aria-label="at(`删除${item.title}`, `Delete ${item.title}`)" :title="at('删除服饰', 'Delete garment')" @click="action(item, 'delete')" />
          </div>
        </div>
      </article>
    </div>
    <el-empty v-if="!shown.length" :description="at('当前分类暂无服饰', 'No garments in this category')" :image-size="80" />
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
