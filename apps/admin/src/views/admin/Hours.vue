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
          <el-table-column label="操作" width="110" fixed="right">
            <template #default="{ row }">
              <el-button link type="primary" :disabled="!row.merchantId" @click="openAdjust(row)">调整时长</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="月度统计" name="stats">
        <div class="page-head">
          <el-date-picker v-model="month" type="month" value-format="YYYY-MM" :clearable="false" aria-label="选择月份"
            @change="loadStats" />
          <span class="total num">应结合计 ¥{{ yuan(stats?.settleTotalFen ?? 0) }}</span>
          <el-button :disabled="!stats?.merchants.length" @click="onExport">导出</el-button>
        </div>
        <p class="hint">应结金额 = 当月充值小时 × 结算单价；赠送和演示机不算。人工调整的时长不计入充值。</p>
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
          <el-table-column prop="usedGift" label="用赠送" width="80" align="center" class-name="num" />
          <el-table-column prop="usedPaid" label="用充值" width="80" align="center" class-name="num" />
          <el-table-column prop="usedDemo" label="演示使用" width="90" align="center" class-name="num" />
          <el-table-column prop="giftHours" label="本月赠送" width="90" align="center" class-name="num" />
          <el-table-column prop="remainingHours" label="剩余小时" width="90" align="center" class-name="num" />
        </el-table>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="adjustOpen" title="调整时长" width="440px" :show-close="!adjusting"
      :close-on-click-modal="!adjusting" :close-on-press-escape="!adjusting">
      <el-form label-width="80px">
        <el-form-item label="设备">{{ target?.code }} · {{ target?.brandName }}</el-form-item>
        <el-form-item label="当前">赠送 {{ target?.giftHours ?? 0 }} 小时，充值 {{ target?.paidHours ?? 0 }} 小时</el-form-item>
        <el-form-item label="类型">
          <el-radio-group v-model="form.bucket" :disabled="adjusting">
            <el-radio value="paid">充值时长</el-radio>
            <el-radio value="gift">赠送时长</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="加 / 减">
          <el-radio-group v-model="form.sign" :disabled="adjusting">
            <el-radio :value="1">增加</el-radio>
            <el-radio :value="-1">扣减</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="小时数">
          <el-input-number v-model="form.hours" :min="1" :max="1000" :precision="0" :disabled="adjusting" aria-label="小时数" />
        </el-form-item>
        <el-form-item label="原因">
          <el-input v-model="form.note" type="textarea" :rows="2" maxlength="200" show-word-limit :disabled="adjusting"
            placeholder="必填，会记入操作日志" aria-label="调整原因" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="adjusting" @click="adjustOpen = false">取消</el-button>
        <el-button type="primary" :loading="adjusting" @click="submitAdjust">确定</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import LoadError from '../../components/LoadError.vue';
import { fmtTime } from '../../store.js';
import { exportCsv } from '../../composables/useCsvExport.js';
import { adjustHours, hourStats, listHourDevices, setDemo, type BillingMode, type HourBucket, type HourDevice, type HourStats } from '../../api/hourly';

const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
const yuan = (fen: number) => (fen / 100).toFixed(2);
const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const tab = ref<'devices' | 'stats'>('devices');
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

const adjustOpen = ref(false);
const adjusting = ref(false);
const target = ref<HourDevice | null>(null);
const form = reactive<{ bucket: HourBucket; sign: 1 | -1; hours: number; note: string }>({ bucket: 'paid', sign: 1, hours: 1, note: '' });

function openAdjust(row: HourDevice) {
  target.value = row;
  Object.assign(form, { bucket: 'paid', sign: 1, hours: 1, note: '' });
  adjustOpen.value = true;
}

async function submitAdjust() {
  const row = target.value;
  if (!row || adjusting.value) return;
  const note = form.note.trim();
  if (!note) { ElMessage.error('请填写调整原因'); return; }
  const kind = form.bucket === 'paid' ? '充值时长' : '赠送时长';
  const ok = await ElMessageBox.confirm(
    `给「${row.code}」${form.sign > 0 ? '增加' : '扣减'} ${form.hours} 小时${kind}？原因：${note}`, '确认调整', { type: 'warning' },
  ).then(() => true, () => false);
  if (!ok) return;
  adjusting.value = true;
  try {
    const res = await adjustHours(row.deviceId, { bucket: form.bucket, hours: form.sign * form.hours, note });
    replaceDevice(res.device);
    ElMessage.success('时长已调整');
    adjustOpen.value = false;
  } catch (e) { ElMessage.error(errorText(e, '调整失败')); }
  finally { adjusting.value = false; }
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
    { label: '用赠送', value: 'usedGift' },
    { label: '用充值', value: 'usedPaid' },
    { label: '演示使用', value: 'usedDemo' },
    { label: '本月赠送', value: 'giftHours' },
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
