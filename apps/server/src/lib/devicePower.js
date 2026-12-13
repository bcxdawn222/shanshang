import { randomBytes } from 'node:crypto';
import { HttpError } from './http.js';

/** 远程电源指令有效期：设备离线超过这个时间就作废，避免几小时后上线突然关机 */
export const POWER_COMMAND_TTL_MS = 2 * 60_000;
export const POWER_ACTIONS = ['shutdown', 'restart'];
export const POWER_FAIL_REASONS = ['UNSUPPORTED', 'EXEC_FAILED'];
const ID_RE = /^pc_[A-Za-z0-9_-]{22}$/;

export const powerCommandBody = {
  type: 'object',
  required: ['action'],
  additionalProperties: false,
  properties: { action: { type: 'string', enum: POWER_ACTIONS } },
};

const HHMM_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

// 定时关机与每日休眠共用一个接口，至少给一项；只给的那项会改，另一项不动。
// sleepWindow 的格式在 parseSleepWindow 里校验，统一返回 SLEEP_WINDOW_INVALID
export const powerScheduleBody = {
  type: 'object',
  minProperties: 1,
  additionalProperties: false,
  properties: {
    powerOffAt: { anyOf: [{ type: 'string', pattern: HHMM_RE.source }, { type: 'null' }] },
    sleepWindow: { anyOf: [{ type: 'object' }, { type: 'null' }] },
  },
};

export const powerAckBody = {
  type: 'object',
  required: ['id', 'status'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', pattern: ID_RE.source },
    status: { type: 'string', enum: ['executing', 'failed'] },
    reason: { type: 'string', enum: POWER_FAIL_REASONS },
  },
};

export const powerReportBody = {
  type: 'object',
  required: ['action', 'status'],
  additionalProperties: false,
  properties: {
    action: { type: 'string', enum: ['shutdown'] },
    status: { type: 'string', enum: ['executing', 'failed'] },
    reason: { type: 'string', enum: POWER_FAIL_REASONS },
  },
};

const newId = () => `pc_${randomBytes(16).toString('base64url')}`;

/** 后台显示用：pending 超过有效期按 expired 展示 */
export function powerCommandView(row, t) {
  if (!row) return null;
  const status = row.status === 'pending' && t > row.expires_at ? 'expired' : row.status;
  return {
    id: row.id, action: row.action, source: row.source, status, reason: row.reason ?? null,
    createdAt: row.created_at, expiresAt: row.expires_at, deliveredAt: row.delivered_at ?? null, ackedAt: row.acked_at ?? null,
  };
}

export function latestPowerCommand(db, deviceId) {
  return db.prepare('SELECT * FROM device_power_command WHERE device_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(deviceId);
}

/** 下发新指令：同一设备未执行的旧指令一律作废，只保留最新一条 */
export function issuePowerCommand(db, { deviceId, action, source, actorId, now }) {
  const id = newId();
  db.prepare("UPDATE device_power_command SET status='cancelled', acked_at=? WHERE device_id=? AND status='pending'").run(now, deviceId);
  db.prepare(`INSERT INTO device_power_command (id, device_id, action, source, actor_id, status, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`).run(id, deviceId, action, source, actorId ?? null, now, now + POWER_COMMAND_TTL_MS);
  return db.prepare('SELECT * FROM device_power_command WHERE id=?').get(id);
}

/** 心跳领取：只给未过期的 pending 指令，首次领取记 delivered_at */
export function takePendingPowerCommand(db, deviceId, now) {
  const row = db.prepare(`SELECT * FROM device_power_command WHERE device_id=? AND status='pending' AND expires_at>=?
    ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(deviceId, now);
  if (!row) return null;
  if (row.delivered_at == null) db.prepare('UPDATE device_power_command SET delivered_at=? WHERE id=?').run(now, row.id);
  return { id: row.id, action: row.action, expiresAt: row.expires_at };
}

/**
 * 设备回报。pending→executing 必须在有效期内，过期返回 409，设备不得执行；
 * executing→failed 允许（执行时客户端报错）；同状态重复回报幂等。
 */
export function ackPowerCommand(db, deviceId, { id, status, reason }, now) {
  const row = db.prepare('SELECT * FROM device_power_command WHERE id=? AND device_id=?').get(id, deviceId);
  if (!row) throw new HttpError(404, 'POWER_COMMAND_NOT_FOUND', '指令不存在');
  if (row.status === status) return { ok: true, replay: true };
  const fromPending = row.status === 'pending';
  if (fromPending && now > row.expires_at) throw new HttpError(409, 'POWER_COMMAND_EXPIRED', '指令已过期');
  if (!(fromPending || (row.status === 'executing' && status === 'failed')))
    throw new HttpError(409, 'POWER_COMMAND_CONFLICT', '指令状态已变化');
  db.prepare('UPDATE device_power_command SET status=?, reason=?, acked_at=? WHERE id=?')
    .run(status, status === 'failed' ? (reason ?? 'EXEC_FAILED') : null, now, id);
  return { ok: true };
}

/** 定时关机由设备自行触发，只留执行记录，不经过下发 */
export function recordScheduledPower(db, deviceId, { action, status, reason }, now) {
  const id = newId();
  db.prepare(`INSERT INTO device_power_command (id, device_id, action, source, status, reason, created_at, expires_at, delivered_at, acked_at)
    VALUES (?, ?, ?, 'schedule', ?, ?, ?, ?, ?, ?)`)
    .run(id, deviceId, action, status, status === 'failed' ? (reason ?? 'EXEC_FAILED') : null, now, now, now, now);
  return { ok: true };
}

export function normalizePowerOffAt(value) {
  return typeof value === 'string' && HHMM_RE.test(value) ? value : null;
}

/** 库里存的休眠时段 → 下发视图：两项都合法且不相同才算设置了，否则视为未设置 */
export function normalizeSleepWindow(from, to) {
  if (typeof from !== 'string' || typeof to !== 'string' || !HHMM_RE.test(from) || !HHMM_RE.test(to) || from === to) return null;
  return { from, to };
}

/** 接口入参校验：null 表示关闭；对象必须恰好有 from、to 两项，北京时间 HH:MM，且不能相同（可跨午夜） */
export function parseSleepWindow(value) {
  if (value === null) return null;
  const keys = Object.keys(value ?? {});
  const window = keys.length === 2 && keys.includes('from') && keys.includes('to') ? normalizeSleepWindow(value.from, value.to) : null;
  if (!window) throw new HttpError(400, 'SLEEP_WINDOW_INVALID', '休眠时段需同时填写开始和结束时间（HH:MM），且两者不能相同');
  return window;
}
