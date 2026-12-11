<template>
  <div class="merchant-devices">
    <el-card shadow="never">
      <template #header>
        <div class="head">
          <span>我的设备</span>
          <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
        </div>
      </template>
      <p class="muted">这里列出分配给你的广告机，可以远程重启、关机，或设置每天定时关机。设备的绑定和分配由平台管理员操作。</p>
      <LoadError v-if="loadError" :message="loadError" @retry="load" />
      <el-table v-else v-loading="loading" :data="items" empty-text="还没有分配给你的设备">
        <el-table-column prop="name" label="名称" min-width="120" />
        <el-table-column prop="code" label="设备码" width="110" />
        <el-table-column prop="location" label="摆放地点" min-width="140" />
        <el-table-column label="在线" width="80" align="center">
          <template #default="{ row }">
            <el-tag :type="row.online ? 'success' : 'info'" size="small">{{ row.online ? '在线' : '离线' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="最后在线" width="160" align="center">
          <template #default="{ row }">{{ row.lastSeenAt ? fmtTime(row.lastSeenAt) : '—' }}</template>
        </el-table-column>
        <el-table-column label="定时关机" width="110" align="center">
          <template #default="{ row }">{{ row.powerOffAt ? `每天 ${row.powerOffAt}` : '未开启' }}</template>
        </el-table-column>
        <el-table-column label="每日休眠" width="130" align="center">
          <template #default="{ row }">{{ row.sleepWindow ? `${row.sleepWindow.from}–${row.sleepWindow.to}` : '未开启' }}</template>
        </el-table-column>
        <el-table-column label="状态" width="80" align="center">
          <template #default="{ row }">
            <el-tag :type="row.status === 'bound' ? 'success' : 'danger'" size="small">{{ row.status === 'bound' ? '使用中' : '已停用' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="100" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" :icon="SwitchButton" @click="powerDevice = row">电源</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <DevicePowerDialog :model-value="powerDevice !== null" role="merchant" :device="powerDevice"
      @update:model-value="v => { if (!v) powerDevice = null; }" @changed="onChanged" />
  </div>
</template>

<script setup lang="ts">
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
    loadError.value = error instanceof Error ? error.message : '加载失败';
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
