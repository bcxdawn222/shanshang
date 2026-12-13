<script setup lang="ts">
import { at } from '../../i18n';
import { mediaUrl } from '../../api.js';
import { genderLabel } from '../../api/contracts';
import { fmtPoints, fmtTime } from '../../store.js';
import type { ConsumptionItem } from '../../api/points';
// hideBalance：被代付商家看自己服饰的消耗，不显示余额列
defineProps<{ items: ConsumptionItem[]; loading?: boolean; admin?: boolean; hideBalance?: boolean }>();
const duration = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const typeLabel = (type: ConsumptionItem['type']) => ({
  ADMIN_ADD: at('平台加积分', 'Credit'), ADMIN_DEDUCT: at('平台扣积分', 'Debit'),
  TRYON_CONSUME: at('试穿消耗', 'Try-on'), REFUND: at('退还', 'Refund'),
})[type];
</script>
<template>
  <el-table v-loading="loading" :data="items" border stripe :empty-text="at('暂无消耗记录', 'No consumption records')">
    <el-table-column :label="at('发生时间', 'Occurred at')" width="172">
      <template #default="{ row }">{{ fmtTime(row.occurredAt) }}</template>
    </el-table-column>
    <el-table-column v-if="admin" prop="brandName" :label="at('商家', 'Merchant')" min-width="120" />
    <el-table-column :label="at('服饰 / 品类', 'Garment / Category')" min-width="220">
      <template #default="{ row }">
        <div v-if="row.garmentId" class="garment">
          <img v-if="row.garmentImageUrl" :src="mediaUrl(row.garmentImageUrl)" :alt="row.garmentTitle || at('服饰', 'Garment')" width="44" height="56" loading="lazy" />
          <div><div>{{ row.garmentTitle || `${at('服饰', 'Garment')} #${row.garmentId}` }}</div>
            <el-tag v-if="row.garmentGender" size="small" type="info">{{ genderLabel(row.garmentGender) }}</el-tag>
            <small v-if="row.deviceId">{{ at('设备', 'Device') }} #{{ row.deviceId }}</small>
          </div>
        </div><span v-else>—</span>
      </template>
    </el-table-column>
    <el-table-column :label="at('试穿时长', 'Duration')" width="112">
      <template #default="{ row }">{{ row.durationMs === null ? '—' : duration(row.durationMs) }}</template>
    </el-table-column>
    <el-table-column :label="at('本次消耗', 'Points used')" width="120" align="right">
      <template #default="{ row }">{{ row.consumedPoints === null ? '—' : fmtPoints(row.consumedPoints) }}</template>
    </el-table-column>
    <el-table-column v-if="!hideBalance" :label="at('剩余积分', 'Balance after')" width="128" align="right">
      <template #default="{ row }">{{ row.balanceAfter === undefined ? '—' : fmtPoints(row.balanceAfter) }}</template>
    </el-table-column>
    <el-table-column :label="at('类型 / 变动', 'Type / Change')" min-width="160">
      <template #default="{ row }">{{ row.source === 'online_recharge' ? at('在线充值', 'Online recharge') : typeLabel(row.type) }} · {{ fmtPoints(row.amount, true) }}</template>
    </el-table-column>
    <el-table-column :label="at('备注', 'Note')" min-width="120">
      <template #default="{ row }">{{ row.source === 'online_recharge' && row.note?.startsWith('在线充值 ') ? at(row.note, row.note.replace(/^在线充值 /, 'Online recharge ')) : row.note || '—' }}</template>
    </el-table-column>
  </el-table>
</template>
<style scoped>
.garment { display: flex; align-items: center; gap: 12px; } img { object-fit: cover; border-radius: 4px; }
small { display: block; color: var(--el-text-color-secondary); } :deep(.cell) { font-variant-numeric: tabular-nums; }
</style>
