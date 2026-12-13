import { deviceDramas, deviceHot, devicePlaylist } from '../lib/ads.js';
import { deviceGarments } from '../lib/garments.js';
import { HttpError, isUniqueViolation } from '../lib/http.js';
import { consumeSegments, getPointsConfig, pointsSnapshotForDevice } from '../lib/points.js';
import { getSettings } from '../lib/settings.js';
import { getSiteExtras } from '../lib/siteExtras.js';
import { randomCode, randomToken, sha256 } from '../lib/tokens.js';
import { deviceAuthFor, requireBound } from '../lib/deviceGuard.js';
import { heartbeatBody, saveDevicePerformance } from '../lib/devicePerformance.ts';
import { isMaintenancePinConfigured, verifyMaintenancePin } from '../lib/maintenancePin.ts';
import { hasRecentAuthoritativeTryon } from '../lib/rtCapability.ts';
import { billingModeForDevice, billingOptions } from '../lib/deviceHours.ts';
import { AgentBudget } from '../agent/budget.ts';
import { parseCalibrationJson } from '../sizing/charts.ts';
import { normalizePowerOffAt, normalizeSleepWindow, takePendingPowerCommand } from '../lib/devicePower.js';
import { idleAdSetting, saveIdleAdReport } from '../lib/deviceIdleAd.ts';

// 单段离屏时长上限 10 分钟；超出直接 400，不截断
const MAX_SEGMENT_MS = 600_000;
const registerBody = {
  type: 'object',
  additionalProperties: false,
  properties: {
    installationToken: { type: 'string', pattern: '^[A-Za-z0-9_-]{43,128}$' },
    shellCode: { type: 'string', pattern: '^[A-F0-9]{10}$' },
  },
};

const segmentsBody = {
  type: 'object',
  required: ['sessionId', 'segments'],
  additionalProperties: false,
  properties: {
    sessionId: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,64}$' },
    segments: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: {
        type: 'object',
        required: ['seq', 'garmentId', 'durationMs'],
        additionalProperties: false,
        properties: {
          seq: { type: 'integer', minimum: 0 },
          garmentId: { type: 'integer', minimum: 1 },
          durationMs: { type: 'integer', minimum: 0, maximum: MAX_SEGMENT_MS },
          occurredAt: { type: 'integer' },
        },
      },
    },
  },
};

/**
 * 设备接口。设备开机先 register 拿到 code（屏幕显示）和设备令牌（本地保存）；
 * 管理员按 code 绑定后，设备凭令牌换 Xmax 临时密钥、拉服饰清单。未绑定、已停用设备一律拒绝（DVC-02）。
 */
export default async function deviceRoutes(app, { ctx }) {
  const { db, now, limiters } = ctx;
  const deviceAuth = deviceAuthFor(ctx);

  app.post('/device/register', {
    schema: { body: registerBody },
    preValidation: async request => { if (request.body === undefined) request.body = {}; },
  }, async (request, reply) => {
    const token = request.body.installationToken || randomToken();
    const hash = sha256(token);
    const existing = db.prepare('SELECT id,code FROM device WHERE secret_hash=?').get(hash);
    if (existing) {
      if (request.body.shellCode) {
        db.prepare('UPDATE device SET shell_code=? WHERE id=?').run(request.body.shellCode, existing.id);
      }
      return { code: existing.code, token };
    }
    if (!limiters.deviceRegister.hit(request.ip)) {
      ctx.security.signals.record('reg.limited', request, { action: 'limited' });
      throw new HttpError(429, 'TOO_MANY_REQUESTS', '设备注册过于频繁，请稍后再试');
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = randomCode(8);
      try {
        db.prepare(
          "INSERT INTO device (code, secret_hash, status, created_at, shell_code) VALUES (?, ?, 'pending', ?, ?)",
        ).run(code, hash, now(), request.body.shellCode ?? null);
        reply.code(201);
        return { code, token };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw new HttpError(500, 'INTERNAL', '生成设备码失败，请重试');
  });

  // 设备轮询：未绑定时屏幕继续显示设备码
  app.get('/device/status', { preValidation: deviceAuth }, async (request) => {
    const { code, status, name, location, background, merchant_id, shell_code } = request.device;
    return { code, status, name, location, background, merchantId: merchant_id, shellCode: shell_code };
  });

  // 旧客户端空心跳兼容；新客户端每10秒提交白名单数值，并实时回传设备状态以便停用/启用快速生效。
  app.post('/device/heartbeat', { schema: { body: heartbeatBody }, preValidation: async request => {
    await deviceAuth(request);
    if (request.body === undefined) request.body = {};
  } }, async request => {
    if (request.body.runtime) saveDevicePerformance(db, request.device.id, request.body.runtime, now());
    if (request.body.idleAd) saveIdleAdReport(db, request.device, request.body.idleAd, now());
    const points = pointsSnapshotForDevice(db, request.device.merchant_id);
    const t = now();
    // 电源指令与定时关机只给绑定过的设备；待绑定设备不会被远程关机
    const bound = Boolean(request.device.bound_at) && request.device.status !== 'pending';
    return {
      ok: true,
      status: request.device.status,
      code: request.device.code,
      merchantId: request.device.merchant_id,
      background: request.device.background,
      sizingEnabled: Boolean(request.device.sizing_enabled),
      defaultLocale: request.device.default_locale === 'en' ? 'en' : 'zh',
      defaultUnit: request.device.default_unit === 'imperial' ? 'imperial' : 'metric',
      serverTime: t,
      powerCommand: bound ? takePendingPowerCommand(db, request.device.id, t) : null,
      powerOffAt: bound ? normalizePowerOffAt(request.device.power_off_at) : null,
      // 每日休眠时段（北京时间，可跨午夜）；设备按 serverTime 自行判断，只黑屏不关机
      sleepWindow: bound ? normalizeSleepWindow(request.device.sleep_from, request.device.sleep_to) : null,
      // 待机视频后台设置；null 为后台没设过。设备看到 updatedAt 变了才覆盖本机设置
      idleAd: bound ? idleAdSetting(request.device) : null,
      pointsBalance: points.balance,
      lowPointsWarnThreshold: points.lowPointsWarnThreshold,
      lowPointsAlert: points.lowPointsAlert,
    };
  });

  // 设备前台配置：平台名、Logo、背景、单次试穿上限、无操作进入待机的分钟数与维护 PIN 配置状态
  app.get('/device/config', { preValidation: deviceAuth }, async (request) => {
    requireBound(request);
    const { platformName, logoUrl } = getSettings(db);
    const { tryonMaxMinutes, idleMinutes } = getPointsConfig(db);
    const voiceAgent = new AgentBudget(db, ctx.config.voiceAgent, now, request.log).deviceConfig(request.device.id);
    const maintenancePinConfigured = isMaintenancePinConfigured(db, ctx.config.deviceMaintenance?.defaultPin);
    const sizing = {
      enabled: Boolean(request.device.sizing_enabled),
      calibration: parseCalibrationJson(request.device.sizing_calibration_json, request.log),
    };
    const locale = {
      defaultLocale: request.device.default_locale === 'en' ? 'en' : 'zh',
      defaultUnit: request.device.default_unit === 'imperial' ? 'imperial' : 'metric',
    };
    const extras = getSiteExtras(db);
    const contact = {
      companyName: extras.companyName || '',
      phone: extras.contactPhone || '',
      address: extras.contactAddress || '',
      companyIntro: extras.companyIntro || '',
      agencyText: extras.agencyText || '',
      wechatQrUrl: extras.wechatQrUrl || '',
    };
    return {
      platformName,
      logoUrl,
      background: request.device.background,
      tryonMaxMinutes,
      idleMinutes,
      voiceAgent,
      maintenancePinConfigured,
      sizing,
      locale,
      contact,
    };
  });

  // 设备端运维设置 PIN 校验：连续失败 5 次锁 60 秒，验证通过授予 10 分钟维护会话并返回盐值摘要供断网离线回落
  app.post(
    '/device/maintenance/verify',
    {
      preValidation: deviceAuth,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['pin'],
          properties: {
            pin: { type: 'string', pattern: '^\\d{6}$' },
          },
        },
      },
    },
    async (request, reply) => {
      requireBound(request);
      reply.header('Cache-Control', 'no-store');
      const key = String(request.device.id);
      const locked = limiters.maintenancePin.lockedFor(key);
      if (locked > 0) {
        const seconds = Math.ceil(locked / 1000);
        reply.header('Retry-After', seconds);
        throw new HttpError(429, 'PIN_LOCKED', `PIN 连续错误过多，请 ${seconds} 秒后重试`);
      }
      const checked = verifyMaintenancePin(db, request.body.pin, ctx.config.deviceMaintenance?.defaultPin);
      if (!checked.ok) {
        limiters.maintenancePin.fail(key);
        const nowLocked = limiters.maintenancePin.lockedFor(key);
        if (nowLocked > 0) {
          const seconds = Math.ceil(nowLocked / 1000);
          reply.header('Retry-After', seconds);
          throw new HttpError(429, 'PIN_LOCKED', `PIN 连续错误过多，请 ${seconds} 秒后重试`);
        }
        throw new HttpError(403, 'INVALID_PIN', '维护 PIN 码不正确');
      }
      limiters.maintenancePin.reset(key);
      return {
        ok: true,
        validUntil: now() + 10 * 60_000,
        verifier: checked.verifier,
      };
    },
  );

  // 离屏时长上报：服务端权威计费激活时自动去重防双扣，并阻止无有效代理会话的恶意伪造刷扣
  app.post(
    '/device/tryon/segments',
    { preValidation: deviceAuth, schema: { body: segmentsBody } },
    async (request) => {
      requireBound(request);
      const t = now();
      // 按小时的设备：时长由服务端按窗口扣，设备补报一律不按积分记账
      if (billingModeForDevice(db, billingOptions(db), request.device.id) === 'hourly') {
        return { accepted: 0, duplicates: request.body.segments.length, skipped: 0, balance: null, lowPointsAlert: false };
      }
      if (hasRecentAuthoritativeTryon(db, request.device.id, t)) {
        const { balance, lowPointsAlert } = pointsSnapshotForDevice(db, request.device.merchant_id);
        return { accepted: 0, duplicates: request.body.segments.length, skipped: 0, balance, lowPointsAlert };
      }
      if (ctx.config.billing.tryonMode === 'authoritative') {
        ctx.security.signals.record('billing.tamper', request, { deviceId: request.device.id, action: 'rejected' });
        throw new HttpError(403, 'BILLING_MISMATCH', '试穿计费须对应有效渲染会话');
      }
      const { tryonMaxMinutes } = getPointsConfig(db);
      const maxBatchMs = Math.max(MAX_SEGMENT_MS, tryonMaxMinutes * 60_000);
      const totalBatchMs = request.body.segments.reduce((sum, s) => sum + s.durationMs, 0);
      const recentMs = db.prepare(
        "SELECT COALESCE(SUM(duration_ms), 0) AS total FROM point_ledger WHERE device_id = ? AND type = 'TRYON_CONSUME' AND created_at >= ?",
      ).get(request.device.id, t - 3_600_000).total;
      const proxyUsage = db.prepare(
        `SELECT COUNT(*) AS sessions,
                COALESCE(SUM(MAX(0, COALESCE(closed_at, last_heartbeat_at) - first_seen_at)), 0) AS active_ms
           FROM rt_session_usage
          WHERE device_id = ? AND scope = 'tryon' AND first_seen_at >= ?`,
      ).get(request.device.id, t - 3_600_000);
      if (
        totalBatchMs > maxBatchMs
        || recentMs + totalBatchMs > 3_600_000
        || (proxyUsage.sessions > 0 && recentMs + totalBatchMs > proxyUsage.active_ms + 60_000)
      ) {
        ctx.security.signals.record('billing.tamper', request, { deviceId: request.device.id, action: 'rejected' });
        throw new HttpError(403, 'BILLING_MISMATCH', '上报试穿时长超出服务端允许上界');
      }
      return db.transaction(() => {
        const result = consumeSegments(db, {
          deviceId: request.device.id,
          scopeMerchantId: request.device.merchant_id,
          sessionId: request.body.sessionId,
          segments: request.body.segments,
          now: t,
        });
        const { balance, lowPointsAlert } = pointsSnapshotForDevice(db, request.device.merchant_id);
        return { ...result, balance, lowPointsAlert };
      })();
    },
  );

  app.post('/device/tryon/error', { preValidation: deviceAuth, schema: { body: {
    type: 'object', additionalProperties: false, required: ['reason'],
    properties: {
      reason: { type: 'string', enum: ['client', 'session_inactive', 'heartbeat_error', 'overloaded', 'error', 'connect_failed'] },
      occurredAt: { type: 'integer', minimum: 0, maximum: 8640000000000000 },
      ...Object.fromEntries(['errorCode', 'reasonCode', 'failureStage', 'rtcErrorCode', 'httpStatus', 'businessCode']
        .map(key => [key, { type: 'string', maxLength: 80, pattern: '^(?!(?:uk|tk)-)[A-Za-z0-9_.:-]+$' }])),
      serverCloseReason: { type: 'string', enum: ['idle_timeout', 'duration_limit', 'token_expired', 'quota_exhausted',
        'user_closed', 'server_error', 'session_expired', 'unrecognized'] },
    },
  } } }, async request => {
    requireBound(request);
    request.log.warn({ deviceId: request.device.id, diagnostic: request.body }, 'device tryon failed');
    return { ok: true };
  });

  // 设备服饰清单：已上架、审核期已到、商家正常且余额不低于隐藏阈值的服饰。xmaxUrl 为空时设备用官方 SDK 兜底上传 imagePath
  app.get('/device/garments', { preValidation: deviceAuth }, async (request) => {
    requireBound(request);
    return { items: deviceGarments(db, now(), request.device.merchant_id) };
  });

  // 待机播放列表：本设备有配置用本设备的，否则用默认列表；version 为内容哈希
  app.get('/device/playlist', { preValidation: deviceAuth }, async (request) => {
    requireBound(request);
    return devicePlaylist(db, request.device.id);
  });

  // 热门榜：近 7 天试穿次数 + 人工置顶 / 移出，只含设备可见服饰，最多 20 条
  app.get('/device/hot', { preValidation: deviceAuth }, async (request) => {
    requireBound(request);
    return { items: deviceHot(db, now(), request.device.merchant_id) };
  });

  // 短剧专题：只返回启用的专题；garmentIds 只保留设备可见服饰，保持专题内顺序
  app.get('/device/dramas', { preValidation: deviceAuth }, async (request) => {
    requireBound(request);
    return { items: deviceDramas(db, now(), request.device.merchant_id) };
  });
}
