import type { Db } from '../payments/types.ts';
import { isDeviceRuntime, METRIC_LIMITS, NETWORK_LEVELS, runtimeIssues, runtimeStatus,
  type DeviceRuntime, type PerformanceView } from '../../../../packages/shared/src/devicePerformance.ts';
import { idleAdSchema } from './deviceIdleAd.ts';

const nullableNumber = (maximum: number) => ({ type: ['number', 'null'], minimum: 0, maximum });
const properties = {
  state: { type: 'string', enum: ['idle', 'connecting', 'running', 'error'] },
  scene: { enum: ['tryon', 'character', null] }, visible: { type: 'boolean' },
  sampleAgeMs: nullableNumber(86_400_000), uiDelayMs: { type: 'number', minimum: 0, maximum: 86_400_000 },
  errorCode: { enum: ['sdk', 'session', 'camera', null] },
  uplink: { enum: [...NETWORK_LEVELS, null] }, downlink: { enum: [...NETWORK_LEVELS, null] },
  ...Object.fromEntries(Object.entries(METRIC_LIMITS).map(([key, maximum]) => [key, nullableNumber(maximum)])),
};
export const heartbeatBody = { type: 'object', additionalProperties: false,
  properties: { runtime: { type: 'object', additionalProperties: false,
    required: Object.keys(properties), properties },
  // 待机视频当前实际设置（设备本机），后台据此显示「设备当前」
  idleAd: idleAdSchema } };

export function saveDevicePerformance(db: Db, deviceId: number, sample: DeviceRuntime, now: number) {
  const snapshot = JSON.stringify(sample), hasIssue = runtimeIssues(sample).length > 0;
  db.prepare(`INSERT INTO device_performance(device_id,snapshot,received_at,last_issue_snapshot,last_issue_at)
    VALUES(?,?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET snapshot=excluded.snapshot,received_at=excluded.received_at,
    last_issue_snapshot=COALESCE(excluded.last_issue_snapshot,device_performance.last_issue_snapshot),
    last_issue_at=COALESCE(excluded.last_issue_at,device_performance.last_issue_at)`)
    .run(deviceId, snapshot, now, hasIssue ? snapshot : null, hasIssue ? now : null);
}
interface RuntimeRow {
  runtime_json?: string | null; runtime_at?: number | null;
  last_issue_json?: string | null; last_issue_at?: number | null;
}
function storedRuntime(json: string): DeviceRuntime | null {
  try {
    const value: unknown = JSON.parse(json);
    return isDeviceRuntime(value) ? value : null;
  } catch {
    return null;
  }
}
export function devicePerformanceView(row: RuntimeRow, now: number): PerformanceView | null {
  if (!row.runtime_json || row.runtime_at === null || row.runtime_at === undefined) return null;
  const sample = storedRuntime(row.runtime_json);
  if (!sample) return null;
  const previous = row.last_issue_json ? storedRuntime(row.last_issue_json) : null;
  return { receivedAt: row.runtime_at, sample, status: runtimeStatus(sample, now - row.runtime_at),
    issues: runtimeIssues(sample), lastIssue: previous && row.last_issue_at !== null && row.last_issue_at !== undefined
      ? { receivedAt: row.last_issue_at, sample: previous, issues: runtimeIssues(previous) } : null };
}
