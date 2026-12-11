<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Calendar, FolderOpened, Plus } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { api } from '../../api.js';
import type { Garment } from '../../merchandisingApi.ts';

const props = defineProps<{ items: Garment[]; collectionLabel: string }>();
const emit = defineEmits<{ changed: []; files: [at: number] }>();
const garmentId = ref<number>();
const date = ref<Date>();
const saving = ref(false);
const warehouse = computed(() => props.items.filter(item => item.placement === 'warehouse' && item.scheduleState !== 'pending'));
watch(warehouse, (list) => {
  if (garmentId.value !== undefined && !list.some(item => item.id === garmentId.value)) {
    garmentId.value = undefined;
  }
});
const tasks = computed(() => props.items.filter(item => item.scheduleState !== 'none')
  .sort((a, b) => (b.publishAt ?? 0) - (a.publishAt ?? 0)));
const MAX_SCHEDULE_MS = 366 * 86400000;
const disabledDate = (value: Date) => {
  const ms = value.getTime();
  const now = Date.now();
  return ms < now - 86400000 || ms > now + MAX_SCHEDULE_MS;
};
function validDate(): number | null {
  const at = date.value?.getTime();
  const now = Date.now();
  if (!at || at <= now) { ElMessage.warning('请选择未来的上新时间'); return null; }
  if (at > now + MAX_SCHEDULE_MS) { ElMessage.warning('上新时间须在未来一年内'); return null; }
  return at;
}
async function create() {
  if (saving.value) return;
  const at = validDate();
  if (!at) return;
  if (!garmentId.value) { ElMessage.warning('请选择仓库款式'); return; }
  await save(garmentId.value, at);
}
async function save(id: number, at: number | null) {
  if (saving.value) return;
  saving.value = true;
  try {
    await api(`merchant/garments/${id}/schedule`, { method: 'PATCH', body: { publishAt: at } });
    if (at !== null && garmentId.value === id) garmentId.value = undefined;
    ElMessage.success(at === null ? '已取消计划' : '定时上新已保存');
    emit('changed');
  } catch (error) { ElMessage.error(error instanceof Error ? error.message : '保存失败'); }
  finally { saving.value = false; }
}
function filePlan() { const at = validDate(); if (at) emit('files', at); }
function state(item: Garment) {
  if (item.scheduleState === 'cancelled') return '已取消';
  if (item.scheduleState === 'published') return '已发布';
  if (item.status === 'rejected' || item.status === 'offline') return '等待审核处理';
  if (item.status === 'reviewing') return '等待审核完成';
  return (item.publishAt ?? 0) <= Date.now() ? '等待展示格位' : '待上新';
}
</script>
<template>
  <section class="schedule-section">
    <h3><el-icon><Calendar /></el-icon>定时上新计划</h3>
    <div class="schedule-form">
      <el-select v-model="garmentId" filterable clearable placeholder="选择仓库款式" aria-label="上新款式">
        <el-option v-for="item in warehouse" :key="item.id" :label="item.title" :value="item.id" />
      </el-select>
      <el-date-picker v-model="date" type="datetime" placeholder="上新时间" aria-label="上新时间" :disabled-date="disabledDate" />
      <el-button :icon="Plus" type="primary" :loading="saving" @click="create">新建定时任务</el-button>
      <el-button :icon="FolderOpened" @click="filePlan">上新文件选择</el-button>
    </div>
    <el-table :data="tasks" max-height="320" empty-text="当前分类暂无上新计划">
      <el-table-column prop="title" label="款式" min-width="140" show-overflow-tooltip />
      <el-table-column label="上新时间" min-width="170"><template #default="{ row }">{{ row.publishAt ? new Date(row.publishAt).toLocaleString('zh-CN') : '—' }}</template></el-table-column>
      <el-table-column label="状态" min-width="130"><template #default="{ row }">{{ state(row) }}</template></el-table-column>
      <el-table-column label="操作" width="90"><template #default="{ row }">
        <el-button v-if="row.scheduleState === 'pending'" link type="danger" :disabled="saving" @click="save(row.id, null)">取消</el-button>
      </template></el-table-column>
    </el-table>
  </section>
</template>
<style scoped>
.schedule-section { border-top: 1px solid var(--glass-edge); padding-top: 24px; min-width: 0; }
h3 { display: flex; align-items: center; gap: 8px; font-size: 16px; font-weight: 500; margin: 0 0 20px; }
.schedule-form { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-bottom: 20px; }
.schedule-form .el-select { width: 200px; }.schedule-form .el-button { margin: 0; }
@media(max-width: 600px) { .schedule-form .el-select,.schedule-form :deep(.el-date-editor) { width: 100%; min-width: 0; } .schedule-form .el-button { white-space: normal; min-height: 40px; } }
</style>
