<template>
  <div>
    <el-alert v-if="mode === 'points'" type="warning" :closable="false" show-icon class="mode-alert"
      title="当前全站按积分计费，设备时长暂不生效" />
    <el-tabs v-model="tab">
      <el-tab-pane label="设备时长" name="devices">
        <div class="page-head">
          <el-input v-model="keyword" clearable placeholder="搜索设备码、名称、商家" class="search" aria-label="搜索设备" />
          <el-button :loading="loadingDevices" @click="loadDevices">刷新</el-button>
        </div>
        <LoadError v-if="devicesError" :message="devicesError" :loading="loadingDevices" @retry="loadDevices" />
        <el-table v-else v-loading="loadingDevices" :data="filteredDevices" border stripe>
          <template #empty>
            <el-empty :image-size="80" :description="keyword ? '没有符合条件的设备' : '暂无设备'" />
          </template>
          <el-table-column prop="code" label="设备码" width="120" class-name="num" />
          <el-table-column prop="name" label="名称" min-width="110" show-overflow-tooltip />
          <el-table-column label="商家" min-width="120" show-overflow-tooltip>
            <template #default="{ row }">{{ row.merchantId ? row.brandName : '未绑定' }}</template>
          </el-table-column>
          <el-table-column prop="giftHours" label="赠送剩余" width="90" align="center" class-name="num" />
          <el-table-column prop="paidHours" label="充值剩余" width="90" align="center" class-name="num" />
          <el-table-column label="当前窗口" width="150" align="center" class-name="num">
            <template #default="{ row }">{{ row.windowEndsAt ? `到 ${fmtTime(row.windowEndsAt)}` : '-' }}</template>
          </el-table-column>
          <el-table-column label="最近使用" width="150" align="center" class-name="num">
            <template #default="{ row }">{{ row.lastUsedAt ? fmtTime(row.lastUsedAt) : '-' }}</template>
          </el-table-column>
          <el-table-column label="演示机" width="90" align="center">
            <template #default="{ row }">
              <el-switch v-model="row.isDemo" :before-change="() => toggleDemo(row)" :aria-label="`${row.code} 设为演示机`" />
            </template>
          </el-table-column>
          <el-table-column label="操作" width="150" fixed="right">
            <template #default="{ row }">
              <el-button link type="primary" :disabled="!row.merchantId" @click="openAdjust(row)">调整时长</el-button>
              <el-button link type="primary" @click="openLedger(row)">流水</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="使用明细" name="usage">
        <HourUsagePanel v-if="tab === 'usage'" />
      </el-tab-pane>

      <el-tab-pane label="结算单" name="settlements">
        <HourSettlementPanel v-if="tab === 'settlements'" />
      </el-tab-pane>

      <el-tab-pane label="利润" name="profit">
        <HourProfitPanel v-if="tab === 'profit'" />
      </el-tab-pane>

      <el-tab-pane label="月度统计" name="stats">
        <div class="page-head">
          <el-date-picker v-model="month" type="month" value-format="YYYY-MM" :clearable="false" aria-label="选择月份"
            @change="loadStats" />
          <span class="total num">应结合计 ¥{{ yuan(stats?.settleTotalFen ?? 0) }}</span>
          <span class="total num">线下已收 ¥{{ yuan(stats?.offlineTotalFen ?? 0) }}</span>
          <el-button :disabled="!stats?.merchants.length" @click="onExport">导出</el-button>
        </div>
        <p class="hint">
          应结金额 = 当月设备上扫码充值的小时 × 结算单价，是商家欠你们的；「线下已收」是商家已经付给你们、你们手动登记的，不进应结，不会重复收。
          赠送、补偿、活动赠送、演示机都不收钱。
        </p>
        <LoadError v-if="statsError" :message="statsError" :loading="loadingStats" @retry="loadStats" />
        <el-table v-else v-loading="loadingStats" :data="stats?.merchants ?? []" row-key="merchantId" border stripe>
          <template #empty><el-empty :image-size="80" description="这个月没有记录" /></template>
          <el-table-column type="expand">
            <template #default="{ row }">
              <el-table :data="row.devices" size="small" class="sub-table">
                <el-table-column prop="code" label="设备码" width="120" class-name="num" />
                <el-table-column label="名称" min-width="110">
                  <template #default="{ row: d }">{{ d.name }}<el-tag v-if="d.isDemo" size="small" class="tag">演示机</el-tag></template>
                </el-table-column>
                <el-table-column prop="rechargeHours" label="充值" width="80" align="center" class-name="num" />
                <el-table-column prop="usedGift" label="用赠送" width="80" align="center" class-name="num" />
                <el-table-column prop="usedPaid" label="用充值" width="80" align="center" class-name="num" />
                <el-table-column prop="usedDemo" label="演示使用" width="90" align="center" class-name="num" />
                <el-table-column prop="remainingHours" label="剩余" width="80" align="center" class-name="num" />
              </el-table>
            </template>
          </el-table-column>
          <el-table-column prop="brandName" label="商家" min-width="120" show-overflow-tooltip />
          <el-table-column prop="rechargeHours" label="充值小时" width="90" align="center" class-name="num" />
          <el-table-column label="结算单价" width="90" align="center" class-name="num">
            <template #default="{ row }">¥{{ yuan(row.settlePriceFen) }}</template>
          </el-table-column>
          <el-table-column label="应结金额" width="110" align="center" class-name="num">
            <template #default="{ row }">¥{{ yuan(row.settleFen) }}</template>
          </el-table-column>
          <el-table-column label="线下已收" width="130" align="center" class-name="num">
            <template #default="{ row }">{{ row.offlineHours ? `${row.offlineHours} 小时 · ¥${yuan(row.offlineFen)}` : '-' }}</template>
          </el-table-column>
          <el-table-column prop="usedGift" label="用赠送" width="80" align="center" class-name="num" />
          <el-table-column prop="usedPaid" label="用充值" width="80" align="center" class-name="num" />
          <el-table-column prop="usedDemo" label="演示使用" width="90" align="center" class-name="num" />
          <el-table-column prop="giftHours" label="新设备赠送" width="100" align="center" class-name="num" />
          <el-table-column prop="compensationHours" label="补偿" width="70" align="center" class-name="num" />
          <el-table-column prop="promoHours" label="活动赠送" width="90" align="center" class-name="num" />
          <el-table-column prop="remainingHours" label="剩余小时" width="90" align="center" class-name="num" />
        </el-table>
      </el-tab-pane>
    </el-tabs>

    <HourAdjustDialog v-model="adjustOpen" :device="target" @saved="onAdjusted" />
    <HourLedgerDrawer v-model="ledgerOpen" :device="ledgerTarget" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import LoadError from '../../components/LoadError.vue';
import HourAdjustDialog from '../../components/hourly/HourAdjustDialog.vue';
import HourLedgerDrawer from '../../components/hourly/HourLedgerDrawer.vue';
import HourUsagePanel from '../../components/hourly/HourUsagePanel.vue';
import HourProfitPanel from '../../components/hourly/HourProfitPanel.vue';
import HourSettlementPanel from '../../components/hourly/HourSettlementPanel.vue';
import { fmtTime } from '../../store.js';
import { exportCsv } from '../../composables/useCsvExport.js';
import { hourStats, listHourDevices, setDemo, type BillingMode, type HourDevice, type HourStats } from '../../api/hourly';
import { remember } from '../../composables/useRemember';

const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
const yuan = (fen: number) => (fen / 100).toFixed(2);
const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const tab = remember('admin.hours.tab', ref<'devices' | 'usage' | 'stats' | 'settlements' | 'profit'>('devices'),
  ['devices', 'usage', 'stats', 'settlements', 'profit']);
const mode = ref<BillingMode>('hourly');

const devices = ref<HourDevice[]>([]);
const loadingDevices = ref(false);
const devicesError = ref('');
const keyword = ref('');
const filteredDevices = computed(() => {
  const k = keyword.value.trim().toLowerCase();
  if (!k) return devices.value;
  return devices.value.filter(d => [d.code, d.name, d.brandName].some(v => v.toLowerCase().includes(k)));
});

async function loadDevices() {
  loadingDevices.value = true;
  try {
    const res = await listHourDevices();
    mode.value = res.mode;
    devices.value = res.items;
    devicesError.value = '';
  } catch (e) { devicesError.value = errorText(e, '加载失败'); }
  finally { loadingDevices.value = false; }
}

function replaceDevice(next: HourDevice) {
  const i = devices.value.findIndex(d => d.deviceId === next.deviceId);
  if (i >= 0) devices.value[i] = next;
}

async function toggleDemo(row: HourDevice): Promise<boolean> {
  const next = !row.isDemo;
  const ok = await ElMessageBox.confirm(
    next ? `把「${row.code}」设为演示机？演示机试穿不扣时长、不进结算单。` : `取消「${row.code}」的演示机？之后试穿照常扣时长。`,
    next ? '设为演示机' : '取消演示机', { type: 'warning' },
  ).then(() => true, () => false);
  if (!ok) return false;
  try {
    const res = await setDemo(row.deviceId, next);
    replaceDevice(res.device);
    ElMessage.success(next ? '已设为演示机' : '已取消演示机');
  } catch (e) { ElMessage.error(errorText(e, '保存失败')); }
  // 行数据已用服务端返回值替换，开关不再自己翻转
  return false;
}

// 人工调整（四种类型）在弹窗组件里；调完刷新这一行和月度统计
const adjustOpen = ref(false);
const target = ref<HourDevice | null>(null);
function openAdjust(row: HourDevice) {
  target.value = row;
  adjustOpen.value = true;
}
function onAdjusted(device: HourDevice) {
  replaceDevice(device);
  loadStats();
}

const ledgerOpen = ref(false);
const ledgerTarget = ref<HourDevice | null>(null);
function openLedger(row: HourDevice) {
  ledgerTarget.value = row;
  ledgerOpen.value = true;
}

const month = ref(thisMonth());
const stats = ref<HourStats | null>(null);
const loadingStats = ref(false);
const statsError = ref('');
let statsSeq = 0;
async function loadStats() {
  const seq = ++statsSeq;
  loadingStats.value = true;
  try {
    const res = await hourStats(month.value);
    if (seq !== statsSeq) return;
    stats.value = res;
    statsError.value = '';
  } catch (e) { if (seq === statsSeq) statsError.value = errorText(e, '加载失败'); }
  finally { if (seq === statsSeq) loadingStats.value = false; }
}

function onExport() {
  const rows = stats.value?.merchants ?? [];
  exportCsv(`设备时长统计_${month.value}`, [
    { label: '商家', value: 'brandName' },
    { label: '充值小时', value: 'rechargeHours' },
    { label: '结算单价（元）', value: (r: { settlePriceFen: number }) => yuan(r.settlePriceFen) },
    { label: '应结金额（元）', value: (r: { settleFen: number }) => yuan(r.settleFen) },
    { label: '线下已收小时', value: 'offlineHours' },
    { label: '线下已收金额（元）', value: (r: { offlineFen: number }) => yuan(r.offlineFen) },
    { label: '用赠送', value: 'usedGift' },
    { label: '用充值', value: 'usedPaid' },
    { label: '演示使用', value: 'usedDemo' },
    { label: '新设备赠送', value: 'giftHours' },
    { label: '补偿', value: 'compensationHours' },
    { label: '活动赠送', value: 'promoHours' },
    { label: '剩余小时', value: 'remainingHours' },
  ], rows);
}

onMounted(() => { loadDevices(); loadStats(); });
</script>

<style scoped>
.mode-alert { margin-bottom: 12px; }
.page-head { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 12px; }
.search { width: 240px; }
.total { font-weight: 600; }
.hint { margin: 0 0 12px; font-size: 12px; color: var(--el-text-color-secondary); }
.sub-table { margin: 0 16px; width: calc(100% - 32px); }
.tag { margin-left: 6px; }
:deep(.num) { font-variant-numeric: tabular-nums; }
@media (max-width: 768px) { .search { width: 100%; } }
</style>
