import { randomBytes } from 'node:crypto';
import type { Db } from '../payments/types.ts';
import { appendEntry, billingTarget, costMilli, getPointsConfig } from './points.js';
import { billingModeForDevice, billingOptions, canStart, ensureWindow } from './deviceHours.ts';
import { sealRtToken, unsealRtTokenResult } from './rtToken.js';

export type CapabilityScope = 'tryon' | 'character' | 'test';
export type EntitlementType = 'tryon' | 'character_order' | 'test_access';

export interface RtCapabilityRow {
  token_id: string;
  device_id: number;
  scope: CapabilityScope;
  entitlement_type: EntitlementType;
  entitlement_id: string;
  model: string;
  ref_hash: string | null;
  upstream_session_id: string | null;
  sealed_token: string | null;
  max_deadline_at: number;
  revoked_at: number | null;
  revoke_reason: string | null;
  created_at: number;
}

export interface TryonBillingSessionRow {
  id: number;
  device_id: number;
  rt_session_id: string;
  token_id: string;
  active_garment_id: number | null;
  active_merchant_id: number | null;
  segment_started_at: number | null;
  billed_ms: number;
  segment_seq: number;
  started_at: number;
  last_heartbeat_at: number;
  closed_at: number | null;
}

export interface CapabilityContext {
  db: Db;
  now: () => number;
  config: {
    sessionSecret?: string;
    xmax: { apiBase: string; apiKey: string; keyExpireSeconds: number };
    billing?: { tryonMode: string; allowLegacyRtToken: boolean };
  };
  fetchImpl?: typeof fetch;
  closeSignal?: AbortSignal;
  log?: { warn?: (obj: Record<string, unknown>, msg: string) => void };
}

const HEARTBEAT_WATERMARK_MS = 30_000;
const STALE_SESSION_TIMEOUT_MS = 45_000;
const MAX_SEGMENT_SETTLE_MS = 600_000;
const RECENT_TRYON_WINDOW_MS = 15 * 60_000;
const inFlightSingleSessions = new Set<string>();
const HOURS_EXHAUSTED_MESSAGE = '试穿时长已用完，请联系销售充值';

/** 时长用完不是安全事件：signal 为 null，转发层不记安全信号 */
type RtSignal = 'rt.cap' | 'rt.session_bound' | null;

function isHourly(ctx: CapabilityContext, deviceId: number): boolean {
  return billingModeForDevice(ctx.db, billingOptions(ctx.db), deviceId) === 'hourly';
}

function hoursExhausted() {
  return { ok: false as const, status: 402, code: 'HOURS_EXHAUSTED', signal: null, message: HOURS_EXHAUSTED_MESSAGE };
}

/** 按小时设备没时长了：结束计费会话并关闭上游渲染，设备弹充值页 */
function closeForHours(ctx: CapabilityContext, cap: RtCapabilityRow, sessionId: string): void {
  ctx.db.transaction(() => {
    const row = ctx.db.prepare<TryonBillingSessionRow>(
      'SELECT * FROM tryon_billing_session WHERE rt_session_id = ? AND device_id = ? AND closed_at IS NULL',
    ).get(sessionId, cap.device_id);
    if (row) settleTryonSessionRow(ctx, row.id, ctx.now(), true);
  })();
  forceCloseUpstream(ctx, sessionId, cap.sealed_token, ctx.log);
}

export function issueCapability(
  ctx: CapabilityContext,
  input: {
    key: string;
    deviceId: number;
    exp: number | null;
    maxDeadlineAt: number | null;
    epoch: number;
    model: string;
    scope: CapabilityScope;
    entitlementType: EntitlementType;
    entitlementId: string;
    refHash: string | null;
  },
): { tokenId: string; token: string; maxDeadlineAt: number } {
  const nowMs = ctx.now();
  const hardExpiry = nowMs + ctx.config.xmax.keyExpireSeconds * 1000;
  const maxDeadlineAt = Math.min(input.exp ?? Infinity, input.maxDeadlineAt ?? Infinity, hardExpiry);
  const tokenId = randomBytes(18).toString('base64url');
  const token = sealRtToken(ctx.config, {
    key: input.key,
    deviceId: input.deviceId,
    exp: maxDeadlineAt,
    epoch: input.epoch,
    model: input.model,
    scope: input.scope,
    refHash: input.refHash,
    tokenId,
    nowMs,
  });
  ctx.db.prepare(
    `INSERT INTO rt_capability
      (token_id, device_id, scope, entitlement_type, entitlement_id, model, ref_hash, sealed_token, max_deadline_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    tokenId,
    input.deviceId,
    input.scope,
    input.entitlementType,
    input.entitlementId,
    input.model,
    input.refHash,
    token,
    maxDeadlineAt,
    nowMs,
  );
  return { tokenId, token, maxDeadlineAt };
}

function forceCloseUpstream(
  ctx: CapabilityContext,
  sessionId: string,
  sealedToken: string | null,
  log?: { warn?: (obj: Record<string, unknown>, msg: string) => void },
): void {
  if (!ctx.config.xmax.apiBase || !sealedToken || ctx.closeSignal?.aborted) return;
  const unsealed = unsealRtTokenResult(ctx.config, sealedToken, ctx.now(), 365 * 86_400_000);
  const apiKey = unsealed.payload?.key;
  if (!apiKey) return;
  const warn = (obj: Record<string, unknown>, msg: string) => {
    if (log?.warn) log.warn(obj, msg);
    else if (ctx.log?.warn) ctx.log.warn(obj, msg);
    else console.warn(msg, obj);
  };
  const timer = AbortSignal.timeout(5_000);
  const signal = ctx.closeSignal ? AbortSignal.any([timer, ctx.closeSignal]) : timer;
  const doFetch = ctx.fetchImpl ?? globalThis.fetch;
  void doFetch(`${ctx.config.xmax.apiBase}/session/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    redirect: 'error',
    headers: { Accept: 'application/json', 'X-Api-Key': apiKey, 'X-Platform': 'web', 'X-SDK-Version': '1.1.4' },
    signal,
  })
    .then((res) => {
      if (!res.ok) {
        warn({ sessionId, status: res.status }, 'upstream force-close returned non-2xx');
      }
    })
    .catch((error: unknown) => {
      warn({ sessionId, err: error instanceof Error ? error.message : 'unknown' }, 'upstream force-close failed');
    });
}

export function revokeEntitlementCapabilities(
  ctx: CapabilityContext,
  entitlementType: EntitlementType,
  entitlementId: string,
  reason: string,
  log?: { warn?: (obj: Record<string, unknown>, msg: string) => void },
): number {
  const nowMs = ctx.now();
  const active = ctx.db.prepare<RtCapabilityRow>(
    `SELECT * FROM rt_capability
      WHERE entitlement_type = ? AND entitlement_id = ? AND revoked_at IS NULL`,
  ).all(entitlementType, entitlementId);
  if (!active.length) return 0;
  ctx.db.prepare(
    `UPDATE rt_capability SET revoked_at = ?, revoke_reason = ?
      WHERE entitlement_type = ? AND entitlement_id = ? AND revoked_at IS NULL`,
  ).run(nowMs, reason, entitlementType, entitlementId);
  for (const row of active) {
    if (row.upstream_session_id) {
      forceCloseUpstream(ctx, row.upstream_session_id, row.sealed_token, log);
    }
  }
  return active.length;
}

export function revokeDeviceCapabilities(
  ctx: CapabilityContext,
  deviceId: number,
  reason: string,
  log?: { warn?: (obj: Record<string, unknown>, msg: string) => void },
): number {
  const nowMs = ctx.now();
  const active = ctx.db.prepare<RtCapabilityRow>(
    `SELECT * FROM rt_capability WHERE device_id = ? AND revoked_at IS NULL`,
  ).all(deviceId);
  const openTryons = ctx.db.prepare<TryonBillingSessionRow & { sealed_token: string | null }>(
    `SELECT s.*, c.sealed_token
       FROM tryon_billing_session s
       LEFT JOIN rt_capability c ON c.token_id = s.token_id
      WHERE s.device_id = ? AND s.closed_at IS NULL`,
  ).all(deviceId);
  ctx.db.transaction(() => {
    if (active.length) {
      ctx.db.prepare(
        `UPDATE rt_capability SET revoked_at = ?, revoke_reason = ?
          WHERE device_id = ? AND revoked_at IS NULL`,
      ).run(nowMs, reason, deviceId);
    }
    for (const s of openTryons) {
      settleTryonSessionRow(ctx, s.id, nowMs, true);
    }
  })();
  const closedSessions = new Set<string>();
  for (const row of active) {
    if (row.upstream_session_id && !closedSessions.has(row.upstream_session_id)) {
      closedSessions.add(row.upstream_session_id);
      forceCloseUpstream(ctx, row.upstream_session_id, row.sealed_token, log);
    }
  }
  for (const s of openTryons) {
    if (s.rt_session_id && !closedSessions.has(s.rt_session_id)) {
      closedSessions.add(s.rt_session_id);
      forceCloseUpstream(ctx, s.rt_session_id, s.sealed_token, log);
    }
  }
  return active.length;
}

function isEntitlementStillActive(ctx: CapabilityContext, cap: RtCapabilityRow): boolean {
  if (cap.entitlement_type === 'tryon') return true;
  if (cap.entitlement_type === 'character_order') {
    const order = ctx.db.prepare<{ payment_status: string; fulfillment_status: string }>(
      'SELECT payment_status, fulfillment_status FROM consumer_order WHERE order_no = ?',
    ).get(cap.entitlement_id);
    if (!order || order.payment_status !== 'paid') return false;
    if (!['unused', 'connecting', 'active'].includes(order.fulfillment_status)) return false;
    const refund = ctx.db.prepare('SELECT 1 FROM consumer_refund WHERE order_no = ? LIMIT 1').get(cap.entitlement_id);
    if (refund) return false;
    const session = ctx.db.prepare<{ state: string }>(
      'SELECT state FROM character_session WHERE order_no = ?',
    ).get(cap.entitlement_id);
    return !session || session.state === 'connecting' || session.state === 'active';
  }
  if (cap.entitlement_type === 'test_access') {
    const row = ctx.db.prepare<{ state: string }>(
      'SELECT state FROM consumer_test_access WHERE id = ?',
    ).get(Number(cap.entitlement_id));
    return Boolean(row && (row.state === 'connecting' || row.state === 'active'));
  }
  return false;
}

export type CapabilityCheckResult =
  | { ok: true; cap: RtCapabilityRow | null }
  | { ok: false; status: number; code: string; signal: RtSignal; message: string };

export function checkCapability(
  ctx: CapabilityContext,
  tokenPayload: { deviceId: number; tokenId: string | null },
  endpoint: 'session' | 'relay' | 'heartbeat' | 'close',
  log?: { warn?: (obj: Record<string, unknown>, msg: string) => void },
): CapabilityCheckResult {
  if (!tokenPayload.tokenId) {
    if (ctx.config.billing?.allowLegacyRtToken) return { ok: true, cap: null };
    return { ok: false, status: 401, code: 'INVALID_RT_TOKEN', signal: 'rt.cap', message: '实时渲染凭证无效或已过期' };
  }
  const cap = ctx.db.prepare<RtCapabilityRow>(
    'SELECT * FROM rt_capability WHERE token_id = ? AND device_id = ?',
  ).get(tokenPayload.tokenId, tokenPayload.deviceId);
  if (!cap) {
    return { ok: false, status: 401, code: 'INVALID_RT_TOKEN', signal: 'rt.cap', message: '实时渲染凭证无效或已过期' };
  }
  if (cap.revoked_at !== null) {
    return { ok: false, status: 403, code: 'CAPABILITY_REVOKED', signal: 'rt.cap', message: '渲染会话权限已终止' };
  }
  const nowMs = ctx.now();
  const closeGrace = endpoint === 'close' && cap.scope === 'tryon' ? 60_000 : 0;
  if (nowMs > cap.max_deadline_at + closeGrace || !isEntitlementStillActive(ctx, cap)) {
    ctx.db.prepare(
      'UPDATE rt_capability SET revoked_at = COALESCE(revoked_at, ?), revoke_reason = COALESCE(revoke_reason, ?) WHERE token_id = ?',
    ).run(nowMs, nowMs > cap.max_deadline_at + closeGrace ? 'deadline_exceeded' : 'entitlement_inactive', cap.token_id);
    if (cap.upstream_session_id) {
      forceCloseUpstream(ctx, cap.upstream_session_id, cap.sealed_token, log);
    }
    return { ok: false, status: 403, code: 'CAPABILITY_REVOKED', signal: 'rt.cap', message: '渲染会话权限已过期或已结束' };
  }
  return { ok: true, cap };
}

export function acquireSingleSessionSlot(cap: RtCapabilityRow | null): boolean {
  if (!cap || (cap.scope !== 'character' && cap.scope !== 'test')) return true;
  if (inFlightSingleSessions.has(cap.token_id)) return false;
  inFlightSingleSessions.add(cap.token_id);
  return true;
}

export function releaseSingleSessionSlot(cap: RtCapabilityRow | null): void {
  if (!cap) return;
  inFlightSingleSessions.delete(cap.token_id);
}

export function verifyBeforeEndpoint(
  ctx: CapabilityContext,
  cap: RtCapabilityRow | null,
  endpoint: 'session' | 'relay' | 'heartbeat' | 'close',
  sessionId?: string,
): CapabilityCheckResult {
  if (!cap) return { ok: true, cap: null };
  const singleSession = cap.scope === 'character' || cap.scope === 'test';
  if (endpoint === 'session') {
    if (singleSession && (cap.upstream_session_id !== null || inFlightSingleSessions.has(cap.token_id))) {
      return {
        ok: false,
        status: 409,
        code: 'CAPABILITY_SESSION_BOUND',
        signal: 'rt.session_bound',
        message: '当前体验凭证已建立会话，不能重复创建',
      };
    }
    if (!singleSession && isHourly(ctx, cap.device_id) && !canStart(ctx.db, cap.device_id, ctx.now())) return hoursExhausted();
    return { ok: true, cap };
  }
  if (!sessionId) return { ok: true, cap };
  const boundOwner = ctx.db.prepare<{ token_id: string; device_id: number }>(
    'SELECT token_id, device_id FROM rt_capability WHERE upstream_session_id = ?',
  ).get(sessionId);
  if (singleSession) {
    if (cap.upstream_session_id !== null && cap.upstream_session_id !== sessionId) {
      return {
        ok: false,
        status: 409,
        code: 'SESSION_MISMATCH',
        signal: 'rt.session_bound',
        message: '渲染会话编号与当前凭证不匹配',
      };
    }
    if (boundOwner && boundOwner.token_id !== cap.token_id) {
      return {
        ok: false,
        status: 409,
        code: 'SESSION_MISMATCH',
        signal: 'rt.session_bound',
        message: '渲染会话编号已被其他凭证占用',
      };
    }
    return { ok: true, cap };
  }
  if (boundOwner && boundOwner.device_id !== cap.device_id) {
    return {
      ok: false,
      status: 409,
      code: 'SESSION_MISMATCH',
      signal: 'rt.session_bound',
      message: '渲染会话归属不匹配',
    };
  }
  // tryon 范围：校验归属并拒绝已关闭/已超时清扫的试穿会话继续转发（防免费白嫖渲染）
  const existing = ctx.db.prepare<{ device_id: number; closed_at: number | null }>(
    'SELECT device_id, closed_at FROM tryon_billing_session WHERE rt_session_id = ?',
  ).get(sessionId);
  if (existing && existing.device_id !== cap.device_id) {
    return {
      ok: false,
      status: 409,
      code: 'SESSION_MISMATCH',
      signal: 'rt.session_bound',
      message: '渲染会话归属不匹配',
    };
  }
  if (existing && existing.closed_at !== null && endpoint !== 'close') {
    return {
      ok: false,
      status: 403,
      code: 'CAPABILITY_REVOKED',
      signal: 'rt.cap',
      message: '当前试穿会话已结束或已超时关闭',
    };
  }
  // 换衣即在用：窗口到点先续扣，没时长就结束会话
  if (endpoint === 'relay' && isHourly(ctx, cap.device_id)) {
    const w = ensureWindow(ctx.db, { deviceId: cap.device_id, now: ctx.now(), rtSessionId: sessionId });
    if (!w.ok) {
      closeForHours(ctx, cap, sessionId);
      return hoursExhausted();
    }
  }
  return { ok: true, cap };
}

export function bindCreatedSession(
  ctx: CapabilityContext,
  cap: RtCapabilityRow | null,
  sessionId: string,
  log?: { warn?: (obj: Record<string, unknown>, msg: string) => void },
): { ok: true } | { ok: false; status: number; code: string; signal: RtSignal; message: string } {
  if (!cap) return { ok: true };
  const nowMs = ctx.now();
  if (cap.scope === 'character' || cap.scope === 'test') {
    const updated = ctx.db.prepare(
      `UPDATE rt_capability SET upstream_session_id = ?
        WHERE token_id = ? AND upstream_session_id IS NULL AND revoked_at IS NULL`,
    ).run(sessionId, cap.token_id);
    if (updated.changes !== 1) {
      forceCloseUpstream(ctx, sessionId, cap.sealed_token, log);
      return {
        ok: false,
        status: 409,
        code: 'CAPABILITY_SESSION_BOUND',
        signal: 'rt.session_bound',
        message: '当前体验凭证已建立会话，不能重复创建',
      };
    }
    return { ok: true };
  }
  ctx.db.prepare(
    `INSERT OR IGNORE INTO tryon_billing_session
      (device_id, rt_session_id, token_id, started_at, last_heartbeat_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(cap.device_id, sessionId, cap.token_id, nowMs, nowMs);
  // 按小时：会话真正建成才扣（建会话前只检查能否开始）；并发下余额已被扣光则关掉刚建的会话
  if (isHourly(ctx, cap.device_id)) {
    const w = ensureWindow(ctx.db, { deviceId: cap.device_id, now: nowMs, rtSessionId: sessionId });
    if (!w.ok) {
      closeForHours(ctx, cap, sessionId);
      return hoursExhausted();
    }
  }
  return { ok: true };
}

function settleTryonSessionRow(ctx: CapabilityContext, rowId: number, untilMs: number, closeSession: boolean): void {
  const row = ctx.db.prepare<TryonBillingSessionRow>('SELECT * FROM tryon_billing_session WHERE id = ?').get(rowId);
  if (!row || row.closed_at !== null) return;
  const effectiveUntil = Math.max(untilMs, row.segment_started_at ?? row.started_at);
  let nextBilled = row.billed_ms;
  let nextSeq = row.segment_seq;
  let nextSegmentStart = row.segment_started_at;
  if (row.active_garment_id !== null && row.active_merchant_id !== null && row.segment_started_at !== null) {
    const deltaMs = Math.min(MAX_SEGMENT_SETTLE_MS, Math.max(0, effectiveUntil - row.segment_started_at));
    if (deltaMs > 0) {
      const { pointsPerMinute } = getPointsConfig(ctx.db);
      // 有代付方时扣代付方，note 记「代付·<服饰商家>」；没有代付方时与旧行为一致
      const target = billingTarget(ctx.db, row.active_merchant_id);
      const merchantExists = ctx.db.prepare('SELECT 1 FROM merchant WHERE account_id = ?').get(target.merchantId);
      // 按小时的设备不再按积分扣，只记会话时长
      if (merchantExists && !isHourly(ctx, row.device_id)) {
        appendEntry(ctx.db, {
          merchantId: target.merchantId,
          note: target.note,
          type: 'TRYON_CONSUME',
          amountMilli: 0 - costMilli(deltaMs, pointsPerMinute),
          garmentId: row.active_garment_id,
          deviceId: row.device_id,
          sessionId: `rt:${row.rt_session_id}`,
          seq: nextSeq,
          durationMs: deltaMs,
          occurredAt: row.segment_started_at,
          now: effectiveUntil,
        });
      }
      nextBilled += deltaMs;
      nextSeq += 1;
      nextSegmentStart = effectiveUntil;
    }
  }
  ctx.db.prepare(
    `UPDATE tryon_billing_session
        SET billed_ms = ?, segment_seq = ?, segment_started_at = ?,
            last_heartbeat_at = MAX(last_heartbeat_at, ?),
            closed_at = CASE WHEN ? = 1 THEN ? ELSE closed_at END
      WHERE id = ?`,
  ).run(nextBilled, nextSeq, nextSegmentStart, effectiveUntil, closeSession ? 1 : 0, effectiveUntil, row.id);
}

export function onTryonRelayGarment(
  ctx: CapabilityContext,
  cap: RtCapabilityRow | null,
  sessionId: string,
  garment: { id: number; merchant_id: number },
): void {
  if (!cap || cap.scope !== 'tryon') return;
  const nowMs = ctx.now();
  ctx.db.transaction(() => {
    let row = ctx.db.prepare<TryonBillingSessionRow>(
      'SELECT * FROM tryon_billing_session WHERE rt_session_id = ? AND device_id = ?',
    ).get(sessionId, cap.device_id);
    if (!row) {
      ctx.db.prepare(
        `INSERT OR IGNORE INTO tryon_billing_session
          (device_id, rt_session_id, token_id, started_at, last_heartbeat_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(cap.device_id, sessionId, cap.token_id, nowMs, nowMs);
      row = ctx.db.prepare<TryonBillingSessionRow>(
        'SELECT * FROM tryon_billing_session WHERE rt_session_id = ? AND device_id = ?',
      ).get(sessionId, cap.device_id);
    }
    if (!row || row.closed_at !== null) return;
    if (row.active_garment_id !== garment.id) {
      settleTryonSessionRow(ctx, row.id, nowMs, false);
      ctx.db.prepare(
        `UPDATE tryon_billing_session
            SET active_garment_id = ?, active_merchant_id = ?, segment_started_at = ?, last_heartbeat_at = MAX(last_heartbeat_at, ?)
          WHERE id = ? AND closed_at IS NULL`,
      ).run(garment.id, garment.merchant_id, nowMs, nowMs, row.id);
    } else {
      ctx.db.prepare(
        'UPDATE tryon_billing_session SET last_heartbeat_at = MAX(last_heartbeat_at, ?) WHERE id = ? AND closed_at IS NULL',
      ).run(nowMs, row.id);
    }
  })();
}

export function onTryonHeartbeat(ctx: CapabilityContext, cap: RtCapabilityRow | null, sessionId: string): { exhausted: boolean } {
  if (!cap || cap.scope !== 'tryon') return { exhausted: false };
  const nowMs = ctx.now();
  ctx.db.transaction(() => {
    const row = ctx.db.prepare<TryonBillingSessionRow>(
      'SELECT * FROM tryon_billing_session WHERE rt_session_id = ? AND device_id = ? AND closed_at IS NULL',
    ).get(sessionId, cap.device_id);
    if (!row) return;
    if (row.active_garment_id !== null && row.segment_started_at !== null && nowMs - row.segment_started_at >= HEARTBEAT_WATERMARK_MS) {
      settleTryonSessionRow(ctx, row.id, nowMs, false);
    } else {
      ctx.db.prepare(
        'UPDATE tryon_billing_session SET last_heartbeat_at = MAX(last_heartbeat_at, ?) WHERE id = ?',
      ).run(nowMs, row.id);
    }
  })();
  // 按小时：窗口到点续扣 1 小时；没时长就结束会话
  if (!isHourly(ctx, cap.device_id)) return { exhausted: false };
  const open = ctx.db.prepare<{ id: number }>(
    'SELECT id FROM tryon_billing_session WHERE rt_session_id = ? AND device_id = ? AND closed_at IS NULL',
  ).get(sessionId, cap.device_id);
  if (!open) return { exhausted: false };
  const w = ensureWindow(ctx.db, { deviceId: cap.device_id, now: nowMs, rtSessionId: sessionId });
  if (w.ok) return { exhausted: false };
  closeForHours(ctx, cap, sessionId);
  return { exhausted: true };
}

export function onSessionClosed(ctx: CapabilityContext, cap: RtCapabilityRow | null, sessionId: string): void {
  if (!cap) return;
  const nowMs = ctx.now();
  if (cap.scope === 'character' || cap.scope === 'test') {
    ctx.db.prepare(
      'UPDATE rt_capability SET revoked_at = COALESCE(revoked_at, ?), revoke_reason = COALESCE(revoke_reason, ?) WHERE token_id = ?',
    ).run(nowMs, 'client_closed', cap.token_id);
    return;
  }
  ctx.db.transaction(() => {
    const row = ctx.db.prepare<TryonBillingSessionRow>(
      'SELECT * FROM tryon_billing_session WHERE rt_session_id = ? AND device_id = ? AND closed_at IS NULL',
    ).get(sessionId, cap.device_id);
    if (row) settleTryonSessionRow(ctx, row.id, nowMs, true);
  })();
}

export function sweepStaleTryonBillingSessions(
  ctx: CapabilityContext,
  log?: { warn?: (obj: Record<string, unknown>, msg: string) => void },
): number {
  const nowMs = ctx.now();
  const stale = ctx.db.prepare<TryonBillingSessionRow & { sealed_token: string | null }>(
    `SELECT s.*, c.sealed_token
       FROM tryon_billing_session s
       LEFT JOIN rt_capability c ON c.token_id = s.token_id
      WHERE s.closed_at IS NULL AND s.last_heartbeat_at <= ?`,
  ).all(nowMs - STALE_SESSION_TIMEOUT_MS);
  if (!stale.length) return 0;
  ctx.db.transaction(() => {
    for (const row of stale) {
      const settleAt = Math.min(nowMs, row.last_heartbeat_at + 15_000);
      settleTryonSessionRow(ctx, row.id, settleAt, true);
    }
  })();
  for (const row of stale) {
    forceCloseUpstream(ctx, row.rt_session_id, row.sealed_token, log);
  }
  return stale.length;
}

export function hasRecentAuthoritativeTryon(db: Db, deviceId: number, nowMs: number): boolean {
  return Boolean(
    db.prepare(
      `SELECT 1 FROM tryon_billing_session
        WHERE device_id = ? AND (closed_at IS NULL OR closed_at >= ?)
        LIMIT 1`,
    ).get(deviceId, nowMs - RECENT_TRYON_WINDOW_MS),
  );
}
