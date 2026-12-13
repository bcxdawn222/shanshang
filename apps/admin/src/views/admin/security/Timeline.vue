<template>
  <div class="security-timeline" v-loading="loading">
    <LoadError v-if="error" :message="error" :loading="loading" @retry="refresh" />
    <template v-else-if="data">
      <section v-if="data.devices.length">
        <h3>{{ target.ip ? '关联设备' : '近 7 日出口 IP' }}</h3>
        <div class="security-tags">
          <el-tag v-for="(item, index) in data.devices" :key="index" type="info">
            {{ 'code' in item ? `${item.name || item.code} (${item.code})` : item.ip }}
          </el-tag>
        </div>
      </section>
      <section v-if="data.rules.length">
        <h3>关联规则</h3>
        <p v-for="rule in data.rules" :key="rule.id"><el-tag :type="rule.kind === 'allow' ? 'success' : 'danger'">
          {{ rule.kind === 'allow' ? '白名单' : '封禁' }}</el-tag> <code>{{ rule.cidr }}</code>
          {{ rule.expiresAt === null ? '永久' : `到期 ${time(rule.expiresAt)}` }}<br />{{ rule.reason }}</p>
      </section>
      <h3>最近事件</h3>
      <el-empty v-if="!data.items.length" description="暂无事件" :image-size="64" />
      <el-timeline v-else>
        <el-timeline-item v-for="event in data.items" :key="event.id" :timestamp="time(event.lastAt)" placement="top"
          :type="LEVEL_COLORS[event.level]">
          <strong>{{ LEVEL_LABELS[event.level] }} · {{ signalLabel(event.signal) }}</strong>
          <p>{{ ACTION_LABELS[event.action] }} · {{ event.count }} 次 · 风险分 {{ event.score }}</p>
          <p><code>{{ event.ip }}</code> <span v-if="event.deviceId"> / {{ event.deviceCode || `设备 #${event.deviceId}` }}</span></p>
          <p class="muted"><code>{{ event.method }} {{ event.path }}</code></p>
          <p v-if="event.note">{{ event.note }}</p>
          <p v-if="event.ua" class="muted">{{ event.ua }}</p>
        </el-timeline-item>
      </el-timeline>
    </template>
  </div>
</template>

<script setup lang="ts">
import { api } from '../../../api.js';
import LoadError from '../../../components/LoadError.vue';
import { parseTimeline, type TimelineTarget } from './types';
import { ACTION_LABELS, LEVEL_COLORS, LEVEL_LABELS, signalLabel, time, useSecurityResource } from './ui';
const props = defineProps<{ target: TimelineTarget }>();
const { data, error, loading, refresh } = useSecurityResource(async signal =>
  parseTimeline(await api('admin/security/timeline', { query: props.target, signal })));
</script>

<style scoped>
.security-timeline { min-height: 120px; overflow-wrap: anywhere; }
section { margin-bottom: 24px; }
h3 { margin: 0 0 16px; font-size: 15px; }
p { margin: 6px 0; font-size: 13px; line-height: 1.6; }
</style>
