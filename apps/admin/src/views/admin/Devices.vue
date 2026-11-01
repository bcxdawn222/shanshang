<template>
  <div>
    <div class="page-head">
      <span class="muted">新设备开机后屏幕上会显示 8 位设备码，录入后才能试穿</span>
    </div>
    <div class="page-head">
      <div class="filters">
        <el-radio-group v-model="status" aria-label="设备状态">
          <el-radio-button v-for="o in STATUS_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</el-radio-button>
        </el-radio-group>
        <el-radio-group v-model="online" aria-label="在线状态">
          <el-radio-button v-for="o in ONLINE_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</el-radio-button>
        </el-radio-group>
        <!-- 统计按全量设备算，不受筛选影响 -->
        <span class="muted stats" aria-live="polite">共 {{ stats.total }} 台 · 在线 {{ stats.online }} 台 · 待绑定 {{ stats.pending }} 台</span>
      </div>
      <div class="head-actions">
        <el-input
          v-model="keyword"
          class="search"
          clearable
          :prefix-icon="Search"
          placeholder="设备码 / 名称 / 摆放地点"
          aria-label="设备码 / 名称 / 摆放地点"
        />
        <el-button @click="load">刷新</el-button>
        <el-button type="primary" @click="openBind()">绑定设备</el-button>
      </div>
    </div>

    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load" />
    <el-table v-else v-loading="loading" :data="filtered" border stripe>
      <template #empty>
        <el-empty :image-size="80" :description="emptyText('暂无设备')" />
      </template>
      <el-table-column prop="code" label="设备码" width="120">
        <template #default="{ row }"><code>{{ row.code }}</code></template>
      </el-table-column>
      <el-table-column label="名称" min-width="120">
        <template #default="{ row }">{{ row.name || '-' }}</template>
      </el-table-column>
      <el-table-column label="摆放地点" min-width="140">
        <template #default="{ row }">{{ row.location || '-' }}</template>
      </el-table-column>
      <el-table-column label="状态" width="90" align="center">
        <template #default="{ row }">
          <el-tag :type="STATUS_TAG[row.status]">{{ row.status === 'pending' ? '待绑定' : STATUS_TEXT[row.status] }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="在线" width="80" align="center">
        <template #default="{ row }">
          <el-tag :type="row.online ? 'success' : 'info'" effect="dark" size="small">{{ row.online ? '在线' : '离线' }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="背景" width="80" align="center">
        <template #default="{ row }">{{ BG_TEXT[row.background] || BG_TEXT.black }}</template>
      </el-table-column>
      <el-table-column prop="lastSeenAt" label="最后在线" width="160" align="center" class-name="num" sortable>
        <template #default="{ row }">{{ fmtTime(row.lastSeenAt) }}</template>
      </el-table-column>
      <el-table-column prop="boundAt" label="绑定时间" width="160" align="center" class-name="num" sortable>
        <template #default="{ row }">{{ fmtTime(row.boundAt) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="180" fixed="right">
        <template #default="{ row }">
          <el-button v-if="row.status === 'pending'" link type="primary" @click="openBind(row)">绑定</el-button>
          <el-button v-if="row.boundAt" link @click="openEdit(row)">编辑</el-button>
          <el-button v-if="row.status === 'disabled'" link type="primary" @click="toggle(row, 'enable')">启用</el-button>
          <!-- 破坏性操作统一放最后、红色 -->
          <el-button v-if="row.status !== 'disabled'" link type="danger" @click="toggle(row, 'disable')">停用</el-button>
          <el-button v-if="row.status === 'pending'" link type="danger" :loading="removing === row.id" :disabled="!!removing" @click="remove(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog v-model="dialog.open" :title="dialog.mode === 'bind' ? '绑定设备' : '编辑设备'" width="520px">
      <el-form ref="formRef" :model="dialog.form" :rules="rules" label-width="80px" @submit.prevent="submit">
        <el-form-item v-if="dialog.mode === 'bind'" label="设备码" prop="code">
          <el-input v-model.trim="dialog.form.code" maxlength="8" placeholder="屏幕上显示的 8 位码" style="text-transform: uppercase" />
        </el-form-item>
        <el-form-item label="名称" prop="name">
          <el-input v-model.trim="dialog.form.name" maxlength="40" placeholder="如：万达 1F 中庭 1 号机" />
        </el-form-item>
        <el-form-item label="摆放地点" prop="location">
          <el-input v-model.trim="dialog.form.location" maxlength="60" />
        </el-form-item>
        <el-form-item v-if="dialog.mode === 'edit'" label="背景" prop="background">
          <el-radio-group v-model="dialog.form.background">
            <el-radio value="black">黑色</el-radio>
            <el-radio value="white">白色</el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialog.open = false">取消</el-button>
        <el-button type="primary" :loading="dialog.saving" @click="submit">确定</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { Search } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '../../api.js';
import LoadError from '../../components/LoadError.vue';
import { useListQuery } from '../../composables/useListQuery.js';
import { STATUS_TAG, STATUS_TEXT, fmtTime } from '../../store.js';

const BG_TEXT = { black: '黑色', white: '白色' };
const STATUS_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'pending', label: '待绑定' },
  { value: 'bound', label: '已绑定' },
  { value: 'disabled', label: '已停用' },
];
const ONLINE_OPTIONS = [
  { value: '', label: '不限' },
  { value: 'online', label: '在线' },
  { value: 'offline', label: '离线' },
];
const items = ref([]);
// 状态 / 在线筛选：全量数据前端本地过滤；在线标记由服务端按 ONLINE_WINDOW_MS 算好
const status = ref('');
const online = ref('');
const scoped = computed(() =>
  items.value.filter(
    (d) => (!status.value || d.status === status.value) && (!online.value || d.online === (online.value === 'online')),
  ),
);
// 本地搜索；关键字和筛选项同步到 URL
const { keyword, filtered, emptyText: kwEmptyText } = useListQuery(scoped, ['code', 'name', 'location'], {
  status: { ref: status, values: STATUS_OPTIONS.map((o) => o.value) },
  online: { ref: online, values: ONLINE_OPTIONS.map((o) => o.value) },
});
// 有筛选项但没搜索词时，空状态提示不是“暂无设备”
const emptyText = (fallback) =>
  kwEmptyText(items.value.length && (status.value || online.value) ? '没有符合筛选条件的设备' : fallback);
// 工具栏统计按全量设备算，不受筛选影响
const stats = computed(() => ({
  total: items.value.length,
  online: items.value.filter((d) => d.online).length,
  pending: items.value.filter((d) => d.status === 'pending').length,
}));
const loading = ref(false);
// 列表加载失败的原因；非空时表格位置显示 LoadError
const loadError = ref('');
const formRef = ref();
const dialog = reactive({ open: false, mode: 'bind', id: null, saving: false, form: { code: '', name: '', location: '', background: 'black' } });

const rules = {
  code: [{ required: true, pattern: /^[A-Za-z0-9]{8}$/, message: '设备码为 8 位字母或数字', trigger: 'blur' }],
  name: [{ required: true, message: '请填写名称', trigger: 'blur' }],
};

async function load() {
  loading.value = true;
  try {
    items.value = (await api('admin/devices')).items;
    loadError.value = '';
  } catch (e) {
    loadError.value = e.message || '加载失败';
  } finally {
    loading.value = false;
  }
}

function openBind(row) {
  Object.assign(dialog, { open: true, mode: 'bind', id: null, form: { code: row?.code ?? '', name: '', location: '', background: 'black' } });
}

function openEdit(row) {
  Object.assign(dialog, { open: true, mode: 'edit', id: row.id, form: { code: row.code, name: row.name, location: row.location, background: row.background || 'black' } });
}

async function submit() {
  if (!(await formRef.value.validate().catch(() => false))) return;
  dialog.saving = true;
  try {
    const { code, name, location, background } = dialog.form;
    if (dialog.mode === 'bind') {
      await api('admin/devices/bind', { method: 'POST', body: { code: code.toUpperCase(), name, location } });
    } else {
      await api(`admin/devices/${dialog.id}`, { method: 'PATCH', body: { name, location, background } });
    }
    ElMessage.success('已保存');
    dialog.open = false;
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    dialog.saving = false;
  }
}

async function toggle(row, action) {
  if (action === 'disable') {
    const ok = await ElMessageBox.confirm('停用后该设备立即不能试穿。', '停用设备', { type: 'warning' }).catch(() => false);
    if (!ok) return;
  }
  try {
    await api(`admin/devices/${row.id}/${action}`, { method: 'POST' });
    ElMessage.success(action === 'disable' ? '已停用' : '已启用');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

// 删除中的设备 id（防连点），null 表示空闲
const removing = ref(null);

// 清理待绑定设备（DVC-01）：服务端只允许删 pending
async function remove(row) {
  if (removing.value) return;
  const ok = await ElMessageBox.confirm(`确定删除待绑定设备 ${row.code}？设备重新开机会再次注册。`, '删除设备', {
    type: 'warning',
    confirmButtonText: '删除',
  }).catch(() => false);
  if (!ok) return;
  removing.value = row.id;
  try {
    await api(`admin/devices/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    removing.value = null;
  }
}

onMounted(load);
</script>

<style scoped>
.filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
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
</style>
