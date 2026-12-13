<template>
  <div class="merchant-devices">
    <el-card shadow="never">
      <template #header>
        <div class="head">
          <span>{{ at('我的设备', 'My devices') }}</span>
          <el-button :icon="Refresh" :loading="loading" @click="load">{{ at('刷新', 'Refresh') }}</el-button>
        </div>
      </template>
      <p class="muted">{{ at('这里列出分配给你的广告机，可以远程重启、关机，或设置每天定时关机。设备的绑定和分配由平台管理员操作。', 'Restart or shut down your assigned devices remotely, or schedule a daily shutdown. The platform administrator manages device binding and assignment.') }}</p>
      <LoadError v-if="loadError" :message="loadError" @retry="load" />
      <el-table v-else v-loading="loading" :data="items" :empty-text="at('还没有分配给你的设备', 'No devices assigned to you')">
        <el-table-column prop="name" :label="at('名称', 'Name')" min-width="120" />
        <el-table-column prop="code" :label="at('设备码', 'Device code')" width="110" />
        <el-table-column prop="location" :label="at('摆放地点', 'Location')" min-width="140" />
        <el-table-column :label="at('在线', 'Online')" width="80" align="center">
          <template #default="{ row }">
            <el-tag :type="row.online ? 'success' : 'info'" size="small">{{ row.online ? at('在线', 'Online') : at('离线', 'Offline') }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="at('最后在线', 'Last seen')" width="160" align="center">
          <template #default="{ row }">{{ row.lastSeenAt ? fmtTime(row.lastSeenAt) : '—' }}</template>
        </el-table-column>
        <el-table-column :label="at('定时关机', 'Scheduled shutdown')" width="110" align="center">
          <template #default="{ row }">{{ row.powerOffAt ? at(`每天 ${row.powerOffAt}`, `Daily at ${row.powerOffAt}`) : at('未开启', 'Disabled') }}</template>
        </el-table-column>
        <el-table-column :label="at('每日休眠', 'Daily sleep')" width="130" align="center">
          <template #default="{ row }">{{ row.sleepWindow ? `${row.sleepWindow.from}–${row.sleepWindow.to}` : at('未开启', 'Disabled') }}</template>
        </el-table-column>
        <el-table-column :label="at('状态', 'Status')" width="80" align="center">
          <template #default="{ row }">
            <el-tag :type="row.status === 'bound' ? 'success' : 'danger'" size="small">{{ row.status === 'bound' ? at('使用中', 'In use') : at('已停用', 'Disabled') }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="at('操作', 'Actions')" width="100" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" :icon="SwitchButton" @click="powerDevice = row">{{ at('电源', 'Power') }}</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <DevicePowerDialog :model-value="powerDevice !== null" role="merchant" :device="powerDevice"
      @update:model-value="v => { if (!v) powerDevice = null; }" @changed="onChanged" />
  </div>
</template>

<script setup lang="ts">
import { at } from '../../i18n';
import { Refresh, SwitchButton } from '@element-plus/icons-vue';
import { onMounted, ref } from 'vue';
import LoadError from '../../components/LoadError.vue';
import DevicePowerDialog from '../../components/devices/DevicePowerDialog.vue';
import { fmtTime } from '../../store.js';
import { listMerchantDevices, type MerchantDevice, type PowerState } from '../../api/devicePower';

const items = ref<MerchantDevice[]>([]);
const loading = ref(false), loadError = ref('');
const powerDevice = ref<MerchantDevice | null>(null);

async function load() {
  loading.value = true;
  loadError.value = '';
  try {
    items.value = await listMerchantDevices();
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : at('加载失败', 'Failed to load');
  } finally {
    loading.value = false;
  }
}

function onChanged(next: PowerState) {
  const row = items.value.find(x => x.id === next.deviceId);
  if (row) Object.assign(row, { online: next.online, lastSeenAt: next.lastSeenAt, powerOffAt: next.powerOffAt, sleepWindow: next.sleepWindow, command: next.command });
}

onMounted(load);
</script>

<style scoped>
.head { display: flex; align-items: center; justify-content: space-between; }
.muted { color: var(--el-text-color-secondary); font-size: 13px; margin: 0 0 12px; }
</style>
