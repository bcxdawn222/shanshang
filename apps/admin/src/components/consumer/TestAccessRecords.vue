<template>
  <div>
    <el-button :icon="Refresh" :loading="loading" @click="load">刷新免费记录</el-button>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <el-table :data="items" v-loading="loading" stripe>
      <el-table-column prop="id" label="记录" width="90" />
      <el-table-column prop="title" label="内容" min-width="160" />
      <el-table-column prop="deviceId" label="设备ID" width="100" />
      <el-table-column label="类型" width="120"><template #default="{ row }">{{ row.kind === 'online' ? '线上款式' : '角色体验' }}</template></el-table-column>
      <el-table-column label="状态" width="110"><template #default="{ row }">{{ stateText(row.state) }}</template></el-table-column>
      <el-table-column label="时间" min-width="170"><template #default="{ row }">{{ new Date(row.createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) }}</template></el-table-column>
      <el-table-column label="顾客费用" width="110"><template #default>免费</template></el-table-column>
    </el-table>
    <el-pagination v-model:current-page="page" :disabled="loading" :page-size="20" :total="total" layout="prev,pager,next,total" @current-change="load" />
  </div>
</template>
<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { Refresh } from '@element-plus/icons-vue';
import { api } from '../../api.js';
import { invalid, isRecord, isTestAccess, type TestAccessView } from '../../../../../packages/shared/src/consumer.ts';
interface RecordView extends TestAccessView { title: string; deviceId: number }
const items = ref<RecordView[]>([]), page = ref(1), total = ref(0), error = ref(''), loading = ref(false);
const stateText = (s: string) => ({ connecting: '准备中', active: '体验中', ended: '已结束', failed: '未完成' }[s] ?? s);
async function load() {
  if (loading.value) return;
  loading.value = true; error.value = '';
  try {
    const r: unknown = await api('admin/consumer-test-access', { query: { page: page.value, pageSize: 20 } });
    if (!isRecord(r) || !Array.isArray(r.items) || typeof r.total !== 'number') return invalid();
    items.value = r.items.map((v: unknown) => {
      if (!isTestAccess(v) || !isRecord(v) || typeof v.title !== 'string' || typeof v.deviceId !== 'number') return invalid();
      return { ...v, title: v.title, deviceId: v.deviceId };
    });
    total.value = r.total;
  } catch (e) { error.value = e instanceof Error ? e.message : '加载失败'; }
  finally { loading.value = false; }
}
onMounted(load);
</script>
