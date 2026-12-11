<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { FolderOpened, Picture, Refresh, UploadFilled } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import LoadError from '../../components/LoadError.vue';
import GarmentUpload from '../../components/garments/GarmentUpload.vue';
import GarmentGallery from '../../components/garments/GarmentGallery.vue';
import GarmentSchedule from '../../components/garments/GarmentSchedule.vue';
import { droppedFiles } from '../../components/garments/uploadFiles.ts';
import { COLLECTIONS, getCatalog, getDictionaries, type Collection, type Garment, type Dictionaries } from '../../merchandisingApi.ts';

const route = useRoute();
const collection = ref<Collection>('male');
const label = computed(() => COLLECTIONS.find(item => item.key === collection.value)!.label);
const items = ref<Garment[]>([]);
const slots = ref({ used: 0, quota: 0 });
const dicts = ref<Dictionaries>({ genders: {}, setTypes: {}, category: [], color: [], scene: [] });
const loading = ref(false);
const error = ref('');
const upload = ref(false);
const gallery = ref(false);
const galleryStatus = ref('');
const placement = ref<'display' | 'warehouse'>('display');
const files = ref<File[]>([]);
const publishAt = ref<number>();
const categoryItems = computed(() => items.value.filter(item => item.collectionKey === collection.value));
const displayItems = computed(() => categoryItems.value.filter(item => item.placement === 'display'));
const warehouseItems = computed(() => categoryItems.value.filter(item => item.placement === 'warehouse'));
const available = computed(() => placement.value === 'warehouse' || slots.value.quota === 0 ? null
  : Math.max(0, slots.value.quota - slots.value.used));
let loadSeq = 0;
let dropSeq = 0;
let unmounted = false;
async function ensureDictionaries() {
  if (Object.keys(dicts.value.genders).length) return;
  try {
    const loaded = await getDictionaries();
    if (!unmounted) dicts.value = loaded;
  } catch (err) {
    if (!unmounted) ElMessage.error(err instanceof Error ? err.message : '字典加载失败');
  }
}
async function load() {
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const [result] = await Promise.all([getCatalog(), ensureDictionaries()]);
    if (unmounted || seq !== loadSeq) return;
    items.value = result.items;
    slots.value = result.slots;
    error.value = '';
  } catch (err) { if (!unmounted && seq === loadSeq) error.value = err instanceof Error ? err.message : '加载失败'; }
  finally { if (!unmounted && seq === loadSeq) loading.value = false; }
}
function openUpload(where: 'display' | 'warehouse', at?: number, selected: File[] = []) {
  dropSeq += 1;
  placement.value = where;
  publishAt.value = at;
  files.value = selected;
  upload.value = true;
}
function view(where: 'display' | 'warehouse', initialStatus = '') {
  dropSeq += 1;
  placement.value = where;
  galleryStatus.value = initialStatus;
  gallery.value = true;
}
async function drop(event: DragEvent, where: 'display' | 'warehouse') {
  if (!event.dataTransfer || upload.value || gallery.value) return;
  const seq = ++dropSeq;
  const targetCollection = collection.value;
  try {
    const selected = await droppedFiles(event.dataTransfer);
    if (unmounted || seq !== dropSeq || upload.value || gallery.value || collection.value !== targetCollection) return;
    openUpload(where, undefined, selected);
  }
  catch (err) { if (!unmounted && seq === dropSeq) ElMessage.error(err instanceof Error ? err.message : '文件读取失败'); }
}
onMounted(async () => {
  await load();
  if (unmounted || upload.value || gallery.value) return;
  const selected = items.value.find(item => item.id === Number(route.query.garmentId));
  if (selected) {
    collection.value = selected.collectionKey;
    view(selected.placement);
    return;
  }
  const qStatus = typeof route.query.status === 'string' ? route.query.status : '';
  if (qStatus && ['reviewing', 'ready', 'rejected', 'offline'].includes(qStatus)) {
    const matched = items.value.find(item => item.status === qStatus && item.placement === 'display')
      ?? items.value.find(item => item.status === qStatus);
    if (matched) {
      collection.value = matched.collectionKey;
      view(matched.placement, qStatus);
    }
  }
});
onBeforeUnmount(() => { unmounted = true; });
</script>

<template>
  <div class="catalog-workspace">
    <nav class="catalog-nav" aria-label="服饰分类">
      <button v-for="item in COLLECTIONS" :key="item.key" type="button"
        :class="{ active: collection === item.key }" :aria-pressed="collection === item.key"
        @click="collection = item.key">
        <span>{{ item.label }}</span><span class="nav-count">{{ items.filter(g => g.collectionKey === item.key).length }}</span>
      </button>
    </nav>
    <div class="catalog-content" v-loading="loading">
      <div class="catalog-head">
        <h2>{{ label }}</h2>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
      </div>
      <LoadError v-if="error" :message="error" :loading="loading" @retry="load" />
      <template v-else>
        <section class="catalog-row">
          <button class="catalog-drop" type="button" @click="openUpload('display')"
            @dragover.prevent @drop.prevent="drop($event, 'display')">
            <el-icon :size="30"><UploadFilled /></el-icon>
            <span class="drop-title">图片上传</span>
            <span class="drop-hint">{{ label }} · 拖入图片或文件夹</span>
            <span class="drop-count">{{ displayItems.length }} 张</span>
          </button>
          <el-button class="catalog-view" :icon="Picture" @click="view('display')">图片查看</el-button>
        </section>
        <section class="catalog-row">
          <button class="catalog-drop warehouse-drop" type="button" @click="openUpload('warehouse')"
            @dragover.prevent @drop.prevent="drop($event, 'warehouse')">
            <el-icon :size="30"><FolderOpened /></el-icon>
            <span class="drop-title">服饰仓库</span>
            <span class="drop-hint">{{ label }} · 拖入图片或文件夹 · 数量不限</span>
            <span class="drop-count">{{ warehouseItems.length }} 张</span>
          </button>
          <el-button class="catalog-view" :icon="FolderOpened" @click="view('warehouse')">查看仓库</el-button>
        </section>
        <p class="catalog-quota">账号展示格位 {{ slots.used }} / {{ slots.quota === 0 ? '不限' : slots.quota }}<span>仓库不占展示格位</span></p>
        <GarmentSchedule :items="categoryItems" :collection-label="label" @changed="load"
          @files="(at: number) => openUpload('warehouse', at)" />
      </template>
    </div>
    <GarmentUpload v-model="upload" :dicts="dicts" :available-slots="available" :collection-key="collection"
      :placement="placement" :publish-at="publishAt" :initial-files="files" @uploaded="load" />
    <GarmentGallery v-model="gallery" :items="placement === 'display' ? displayItems : warehouseItems"
      :title="`${label} · ${placement === 'display' ? '图片查看' : '服饰仓库'}`" :placement="placement" :initial-status="galleryStatus" @changed="load" />
  </div>
</template>

<style scoped>
.catalog-workspace { display: grid; grid-template-columns: 112px minmax(0, 1fr); gap: 28px; min-height: 600px; }
.catalog-nav { display: flex; flex-direction: column; gap: 8px; border-right: 1px solid var(--glass-edge); padding-right: 16px; }
.catalog-nav button { display: flex; align-items: center; justify-content: space-between; gap: 6px; width: 100%; min-height: 50px; padding: 12px;
  font: inherit; font-size: 15px; border: 0; border-radius: 8px; background: transparent; color: var(--el-text-color-regular); cursor: pointer; }
.catalog-nav button.active { background: var(--el-color-primary-light-9); color: var(--el-color-primary); }
.catalog-nav button:hover { background: var(--el-fill-color); }
.catalog-nav button:focus-visible,.catalog-drop:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
.nav-count { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--el-text-color-secondary); }
.catalog-content { min-width: 0; }
.catalog-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px; }
.catalog-head h2 { margin: 0; font-size: 18px; font-weight: 500; }
.catalog-row { display: grid; grid-template-columns: minmax(0, 1fr) 136px; gap: 16px; margin-bottom: 16px; }
.catalog-drop { display: grid; justify-items: center; gap: 10px; min-height: 170px; padding: 24px 16px; border: 1px dashed var(--el-border-color);
  border-radius: 8px; background: var(--glass-bg); color: var(--el-text-color-primary); font: inherit; cursor: pointer; }
.catalog-drop:hover { border-color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
.catalog-drop .el-icon { color: var(--el-color-primary); }
.warehouse-drop .el-icon { color: #38a887; }
.drop-title { font-size: 17px; font-weight: 500; }
.drop-hint { font-size: 13px; line-height: 1.6; color: var(--el-text-color-secondary); }
.drop-count { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--el-text-color-secondary); }
.catalog-view { width: 100%; height: 100%; min-height: 120px; margin: 0; white-space: normal; }
.catalog-quota { display: flex; flex-wrap: wrap; gap: 16px; font-size: 12px; color: var(--el-text-color-secondary); margin: 16px 0 28px; }
@media(max-width: 768px) {
  .catalog-workspace { grid-template-columns: 72px minmax(0, 1fr); gap: 12px; }
  .catalog-nav { padding-right: 8px; }
  .catalog-nav button { padding: 10px 6px; font-size: 14px; flex-wrap: wrap; justify-content: center; }
  .nav-count { display: none; }
  .catalog-row { grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .catalog-view { min-height: 44px; }
  .catalog-drop { padding: 20px 12px; min-height: 160px; }
}
</style>
