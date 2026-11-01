<template>
  <div>
    <div class="page-head">
      <el-radio-group v-model="status" @change="load">
        <el-radio-button value="">全部</el-radio-button>
        <el-radio-button value="pending">待审核</el-radio-button>
        <el-radio-button value="approved">已通过</el-radio-button>
        <el-radio-button value="rejected">已驳回</el-radio-button>
        <el-radio-button value="disabled">已停用</el-radio-button>
      </el-radio-group>
      <div class="head-actions">
        <el-input
          v-model="keyword"
          class="search"
          clearable
          :prefix-icon="Search"
          placeholder="用户名 / 品牌 / 联系方式 / 备注"
          aria-label="用户名 / 品牌 / 联系方式 / 备注"
        />
        <el-button @click="load">刷新</el-button>
      </div>
    </div>

    <!-- 批量操作：未勾选时禁用；状态不允许的条目由服务端跳过并返回原因 -->
    <div class="batch-bar">
      <span class="muted">已选 {{ selected.length }} 条</span>
      <el-button type="success" plain :disabled="batchDisabled" :loading="batchAction === 'approve'" @click="batch('approve')">批量通过</el-button>
      <el-button type="primary" plain :disabled="batchDisabled" :loading="batchAction === 'enable'" @click="batch('enable')">批量启用</el-button>
      <el-button type="danger" plain :disabled="batchDisabled" :loading="batchAction === 'disable'" @click="batch('disable')">批量停用</el-button>
      <el-button type="danger" plain :disabled="batchDisabled" :loading="batchAction === 'reject'" @click="batch('reject')">批量驳回</el-button>
    </div>

    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load" />
    <el-table v-else ref="tableRef" v-loading="loading" :data="filtered" border stripe @selection-change="(rows) => (selected = rows)">
      <template #empty>
        <el-empty :image-size="80" :description="emptyText('暂无商家')" />
      </template>
      <el-table-column type="selection" width="44" />
      <el-table-column prop="username" label="用户名" min-width="110" />
      <el-table-column label="品牌" min-width="130">
        <template #default="{ row }">{{ row.merchant.brandName }}</template>
      </el-table-column>
      <el-table-column label="联系方式" min-width="120">
        <template #default="{ row }">{{ row.merchant.contact || '-' }}</template>
      </el-table-column>
      <el-table-column prop="merchant.slotQuota" label="格位" width="80" align="right" class-name="num" sortable>
        <template #default="{ row }">{{ row.merchant.slotQuota }}</template>
      </el-table-column>
      <el-table-column label="状态" width="90" align="center">
        <template #default="{ row }">
          <el-tag :type="STATUS_TAG[row.status]">{{ STATUS_TEXT[row.status] }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="审核备注" min-width="140" show-overflow-tooltip>
        <template #default="{ row }">{{ row.merchant.reviewNote || '-' }}</template>
      </el-table-column>
      <el-table-column prop="createdAt" label="注册时间" width="160" align="center" class-name="num" sortable>
        <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="340" fixed="right">
        <template #default="{ row }">
          <!-- 操作进行中：当前按钮转圈，同一行其他按钮禁用，防止确认框前后连点重复提交 -->
          <template v-if="row.status === 'pending' || row.status === 'rejected'">
            <el-button link type="success" :loading="isBusy(row, 'approve')" :disabled="busyId === row.id" @click="approve(row)">通过</el-button>
          </template>
          <el-button v-if="row.status === 'disabled'" link type="primary" :loading="isBusy(row, 'enable')" :disabled="busyId === row.id" @click="enable(row)">启用</el-button>
          <el-button v-if="row.status === 'approved'" link type="primary" :loading="isBusy(row, 'addSlots')" :disabled="busyId === row.id" @click="addSlots(row)">加 5 格</el-button>
          <el-button link :loading="isBusy(row, 'resetPassword')" :disabled="busyId === row.id" @click="resetPassword(row)">重置密码</el-button>
          <!-- ACC-07：跳到数据统计并按该商家筛选 -->
          <el-button link type="primary" @click="viewStats(row)">数据</el-button>
          <!-- 破坏性操作统一放最后、红色 -->
          <el-button v-if="row.status !== 'disabled'" link type="danger" :loading="isBusy(row, 'disable')" :disabled="busyId === row.id" @click="disable(row)">停用</el-button>
          <el-button v-if="row.status === 'pending'" link type="danger" :loading="isBusy(row, 'reject')" :disabled="busyId === row.id" @click="reject(row)">驳回</el-button>
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<script setup>
import { Search } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../../api.js';
import LoadError from '../../components/LoadError.vue';
import { useListQuery } from '../../composables/useListQuery.js';
import { STATUS_TAG, STATUS_TEXT, fmtTime } from '../../store.js';

const status = ref('pending');
const items = ref([]);
// 本地搜索；status 与关键字同步到 URL，须在首次 load 前恢复
const { keyword, filtered, emptyText } = useListQuery(
  items,
  ['username', 'merchant.brandName', 'merchant.contact', 'merchant.reviewNote'],
  { status: { ref: status, values: ['', 'pending', 'approved', 'rejected', 'disabled'] } },
);
const loading = ref(false);
// 列表加载失败的原因；非空时表格位置显示 LoadError
const loadError = ref('');

// 按行记录进行中的操作：busyId 为行 id，busyAction 为具体按钮，确认框弹出到请求结束都算进行中
const busyId = ref(null);
const busyAction = ref('');
const isBusy = (row, key) => busyId.value === row.id && busyAction.value === key;

async function withBusy(row, key, fn) {
  if (busyId.value !== null) return;
  busyId.value = row.id;
  busyAction.value = key;
  try {
    await fn();
  } finally {
    busyId.value = null;
    busyAction.value = '';
  }
}

async function load() {
  loading.value = true;
  try {
    items.value = (await api('admin/merchants', { query: { status: status.value } })).items;
    loadError.value = '';
  } catch (e) {
    loadError.value = e.message || '加载失败';
  } finally {
    loading.value = false;
  }
}

async function act(row, action, okText, body) {
  try {
    await api(`admin/merchants/${row.id}/${action}`, { method: 'POST', body: body ?? {} });
    ElMessage.success(okText);
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

const approve = (row) =>
  withBusy(row, 'approve', async () => {
    const res = await ElMessageBox.prompt(`通过「${row.merchant.brandName}」的入驻申请？通过后默认 18 个服饰格。`, '审核通过', {
      inputPlaceholder: '备注（选填）',
      inputValidator: (v) => (v ?? '').length <= 200 || '备注最多 200 字',
    }).catch(() => null);
    if (res) await act(row, 'approve', '已通过', { note: res.value ?? '' });
  });

const reject = (row) =>
  withBusy(row, 'reject', async () => {
    const res = await ElMessageBox.prompt(`驳回「${row.merchant.brandName}」，原因会展示给商家。`, '驳回', {
      inputPlaceholder: '驳回原因（必填）',
      inputValidator: (v) => (v && v.trim() && v.length <= 200) || '请填写原因（200 字以内）',
      confirmButtonClass: 'el-button--danger',
    }).catch(() => null);
    if (res) await act(row, 'reject', '已驳回', { note: res.value.trim() });
  });

const disable = (row) =>
  withBusy(row, 'disable', async () => {
    const ok = await ElMessageBox.confirm(
      `停用后「${row.merchant.brandName}」将无法登录，已登录的会话立即失效。`,
      '停用商家',
      { type: 'warning' },
    ).catch(() => false);
    if (ok) await act(row, 'disable', '已停用');
  });

const enable = (row) => withBusy(row, 'enable', () => act(row, 'enable', '已启用'));

const addSlots = (row) =>
  withBusy(row, 'addSlots', async () => {
    const ok = await ElMessageBox.confirm(
      `给「${row.merchant.brandName}」增加 5 个服饰格（当前 ${row.merchant.slotQuota} 格）？`,
      '加格',
      { type: 'info' },
    ).catch(() => false);
    if (!ok) return;
    try {
      const { slots } = await api(`admin/merchants/${row.id}/add-slots`, { method: 'POST' });
      ElMessage.success(`已加格，现在共 ${slots.quota} 格（已用 ${slots.used}）`);
      await load();
    } catch (e) {
      ElMessage.error(e.message);
    }
  });

const resetPassword = (row) =>
  withBusy(row, 'resetPassword', async () => {
    const ok = await ElMessageBox.confirm(`重置「${row.username}」的密码？对方所有登录会话会立即失效。`, '重置密码', {
      type: 'warning',
    }).catch(() => false);
    if (!ok) return;
    try {
      const { temporaryPassword } = await api(`admin/merchants/${row.id}/reset-password`, { method: 'POST' });
      // 临时密码只显示这一次，服务端不保存明文
      await ElMessageBox.alert(`临时密码：${temporaryPassword}\n\n只显示这一次，请转告商家登录后立即修改。`, '已重置', {
        confirmButtonText: '我已记下',
      });
    } catch (e) {
      ElMessage.error(e.message);
    }
  });

const router = useRouter();
const viewStats = (row) => router.push({ path: '/admin/stats', query: { merchantId: row.id } });

// ---------- 批量操作 ----------
const tableRef = ref(null);
const selected = ref([]);
// 进行中的批量动作（含确认框阶段）；与单行 busyId 互斥
const batchAction = ref('');
const batchDisabled = computed(() => !selected.value.length || batchAction.value !== '' || busyId.value !== null);
const BATCH_TEXT = { approve: '通过', reject: '驳回', disable: '停用', enable: '启用' };

async function batch(action) {
  if (batchDisabled.value) return;
  const ids = selected.value.map((m) => m.id);
  batchAction.value = action;
  try {
    let note;
    if (action === 'reject') {
      const res = await ElMessageBox.prompt(`批量驳回 ${ids.length} 个商家，原因会展示给商家。`, '批量驳回', {
        inputPlaceholder: '驳回原因（必填）',
        inputValidator: (v) => (v && v.trim() && v.length <= 200) || '请填写原因（200 字以内）',
        confirmButtonClass: 'el-button--danger',
      }).catch(() => null);
      if (!res) return;
      note = res.value.trim();
    } else {
      const tip = action === 'disable' ? '，停用后无法登录、已登录会话立即失效' : '';
      const ok = await ElMessageBox.confirm(`将选中的 ${ids.length} 个商家批量${BATCH_TEXT[action]}${tip}？`, `批量${BATCH_TEXT[action]}`, {
        type: action === 'disable' ? 'warning' : 'info',
      }).catch(() => false);
      if (!ok) return;
    }
    const r = await api('admin/merchants/batch', { method: 'POST', body: { ids, action, ...(note ? { note } : {}) } });
    const text = `${BATCH_TEXT[action]}成功 ${r.ok.length} 条，跳过 ${r.skipped.length} 条`;
    if (r.skipped.length) {
      const detail = r.skipped.slice(0, 3).map((s) => `#${s.id} ${s.reason}`).join('；');
      ElMessage.warning(`${text}：${detail}${r.skipped.length > 3 ? '…' : ''}`);
    } else {
      ElMessage.success(text);
    }
    tableRef.value?.clearSelection();
    selected.value = [];
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    batchAction.value = '';
  }
}

onMounted(load);
</script>

<style scoped>
.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
.search {
  width: 240px;
}
.batch-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}
/* 间距统一交给 gap，去掉 Element Plus 相邻按钮的默认左外边距 */
.head-actions .el-button + .el-button,
.batch-bar .el-button + .el-button {
  margin-left: 0;
}
/* 数字、时间列等宽数字，便于纵向比对 */
:deep(.num) {
  font-variant-numeric: tabular-nums;
}
@media (max-width: 768px) {
  .head-actions,
  .search {
    width: 100%;
  }
}
</style>
