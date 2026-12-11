<template>
  <div class="security-center">
    <el-tabs v-model="active" aria-label="安全中心">
      <el-tab-pane label="总览" name="overview">
        <Overview v-if="active === 'overview'" @timeline="showTimeline" />
      </el-tab-pane>
      <el-tab-pane label="事件流" name="events">
        <Events v-if="active === 'events'" @timeline="showTimeline" />
      </el-tab-pane>
      <el-tab-pane label="IP 封禁" name="blocks">
        <IpRules v-if="active === 'blocks'" kind="block" @devices="active = 'devices'" @timeline="showTimeline" />
      </el-tab-pane>
      <el-tab-pane label="白名单" name="allow">
        <IpRules v-if="active === 'allow'" kind="allow" @timeline="showTimeline" @devices="active = 'devices'" />
      </el-tab-pane>
      <el-tab-pane label="设备风险" name="devices">
        <Devices v-if="active === 'devices'" @timeline="showTimeline" />
      </el-tab-pane>
      <el-tab-pane label="蜜罐统计" name="honeypots">
        <Honeypots v-if="active === 'honeypots'" @timeline="showTimeline" />
      </el-tab-pane>
    </el-tabs>
    <el-drawer v-model="timelineOpen" :title="timelineTitle" size="min(720px, 100vw)" destroy-on-close>
      <Timeline v-if="target && timelineOpen" :key="timelineTitle" :target="target" />
    </el-drawer>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import Overview from './security/Overview.vue';
import Events from './security/Events.vue';
import IpRules from './security/IpRules.vue';
import Devices from './security/Devices.vue';
import Honeypots from './security/Honeypots.vue';
import Timeline from './security/Timeline.vue';
import type { TimelineTarget } from './security/types';

const active = ref('overview'), timelineOpen = ref(false), target = ref<TimelineTarget>();
const timelineTitle = computed(() => !target.value ? '事件时间线' : target.value.ip
  ? `${target.value.ip} 的事件` : `设备 #${target.value.deviceId} 的事件`);
function showTimeline(value: TimelineTarget) {
  target.value = value;
  timelineOpen.value = true;
}
</script>

<style>
.security-center { min-width: 0; letter-spacing: 0; }
.security-center .el-tabs__content, .security-center .el-tab-pane { min-width: 0; overflow: visible; }
.security-center .el-tabs__nav-wrap { max-width: 100%; }
.security-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
.security-filters, .security-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.security-actions .el-button + .el-button { margin-left: 0; }
.security-filters .el-input, .security-filters .el-select { width: 190px; }
.security-filters .el-date-editor { width: 360px; max-width: 100%; }
.security-center .el-alert { margin-bottom: 16px; }
.security-section { min-width: 0; margin: 24px 0; }
.security-section h3 { margin: 0 0 12px; font-size: 15px; font-weight: 600; }
.security-table { width: 100%; max-width: 100%; }
.security-pagination { display: flex; justify-content: flex-end; margin-top: 16px; max-width: 100%; overflow-x: auto; }
.security-numbers { font-variant-numeric: tabular-nums; }
.security-tags { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.security-center code, .security-timeline code { overflow-wrap: anywhere; white-space: normal; }
.security-center .el-table .cell { overflow-wrap: anywhere; }
.security-rule-dialog { max-width: calc(100vw - 24px); }
.security-rule-dialog .el-select, .security-rule-dialog .el-input-number { width: 100%; }
.security-mobile-list { display: none; }
@media (max-width: 768px) {
  .security-filters { width: 100%; }
  .security-filters .el-input, .security-filters .el-select, .security-filters .el-date-editor { width: 100%; }
  .security-filters .el-range-input { min-width: 0; }
  .security-wide-table { display: none; }
  .security-mobile-list { display: grid; gap: 12px; }
  .security-mobile-list article { min-width: 0; padding: 14px; border: 1px solid var(--el-border-color-light); border-radius: 8px; background: var(--el-bg-color); }
  .security-mobile-list header { display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; align-items: center; }
  .security-mobile-list h3 { margin: 8px 0; font-size: 15px; overflow-wrap: anywhere; }
  .security-mobile-list dl { display: grid; grid-template-columns: 84px minmax(0, 1fr); gap: 8px; font-size: 13px; }
  .security-mobile-list dt { color: var(--el-text-color-secondary); }
  .security-mobile-list dd { margin: 0; overflow-wrap: anywhere; }
  .security-mobile-list footer { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  .security-mobile-list footer .el-button + .el-button { margin-left: 0; }
}
</style>
