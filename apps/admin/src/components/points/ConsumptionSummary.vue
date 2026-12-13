<script setup lang="ts">
import { at } from '../../i18n';
import { fmtDuration, fmtPoints } from '../../store.js';
import type { ConsumptionSummary } from '../../api/points';
defineProps<{ summary: ConsumptionSummary | null | undefined }>();
const periods: (keyof ConsumptionSummary)[] = ['last24h', 'last7d'];
</script>
<template>
  <div v-if="summary" class="summary-grid">
    <el-card v-for="period in periods" :key="period" shadow="never">
      <div class="period">{{ period === 'last24h' ? at('最近 24 小时', 'Last 24 hours') : at('最近 7 天', 'Last 7 days') }}</div>
      <strong>{{ fmtPoints(summary[period].consumedPoints) }} <small>{{ at('积分', 'points') }}</small></strong>
      <p>{{ summary[period].count }} {{ at('次试穿', 'try-ons') }} · {{ fmtDuration(summary[period].durationMs) }}</p>
    </el-card>
  </div>
</template>
<style scoped>
.summary-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin-bottom: 16px; }
.period, p { color: var(--el-text-color-secondary); font-size: 14px; }
strong { display: block; font-size: 24px; margin-top: 8px; font-variant-numeric: tabular-nums; }
small { font-size: 14px; font-weight: 400; } p { margin: 8px 0 0; }
@media (max-width: 560px) { .summary-grid { grid-template-columns: 1fr; } }
</style>
