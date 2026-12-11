<template>
  <div>
    <div class="page-head">
      <div class="filters">
        <el-select v-model="filter.merchantId" placeholder="全部商家" clearable filterable style="width: 200px" @change="search">
          <el-option v-for="m in merchants" :key="m.merchantId" :label="`${m.brandName}（${m.username}）`" :value="m.merchantId" />
        </el-select>
        <el-radio-group v-model="filter.state" @change="search">
          <el-radio-button value="">全部</el-radio-button>
          <el-radio-button v-for="(label, key) in SNAPSHOT_STATE_TEXT" :key="key" :value="key">{{ label }}</el-radio-button>
        </el-radio-group>
      </div>
      <div class="head-actions">
        <!-- 关键字、商家、状态筛选都走服务端（全量搜索） -->
        <el-input
          v-model="keyword"
          class="search"
          clearable
          :prefix-icon="Search"
          placeholder="短码 / 商家 / 服饰 / 设备"
          aria-label="短码 / 商家 / 服饰 / 设备"
        />
        <el-button @click="load">刷新</el-button>
      </div>
    </div>

    <!-- 只读，用于排查（接口约定 Phase 5 §6） -->
    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load" />
    <el-table v-else v-loading="loading" :data="items" border stripe>
      <template #empty>
        <el-empty :image-size="80" :description="emptyText('暂无快照')" />
      </template>
      <el-table-column label="生成时间" width="150" align="center" class-name="num">
        <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
      </el-table-column>
      <el-table-column prop="code" label="短码" width="90" align="center" class-name="num" />
      <el-table-column label="商家" min-width="120" show-overflow-tooltip>
        <template #default="{ row }">{{ row.brandName || `商家 #${row.merchantId}` }}</template>
      </el-table-column>
      <el-table-column label="服饰" min-width="140" show-overflow-tooltip>
        <template #default="{ row }">{{ row.garmentTitle || `服饰 #${row.garmentId}` }}</template>
      </el-table-column>
      <el-table-column label="设备" min-width="110" show-overflow-tooltip>
        <template #default="{ row }">{{ row.deviceName || (row.deviceId ? `设备 #${row.deviceId}` : '-') }}</template>
      </el-table-column>
      <el-table-column label="状态" width="90" align="center">
        <template #default="{ row }">
          <el-tag :type="SNAPSHOT_STATE_TAG[row.state]" size="small">{{ SNAPSHOT_STATE_TEXT[row.state] || row.state }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="过期时间" width="150" align="center" class-name="num">
        <template #default="{ row }">{{ fmtTime(row.expiresAt) }}</template>
      </el-table-column>
      <el-table-column label="核销时间" width="150" align="center" class-name="num">
        <template #default="{ row }">{{ fmtTime(row.redeemedAt) }}</template>
      </el-table-column>
      <el-table-column label="图片" width="100" align="center">
        <template #default="{ row }">
          <span v-if="row.purgedAt" class="muted">已清理</span>
          <span v-else-if="!row.hasImage" class="muted">未上传</span>
          <span v-else>有</span>
        </template>
      </el-table-column>
    </el-table>
    <el-pagination
      v-if="!loadError"
      v-model:current-page="filter.page"
      v-model:page-size="filter.pageSize"
      class="pager"
      background
      layout="total, sizes, prev, pager, next"
      :page-sizes="[20, 50, 100]"
      :total="total"
      @current-change="load"
      @size-change="search"
    />
  </div>
</template>

<script setup>
import { Search } from '@element-plus/icons-vue';
import { onBeforeUnmount, onMounted, reactive, ref, toRef, watch } from 'vue';
import { api } from '../../api.js';
import LoadError from '../../components/LoadError.vue';
import { useListQuery } from '../../composables/useListQuery.js';
import { SNAPSHOT_STATE_TAG, SNAPSHOT_STATE_TEXT, fmtTime } from '../../store.js';

const merchants = ref([]);
const items = ref([]);
const total = ref(0);
const loading = ref(false);
// 列表加载失败的原因；非空时表格位置显示 LoadError
const loadError = ref('');
const filter = reactive({ merchantId: '', state: '', page: 1, pageSize: 20 });
// 列表是服务端分页：关键字（短码、商家、服饰、设备）和 state 都由服务端筛选；
// useListQuery 只负责与 URL 同步（关键字在 query.q），须在首次 load 前恢复；表格直接用服务端返回的 items
const { keyword, emptyText } = useListQuery(items, ['code', 'brandName', 'garmentTitle', 'deviceName'], {
  state: { ref: toRef(filter, 'state'), values: ['', ...Object.keys(SNAPSHOT_STATE_TEXT)] },
});

// 关键字防抖 300ms 后回到第 1 页重新请求
let kwTimer = null;
watch(keyword, () => {
  clearTimeout(kwTimer);
  kwTimer = setTimeout(search, 300);
});
onBeforeUnmount(() => clearTimeout(kwTimer));

let loadSeq = 0;
async function load() {
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const res = await api('admin/snapshots', { query: { ...filter, keyword: keyword.value.trim().slice(0, 50) } });
    if (seq !== loadSeq) return;
    items.value = res.items;
    total.value = res.total;
    loadError.value = '';
  } catch (e) {
    if (seq === loadSeq) loadError.value = e.message || '加载失败';
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

function search() {
  filter.page = 1;
  load();
}

onMounted(async () => {
  load();
  // 商家下拉复用积分管理的商家列表；拿不到不影响列表
  merchants.value = (await api('admin/points/merchants').catch(() => null))?.items ?? [];
});
</script>

<style scoped>
.filters {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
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
/* 时间、短码列等宽数字，便于纵向比对 */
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
.pager {
  margin-top: 16px;
  justify-content: flex-end;
}
</style>
