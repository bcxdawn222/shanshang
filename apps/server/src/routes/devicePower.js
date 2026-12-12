import { writeAudit } from '../lib/audit.js';
import { deviceAuthFor } from '../lib/deviceGuard.js';
import {
  ackPowerCommand, issuePowerCommand, latestPowerCommand, normalizePowerOffAt, normalizeSleepWindow, parseSleepWindow,
  powerAckBody, powerCommandBody, powerCommandView, powerReportBody, powerScheduleBody, recordScheduledPower,
} from '../lib/devicePower.js';
import { requireAccount } from '../lib/guards.js';
import { HttpError } from '../lib/http.js';
import { ONLINE_WINDOW_MS } from './admin.js';
import { idleAdSchema, idleAdView, saveIdleAd } from '../lib/deviceIdleAd.ts';

const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'integer', minimum: 1 } },
};

/**
 * 远程关机 / 重启与每日定时关机。
 * 总后台可操作全部已绑定设备；商家只能操作分配给自己的设备（以登录账号为准，不接受前端传 merchantId）。
 * 设备心跳领取指令（见 device.js），执行前回报 executing，失败回报 failed。
 */
export default async function devicePowerRoutes(app, { ctx }) {
  const { db, now } = ctx;
  const deviceAuth = deviceAuthFor(ctx);
  const admin = requireAccount('admin');
  const merchant = requireAccount('merchant', { approved: true });

  const audit = (request, action, deviceId, detail) => writeAudit(db, {
    actorId: request.account.id, action, targetType: 'device', targetId: deviceId, detail, ip: request.ip, now: now(),
  });

  // 只允许已绑定过的设备（含停用）；商家额外校验归属
  function loadTarget(request, id) {
    const device = db.prepare(`SELECT id, code, name, status, bound_at, merchant_id, power_off_at, sleep_from, sleep_to, last_seen_at,
      idle_ad_enabled, idle_ad_seconds, idle_ad_volume, idle_ad_updated_at, idle_ad_reported, idle_ad_reported_at
      FROM device WHERE id=?`).get(id);
    const owned = request.account.role === 'admin' || (device && device.merchant_id === request.account.id);
    if (!device || !owned) throw new HttpError(404, 'DEVICE_NOT_FOUND', '设备不存在');
    if (!device.bound_at || device.status === 'pending') throw new HttpError(409, 'DEVICE_NOT_BOUND', '设备尚未绑定');
    return device;
  }

  const powerState = (device, t) => ({
    deviceId: device.id,
    online: device.last_seen_at != null && t - device.last_seen_at <= ONLINE_WINDOW_MS,
    lastSeenAt: device.last_seen_at ?? null,
    powerOffAt: normalizePowerOffAt(device.power_off_at),
    sleepWindow: normalizeSleepWindow(device.sleep_from, device.sleep_to),
    command: powerCommandView(latestPowerCommand(db, device.id), t),
    idleAd: idleAdView(device),
  });

  function sendCommand(request, source) {
    const device = loadTarget(request, request.params.id);
    const t = now();
    const row = db.transaction(() => {
      const created = issuePowerCommand(db, { deviceId: device.id, action: request.body.action, source, actorId: request.account.id, now: t });
      audit(request, 'device.power_command', device.id, { action: request.body.action, commandId: created.id, code: device.code });
      return created;
    })();
    return { ...powerState(device, t), command: powerCommandView(row, t) };
  }

  function saveSchedule(request) {
    const device = loadTarget(request, request.params.id);
    const { body } = request;
    // 只改传入的项；审计记录保存后的两项
    const powerOffAt = body.powerOffAt !== undefined ? body.powerOffAt : normalizePowerOffAt(device.power_off_at);
    const sleepWindow = body.sleepWindow !== undefined ? parseSleepWindow(body.sleepWindow) : normalizeSleepWindow(device.sleep_from, device.sleep_to);
    db.transaction(() => {
      if (body.powerOffAt !== undefined) db.prepare('UPDATE device SET power_off_at=? WHERE id=?').run(powerOffAt, device.id);
      if (body.sleepWindow !== undefined) {
        db.prepare('UPDATE device SET sleep_from=?, sleep_to=? WHERE id=?').run(sleepWindow?.from ?? null, sleepWindow?.to ?? null, device.id);
      }
      audit(request, 'device.power_schedule', device.id, { powerOffAt, sleepWindow, code: device.code });
    })();
    return powerState({ ...device, power_off_at: powerOffAt, sleep_from: sleepWindow?.from ?? null, sleep_to: sleepWindow?.to ?? null }, now());
  }

  // 待机视频：开关、等几秒开始放、音量；设备随心跳领取，约 1 分钟内生效
  function saveIdle(request) {
    const device = loadTarget(request, request.params.id);
    const t = now();
    db.transaction(() => {
      saveIdleAd(db, device.id, request.body, t);
      audit(request, 'device.idle_ad', device.id, { ...request.body, code: device.code, before: idleAdView(device).setting });
    })();
    const fresh = db.prepare('SELECT idle_ad_enabled, idle_ad_seconds, idle_ad_volume, idle_ad_updated_at FROM device WHERE id=?').get(device.id);
    return powerState({ ...device, ...fresh }, t);
  }

  // ---------- 总后台 ----------
  app.get('/admin/devices/:id/power', { preValidation: admin, schema: { params: idParams } },
    async request => powerState(loadTarget(request, request.params.id), now()));
  app.post('/admin/devices/:id/power', { preValidation: admin, schema: { params: idParams, body: powerCommandBody } },
    async request => sendCommand(request, 'admin'));
  app.put('/admin/devices/:id/power-schedule', { preValidation: admin, schema: { params: idParams, body: powerScheduleBody } },
    async request => saveSchedule(request));

  app.put('/admin/devices/:id/idle-ad', { preValidation: admin, schema: { params: idParams, body: idleAdSchema } },
    async request => saveIdle(request));

  // ---------- 商家后台 ----------
  app.get('/merchant/devices', { preValidation: merchant }, async request => {
    const t = now();
    const rows = db.prepare(`SELECT id, code, name, location, status, bound_at, merchant_id, power_off_at, sleep_from, sleep_to, last_seen_at,
      idle_ad_enabled, idle_ad_seconds, idle_ad_volume, idle_ad_updated_at, idle_ad_reported, idle_ad_reported_at
      FROM device WHERE merchant_id=? AND bound_at IS NOT NULL AND status<>'pending' ORDER BY bound_at DESC LIMIT 200`).all(request.account.id);
    return {
      items: rows.map(d => ({ ...powerState(d, t), id: d.id, code: d.code, name: d.name, location: d.location, status: d.status })),
    };
  });
  app.get('/merchant/devices/:id/power', { preValidation: merchant, schema: { params: idParams } },
    async request => powerState(loadTarget(request, request.params.id), now()));
  app.post('/merchant/devices/:id/power', { preValidation: merchant, schema: { params: idParams, body: powerCommandBody } },
    async request => sendCommand(request, 'merchant'));
  app.put('/merchant/devices/:id/power-schedule', { preValidation: merchant, schema: { params: idParams, body: powerScheduleBody } },
    async request => saveSchedule(request));

  app.put('/merchant/devices/:id/idle-ad', { preValidation: merchant, schema: { params: idParams, body: idleAdSchema } },
    async request => saveIdle(request));

  // ---------- 设备 ----------
  app.post('/device/power/ack', { preValidation: deviceAuth, schema: { body: powerAckBody } },
    async request => ackPowerCommand(db, request.device.id, request.body, now()));
  app.post('/device/power/report', { preValidation: deviceAuth, schema: { body: powerReportBody } }, async request => {
    if (!request.device.bound_at || !normalizePowerOffAt(request.device.power_off_at))
      throw new HttpError(409, 'POWER_SCHEDULE_OFF', '未设置定时关机');
    return recordScheduledPower(db, request.device.id, request.body, now());
  });
}
