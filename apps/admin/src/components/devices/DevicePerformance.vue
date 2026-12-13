<script setup lang="ts">
import { computed } from 'vue';
import { Download } from '@element-plus/icons-vue';
import { isPerformanceView, ISSUE_ADVICE, RUNTIME_LABELS,
  type PerformanceView } from '../../../../../packages/shared/src/devicePerformance.ts';

const props = defineProps<{ value: unknown; deviceCode: string }>();
type Parsed = { kind: 'missing' | 'invalid' } | { kind: 'valid'; value: PerformanceView };
const parsed = computed<Parsed>(() => props.value == null ? { kind: 'missing' }
  : isPerformanceView(props.value) ? { kind: 'valid', value: props.value } : { kind: 'invalid' });
const data = computed(() => parsed.value.kind === 'valid' ? parsed.value.value : null);
const metrics = [
  ['采集', 'captureFps', 'fps'], ['编码', 'encodeFps', 'fps'], ['发送', 'sendFps', 'fps'],
  ['解码', 'decodeFps', 'fps'], ['显示', 'renderFps', 'fps'], ['上行码率', 'bitrateKbps', 'kbps'],
  ['最大丢包', 'packetLossPercent', '%'], ['界面调度延迟', 'uiDelayMs', 'ms'],
] as const;
const number = (value: number | null) => value === null ? '—' : value.toFixed(value % 1 ? 1 : 0);
const time = (value: number) => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
const network = (value: string | null) => value === null ? '—'
  : ({ Unknown: '未知', Excellent: '优秀', Good: '良好', Poor: '较差', Bad: '差', VeryBad: '很差', Down: '中断' }[value] ?? value);
function download() {
  if (!data.value) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify({ deviceCode: props.deviceCode, ...data.value }, null, 2)],
    { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url; link.download = `device-${props.deviceCode}-performance.json`;
  link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
</script>
<template>
  <el-alert v-if="parsed.kind === 'invalid'" title="设备性能数据格式不正确" type="error" :closable="false" />
  <el-empty v-else-if="!data" description="暂无设备性能数据" :image-size="80" />
  <section v-else class="performance-detail">
    <header>
      <div><strong>{{ RUNTIME_LABELS[data.status] }}</strong><p>{{ deviceCode }} · {{ time(data.receivedAt) }}</p></div>
      <el-tooltip content="导出数值诊断"><el-button :icon="Download" aria-label="导出数值诊断" @click="download" /></el-tooltip>
    </header>
    <dl class="performance-metrics">
      <div v-for="[label,key,unit] in metrics" :key="key"><dt>{{ label }}</dt><dd>{{ number(data.sample[key]) }} <small>{{ unit }}</small></dd></div>
      <div><dt>上行网络</dt><dd>{{ network(data.sample.uplink) }}</dd></div>
      <div><dt>下行网络</dt><dd>{{ network(data.sample.downlink) }}</dd></div>
      <div><dt>场景</dt><dd>{{ data.sample.scene === 'tryon' ? '普通试穿' : data.sample.scene === 'character' ? '角色体验' : '待机' }}</dd></div>
      <div><dt>SDK样本年龄</dt><dd>{{ number(data.sample.sampleAgeMs === null ? null : data.sample.sampleAgeMs / 1000) }} <small>秒</small></dd></div>
    </dl>
    <p v-for="issue in data.issues" :key="issue" class="performance-advice"><strong>{{ ISSUE_ADVICE[issue].label }}</strong>：{{ ISSUE_ADVICE[issue].advice }}</p>
    <section v-if="data.lastIssue" class="performance-incident">
      <h3>最近一次异常</h3>
      <p>{{ time(data.lastIssue.receivedAt) }}</p>
      <p>采集 {{ number(data.lastIssue.sample.captureFps) }} / 发送 {{ number(data.lastIssue.sample.sendFps) }} /
        解码 {{ number(data.lastIssue.sample.decodeFps) }} / 显示 {{ number(data.lastIssue.sample.renderFps) }} fps</p>
      <p v-for="issue in data.lastIssue.issues" :key="issue">{{ ISSUE_ADVICE[issue].label }}：{{ ISSUE_ADVICE[issue].advice }}</p>
    </section>
  </section>
</template>
<style scoped>
.performance-detail header{display:flex;justify-content:space-between;gap:16px;align-items:flex-start}
.performance-detail p{font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.performance-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin:20px 0}
.performance-metrics div{min-width:0}.performance-metrics dt{font-size:12px;color:var(--el-text-color-secondary)}
.performance-metrics dd{margin:6px 0 0;font-size:18px;font-variant-numeric:tabular-nums}
.performance-metrics small{font-size:12px;color:var(--el-text-color-secondary)}
.performance-incident{border-top:1px solid var(--glass-edge);margin-top:20px;padding-top:12px}
.performance-incident h3{font-size:15px}
@media(max-width:650px){.performance-metrics{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}}
</style>
