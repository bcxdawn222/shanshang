import { isRecord } from './consumer.ts';

export const NETWORK_LEVELS = ['Unknown', 'Excellent', 'Good', 'Poor', 'Bad', 'VeryBad', 'Down'] as const;
export type NetworkLevel = typeof NETWORK_LEVELS[number];
export const METRIC_LIMITS = { captureFps: 240, encodeFps: 240, sendFps: 240, decodeFps: 240,
  renderFps: 240, bitrateKbps: 1_000_000, packetLossPercent: 100 } as const;
export type Metric = keyof typeof METRIC_LIMITS;
export interface DeviceRuntime extends Record<Metric, number | null> {
  state: 'idle' | 'connecting' | 'running' | 'error';
  scene: 'tryon' | 'character' | null;
  visible: boolean;
  sampleAgeMs: number | null;
  uiDelayMs: number;
  errorCode: 'sdk' | 'session' | 'camera' | null;
  uplink: NetworkLevel | null;
  downlink: NetworkLevel | null;
}
export const ISSUE_CODES = ['session', 'ui', 'capture', 'uplink', 'network', 'decode', 'render'] as const;
export type RuntimeIssue = typeof ISSUE_CODES[number];
export type RuntimeStatus = 'idle' | 'connecting' | 'normal' | 'warning' | 'unknown' | 'background' | 'stale';
export interface RuntimeIncident { receivedAt: number; sample: DeviceRuntime; issues: RuntimeIssue[] }
export interface PerformanceView extends RuntimeIncident {
  status: RuntimeStatus;
  lastIssue: RuntimeIncident | null;
}
const validNumber = (value: unknown, max: number) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
export const isNetworkLevel = (value: unknown): value is NetworkLevel =>
  NETWORK_LEVELS.some(level => level === value);
const STATES = ['idle', 'connecting', 'running', 'error'] as const;
const ERROR_CODES = ['sdk', 'session', 'camera'] as const;
const STATUSES = ['idle', 'connecting', 'normal', 'warning', 'unknown', 'background', 'stale'] as const;
export function isDeviceRuntime(value: unknown): value is DeviceRuntime {
  return isRecord(value) && STATES.some(state => state === value.state)
    && (value.scene === null || value.scene === 'tryon' || value.scene === 'character')
    && typeof value.visible === 'boolean'
    && (value.sampleAgeMs === null || validNumber(value.sampleAgeMs, 86_400_000))
    && validNumber(value.uiDelayMs, 86_400_000)
    && (value.errorCode === null || ERROR_CODES.some(code => code === value.errorCode))
    && (value.uplink === null || isNetworkLevel(value.uplink))
    && (value.downlink === null || isNetworkLevel(value.downlink))
    && Object.entries(METRIC_LIMITS).every(([key, max]) => value[key] === null || validNumber(value[key], max));
}
const isIssues = (value: unknown): value is RuntimeIssue[] =>
  Array.isArray(value) && value.every(code => ISSUE_CODES.some(issue => issue === code));
function isIncident(value: unknown): value is RuntimeIncident {
  return isRecord(value) && validNumber(value.receivedAt, Number.MAX_SAFE_INTEGER)
    && isDeviceRuntime(value.sample) && isIssues(value.issues);
}
export function isPerformanceView(value: unknown): value is PerformanceView {
  return isIncident(value) && isRecord(value)
    && STATUSES.some(status => status === value.status)
    && (value.lastIssue === null || isIncident(value.lastIssue));
}
export function runtimeIssues(sample: DeviceRuntime): RuntimeIssue[] {
  if (sample.state === 'error' || sample.errorCode) return ['session'];
  if (!sample.visible) return [];
  const issues: RuntimeIssue[] = [];
  if (sample.uiDelayMs >= 1000) issues.push('ui');
  if (sample.state !== 'running' || sample.sampleAgeMs === null || sample.sampleAgeMs > 15_000) return issues;
  if (sample.captureFps !== null && sample.captureFps < 12) issues.push('capture');
  if ((sample.encodeFps !== null && sample.encodeFps < 12) || (sample.sendFps !== null && sample.sendFps < 12)) issues.push('uplink');
  if ((sample.packetLossPercent !== null && sample.packetLossPercent >= 5)
    || [sample.uplink, sample.downlink].some(level => level && ['Poor', 'Bad', 'VeryBad', 'Down'].includes(level))) issues.push('network');
  if (sample.decodeFps !== null && sample.decodeFps < 12) issues.push('decode');
  if (sample.renderFps !== null && sample.renderFps < 12) issues.push('render');
  return issues;
}
export function runtimeStatus(sample: DeviceRuntime, ageMs: number): RuntimeStatus {
  if (ageMs > 45_000) return 'stale';
  if (runtimeIssues(sample).length) return 'warning';
  if (!sample.visible) return 'background';
  if (sample.state === 'idle') return 'idle';
  if (sample.state === 'connecting') return 'connecting';
  if (sample.sampleAgeMs === null || sample.sampleAgeMs > 15_000
    || [sample.captureFps, sample.sendFps, sample.decodeFps, sample.renderFps].some(value => value === null)) return 'unknown';
  return 'normal';
}
export const RUNTIME_LABELS: Record<RuntimeStatus, string> = {
  idle: '待机', connecting: '准备中', normal: '采样平稳', warning: '疑似异常',
  unknown: '暂无有效样本', background: '后台运行', stale: '数据已过期',
};
export const ISSUE_ADVICE: Record<RuntimeIssue, { label: string; advice: string }> = {
  session: { label: '会话异常', advice: '核对设备最近错误与上游服务额度、角色参考图及网络；不要连续重复创建付费会话。' },
  ui: { label: '界面调度延迟', advice: '检查广告机前台负载、浏览器进程和硬件加速；该数值不是系统CPU使用率。' },
  capture: { label: '采集帧率低', advice: '检查摄像头曝光、照明和USB连接，关闭其他占用摄像头的程序。' },
  uplink: { label: '编码或发送帧率低', advice: '对比采集帧率；若采集稳定，优先检查编码负载和设备自定义清晰度。' },
  network: { label: '网络质量下降', advice: '对比丢包和上下行等级，优先检查有线连接、共享下载与网络稳定性。' },
  decode: { label: '解码帧率低', advice: '网络稳定时检查硬件解码和显卡驱动，并对照降低输出档位后的数据。' },
  render: { label: '显示帧率低', advice: '对比解码帧率；解码稳定而显示低时检查浏览器渲染、显示刷新率和前台负载。' },
};
