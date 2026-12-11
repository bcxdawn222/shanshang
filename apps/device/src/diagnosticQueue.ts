import { request } from './api.js';
import { tryonDiagnostic } from './tryonErrors.js';
import { randomUuid, isUuid } from './randomId.ts';
import { isRecord } from '../../../packages/shared/src/consumer.ts';
import type { PlaybackIssue } from './views/diagnostics.ts';

interface Diagnostic {
  reason: string; occurredAt: number; errorCode?: string; reasonCode?: string; failureStage?: string;
  rtcErrorCode?: string; httpStatus?: string; businessCode?: string; serverCloseReason?: string;
}
interface Pending { id: string; payload: Diagnostic }
const KEY = 'shanshang.diagnostics.v1';
const fields = ['errorCode', 'reasonCode', 'failureStage', 'rtcErrorCode', 'httpStatus', 'businessCode', 'serverCloseReason'] as const;
let queue: Pending[] | undefined, flushing: Promise<void> | null = null;
function read(): Pending[] {
  if (queue) return queue;
  queue = [];
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) || '[]');
    if (Array.isArray(value)) for (const row of value) {
      if (!isRecord(row) || !isUuid(row.id) || !isRecord(row.payload)) continue;
      const p = row.payload;
      if (typeof p.reason !== 'string' || !['client', 'session_inactive', 'heartbeat_error', 'overloaded', 'error', 'connect_failed'].includes(p.reason)
        || typeof p.occurredAt !== 'number' || !Number.isSafeInteger(p.occurredAt) || p.occurredAt < 0) continue;
      const payload: Diagnostic = { reason: p.reason, occurredAt: p.occurredAt };
      for (const key of fields) {
        const code = p[key];
        if (typeof code === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(code) && !/^(uk|tk)-/i.test(code)) payload[key] = code;
      }
      queue.push({ id: row.id, payload });
    }
  } catch (error) { console.warn('[sync] 诊断队列无法读取', error); }
  queue = queue.slice(-200);
  return queue;
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(read())); }
  catch (error) { console.warn('[sync] 诊断仅保存在当前页面内存，无法跨重启保留', error); }
}
export const pendingDiagnostics = () => read().length;
export function reportPlaybackIssue(issue: PlaybackIssue) {
  void reportDiagnostic(Object.assign(new Error(issue.errorCode), {
    code: issue.errorCode,
    details: { reason_code: issue.reasonCode, failure_stage: issue.failureStage },
  }), 'error');
}
export function reportDiagnostic(error: unknown, reason = 'error', stage?: string, fallbackCode?: string) {
  const raw = tryonDiagnostic(error, reason);
  const payload: Diagnostic = { reason: raw.reason, occurredAt: Date.now() };
  for (const key of fields) if (typeof raw[key] === 'string') payload[key] = raw[key];
  if (stage && !payload.failureStage) payload.failureStage = stage;
  if (fallbackCode && !payload.errorCode) payload.errorCode = fallbackCode;
  if (read().length >= 200) console.warn('[sync] 诊断队列已满，保留最近200条');
  queue = [...read(), { id: randomUuid(), payload }].slice(-200); save();
  return flushDiagnostics();
}
const MAX_FLUSH_PER_RUN = 20;

export function flushDiagnostics({ signal }: { signal?: AbortSignal } = {}): Promise<void> {
  if (flushing) return flushing;
  flushing = Promise.resolve().then(async () => {
    let sent = 0;
    while (read().length && sent < MAX_FLUSH_PER_RUN && !signal?.aborted) {
      const row = read()[0];
      const response = await request('device/tryon/error', { method: 'POST', body: row.payload, signal });
      if (response.status !== 200 && response.status !== 400) break;
      if (response.status === 400) console.warn('[sync] 丢弃格式不被服务端接受的诊断', row.id);
      queue = read().filter(value => value.id !== row.id); save();
      sent += 1;
    }
  }).catch(error => {
    if (!signal?.aborted) console.warn('[sync] 诊断待恢复连接后补传', error);
  }).finally(() => { flushing = null; });
  return flushing;
}
