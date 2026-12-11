<template>
  <section>
    <form class="security-toolbar" @submit.prevent="search">
      <div class="security-filters">
        <el-select v-model="level" clearable placeholder="全部级别" aria-label="事件级别">
          <el-option v-for="(label, value) in LEVEL_LABELS" :key="value" :value="value" :label="label" />
        </el-select>
        <el-select v-model="signal" clearable placeholder="全部事件类型" aria-label="事件类型">
          <el-option v-for="(label, value) in SIGNAL_LABELS" :key="value" :value="value" :label="label" />
        </el-select>
        <el-input v-model.trim="ip" clearable placeholder="来源 IP" aria-label="来源 IP" />
        <el-input v-model.trim="deviceId" clearable placeholder="设备 ID" aria-label="设备 ID" inputmode="numeric" />
        <el-date-picker v-model="range" type="datetimerange" value-format="x" range-separator="至"
          start-placeholder="开始时间" end-placeholder="结束时间" aria-label="事件时间范围" />
      </div>
      <div class="security-actions">
        <el-button native-type="submit" type="primary" :icon="Search" :loading="loading">查询</el-button>
        <el-button :icon="RefreshLeft" @click="reset">重置</el-button>
      </div>
    </form>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="refresh" />
    <div v-else v-loading="loading">
      <el-table :data="data?.items || []" class="security-table security-wide-table" stripe border empty-text="没有符合条件的事件">
        <el-table-column label="最近时间" width="165"><template #default="{ row }: { row: SecurityEvent }">{{ time(row.lastAt) }}</template></el-table-column>
        <el-table-column label="级别" width="80"><template #default="{ row }: { row: SecurityEvent }"><el-tag :type="LEVEL_COLORS[row.level]">{{ LEVEL_LABELS[row.level] }}</el-tag></template></el-table-column>
        <el-table-column label="事件类型" min-width="175"><template #default="{ row }: { row: SecurityEvent }">{{ signalLabel(row.signal) }}</template></el-table-column>
        <el-table-column label="来源 IP" min-width="150"><template #default="{ row }: { row: SecurityEvent }">
          <el-button link type="primary" @click="emit('timeline', { ip: row.ip })">{{ row.ip }}</el-button>
        </template></el-table-column>
        <el-table-column label="设备" min-width="130"><template #default="{ row }: { row: SecurityEvent }">
          <el-button v-if="row.deviceId" link type="primary" @click="emit('timeline', { deviceId: row.deviceId })">{{ row.deviceCode || `#${row.deviceId}` }}</el-button>
          <span v-else>-</span>
        </template></el-table-column>
        <el-table-column label="处理" min-width="120"><template #default="{ row }: { row: SecurityEvent }">{{ ACTION_LABELS[row.action] }}</template></el-table-column>
        <el-table-column prop="count" label="次数" width="70" />
        <el-table-column prop="note" label="备注" min-width="160" show-overflow-tooltip />
      </el-table>
      <div class="security-mobile-list">
        <el-empty v-if="!data?.items.length && !loading" description="没有符合条件的事件" :image-size="64" />
        <article v-for="row in data?.items" :key="row.id">
          <header><el-tag :type="LEVEL_COLORS[row.level]">{{ LEVEL_LABELS[row.level] }}</el-tag><span class="muted">{{ time(row.lastAt) }}</span></header>
          <h3>{{ signalLabel(row.signal) }}</h3>
          <dl><dt>来源 IP</dt><dd>{{ row.ip }}</dd><dt>设备</dt><dd>{{ row.deviceCode || row.deviceId || '-' }}</dd>
            <dt>处理结果</dt><dd>{{ ACTION_LABELS[row.action] }} · {{ row.count }} 次</dd><dt v-if="row.note">备注</dt><dd v-if="row.note">{{ row.note }}</dd></dl>
          <footer><el-button @click="emit('timeline', { ip: row.ip })">IP 时间线</el-button>
            <el-button v-if="row.deviceId" @click="emit('timeline', { deviceId: row.deviceId })">设备时间线</el-button></footer>
        </article>
      </div>
      <div class="security-pagination"><el-pagination v-model:current-page="page" :page-size="20" :total="data?.total || 0"
        layout="prev, pager, next, total" :pager-count="5" @current-change="refresh" /></div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { ElMessage } from 'element-plus';
import { Search, RefreshLeft } from '@element-plus/icons-vue';
import { api } from '../../../api.js';
import LoadError from '../../../components/LoadError.vue';
import { parseEvents, type Level, type EventQuery, type SecurityEvent, type TimelineTarget } from './types';
import { ACTION_LABELS, LEVEL_COLORS, LEVEL_LABELS, SIGNAL_LABELS, signalLabel, time, useSecurityResource } from './ui';

const emit = defineEmits<{ timeline: [target: TimelineTarget] }>();
const page = ref(1), level = ref<Level | ''>(''), signal = ref(''), ip = ref(''), deviceId = ref('');
const range = ref<[string, string] | null>(null);
let applied: Omit<EventQuery, 'page' | 'pageSize'> = {};
const { data, loading, error, refresh } = useSecurityResource(async abort =>
  parseEvents(await api('admin/security/events', { query: { ...applied, page: page.value, pageSize: 20 }, signal: abort })));
async function search() {
  if (deviceId.value && (!/^\d+$/.test(deviceId.value) || !Number.isSafeInteger(Number(deviceId.value)) || Number(deviceId.value) < 1)) {
    ElMessage.warning('请填写有效的设备 ID'); return;
  }
  applied = { level: level.value || undefined, signal: signal.value, ip: ip.value,
    deviceId: deviceId.value ? Number(deviceId.value) : undefined,
    from: range.value ? Number(range.value[0]) : undefined, to: range.value ? Number(range.value[1]) : undefined };
  page.value = 1;
  await refresh();
}
async function reset() {
  level.value = ''; signal.value = ''; ip.value = ''; deviceId.value = ''; range.value = null;
  await search();
}
</script>
