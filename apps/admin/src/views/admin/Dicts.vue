<template>
  <div>
    <div class="page-head">
      <el-radio-group v-model="kind">
        <el-radio-button v-for="(label, key) in KINDS" :key="key" :value="key">{{ label }}</el-radio-button>
      </el-radio-group>
      <div class="head-actions">
        <el-input
          v-model="keyword"
          class="search"
          clearable
          :prefix-icon="Search"
          placeholder="名称"
          aria-label="名称"
        />
        <el-button type="primary" @click="add">新增{{ KINDS[kind] }}</el-button>
      </div>
    </div>
    <p class="muted tip">停用后商家上传时不能再选，已上架服饰不受影响。标签不能删除，避免已有服饰丢失分类。</p>

    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load" />
    <el-table v-else v-loading="loading" :data="filtered" border stripe>
      <template #empty>
        <el-empty :image-size="80" :description="emptyText(`暂无${KINDS[kind]}，点右上角新增`)" />
      </template>
      <el-table-column prop="name" label="名称" min-width="160" />
      <el-table-column label="启用" width="100" align="center">
        <template #default="{ row }">
          <!-- 保存中转圈并禁用同一行其他操作，防止连点重复提交 -->
          <el-switch
            :model-value="row.enabled"
            :loading="isBusy(row, 'enabled')"
            :disabled="busyId === row.id"
            :aria-label="`启用 ${row.name}`"
            @change="(v) => toggle(row, v)"
          />
        </template>
      </el-table-column>
      <el-table-column label="操作" width="100">
        <template #default="{ row }">
          <el-button link type="primary" :loading="isBusy(row, 'rename')" :disabled="busyId === row.id" @click="rename(row)">改名</el-button>
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<script setup>
import { Search } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api.js';
import LoadError from '../../components/LoadError.vue';
import { useListQuery } from '../../composables/useListQuery.js';

const KINDS = { category: '品类', scene: '场景', color: '主色' };
const kind = ref('category');
const items = ref([]);
const loading = ref(false);
// 列表加载失败的原因；非空时表格位置显示 LoadError
const loadError = ref('');
const rows =computed(() => items.value.filter((d) => d.kind === kind.value));
// 本地搜索；kind 与关键字同步到 URL
const { keyword, filtered, emptyText } = useListQuery(rows, ['name'], { kind: { ref: kind, values: Object.keys(KINDS) } });

let loadSeq = 0;
async function load() {
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const res = await api('admin/dicts');
    if (seq !== loadSeq) return;
    items.value = res.items;
    loadError.value = '';
  } catch (e) {
    if (seq === loadSeq) loadError.value = e.message || '加载失败';
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

const nameInput = {
  inputValidator: (v) => (v && v.trim() && v.trim().length <= 20) || '请填写名称（20 字以内）',
};

async function add() {
  const res = await ElMessageBox.prompt(`新增${KINDS[kind.value]}`, '新增', nameInput).catch(() => null);
  if (!res) return;
  try {
    await api('admin/dicts', { method: 'POST', body: { kind: kind.value, name: res.value.trim() } });
    ElMessage.success('已新增');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

// 按行记录进行中的操作：busyId 为行 id，busyAction 为具体控件，确认框弹出到请求结束都算进行中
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

const toggle = (row, v) => withBusy(row, 'enabled', () => update(row, { enabled: v }));

const rename = (row) =>
  withBusy(row, 'rename', async () => {
    const res = await ElMessageBox.prompt('新名称', '改名', { ...nameInput, inputValue: row.name }).catch(() => null);
    if (res) await update(row, { name: res.value.trim() });
  });

async function update(row, body) {
  try {
    await api(`admin/dicts/${row.id}`, { method: 'PATCH', body });
    ElMessage.success('已保存');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

onMounted(load);
</script>

<style scoped>
/* 说明文字紧跟工具栏，去掉 p 默认上下外边距 */
.tip {
  margin: -4px 0 16px;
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
