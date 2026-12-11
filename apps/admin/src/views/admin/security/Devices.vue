<template>
  <section>
    <div class="security-toolbar">
      <el-checkbox v-model="riskyOnly" @change="filter">仅看有风险记录的设备</el-checkbox>
      <div class="security-actions">
        <el-button :icon="Monitor" @click="router.push('/admin/devices')">设备管理</el-button>
        <el-button :icon="Refresh" :loading="loading" @click="refresh">刷新</el-button>
      </div>
    </div>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="refresh" />
    <div v-else v-loading="loading">
      <el-table :data="data?.items || []" class="security-table security-wide-table" stripe border empty-text="暂无设备风险记录">
        <el-table-column label="设备" min-width="150"><template #default="{ row }">
          <el-button link type="primary" @click="emit('timeline', { deviceId: row.id })">{{ row.name || row.code }}</el-button>
          <div class="muted">{{ row.code }} · #{{ row.id }}</div>
        </template></el-table-column>
        <el-table-column label="状态" width="85"><template #default="{ row }">{{ statusLabel(row.status) }}</template></el-table-column>
        <el-table-column prop="score7d" label="7 日风险分" width="100" sortable />
        <el-table-column label="最近出口 IP" min-width="150"><template #default="{ row }">
          <el-button v-if="row.lastSeenIp" link type="primary" @click="emit('timeline', { ip: row.lastSeenIp })">{{ row.lastSeenIp }}</el-button><span v-else>-</span>
        </template></el-table-column>
        <el-table-column label="近 7 日出口 IP" min-width="170"><template #default="{ row }">
          <div v-for="ip in row.ips7d" :key="ip">{{ ip }}</div><span v-if="!row.ips7d.length">-</span>
        </template></el-table-column>
        <el-table-column label="7 日用量对账" min-width="175"><template #default="{ row }">
          服务 {{ duration(row.proxyMs7d) }}<br />上报 {{ duration(row.reportedMs7d) }}<br />
          <span :class="{ 'usage-gap': row.proxyMs7d - row.reportedMs7d > 180000 }">差额 {{ duration(row.proxyMs7d - row.reportedMs7d) }}</span>
        </template></el-table-column>
        <el-table-column label="风险记录" min-width="200"><template #default="{ row }">
          <div v-for="signal in row.signals7d" :key="signal.signal">{{ signalLabel(signal.signal) }} · {{ signal.count }}</div><span v-if="!row.signals7d.length">-</span>
        </template></el-table-column>
        <el-table-column label="操作" width="205" fixed="right"><template #default="{ row }">
          <el-button link type="primary" :disabled="busy !== null" :loading="busy === row.id" @click="resetEpoch(row)">重置票据</el-button>
          <el-button link type="danger" :disabled="busy !== null" @click="revoke(row)">吊销令牌</el-button>
        </template></el-table-column>
      </el-table>
      <div class="security-mobile-list">
        <el-empty v-if="!data?.items.length && !loading" description="暂无设备风险记录" :image-size="64" />
        <article v-for="row in data?.items" :key="row.id">
          <header><code>{{ row.code }}</code><el-tag :type="row.score7d ? 'warning' : 'info'">风险分 {{ row.score7d }}</el-tag></header>
          <h3>{{ row.name || '未命名设备' }}</h3>
          <dl><dt>状态</dt><dd>{{ statusLabel(row.status) }}</dd><dt>出口 IP</dt><dd>{{ row.lastSeenIp || '-' }}</dd>
            <dt>7 日出口</dt><dd>{{ row.ips7d.join('、') || '-' }}</dd><dt>服务时长</dt><dd>{{ duration(row.proxyMs7d) }}</dd>
            <dt>设备上报</dt><dd>{{ duration(row.reportedMs7d) }}</dd><dt>对账差额</dt><dd>{{ duration(row.proxyMs7d - row.reportedMs7d) }}</dd>
            <dt>最近在线</dt><dd>{{ time(row.lastSeenAt) }}</dd><dt>票据版本</dt><dd>{{ row.rtEpoch }}</dd>
            <dt>风险记录</dt><dd><div v-for="signal in row.signals7d" :key="signal.signal">{{ signalLabel(signal.signal) }} · {{ signal.count }}</div><span v-if="!row.signals7d.length">无</span></dd></dl>
          <footer><el-button @click="emit('timeline', { deviceId: row.id })">时间线</el-button>
            <el-button :disabled="busy !== null" :loading="busy === row.id" @click="resetEpoch(row)">重置票据</el-button>
            <el-button type="danger" plain :disabled="busy !== null" @click="revoke(row)">吊销令牌</el-button></footer>
        </article>
      </div>
      <div class="security-pagination"><el-pagination v-model:current-page="page" :page-size="20" :total="data?.total || 0"
        layout="prev, pager, next, total" :pager-count="5" @current-change="refresh" /></div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { Monitor, Refresh } from '@element-plus/icons-vue';
import { api } from '../../../api.js';
import LoadError from '../../../components/LoadError.vue';
import { parseDevices, parseEpochResponse, parseRevokeResponse, type DeviceRisk, type RevokeDevice, type TimelineTarget } from './types';
import { confirmAction, duration, performAction, signalLabel, time, useSecurityResource } from './ui';

const emit = defineEmits<{ timeline: [target: TimelineTarget] }>();
const router = useRouter(), riskyOnly = ref(true), page = ref(1), busy = ref<number | null>(null);
const statusLabel = (status: string): string => status === 'bound' ? '已绑定' : status === 'disabled' ? '已停用' : '待绑定';
const { data, loading, error, refresh } = useSecurityResource(async signal =>
  parseDevices(await api('admin/security/devices', { query: { page: page.value, pageSize: 20,
    risky: riskyOnly.value ? 1 : undefined }, signal })));
async function filter() { page.value = 1; await refresh(); }
async function resetEpoch(device: DeviceRisk) {
  if (busy.value !== null || !(await confirmAction(`重置 ${device.name || device.code} 的票据后，当前生成连接可能中断，设备重新连接后恢复。`, '重置设备票据', '确认重置'))) return;
  busy.value = device.id;
  try {
    if (await performAction(async () => parseEpochResponse(await api(`admin/security/devices/${device.id}/rt-epoch`,
      { method: 'POST' })), '票据已重置')) await refresh();
  } finally { busy.value = null; }
}
async function revoke(device: DeviceRisk) {
  if (busy.value !== null || !(await confirmAction(`吊销 ${device.name || device.code} 的令牌后，设备将停用，需要重新登记并绑定才能继续使用。`, '吊销设备令牌', '确认吊销'))) return;
  busy.value = device.id;
  try {
    const body: RevokeDevice = { confirm: true };
    if (await performAction(async () => parseRevokeResponse(await api(`admin/security/devices/${device.id}/revoke`,
      { method: 'POST', body })), '令牌已吊销，设备已停用')) await refresh();
  } finally { busy.value = null; }
}
</script>

<style scoped>
.usage-gap { color: var(--el-color-warning); }
</style>
