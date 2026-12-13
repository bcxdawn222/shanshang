<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Calendar, FolderOpened, Plus } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { api } from '../../api.js';
import type { Garment } from '../../merchandisingApi.ts';
import { at, errText, fmtDateTime } from '../../i18n';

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
  const when = date.value?.getTime();
  const now = Date.now();
  if (!when || when <= now) { ElMessage.warning(at('请选择未来的上新时间', 'Pick a future release time')); return null; }
  if (when > now + MAX_SCHEDULE_MS) { ElMessage.warning(at('上新时间须在未来一年内', 'The release time must be within the next year')); return null; }
  return when;
}
async function create() {
  if (saving.value) return;
  const when = validDate();
  if (!when) return;
  if (!garmentId.value) { ElMessage.warning(at('请选择仓库款式', 'Choose a warehouse item')); return; }
  await save(garmentId.value, when);
}
async function save(id: number, when: number | null) {
  if (saving.value) return;
  saving.value = true;
  try {
    await api(`merchant/garments/${id}/schedule`, { method: 'PATCH', body: { publishAt: when } });
    if (when !== null && garmentId.value === id) garmentId.value = undefined;
    ElMessage.success(when === null ? at('已取消计划', 'Plan cancelled') : at('定时上新已保存', 'Scheduled release saved'));
    emit('changed');
  } catch (error) { ElMessage.error(errText(error, '保存失败', 'Failed to save')); }
  finally { saving.value = false; }
}
function filePlan() { const when = validDate(); if (when) emit('files', when); }
function state(item: Garment) {
  if (item.scheduleState === 'cancelled') return at('已取消', 'Cancelled');
  if (item.scheduleState === 'published') return at('已发布', 'Published');
  if (item.status === 'rejected' || item.status === 'offline') return at('等待审核处理', 'Awaiting review action');
  if (item.status === 'reviewing') return at('等待审核完成', 'Awaiting review');
  return (item.publishAt ?? 0) <= Date.now() ? at('等待展示格位', 'Waiting for a display slot') : at('待上新', 'Scheduled');
}
</script>
<template>
  <section class="schedule-section">
    <h3><el-icon><Calendar /></el-icon>{{ at('定时上新计划', 'Scheduled Releases') }}</h3>
    <div class="schedule-form">
      <el-select v-model="garmentId" filterable clearable :placeholder="at('选择仓库款式', 'Choose a warehouse item')" :aria-label="at('上新款式', 'Item to release')">
        <el-option v-for="item in warehouse" :key="item.id" :label="item.title" :value="item.id" />
      </el-select>
      <el-date-picker v-model="date" type="datetime" :placeholder="at('上新时间', 'Release time')" :aria-label="at('上新时间', 'Release time')" :disabled-date="disabledDate" />
      <el-button :icon="Plus" type="primary" :loading="saving" @click="create">{{ at('新建定时任务', 'New Scheduled Release') }}</el-button>
      <el-button :icon="FolderOpened" @click="filePlan">{{ at('上新文件选择', 'Choose Files to Release') }}</el-button>
    </div>
    <el-table :data="tasks" max-height="320" :empty-text="at('当前分类暂无上新计划', 'No scheduled releases in this category')">
      <el-table-column prop="title" :label="at('款式', 'Item')" min-width="140" show-overflow-tooltip />
      <el-table-column :label="at('上新时间', 'Release Time')" min-width="170"><template #default="{ row }">{{ row.publishAt ? fmtDateTime(row.publishAt) : '—' }}</template></el-table-column>
      <el-table-column :label="at('状态', 'Status')" min-width="130"><template #default="{ row }">{{ state(row) }}</template></el-table-column>
      <el-table-column :label="at('操作', 'Action')" width="90"><template #default="{ row }">
        <el-button v-if="row.scheduleState === 'pending'" link type="danger" :disabled="saving" @click="save(row.id, null)">{{ at('取消', 'Cancel') }}</el-button>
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
