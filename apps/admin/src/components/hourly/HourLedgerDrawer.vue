<template>
  <el-drawer v-model="open" :title="`时长流水 · ${device?.code ?? ''}${device?.brandName ? ` · ${device.brandName}` : ''}`" size="820px">
    <div class="head">
      <el-date-picker v-model="month" type="month" value-format="YYYY-MM" :clearable="false" aria-label="选择月份" @change="load" />
      <span class="muted num">现在：赠送 {{ device?.giftHours ?? 0 }} 小时，充值 {{ device?.paidHours ?? 0 }} 小时</span>
      <el-button :loading="loading" @click="load">刷新</el-button>
    </div>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="load" />
    <el-table v-else v-loading="loading" :data="items" border stripe size="small">
      <template #empty><el-empty :image-size="64" description="这个月没有流水" /></template>
      <el-table-column label="时间" width="130" class-name="num">
        <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
      </el-table-column>
      <el-table-column label="类型" width="130">
        <template #default="{ row }"><el-tag size="small" :type="TAG[row.type] ?? 'info'" disable-transitions>{{ row.label }}</el-tag></template>
      </el-table-column>
      <el-table-column label="变动" width="110" align="center" class-name="num">
        <template #default="{ row }">{{ change(row) }}</template>
      </el-table-column>
      <el-table-column label="变动后（赠送 / 充值）" width="150" align="center" class-name="num">
        <template #default="{ row }">{{ row.giftAfter }} / {{ row.paidAfter }}</template>
      </el-table-column>
      <el-table-column label="详情" min-width="220">
        <template #default="{ row }">
          <div v-if="row.usage">
            试穿 {{ row.usage.tryonCount }} 次 · 实际用 {{ minutes(row.usage.usedMs) }} 分钟
            <el-tag v-if="row.usage.usedMs < LOW_USE_MS" size="small" type="warning" disable-transitions>没用满</el-tag>
          </div>
          <div v-if="row.amountFen !== null">
            收 ¥{{ yuan(row.amountFen) }} · {{ payText(row.payMethod) }}<span v-if="row.voucherNo"> · 凭证 {{ row.voucherNo }}</span>
          </div>
          <div v-if="row.note" class="muted">{{ row.note }}</div>
        </template>
      </el-table-column>
      <el-table-column label="操作人" width="100" show-overflow-tooltip>
        <template #default="{ row }">{{ row.actorName || '系统' }}</template>
      </el-table-column>
    </el-table>
  </el-drawer>
</template>

<script setup lang="ts">
// 一台设备的时长流水：每一笔增减、变动后余额、谁操作的、为什么；扣时长那一笔带这一小时的使用情况
import { computed, ref, watch } from 'vue';
import LoadError from '../LoadError.vue';
import { fmtTime } from '../../store.js';
import { PAY_METHOD_TEXT, deviceLedger, type HourDevice, type LedgerEntry, type PayMethod } from '../../api/hourly';

const props = defineProps<{ modelValue: boolean; device: HourDevice | null }>();
const emit = defineEmits<{ (e: 'update:modelValue', v: boolean): void }>();
const open = computed({ get: () => props.modelValue, set: v => emit('update:modelValue', v) });

const LOW_USE_MS = 15 * 60_000;
const TAG: Record<string, 'success' | 'warning' | 'info' | 'primary' | 'danger'> = {
  GIFT: 'success', RECHARGE: 'primary', CONSUME: 'info', ADJUST: 'warning',
};
const BUCKET: Record<string, string> = { gift: '赠送', paid: '充值', demo: '演示' };
const yuan = (fen: number) => (fen / 100).toFixed(2);
const minutes = (ms: number) => Math.round(ms / 60_000);
const payText = (m: string) => PAY_METHOD_TEXT[m as PayMethod] ?? m;
// 扣时长记的是 CONSUME（hours 为 1，演示机为 0）；其余按正负显示
const change = (r: LedgerEntry) => {
  if (r.type === 'CONSUME') return r.bucket === 'demo' ? '不扣' : `-1 ${BUCKET[r.bucket] ?? ''}`;
  return `${r.hours > 0 ? '+' : ''}${r.hours} ${BUCKET[r.bucket] ?? ''}`;
};
const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const month = ref(thisMonth());
const items = ref<LedgerEntry[]>([]);
const loading = ref(false);
const error = ref('');
let seq = 0;
async function load() {
  const device = props.device;
  if (!device) return;
  const mine = ++seq;
  loading.value = true;
  try {
    const res = await deviceLedger(device.deviceId, month.value);
    if (mine !== seq) return;
    items.value = res.items;
    error.value = '';
  } catch (e) {
    if (mine === seq) error.value = e instanceof Error && e.message ? e.message : '加载失败';
  } finally {
    if (mine === seq) loading.value = false;
  }
}
watch(open, v => {
  if (!v) return;
  month.value = thisMonth();
  items.value = [];
  load();
});
</script>

<style scoped>
.head { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 12px; }
.muted { color: var(--el-text-color-secondary); font-size: 12px; }
:deep(.num), .num { font-variant-numeric: tabular-nums; }
</style>
