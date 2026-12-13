<template>
  <!-- 按日折线图：SVG 自绘，不引入图表库（STA-03）；按容器实际宽度绘制，窄屏文字不缩小 -->
  <div ref="wrap" class="chart-wrap">
    <!-- 无数据或全为 0：给出说明；父组件可通过 empty-action 插槽放一个操作按钮 -->
    <el-empty v-if="!data.length || total === 0" :description="emptyText" :image-size="72" class="chart-empty">
      <slot name="empty-action" />
    </el-empty>
    <template v-else>
      <div class="legend" aria-hidden="true">
        <span class="legend-item">
          <span class="swatch swatch-line" />
          {{ label }}
        </span>
        <span v-if="showAverage" class="legend-item">
          <span class="swatch swatch-avg" />
          {{ averageLabel }} {{ format(avgLabel) }}
        </span>
      </div>
      <svg class="chart" :viewBox="`0 0 ${W} ${H}`" :width="W" :height="H" role="img" :aria-label="ariaLabel">
        <g v-for="t in ticks" :key="t.v">
          <line :x1="L" :x2="W - R" :y1="t.y" :y2="t.y" class="grid" :class="{ base: t.v === 0 }" />
          <text :x="L - 8" :y="t.y + 4" text-anchor="end" class="axis">{{ format(t.v) }}</text>
        </g>
        <text v-for="p in xLabels" :key="p.day" :x="p.x" :y="H - 8" text-anchor="middle" class="axis">{{ xLabel(p.day) }}</text>
        <path v-if="kind === 'line' && points.length > 1" :d="areaPath" class="area" />
        <line v-if="showAverage && avg > 0" :x1="L" :x2="W - R" :y1="y(avg)" :y2="y(avg)" class="avg" />
        <template v-if="kind === 'bar'">
          <rect v-for="p in points" :key="p.day" :x="p.x - barWidth / 2" :y="p.y" :width="barWidth"
            :height="Math.max(0, y(0) - p.y)" class="bar"><title>{{ p.day }}：{{ format(p.v) }}</title></rect>
        </template>
        <polyline v-if="kind === 'line' && points.length > 1" :points="points.map((p) => `${p.x},${p.y}`).join(' ')" class="line" />
        <template v-if="kind === 'line' && points.length <= dotLimit">
          <circle v-for="p in points" :key="p.day" :cx="p.x" :cy="p.y" r="3.5" class="dot">
            <title>{{ p.day }}：{{ format(p.v) }}</title>
          </circle>
        </template>
      </svg>
    </template>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

const props = defineProps({
  // [{ day: 'YYYY-MM-DD', value: number }]
  data: { type: Array, default: () => [] },
  label: { type: String, default: '' },
  // 是否整数指标（次数）；时长类为 false
  integer: { type: Boolean, default: true },
  format: { type: Function, default: (v) => String(v) },
  emptyText: { type: String, default: '所选日期范围内暂无数据' },
  kind: { type: String, default: 'line', validator: (value) => ['line', 'bar'].includes(value) },
  xLabel: { type: Function, default: (value) => value.slice(5) },
  averageLabel: { type: String, default: '日均' },
  showAverage: { type: Boolean, default: true },
});

// 宽度跟随容器（ResizeObserver），高度窄屏略低
const wrap = ref(null);
const W = ref(800);
const H = computed(() => (W.value < 480 ? 220 : 260));
const L = 64;
const R = 16;
const T = 16;
const B = 32;
const SEGMENTS = 5;

let ro;
onMounted(() => {
  if (!wrap.value || typeof ResizeObserver === 'undefined') return;
  ro = new ResizeObserver(([entry]) => {
    const w = Math.round(entry.contentRect.width);
    if (w > 0) W.value = Math.max(160, w);
  });
  ro.observe(wrap.value);
});
onBeforeUnmount(() => ro?.disconnect());

/** 向上取“好看”的刻度上限：1、2、5 × 10^n */
function niceCeil(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const f of [1, 2, 5, 10]) if (f * p >= v) return f * p;
  return 10 * p;
}

const yMax = computed(() => {
  const max = Math.max(0, ...props.data.map((d) => d.value || 0));
  const nice = niceCeil(max);
  return props.integer ? Math.max(SEGMENTS, nice) : nice;
});

const y = (v) => T + (H.value - T - B) * (1 - v / yMax.value);

const ticks = computed(() =>
  Array.from({ length: SEGMENTS + 1 }, (_, i) => {
    const v = (yMax.value / SEGMENTS) * i;
    return { v, y: y(v) };
  }),
);

const points = computed(() => {
  const n = props.data.length;
  const inner = W.value - L - R;
  return props.data.map((d, i) => ({
    day: d.day,
    v: d.value || 0,
    x: L + (props.kind === 'bar' ? inner * (i + 0.5) / n : n === 1 ? inner / 2 : (i * inner) / (n - 1)),
    y: y(d.value || 0),
  }));
});

const areaPath = computed(() => {
  const p = points.value;
  const base = y(0);
  return `M${p[0].x},${base} ${p.map((q) => `L${q.x},${q.y}`).join(' ')} L${p.at(-1).x},${base} Z`;
});

// x 轴标签间距约 72px，避免重叠
const barWidth = computed(() => Math.min(36, (W.value - L - R) / Math.max(1, props.data.length) * 0.6));
const xLabels = computed(() => {
  const max = Math.max(2, Math.floor((W.value - L - R) / 72));
  const step = Math.max(1, Math.ceil(points.value.length / max));
  return points.value.filter((_, i) => i % step === 0);
});
// 点之间至少约 10px 才画圆点
const dotLimit = computed(() => Math.min(62, Math.floor((W.value - L - R) / 10)));

const total = computed(() => props.data.reduce((s, d) => s + (d.value || 0), 0));
const avg = computed(() => (props.data.length ? total.value / props.data.length : 0));
// 次数类日均保留 1 位小数，时长类交给 format
const avgLabel = computed(() => (props.integer ? Math.round(avg.value * 10) / 10 : avg.value));

const ariaLabel = computed(
  () => `${props.label}按日${props.kind === 'bar' ? '柱状' : '折线'}图，共 ${props.data.length} 天${props.showAverage ? `，合计 ${props.format(total.value)}` : ''}`,
);
</script>

<style scoped>
.chart-wrap {
  width: 100%;
  min-width: 0;
}
.chart {
  display: block;
  width: 100%;
  height: auto;
}
.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
  margin-bottom: 8px;
  font-size: 13px;
  color: var(--el-text-color-regular);
  font-variant-numeric: tabular-nums;
}
.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.swatch {
  display: inline-block;
  width: 16px;
  height: 0;
  border-top: 2px solid var(--el-color-primary);
}
.swatch-avg {
  border-top: 1px dashed var(--el-text-color-secondary);
}
.grid {
  stroke: var(--glass-hairline, var(--el-border-color-lighter));
  stroke-width: 1;
}
.grid.base {
  stroke: var(--el-border-color-light);
}
.axis {
  fill: var(--el-text-color-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.avg {
  stroke: var(--el-text-color-secondary);
  stroke-width: 1;
  stroke-dasharray: 4 4;
  opacity: 0.7;
}
.line {
  fill: none;
  stroke: var(--el-color-primary);
  stroke-width: 2;
  stroke-linejoin: round;
  stroke-linecap: round;
}
.area {
  fill: var(--el-color-primary);
  opacity: 0.08;
}
.dot {
  fill: var(--el-bg-color);
  stroke: var(--el-color-primary);
  stroke-width: 2;
}
.bar { fill: var(--el-color-primary); opacity: 0.75; }
.chart-empty {
  padding: 24px 0;
}
</style>
