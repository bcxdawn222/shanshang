<template>
  <section>
    <div class="page-head">
      <el-radio-group v-model="kind" aria-label="内容类型" @change="changeKind">
        <el-radio-button value="online">线上款式</el-radio-button>
        <el-radio-button value="character">角色体验</el-radio-button>
      </el-radio-group>
      <div><el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
        <el-button v-if="kind === 'character'" @click="router.push('/admin/character-ads')">广告浮窗管理</el-button>
        <CharacterImport v-if="kind === 'character'" :devices="devices" @imported="load" />
        <el-button type="primary" :icon="Plus" @click="edit()">新增内容</el-button></div>
    </div>
    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />
    <div class="content-list-shell">
      <el-table class="content-table" :data="items" v-loading="loading" stripe>
        <el-table-column label="图片" width="96"><template #default="{ row }">
          <el-image v-if="row.imageUrl" :src="mediaUrl(row.imageUrl)" fit="contain" class="content-thumb" />
          <span v-else class="muted">待上传</span>
        </template></el-table-column>
        <el-table-column prop="title" label="名称" min-width="180" />
        <el-table-column v-if="kind === 'character'" label="分类" width="120"><template #default="{ row }">{{ categoryLabel(row.category) }}</template></el-table-column>
        <el-table-column label="设备" min-width="130"><template #default="{ row }">{{ row.deviceIds?.length || 0 }} 台</template></el-table-column>
        <el-table-column label="状态" width="100"><template #default="{ row }"><el-tag :type="row.enabled ? 'success' : 'info'">{{ row.enabled ? '上架' : '下架' }}</el-tag></template></el-table-column>
        <el-table-column prop="sort" label="排序" width="80" />
        <el-table-column label="操作" width="100"><template #default="{ row }"><el-button link type="primary" :icon="Edit" @click="edit(row)">编辑</el-button></template></el-table-column>
        <template #empty><el-empty description="暂无内容" /></template>
      </el-table>

      <div class="content-cards" v-loading="loading" aria-live="polite">
        <el-empty v-if="!items.length" description="暂无内容" :image-size="72" />
        <article v-for="row in items" :key="row.id" class="content-card">
          <div class="content-card-main">
            <el-image v-if="row.imageUrl" :src="mediaUrl(row.imageUrl)" fit="contain" class="content-card-thumb"
              :alt="row.title" loading="lazy" />
            <div v-else class="content-card-thumb content-card-placeholder">待上传</div>
            <div class="content-card-copy">
              <div class="content-card-title">
                <h3>{{ row.title }}</h3>
                <el-tag :type="row.enabled ? 'success' : 'info'" size="small">
                  {{ row.enabled ? '上架' : '下架' }}
                </el-tag>
              </div>
              <dl>
                <div v-if="kind === 'character'"><dt>分类</dt><dd>{{ categoryLabel(row.category || '') }}</dd></div>
                <div><dt>设备</dt><dd>{{ row.deviceIds?.length || 0 }} 台</dd></div>
                <div><dt>排序</dt><dd>{{ row.sort }}</dd></div>
              </dl>
            </div>
          </div>
          <footer class="content-card-actions">
            <el-button type="primary" :icon="Edit" @click="edit(row)">编辑内容</el-button>
          </footer>
        </article>
      </div>
    </div>
    <el-pagination v-model:current-page="page" :page-size="20" :total="total" :disabled="loading" layout="prev, pager, next, total" @current-change="load" />
    <el-dialog v-model="open" :title="form.id ? '编辑内容' : '新增内容'" width="min(620px, 94vw)" :close-on-click-modal="false" :show-close="!saving" :close-on-press-escape="!saving">
      <el-form label-position="top" @submit.prevent="save">
        <el-form-item label="名称"><el-input v-model.trim="form.title" maxlength="80" /></el-form-item>
        <el-form-item v-if="kind === 'online'" label="购买网页（HTTPS）"><el-input v-model.trim="form.targetUrl" maxlength="2048" /></el-form-item>
        <template v-else>
          <el-form-item label="角色分类"><el-select v-model="form.category"><el-option v-for="o in categories" :key="o.value" :label="o.label" :value="o.value" /></el-select></el-form-item>
          <el-form-item label="素材来源与使用授权说明"><el-input v-model.trim="form.sourceNote" type="textarea" maxlength="500" /></el-form-item>
        </template>
        <el-form-item label="分配设备"><el-select v-model="form.deviceIds" multiple filterable placeholder="未分配时不在设备显示">
          <el-option v-for="d in devices" :key="d.id" :label="`${d.name} · ${d.code}`" :value="d.id" />
        </el-select></el-form-item>
        <div class="content-settings"><el-form-item label="排序"><el-input-number v-model="form.sort" :min="-100000" :max="100000" /></el-form-item>
          <el-form-item label="上架"><el-switch v-model="form.enabled" /></el-form-item></div>
        <el-form-item label="展示图片"><input ref="fileInput" type="file" accept="image/jpeg,image/png,image/webp" @change="selectFile" /></el-form-item>
        <el-alert v-if="dialogError" :title="dialogError" type="error" :closable="false" />
      </el-form>
      <template #footer><el-button @click="open = false" :disabled="saving">取消</el-button><el-button type="primary" :icon="Check" :loading="saving" @click="save">保存</el-button></template>
    </el-dialog>
  </section>
</template>
<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Check, Edit, Plus, Refresh } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { api, mediaUrl } from '../../api.js';
import { contentList, contentPath, loadDevices, saveContent } from '../../consumerApi.ts';
import { CHARACTER_CATEGORIES, type Category, type Content, type ContentKind } from '../../../../../packages/shared/src/consumer.ts';
import CharacterImport from '../../components/consumer/CharacterImport.vue';
const router = useRouter();
const kind = ref<ContentKind>('online'), items = ref<Content[]>([]), page = ref(1), total = ref(0);
const devices = ref<{ id: number; code: string; name: string }[]>([]);
const open = ref(false), loading = ref(false), saving = ref(false), error = ref(''), dialogError = ref('');
const fileInput = ref<HTMLInputElement | null>(null);
let file: File | null = null;
const categories = CHARACTER_CATEGORIES;
const categoryLabel = (value: string) => categories.find(o => o.value === value)?.label ?? value;
const form = reactive({ id: 0, title: '', targetUrl: '', category: 'anime' as Category, sourceNote: '', deviceIds: [] as number[], sort: 0, enabled: false });
const msg = (e: unknown) => e instanceof Error ? e.message : '操作失败';
let loadGeneration = 0;
async function load() {
  const generation = ++loadGeneration;
  loading.value = true; error.value = '';
  try {
    const r = await contentList(kind.value, page.value);
    if (generation !== loadGeneration) return;
    items.value = r.items; total.value = r.total;
  } catch (e) {
    if (generation === loadGeneration) error.value = msg(e);
  } finally {
    if (generation === loadGeneration) loading.value = false;
  }
}
function changeKind() { page.value = 1; items.value = []; total.value = 0; void load(); }
function edit(row?: Content) {
  if (saving.value) return;
  Object.assign(form, { id: row?.id ?? 0, title: row?.title ?? '', targetUrl: row?.targetUrl ?? '',
    category: row?.category ?? 'anime', sourceNote: row?.sourceNote ?? '', deviceIds: [...(row?.deviceIds ?? [])], sort: row?.sort ?? 0, enabled: row?.enabled ?? false });
  file = null; if (fileInput.value) fileInput.value.value = ''; dialogError.value = ''; open.value = true;
}
function selectFile(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  const picked = event.target.files?.[0] ?? null;
  if (picked && picked.size > 10 * 1024 * 1024) {
    event.target.value = '';
    file = null;
    dialogError.value = '展示图片不能超过 10MB';
    return;
  }
  file = picked;
  if (dialogError.value === '展示图片不能超过 10MB') dialogError.value = '';
}
async function save() {
  if (saving.value) return;
  const saveKind = kind.value;
  if (!form.title || (saveKind === 'online' ? !form.targetUrl : !form.sourceNote)) { dialogError.value = '请填写名称和必填内容'; return; }
  saving.value = true; dialogError.value = '';
  let contentSaved = false;
  let saved = false;
  try {
    const payload = { title: form.title, sort: form.sort, enabled: form.enabled, deviceIds: form.deviceIds,
      ...(saveKind === 'online' ? { targetUrl: form.targetUrl } : { category: form.category, sourceNote: form.sourceNote }) };
    const item = await saveContent(saveKind, payload, form.id || undefined);
    form.id = item.id;
    contentSaved = true;
    if (file) {
      const data = new FormData(); data.append('file', file);
      await api(`${contentPath(saveKind)}/${item.id}/image`, { method: 'POST', body: data });
    }
    saved = true;
    open.value = false; ElMessage.success('已保存');
  } catch (e) {
    dialogError.value = msg(e);
    if (contentSaved) void load();
  }
  finally { saving.value = false; }
  if (saved) await load();
}
onMounted(async () => {
  await load();
  try { devices.value = await loadDevices(); } catch (e) { error.value = msg(e); }
});
</script>
<style scoped>
.content-thumb { width: 64px; height: 80px; background: #f3f3f5; border-radius: 6px; }
.content-settings { display: flex; gap: 32px; flex-wrap: wrap; }
.el-select { width: 100%; }
.el-pagination { margin-top: 20px; }
.el-alert { margin: 12px 0; }
.content-cards { display: none; }
@media (max-width: 768px) {
  .content-table { display: none; }
  .content-cards { display: grid; gap: 12px; min-height: 88px; }
  .content-card {
    min-width: 0;
    padding: 16px;
    border: 1px solid var(--glass-edge);
    border-radius: 12px;
    background: var(--glass-bg-strong);
    box-shadow: var(--glass-shadow);
  }
  .content-card-main { display: flex; align-items: flex-start; gap: 14px; min-width: 0; }
  .content-card-thumb {
    flex: 0 0 72px;
    width: 72px;
    height: 90px;
    border-radius: 8px;
    background: var(--el-fill-color-light);
  }
  .content-card-placeholder {
    display: grid;
    place-items: center;
    color: var(--el-text-color-secondary);
    font-size: 12px;
  }
  .content-card-copy { min-width: 0; flex: 1; }
  .content-card-title { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
  .content-card-title h3 {
    margin: 0;
    min-width: 0;
    font-size: 16px;
    line-height: 1.45;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .content-card-title .el-tag { flex: none; }
  .content-card dl { display: grid; gap: 8px; margin: 14px 0 0; }
  .content-card dl > div { display: grid; grid-template-columns: 56px minmax(0, 1fr); gap: 10px; }
  .content-card dt { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.5; }
  .content-card dd { margin: 0; font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; }
  .content-card-actions { margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--glass-hairline); }
  .content-card-actions .el-button { width: 100%; min-height: 44px; margin: 0; }
  .el-pagination { justify-content: center; flex-wrap: wrap; gap: 8px; }
}
@media (max-width: 600px) {
  .page-head { align-items: stretch; }
  .page-head .el-radio-group { display: flex; width: 100%; }
  .page-head .el-radio-button { flex: 1; }
  .page-head .el-radio-button :deep(.el-radio-button__inner) { width: 100%; }
  .page-head > div:last-child { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); width: 100%; gap: 8px; }
  .page-head > div:last-child .el-button { width: 100%; min-height: 44px; margin: 0; }
  .content-settings { gap: 16px; }
}
</style>
