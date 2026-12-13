import { request } from './api.js';
import { acceptSegmentPoints } from './pointsState';

/**
 * 试穿离屏时长上报（计费）。
 * 每件服饰离屏时生成一段 { seq, garmentId, durationMs }，先写 localStorage 再上报；
 * 失败的留在队列里，下次心跳 / 下次开机重试。服务端按 device + sessionId + seq 幂等。
 */
const QUEUE_KEY = 'shanshang.segments.v1';
const MAX_SEGMENT_MS = 600_000;
const MAX_BATCH = 50;
const MAX_QUEUE = 500;
const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export function randomSessionId(length = 16) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => ID_CHARS[b % ID_CHARS.length]).join('');
}

let memQueue = null;
let identityEpoch = 0;

function readQueue() {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const v = raw ? JSON.parse(raw) : null;
    if (Array.isArray(v)) {
      if (memQueue && memQueue.length > v.length) return [...memQueue];
      memQueue = v;
      return [...v];
    }
  } catch {
    // 忽略存储异常，回退内存队列
  }
  return memQueue ? [...memQueue] : [];
}

function writeQueue(queue) {
  const bounded = queue.slice(-MAX_QUEUE);
  memQueue = bounded;
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(bounded));
  } catch (error) {
    console.warn('[segments] 写入本地队列失败，已暂存内存队列', error);
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('shanshang:device-identity-changed', () => {
    identityEpoch++;
    memQueue = [];
    try {
      localStorage.removeItem(QUEUE_KEY);
    } catch {
      // 忽略存储只读环境
    }
  });
}

const keyOf = (s) => `${s.sessionId}:${s.seq}`;

function appendQueue(segments) {
  const next = [...readQueue(), ...segments];
  if (next.length > MAX_QUEUE) {
    console.warn(`[segments] 队列超过 ${MAX_QUEUE} 条，保留最新记录`);
  }
  writeQueue(next.slice(-MAX_QUEUE));
}

function removeFromQueue(segments) {
  const done = new Set(segments.map(keyOf));
  writeQueue(readQueue().filter((s) => !done.has(keyOf(s))));
}

let flushing = null;

/** 把本地队列按 sessionId 分批上报；网络/服务端异常就停下，留到下次 */
export function flushSegments({ keepalive = false } = {}) {
  if (flushing && !keepalive) return flushing;
  const epoch = identityEpoch;
  const run = Promise.resolve().then(async () => {
    try {
      let queue = readQueue();
      while (queue.length) {
        const sessionId = queue[0].sessionId;
        const batch = queue.filter((s) => s.sessionId === sessionId).slice(0, MAX_BATCH);
        const { status, data } = await request('device/tryon/segments', {
          method: 'POST',
          keepalive,
          body: {
            sessionId,
            segments: batch.map(({ seq, garmentId, durationMs, occurredAt }) => ({ seq, garmentId, durationMs, ...(occurredAt === undefined ? {} : { occurredAt }) })),
          },
        });
        if (epoch !== identityEpoch) break;
        if (status === 200) {
          removeFromQueue(batch);
          acceptSegmentPoints(data);
          window.dispatchEvent(new Event('shanshang:tryon-settled'));
        } else if (status === 400 || (status === 403 && data?.error?.code === 'BILLING_MISMATCH')) {
          // 数据非法或服务端已切换权威计费（滞留旧段已失效），丢弃本地批次避免无限重试触发安全告警
          console.warn('[segments] 服务端拒收，已丢弃', data?.error?.code, data?.error?.message, batch);
          removeFromQueue(batch);
        } else {
          break; // 401/其他403/5xx：保留，稍后重试
        }
        if (keepalive) break;
        queue = readQueue();
      }
    } catch (error) {
      console.warn('[segments] 上报失败，稍后重试', error?.message || error);
    } finally {
      if (flushing === run) flushing = null;
    }
  });
  if (!keepalive) flushing = run;
  return run;
}

/**
 * 一次试穿（进入试穿页到离开）的计时器。open 开始计一件，close 结束当前件并入队。
 * 计时用 performance.now()，不受系统时间调整影响。
 */
export function createBilling({ onStart, onEnd } = {}) {
  const sessionId = randomSessionId(16);
  let seq = 0;
  let current = null;

  // 埋点钩子（tryon_start / tryon_end）：与计费同一时机、同一时长，异常不影响计费
  function notify(fn, ...args) {
    try {
      fn?.(...args);
    } catch (error) {
      console.warn('[segments] 埋点回调异常', error);
    }
  }

  function close({ keepalive = false } = {}) {
    if (!current) return;
    const { garmentId, startedAt, startedAtWall } = current;
    current = null;
    const durationMs = Math.min(MAX_SEGMENT_MS, Math.max(0, Math.round(performance.now() - startedAt)));
    notify(onEnd, { garmentId, durationMs }, { keepalive });
    if (durationMs <= 0) return;
    appendQueue([{ sessionId, seq: seq++, garmentId, durationMs, occurredAt: startedAtWall }]);
    void flushSegments({ keepalive });
  }

  function open(garmentId) {
    close();
    current = { garmentId, startedAt: performance.now(), startedAtWall: Date.now() };
    notify(onStart, { garmentId });
  }

  return {
    sessionId,
    open,
    close,
    get activeGarmentId() {
      return current?.garmentId ?? null;
    },
  };
}
