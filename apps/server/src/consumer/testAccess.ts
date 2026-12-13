import { HttpError } from '../lib/http.js';
import { sha256 } from '../lib/tokens.js';
import { issueCapability, revokeEntitlementCapabilities } from '../lib/rtCapability.ts';
import { issueTemporaryKey } from '../lib/xmax.js';
import { visibleAsset } from './orders.ts';
import { DEFAULT_CHARACTER_SECONDS } from '../../../../packages/shared/src/consumer.ts';
import { encodeRtRef } from '../../../../packages/shared/src/rtCodec.ts';
import type { Context, Kind } from './types.ts';

export interface TestAccess {
  id: number; device_id: number; request_id: string; kind: Kind; content_id: number; title_snapshot: string;
  target_url_snapshot: string | null; reference_url_snapshot: string | null; prompt_snapshot: string | null;
  model_snapshot: string | null; state: 'connecting' | 'active' | 'ended' | 'failed';
  duration_seconds: number | null;
  created_at: number; prepare_deadline_at: number; started_at: number | null; deadline_at: number | null;
  last_heartbeat_at: number; ended_at: number | null; end_reason: string | null;
}
export const testAllowed = (ctx: Context, deviceId: number) => ctx.config.consumer.testDeviceIds?.includes(deviceId) === true;
export function testView(ctx: Context, row: TestAccess) {
  return { id: row.id, kind: row.kind, contentId: row.content_id, state: row.state, createdAt: row.created_at,
    durationSeconds: row.duration_seconds,
    prepareDeadlineAt: row.prepare_deadline_at, startedAt: row.started_at, deadlineAt: row.deadline_at,
    endedAt: row.ended_at, serverNow: ctx.now() };
}
export function testFor(ctx: Context, id: number, deviceId: number) {
  const row = ctx.db.prepare<TestAccess>('SELECT * FROM consumer_test_access WHERE id=? AND device_id=?').get(id, deviceId);
  if (!row) throw new HttpError(404, 'SESSION_NOT_FOUND', '体验不存在');
  return row;
}
export function endTest(ctx: Context, row: TestAccess, reason: string) {
  if (row.state !== 'active' && row.state !== 'connecting') return;
  ctx.db.prepare('UPDATE consumer_test_access SET state=?,ended_at=?,end_reason=? WHERE id=?')
    .run(reason === 'system_error' ? 'failed' : 'ended', ctx.now(), reason, row.id);
  revokeEntitlementCapabilities(ctx, 'test_access', String(row.id), reason);
}
export function tickTest(ctx: Context, row: TestAccess) {
  if (row.state === 'connecting' && ctx.now() >= row.prepare_deadline_at) endTest(ctx, row, 'system_error');
  if (row.state === 'active') {
    if (row.deadline_at !== null && ctx.now() >= row.deadline_at)
      endTest(ctx, row, row.last_heartbeat_at + 15_000 < row.deadline_at ? 'system_error' : 'completed');
    else if (ctx.now() - row.last_heartbeat_at >= 15_000) endTest(ctx, row, 'system_error');
  }
}
export async function startTest(ctx: Context, deviceId: number,
  input: { requestId: string; kind: Kind; contentId: number; durationSeconds?: number }) {
  if (!testAllowed(ctx, deviceId)) throw new HttpError(403, 'TEST_NOT_ALLOWED', '本设备未开放免费测试');
  const asset = visibleAsset(ctx, input.kind, input.contentId, deviceId);
  const previous = ctx.db.prepare<TestAccess>('SELECT * FROM consumer_test_access WHERE device_id=? AND request_id=?')
    .get(deviceId, input.requestId);
  if (previous) {
    if (previous.kind !== input.kind || previous.content_id !== input.contentId)
      throw new HttpError(409, 'REQUEST_CONFLICT', '该请求已用于其他内容');
    tickTest(ctx, previous);
    return { access: testView(ctx, testFor(ctx, previous.id, deviceId)), connection: null,
      ...(previous.kind === 'online' ? { targetUrl: previous.target_url_snapshot } : {}) };
  }
  if (input.kind === 'character' && (!ctx.config.xmax.apiKey || !ctx.config.xmax.apiBase))
    throw new HttpError(503, 'CHARACTER_UNAVAILABLE', '角色服务尚未配置');
  const now = ctx.now(), online = input.kind === 'online';
  const id = Number(ctx.db.prepare(`INSERT INTO consumer_test_access
    (device_id,request_id,kind,content_id,title_snapshot,target_url_snapshot,reference_url_snapshot,prompt_snapshot,
     model_snapshot,state,created_at,prepare_deadline_at,last_heartbeat_at,ended_at,duration_seconds)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(deviceId, input.requestId, input.kind, input.contentId, asset.title,
    asset.target_url ?? null, asset.xmax_url ?? null, online ? null : '视频中角色替换成参考图中角色',
    online ? null : ctx.config.consumer.characterModel, online ? 'ended' : 'connecting', now, now + 45_000, now, online ? now : null,
    online ? null : input.durationSeconds ?? DEFAULT_CHARACTER_SECONDS).lastInsertRowid);
  if (online) return { access: testView(ctx, testFor(ctx, id, deviceId)), connection: null, targetUrl: asset.target_url };
  try {
    const key = await issueTemporaryKey(ctx);
    const row = testFor(ctx, id, deviceId);
    if (!row.model_snapshot || !row.reference_url_snapshot)
      throw new HttpError(410, 'ENTITLEMENT_EXPIRED', '体验授权已失效');
    tickTest(ctx, row);
    if (testFor(ctx, id, deviceId).state !== 'connecting')
      throw new HttpError(410, 'ENTITLEMENT_EXPIRED', '连接准备已结束');
    const expiry = key.expireTimestamp;
    const expMs = expiry === null ? null : expiry < 1e12 ? expiry * 1000 : expiry;
    const durationSec = row.duration_seconds ?? DEFAULT_CHARACTER_SECONDS;
    const maxDeadlineAt = Math.max(row.prepare_deadline_at, ctx.now() + 45_000) + durationSec * 1000 + 60_000;
    const issued = issueCapability(ctx, {
      key: key.temporaryApiKey,
      deviceId,
      exp: expMs,
      maxDeadlineAt,
      epoch: ctx.db.prepare<{ rt_epoch: number }>('SELECT rt_epoch FROM device WHERE id=?').get(deviceId)!.rt_epoch,
      model: row.model_snapshot,
      scope: 'test',
      entitlementType: 'test_access',
      entitlementId: String(row.id),
      refHash: sha256(row.reference_url_snapshot),
    });
    return { access: testView(ctx, row), connection: {
      temporaryApiKey: issued.token,
      expireTimestamp: key.expireTimestamp, model: row.model_snapshot, prompt: row.prompt_snapshot,
      referenceImageUrl: encodeRtRef(row.reference_url_snapshot) ?? '' } };
  } catch (error) {
    endTest(ctx, testFor(ctx, id, deviceId), 'system_error');
    throw error;
  }
}
