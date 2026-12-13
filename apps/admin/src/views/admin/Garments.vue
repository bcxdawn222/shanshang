<template>
  <div>
    <div class="page-head">
      <el-radio-group v-model="status">
        <el-radio-button value="requested">提前通过申请</el-radio-button>
        <el-radio-button value="reviewing">审核期</el-radio-button>
        <el-radio-button value="ready">已上架</el-radio-button>
        <el-radio-button value="rejected">已驳回</el-radio-button>
        <el-radio-button value="offline">已下架</el-radio-button>
        <el-radio-button value="">全部</el-radio-button>
      </el-radio-group>
      <div class="head-actions">
        <el-input
          v-model="keyword"
          class="search"
          clearable
          :prefix-icon="Search"
          placeholder="商家 / 名称 / 品类 / 颜色 / 场景"
          aria-label="商家 / 名称 / 品类 / 颜色 / 场景"
        />
        <el-button @click="load">刷新</el-button>
        <el-button type="primary" @click="openCreate">新增服饰</el-button>
      </div>
    </div>
    <!-- 分门别类：性别页签 + 商家、品类筛选（本地筛选，数量随当前状态页签变化） -->
    <div class="filter-bar">
      <el-radio-group v-model="genderTab" size="small">
        <el-radio-button value="">全部（{{ countBy(() => true) }}）</el-radio-button>
        <el-radio-button v-for="(label, key) in GENDER_TABS" :key="key" :value="key">{{ label }}（{{ countBy((g) => g.gender === key) }}）</el-radio-button>
      </el-radio-group>
      <el-select v-model="merchantFilter" clearable filterable placeholder="全部商家" aria-label="按商家筛选" class="filter">
        <el-option v-for="m in merchantOptions" :key="m.id" :label="`${m.name}（${m.count}）`" :value="m.id" />
      </el-select>
      <el-select v-model="categoryFilter" clearable placeholder="全部品类" aria-label="按品类筛选" class="filter">
        <el-option v-for="d in dicts.category" :key="d.id" :label="d.name" :value="d.id" />
      </el-select>
      <el-select v-model="chartFilter" clearable placeholder="尺码表：全部" aria-label="按尺码表筛选" class="filter">
        <el-option value="missing" :label="`未挂尺码表（${chartCount(false)}）`" />
        <el-option value="linked" :label="`已挂尺码表（${chartCount(true)}）`" />
      </el-select>
    </div>
    <!-- 批量操作：未勾选时禁用；逐条处理，结果按成功/失败条数提示 -->
    <div class="batch-bar">
      <span class="muted">已选 {{ selected.length }} 条</span>
      <el-button type="success" plain :disabled="batchDisabled" :loading="batchAction === 'approve'" @click="batch('approve')">批量通过</el-button>
      <el-button type="warning" plain :disabled="batchDisabled" :loading="batchAction === 'offline'" @click="batch('offline')">批量下架</el-button>
      <el-button type="danger" plain :disabled="batchDisabled" :loading="batchAction === 'reject'" @click="batch('reject')">批量驳回</el-button>
      <el-button type="danger" plain :icon="Delete" :disabled="batchDisabled" :loading="batchAction === 'delete'" @click="batch('delete')">批量删除</el-button>
    </div>
    <p class="muted intro">商户提交的提前申请可在此批量通过或驳回；未提前处理的服饰仍按原训练时间自动完成。</p>

    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load" />
    <el-table ref="tableRef" v-else v-loading="loading" :data="shown" border stripe @selection-change="(rows) => (selected = rows)">
      <template #empty>
        <el-empty :image-size="80" :description="emptyText('暂无服饰')" />
      </template>
      <el-table-column type="selection" width="44" />
      <el-table-column label="展示图 / 识别图" width="160">
        <template #default="{ row }">
          <el-image
            :src="mediaUrl(row.imagePath)"
            :preview-src-list="[mediaUrl(row.imagePath)]"
            preview-teleported
            loading="lazy"
            fit="cover"
            class="thumb"
            :alt="row.title"
          />
          <el-image v-if="row.tryonReferencePath" :src="mediaUrl(row.tryonReferencePath)"
            :preview-src-list="[mediaUrl(row.imagePath), mediaUrl(row.tryonReferencePath)]" :initial-index="1"
            preview-teleported loading="lazy" fit="contain" class="thumb" alt="识别图" />
        </template>
      </el-table-column>
      <el-table-column label="提前申请" width="165" align="center">
        <template #default="{ row }">
          <template v-if="row.status === 'reviewing' && row.advanceReviewRequestedAt !== null">
            <el-tag size="small" type="warning">已申请</el-tag>
            <div class="muted">{{ fmtTime(row.advanceReviewRequestedAt) }}</div>
          </template>
          <span v-else class="muted">-</span>
        </template>
      </el-table-column>
      <el-table-column prop="brandName" label="商家" min-width="110" />
      <el-table-column prop="title" label="名称" min-width="140" show-overflow-tooltip />
      <el-table-column label="标签" min-width="200">
        <template #default="{ row }">
          {{ GENDER[row.gender] }} · {{ SET_TYPE[row.setType] }} · {{ row.category }} · {{ row.color }}
          <div v-if="row.scenes.length" class="muted">{{ row.scenes.join('、') }}</div>
          <el-tag v-if="row.sizeChartId === null" size="small" type="warning" disable-transitions>未挂尺码表</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="110" align="center">
        <template #default="{ row }">
          <el-tag :type="TAG[row.status]">{{ statusText(row) }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="availableAt" label="上架时间" width="160" align="center" class-name="num" sortable>
        <template #default="{ row }">{{ fmtTime(row.availableAt) }}</template>
      </el-table-column>
      <el-table-column label="试穿图" width="90" align="center">
        <template #default="{ row }">
          <el-tooltip :content="row.renderReady ? '已同步到实时试穿引擎' : '待同步，设备首次试穿时自动准备'" placement="top">
            <el-tag :type="row.renderReady ? 'success' : 'info'" size="small">{{ row.renderReady ? '已就绪' : '待准备' }}</el-tag>
          </el-tooltip>
        </template>
      </el-table-column>
      <el-table-column label="备注" min-width="120" show-overflow-tooltip>
        <template #default="{ row }">{{ row.reviewNote || '-' }}</template>
      </el-table-column>
      <el-table-column label="操作" width="255" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" :disabled="busyId !== null || batchAction !== ''" @click="openEdit(row)">编辑</el-button>
          <!-- 操作进行中：当前按钮转圈，所有行动作与批量操作互斥，防止确认框前后连点重复提交 -->
          <el-button v-if="canApprove(row)" link type="success" :loading="isBusy(row, 'approve')" :disabled="busyId !== null || batchAction !== ''" @click="approve(row)">
            {{ row.status === 'reviewing' ? '提前通过' : '恢复上架' }}
          </el-button>
          <el-button v-if="row.status === 'reviewing' || row.status === 'ready'" link type="warning" :loading="isBusy(row, 'offline')" :disabled="busyId !== null || batchAction !== ''" @click="offline(row)">下架</el-button>
          <!-- 破坏性操作统一放最后、红色 -->
          <el-button v-if="row.status === 'reviewing' || row.status === 'ready'" link type="danger" :loading="isBusy(row, 'reject')" :disabled="busyId !== null || batchAction !== ''" @click="reject(row)">驳回</el-button>
          <el-button link type="danger" :icon="Delete" :loading="isBusy(row, 'delete')" :disabled="busyId !== null || batchAction !== ''"
            :aria-label="`删除${row.title}`" title="删除服饰" @click="remove(row)" />
        </template>
      </el-table-column>
    </el-table>
    <AdminGarmentDialog v-model="dialogOpen" :garment="editingRow" :merchants="merchants" :dicts="dicts" @saved="load" />
  </div>
</template>

<script setup>
import { Delete, Search } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { computed, onMounted, ref, watch } from 'vue';
import { api, mediaUrl } from '../../api.js';
import LoadError from '../../components/LoadError.vue';
import AdminGarmentDialog from '../../components/garments/AdminGarmentDialog.vue';
import { getDictionaries } from '../../merchandisingApi.ts';
import { useListQuery } from '../../composables/useListQuery.js';
import { fmtTime } from '../../store.js';
import { idOrEmpty, remember } from '../../composables/useRemember';

const GENDER = { female: '女', male: '男', kid: '童' };
const SET_TYPE = { suit: '套装', single: '单品' };
const TAG = { reviewing: 'warning', ready: 'success', rejected: 'danger', offline: 'info' };

const status = ref('reviewing');
const items = ref([]);
// 本地搜索；status 与关键字同步到 URL，须在首次 load 前恢复
const { keyword, filtered, emptyText } = useListQuery(
  items,
  ['brandName', 'title', 'category', 'color', 'scenes', 'reviewNote', (g) => GENDER[g.gender], (g) => SET_TYPE[g.setType]],
  { status: { ref: status, values: ['requested', 'reviewing', 'ready', 'rejected', 'offline', ''] } },
);
// ---------- 分门别类筛选 ----------
const GENDER_TABS = { female: '女装', male: '男装', kid: '童装' };
const genderTab = remember('admin.garments.gender', ref(''), ['', 'female', 'male', 'kid']);
const merchantFilter = remember('admin.garments.merchant', ref(null), idOrEmpty);
const categoryFilter = remember('admin.garments.category', ref(null), idOrEmpty);
// 尺码表：'' 全部；missing 未挂；linked 已挂（没挂的衣服体态识别推荐不了尺码）
const chartFilter = remember('admin.garments.chart', ref(''), ['', 'missing', 'linked']);
const hasChart = (g) => g.sizeChartId !== null && g.sizeChartId !== undefined;
const chartCount = (linked) => filtered.value.filter((g) => hasChart(g) === linked).length;
// 关键字过滤后，再按商家、品类、尺码表过滤；性别页签的数量基于这一步
const preGender = computed(() => filtered.value.filter((g) =>
  (merchantFilter.value === null || merchantFilter.value === '' || g.merchantId === merchantFilter.value) &&
  (categoryFilter.value === null || categoryFilter.value === '' || g.categoryId === categoryFilter.value) &&
  (!chartFilter.value || hasChart(g) === (chartFilter.value === 'linked'))));
const shown = computed(() => preGender.value.filter((g) => !genderTab.value || g.gender === genderTab.value));
const countBy = (fn) => preGender.value.filter(fn).length;
const merchantOptions = computed(() => {
  const map = new Map();
  for (const g of items.value) {
    const m = map.get(g.merchantId) ?? { id: g.merchantId, name: g.brandName, count: 0 };
    m.count += 1;
    map.set(g.merchantId, m);
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
});

// ---------- 新增 / 编辑 ----------
const dicts = ref({ genders: {}, setTypes: {}, category: [], color: [], scene: [] });
const merchants = ref([]);
const dialogOpen = ref(false);
const editingRow = ref(null);
async function loadOptions() {
  try {
    const [d, m] = await Promise.all([getDictionaries(), api('admin/merchants', { query: { status: 'approved' } })]);
    dicts.value = d;
    merchants.value = m.items;
  } catch (e) {
    ElMessage.error(e.message || '加载选项失败');
  }
}
async function openCreate() {
  if (!merchants.value.length) await loadOptions();
  editingRow.value = null;
  dialogOpen.value = true;
}
async function openEdit(row) {
  if (!dicts.value.category.length) await loadOptions();
  editingRow.value = row;
  dialogOpen.value = true;
}

watch(status, () => {
  selected.value = [];
  tableRef.value?.clearSelection();
  void load();
});
const loading = ref(false);
// 列表加载失败的原因；非空时表格位置显示 LoadError
const loadError = ref('');

function statusText(g) {
  if (g.status === 'reviewing') return '审核期';
  if (g.status === 'ready') return '已上架';
  if (g.status === 'rejected') return '已驳回';
  return g.offlineBy === 'admin' ? '平台下架' : '商家下架';
}

const canApprove = (g) => g.status === 'reviewing' || g.status === 'rejected' || (g.status === 'offline' && g.offlineBy === 'admin');

let loadSeq = 0;
async function load() {
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const res = await api('admin/garments', { query: {
      status: status.value === 'requested' ? 'reviewing' : status.value,
      ...(status.value === 'requested' ? { advanceRequested: true } : {}),
    } });
    if (seq !== loadSeq) return;
    items.value = res.items;
    selected.value = [];
    tableRef.value?.clearSelection();
    loadError.value = '';
  } catch (e) {
    if (seq === loadSeq) loadError.value = e.message || '加载失败';
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

async function act(row, action, okText, body = {}) {
  try {
    await api(`admin/garments/${row.id}${action === 'delete' ? '' : `/${action}`}`,
      action === 'delete' ? { method: 'DELETE' } : { method: 'POST', body });
    ElMessage.success(okText);
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

// 按行记录进行中的操作：busyId 为行 id，busyAction 为具体按钮，确认框弹出到请求结束都算进行中
const busyId = ref(null);
const busyAction = ref('');
const isBusy = (row, key) => busyId.value === row.id && busyAction.value === key;

async function withBusy(row, key, fn) {
  if (busyId.value !== null || batchAction.value !== '') return;
  busyId.value = row.id;
  busyAction.value = key;
  try {
    await fn();
  } finally {
    busyId.value = null;
    busyAction.value = '';
  }
}

const approve = (row) =>
  withBusy(row, 'approve', async () => {
    const ok = await ElMessageBox.confirm(`通过「${row.brandName}」的「${row.title}」？展示区立即可用，仓库仍按原上新安排。`, '通过', { type: 'info' }).catch(() => false);
    if (ok) await act(row, 'approve', '已上架');
  });

const reject = (row) =>
  withBusy(row, 'reject', async () => {
    const res = await ElMessageBox.prompt(`驳回「${row.title}」，原因会展示给商家。`, '驳回', {
      inputPlaceholder: '驳回原因（必填）',
      inputValidator: (v) => (v && v.trim() && v.length <= 200) || '请填写原因（200 字以内）',
      confirmButtonClass: 'el-button--danger',
    }).catch(() => null);
    if (res) await act(row, 'reject', '已驳回', { note: res.value.trim() });
  });

const offline = (row) =>
  withBusy(row, 'offline', async () => {
    const ok = await ElMessageBox.confirm(`下架「${row.title}」？平台下架后商家不能自行恢复。`, '下架', { type: 'warning' }).catch(() => false);
    if (ok) await act(row, 'offline', '已下架');
  });
const remove = row => withBusy(row, 'delete', async () => {
  const confirmed = await ElMessageBox.confirm(`删除「${row.title}」及图片？无法恢复。`,
    '删除服饰', { type: 'warning' }).catch(() => false);
  if (confirmed) await act(row, 'delete', '已删除');
});

// ---------- 批量操作 ----------
const tableRef = ref(null);
const selected = ref([]);
// 进行中的批量动作（含确认框阶段）；与单行 busyId 互斥
const batchAction = ref('');
const batchDisabled = computed(() => !selected.value.length || loading.value || !!loadError.value || batchAction.value !== '' || busyId.value !== null);
const BATCH_TEXT = { approve: '通过', reject: '驳回', offline: '下架', delete: '删除' };

async function batch(action) {
  if (batchDisabled.value) return;
  const ids = selected.value.map((g) => g.id);
  batchAction.value = action;
  try {
    let note;
    if (action === 'reject') {
      const res = await ElMessageBox.prompt(`批量驳回 ${ids.length} 条服饰，原因会展示给商家。`, '批量驳回', {
        inputPlaceholder: '驳回原因（必填）',
        inputValidator: (v) => (v && v.trim() && v.length <= 200) || '请填写原因（200 字以内）',
        confirmButtonClass: 'el-button--danger',
      }).catch(() => null);
      if (!res) return;
      note = res.value.trim();
    } else {
      const tip = action === 'approve' ? '审核通过（展示区立即可用，仓库仍按原上新安排）'
        : action === 'delete' ? '删除（图片一并删除，无法恢复）' : '下架（平台下架后商家不能自行恢复）';
      const ok = await ElMessageBox.confirm(`将选中的 ${ids.length} 条服饰${tip}？`, `批量${BATCH_TEXT[action]}`, {
        type: action === 'approve' ? 'info' : 'warning',
      }).catch(() => false);
      if (!ok) return;
    }
    const r = { ok: [], skipped: [] };
    let completedChunks = 0;
    try {
      for (let i = 0; i < ids.length; i += 100) {
        const part = await api('admin/garments/batch', {
          method: 'POST', body: { ids: ids.slice(i, i + 100), action, ...(note ? { note } : {}) },
        });
        completedChunks += 1;
        r.ok.push(...part.ok);
        r.skipped.push(...part.skipped);
      }
    } catch (e) {
      if (completedChunks > 0) {
        ElMessage.error(`已成功${BATCH_TEXT[action]} ${r.ok.length} 条（跳过 ${r.skipped.length} 条），后续批次失败：${e.message}`);
        tableRef.value?.clearSelection();
        selected.value = [];
        await load();
      } else {
        ElMessage.error(e.message);
      }
      return;
    }
    const skipped = r.skipped ?? [];
    const text = `${BATCH_TEXT[action]}成功 ${r.ok.length} 条，跳过 ${skipped.length} 条`;
    if (skipped.length) {
      const detail = skipped.slice(0, 3).map((s) => `#${s.id} ${s.reason}`).join('；');
      ElMessage.warning(`${text}：${detail}${skipped.length > 3 ? '…' : ''}`);
    } else {
      ElMessage.success(text);
    }
    selected.value = [];
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    batchAction.value = '';
  }
}

onMounted(() => { void load(); void loadOptions(); });
</script>

<style scoped>
/* 说明文字：上方已有 page-head 的 16px，这里只留下边距 */
.intro {
  margin: 0 0 16px;
}
.page-head > .el-radio-group {
  display: flex;
  flex-wrap: wrap;
}
.thumb {
  width: 64px;
  height: 64px;
  border-radius: 6px;
}
.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
.search {
  width: 240px;
}
.filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}
.filter {
  width: 200px;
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
