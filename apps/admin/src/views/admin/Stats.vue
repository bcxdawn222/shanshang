<template>
  <div>
    <el-tabs v-model="tab" class="admin-stats-tabs">
      <el-tab-pane :label="at('全局经营统计', 'Platform Overview')" name="overview" />
      <el-tab-pane :label="at('服饰排行', 'Garment Ranking')" name="garments" />
      <el-tab-pane :label="at('设备使用', 'Device Usage')" name="devices" />
      <el-tab-pane :label="at('体型尺码需求分布', 'Size Demand Analytics')" name="sizing" />
    </el-tabs>
    <StatsPanel v-if="tab === 'overview'" admin />
    <GarmentFunnelPanel v-else-if="tab === 'garments'" admin />
    <DeviceUsagePanel v-else-if="tab === 'devices'" admin />
    <SizingStatsPanel v-else mode="admin" />
  </div>
</template>

<script setup>
import { ref } from 'vue';
import StatsPanel from '../../components/StatsPanel.vue';
import DeviceUsagePanel from '../../components/DeviceUsagePanel.vue';
import GarmentFunnelPanel from '../../components/GarmentFunnelPanel.vue';
import SizingStatsPanel from '../../components/sizing/SizingStatsPanel.vue';
import { at } from '../../i18n.ts';
import { remember } from '../../composables/useRemember';

const tab = remember('admin.stats.tab', ref('overview'), ['overview', 'garments', 'devices', 'sizing']);
</script>
