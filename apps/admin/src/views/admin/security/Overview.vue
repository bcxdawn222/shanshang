<template>
  <section>
    <div class="security-toolbar">
      <div class="security-filters">
        <span>防护模式</span>
        <el-radio-group :model-value="data?.mode" :disabled="!data || saving || data.modeSource === 'env'"
          aria-label="防护模式" @change="changeMode">
          <el-radio-button v-for="(label, value) in MODE_LABELS" :key="value" :value="value">{{ label }}</el-radio-button>
        </el-radio-group>
      </div>
      <el-button :icon="Refresh" :loading="loading" @click="refresh">刷新</el-button>
    </div>
    <el-alert v-if="data?.modeSource === 'env'" title="防护模式由服务器配置锁定，需联系运维调整。" type="info" :closable="false" show-icon />
    <el-alert v-if="data?.mode === 'off'" title="IP 防护已关闭，当前不会按 IP 规则拦截请求。" type="warning" :closable="false" show-icon />
    <LoadError v-if="error" :message="error" :loading="loading" @retry="refresh" />
    <el-skeleton v-else-if="!data" :rows="8" animated />
    <div v-else v-loading="loading">
      <div class="security-tags overview-status">
        <el-tag :type="data.engineConfigured ? 'success' : 'warning'">渲染服务{{ data.engineConfigured ? '已配置' : '未配置' }}</el-tag>
        <el-tag type="info">设备身份校验：{{ data.bearerPolicy === 'require' ? '必须携带' : '过渡观察' }}</el-tag>
        <span class="muted">近 24 小时未携带身份：{{ count(data.last24h.noBearer) }} 次</span>
      </div>
      <div class="overview-metrics">
        <article v-for="metric in metrics" :key="metric.label">
          <span class="muted">{{ metric.label }}</span><strong class="security-numbers">{{ count(metric.value) }}</strong>
        </article>
      </div>
      <p class="muted">有效封禁：自动 {{ data.activeBlocks.auto }} 条，人工 {{ data.activeBlocks.manual }} 条；
        白名单 {{ data.allowRules }} 条；受保护出口 {{ data.protectedIps }} 个</p>
      <section class="security-section">
        <div class="security-toolbar">
          <h3>近 24 小时趋势</h3>
          <el-radio-group v-model="level" size="small" aria-label="趋势级别">
            <el-radio-button v-for="(label, value) in LEVEL_LABELS" :key="value" :value="value">{{ label }}</el-radio-button>
          </el-radio-group>
        </div>
        <el-empty v-if="!chartData.some(item => item.value)" description="近 24 小时没有此类事件" :image-size="72" />
        <figure v-else class="hourly-chart" :aria-label="`近24小时${LEVEL_LABELS[level]}事件趋势`">
          <div class="chart-scale"><span>{{ chartMax }}</span><span>{{ Math.round(chartMax / 2) }}</span><span>0</span></div>
          <div class="chart-plot">
            <div v-for="item in chartData" :key="item.hourAt" class="chart-column">
              <div class="chart-bar" :style="{ height: `${item.value / chartMax * 100}%` }"
                :title="`${time(item.hourAt)}：${item.value} 次`"></div>
            </div>
          </div>
          <figcaption><span v-for="item in chartLabels" :key="item.hourAt">{{ hour(item.hourAt) }}</span></figcaption>
        </figure>
      </section>
      <section class="security-section">
        <h3>风险 IP</h3>
        <el-table :data="data.topIps" class="security-table" stripe border empty-text="暂无风险 IP">
          <el-table-column label="IP" min-width="145">
            <template #default="{ row }"><el-button link type="primary" @click="emit('timeline', { ip: row.ip })">{{ row.ip }}</el-button></template>
          </el-table-column>
          <el-table-column prop="score" label="风险分" width="85" />
          <el-table-column prop="events" label="事件数" width="85" />
          <el-table-column label="状态" min-width="130">
            <template #default="{ row }"><el-tag :type="row.protected ? 'success' : row.blocked ? 'danger' : 'info'">
              {{ row.protected ? '活跃设备保护' : row.blocked ? '已封禁' : '观察中' }}
            </el-tag></template>
          </el-table-column>
          <el-table-column label="最近事件" min-width="165"><template #default="{ row }">{{ time(row.lastAt) }}</template></el-table-column>
        </el-table>
      </section>
      <section class="security-section">
        <h3>用量对账缺口</h3>
        <p class="muted">当日设备可能延迟补报，当前数值仅供参考。</p>
        <el-table :data="data.usageGaps" class="security-table" stripe border empty-text="暂无对账缺口">
          <el-table-column label="设备" min-width="170">
            <template #default="{ row }"><el-button link type="primary" @click="emit('timeline', { deviceId: row.deviceId })">
              {{ row.name || row.code }}
            </el-button><div class="muted">{{ row.code }}</div></template>
          </el-table-column>
          <el-table-column prop="day" label="日期" width="110" />
          <el-table-column label="服务时长" min-width="120"><template #default="{ row }">{{ duration(row.proxyMs) }}</template></el-table-column>
          <el-table-column label="设备上报" min-width="120"><template #default="{ row }">{{ duration(row.reportedMs) }}</template></el-table-column>
          <el-table-column label="缺口" min-width="120"><template #default="{ row }">{{ duration(row.gapMs) }}</template></el-table-column>
        </el-table>
      </section>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { Refresh } from '@element-plus/icons-vue';
import { api } from '../../../api.js';
import LoadError from '../../../components/LoadError.vue';
import { parseMode, parseModeResponse, parseOverview, type Level, type TimelineTarget } from './types';
import { confirmAction, count, duration, LEVEL_LABELS, MODE_LABELS, performAction, time, useSecurityResource } from './ui';

const emit = defineEmits<{ timeline: [target: TimelineTarget] }>();
const { data, loading, error, refresh } = useSecurityResource(async signal =>
  parseOverview(await api('admin/security/overview', { signal })));
const saving = ref(false), level = ref<Level>('D');
const metrics = computed(() => !data.value ? [] : [
  { label: '全部事件', value: data.value.last24h.total }, { label: '高危事件', value: data.value.last24h.byLevel.D },
  { label: '异常事件', value: data.value.last24h.byLevel.S }, { label: '蜜罐命中', value: data.value.last24h.honeypotHits },
  { label: '票据校验失败', value: data.value.last24h.forgedTokens }, { label: '已拦截', value: data.value.last24h.blocked },
  { label: '观察命中', value: data.value.last24h.wouldBlock },
]);
const chartData = computed(() => data.value?.trend.map(row => ({ hourAt: row.hourAt, value: row[level.value] })) || []);
const chartMax = computed(() => Math.max(1, ...chartData.value.map(row => row.value)));
const chartLabels = computed(() => chartData.value.filter((_, index) => index % 6 === 0 || index === 23));
const hour = (value: number) => new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
async function changeMode(value: unknown) {
  const mode = parseMode(value);
  if (!data.value || data.value.mode === mode || data.value.modeSource === 'env' || saving.value) return;
  if (!(await confirmAction(`确定切换为“${MODE_LABELS[mode]}”模式？`, '切换防护模式', '确认切换'))) return;
  saving.value = true;
  try {
    if (await performAction(async () => parseModeResponse(await api('admin/security/mode',
      { method: 'PUT', body: { mode } })), '防护模式已更新')) await refresh();
  } finally { saving.value = false; }
}
</script>

<style scoped>
.overview-status { margin: 0 0 16px; }
.overview-metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(135px, 1fr)); gap: 12px; }
.overview-metrics article { padding: 16px; border: 1px solid var(--el-border-color-light); border-radius: 8px; background: var(--el-bg-color); }
.overview-metrics span { display: block; font-size: 13px; }
.overview-metrics strong { display: block; margin-top: 8px; font-size: 24px; line-height: 30px; }
.hourly-chart { display: grid; grid-template-columns: 38px minmax(0, 1fr); gap: 8px; margin: 0; }
.chart-scale { display: flex; flex-direction: column; justify-content: space-between; align-items: flex-end; font-size: 12px; color: var(--el-text-color-secondary); }
.chart-plot { display: grid; grid-template-columns: repeat(24, minmax(0, 1fr)); gap: 4px; height: 220px; border-bottom: 1px solid var(--el-border-color); }
.chart-column { display: flex; align-items: flex-end; min-width: 0; height: 100%; }
.chart-bar { width: 100%; min-height: 1px; background: var(--el-color-primary); border-radius: 2px 2px 0 0; }
figcaption { grid-column: 2; display: flex; justify-content: space-between; font-size: 12px; color: var(--el-text-color-secondary); }
</style>
