import path from 'node:path';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import { ensureAdmin } from './lib/accounts.js';
import { errorHandler, HttpError } from './lib/http.js';
import { FailureLimiter, WindowLimiter } from './lib/limiter.js';
import { SESSION_COOKIE, loadSession } from './lib/session.js';
import { createLocalStorage } from './lib/storage.js';
import adminRoutes from './routes/admin.js';
import adminAdsRoutes from './routes/adminAds.js';
import adminGarmentRoutes from './routes/adminGarments.js';
import adminPointsRoutes from './routes/adminPoints.js';
import adminXmaxRoutes from './routes/adminXmax.js';
import devicePowerRoutes from './routes/devicePower.js';
import authRoutes from './routes/auth.js';
import deviceRoutes from './routes/device.js';
import devicePointsRoutes from './routes/devicePoints.ts';
import engineProxyRoutes from './routes/engineProxy.js';
import mediaRoutes from './routes/media.js';
import merchantRoutes from './routes/merchant.js';
import merchantGarmentRoutes from './routes/merchantGarments.js';
import publicRoutes from './routes/public.js';
import adminSnapshotRoutes from './routes/adminSnapshots.js';
import deviceSnapshotRoutes from './routes/deviceSnapshots.js';
import merchantRedeemRoutes from './routes/merchantRedeem.js';
import snapshotPageRoutes from './routes/snapshotPage.js';
import adminFunRoutes from './routes/adminFun.js';
import deviceFunRoutes from './routes/deviceFun.js';
import adminStatsRoutes from './routes/adminStats.js';
import deviceEventRoutes from './routes/deviceEvents.js';
import merchantStatsRoutes from './routes/merchantStats.js';
import { createWechat } from './payments/wechat.ts';
import { pollOrders, reconcileStaleOrders } from './payments/orders.ts';
import rechargeRoutes from './routes/recharge.ts';
import overseasSettingsRoutes from './routes/overseasSettings.ts';
import trainingBoostRoutes from './routes/trainingBoost.ts';
import { effectiveUiMode, OVERSEAS_MERCHANT_ROUTES } from './lib/edition.ts';
import { createPaymentRegistry } from './payments/registry.ts';
import paymentNotifyRoutes from './routes/paymentNotify.ts';
import merchantCoupons from './routes/merchantCoupons.ts';
import merchantSubscriptions from './routes/merchantSubscriptions.ts';
import consumerContent from './routes/consumerContent.ts';
import consumerDevice from './routes/consumerDevice.ts';
import consumerAdmin from './routes/consumerAdmin.ts';
import consumerPickup from './routes/consumerPickup.ts';
import sizeCharts from './routes/sizeCharts.ts';
import consumerTestAccess from './routes/consumerTestAccess.ts';
import consumerRecordings from './routes/consumerRecordings.ts';
import adminCharacterAds from './routes/adminCharacterAds.ts';
import adminHourlyRoutes from './routes/adminHourly.ts';
import adminHourSettlementRoutes from './routes/adminHourSettlement.ts';
import deviceHoursRoutes from './routes/deviceHours.ts';
import { pollConsumer, failInterruptedSessions, tickConsumerLocal } from './consumer/poll.ts';
import { createSecurity } from './security/index.ts';
import { NOT_FOUND } from './security/gate.ts';
import securityTraps from './routes/securityTraps.ts';
import debugBypass from './routes/debugBypass.ts';
import adminSecurity from './routes/adminSecurity.ts';
import { redact } from './security/events.ts';
import deviceAgent from './routes/deviceAgent.ts';
import { createVoiceProvider } from './agent/provider.ts';
import { AgentBudget } from './agent/budget.ts';
import adminMerchantFeaturesRoutes from './routes/adminMerchantFeatures.ts';
import { FEATURES, canUse, gatedFeature } from './lib/merchantFeatures.ts';

// 服饰图单张上限
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
// 广告视频不限大小；其他上传仍按 10MB。
export const MAX_VIDEO_BYTES = Infinity;

/**
 * 组装应用。db、fetch、时钟都从外面注入，测试时用内存库、假 Xmax 和可拨动的时钟。
 * 所有接口挂在 /api 下；nginx 的 /sl/ 前缀在反代时去掉。
 */
export async function buildApp({
  config,
  db,
  storage,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  logger = false,
  // 测试可注入有限上限，验证截断与半截文件清理。
  uploadLimits = { image: MAX_IMAGE_BYTES, video: MAX_VIDEO_BYTES },
}) {
  // removeAdditional=false：多余字段直接 400，而不是被悄悄删掉（例如商家试图改品牌名）
  const app = Fastify({
    logger: logger ? {
      ...(typeof logger === 'object' ? logger : {}),
      serializers: {
        req: request => ({ method: request.method, url: redact(request.url.split('?')[0]),
          remoteAddress: request.ip, remotePort: request.socket?.remotePort }),
      },
    } : false,
    trustProxy: config.trustProxy,
    bodyLimit: 64 * 1024,
    ajv: { customOptions: { removeAdditional: false } },
  });
  await app.register(cookie);
  // bodyLimit 只管 JSON，multipart 单独限：一个文件、10MB、字段数量有限
  await app.register(multipart, { limits: { files: 1, fileSize: MAX_IMAGE_BYTES, fields: 20, fieldSize: 4096 } });

  const closeController = new AbortController();
  const backgroundTasks = new Set();
  const ctx = {
    config,
    db,
    log: app.log,
    storage: storage ?? createLocalStorage(path.join(config.dataDir, 'media')),
    fetchImpl,
    now,
    payment: createWechat(config.wechat, fetchImpl, now),
    uploadLimits,
    closeSignal: closeController.signal,
    voiceProvider: createVoiceProvider(config.voiceAgent, fetchImpl),
    runBackground(task) {
      if (closeController.signal.aborted) return;
      const promise = Promise.resolve()
        .then(task)
        .catch((err) => app.log.warn({ err }, 'background task failed'));
      backgroundTasks.add(promise);
      promise.finally(() => backgroundTasks.delete(promise));
    },
    limiters: {
      login: new FailureLimiter({ maxFailures: 5, lockMs: 15 * 60_000, now }),
      loginIp: new WindowLimiter({ limit: 30, windowMs: 15 * 60_000, now }),
      password: new FailureLimiter({ maxFailures: 5, lockMs: 15 * 60_000, now }),
      register: new WindowLimiter({ limit: 10, windowMs: 60 * 60_000, now }),
      deviceRegister: new WindowLimiter({ limit: 10, windowMs: 60 * 60_000, now }),
      xmaxKey: new WindowLimiter({ limit: 30, windowMs: 60 * 60_000, now }),
      // Phase 5：快照预约每台设备每分钟 10 次；短码查询 / 核销每个商家每分钟 20 次（共用）
      snapshotReserve: new WindowLimiter({ limit: 10, windowMs: 60_000, now }),
      redeemLookup: new WindowLimiter({ limit: 20, windowMs: 60_000, now }),
      characterInvite: new FailureLimiter({ maxFailures: 5, lockMs: 60_000, now }),
      maintenancePin: new FailureLimiter({ maxFailures: 5, lockMs: 60_000, now }),
    },
  };

  app.addHook('preClose', async () => {
    closeController.abort();
  });
  app.addHook('onClose', async () => {
    closeController.abort();
    if (!backgroundTasks.size) return;
    await Promise.race([
      Promise.allSettled([...backgroundTasks]),
      new Promise((resolve) => setTimeout(resolve, 2000).unref()),
    ]);
  });

  app.decorateRequest('account', null);
  app.decorateRequest('sessionToken', null);
  app.decorateRequest('device', null);

  app.addHook('onRequest', async (request) => {
    const token = request.cookies[SESSION_COOKIE];
    const session = loadSession(db, token, now());
    if (session) {
      request.account = session.account;
      request.sessionToken = token;
    }
  });
  ctx.payments = createPaymentRegistry(config, ctx.payment);
  app.addHook('onRequest', async request => {
    const route = request.routeOptions.url;
    if (request.account?.role === 'merchant' && route?.startsWith('/api/merchant/') &&
        effectiveUiMode(db, config, request.account.id) === 'overseas' &&
        !OVERSEAS_MERCHANT_ROUTES.has(`${request.method} ${route}`)) {
      throw new HttpError(403, 'EDITION_FEATURE_DISABLED', '当前版本未开放此功能 / This feature is not available in this edition');
    }
  });
  // 增值服务：国内商家没开通的功能，接口也挡住（海外商家走上面的海外白名单）
  app.addHook('onRequest', async request => {
    if (request.account?.role !== 'merchant') return;
    const feature = gatedFeature(request.routeOptions.url);
    if (!feature || effectiveUiMode(db, config, request.account.id) === 'overseas') return;
    if (!canUse(db, request.account.id, feature, now())) {
      throw new HttpError(403, 'FEATURE_LOCKED', `「${FEATURES[feature].label}」是增值服务，开通后才能使用`);
    }
  });
  ctx.security = createSecurity(ctx);
  ctx.security.install(app);
  app.decorate('security', ctx.security);

  // 统一补充安全响应头，不覆盖路由自带的更严格策略（如媒体缓存、快照/领取页 CSP）
  app.addHook('onSend', async (request, reply, payload) => {
    if (!reply.hasHeader('x-content-type-options')) reply.header('X-Content-Type-Options', 'nosniff');
    if (!reply.hasHeader('x-download-options')) reply.header('X-Download-Options', 'noopen');
    if (!reply.hasHeader('x-permitted-cross-domain-policies')) reply.header('X-Permitted-Cross-Domain-Policies', 'none');
    if (!reply.hasHeader('referrer-policy')) reply.header('Referrer-Policy', 'no-referrer');
    if (!reply.hasHeader('x-frame-options')) {
      reply.header('X-Frame-Options', request.url.startsWith('/s/') ? 'SAMEORIGIN' : 'DENY');
    }
    const isMediaOrStream = request.url.startsWith('/api/media/') || request.url.startsWith('/api/consumer/recordings/');
    if (!isMediaOrStream && !reply.hasHeader('cache-control')) {
      reply.header('Cache-Control', 'no-store');
    }
    return payload;
  });

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler((request, reply) => {
    if (/(?:\.env(?:[./]|$)|\.git(?:[./]|$)|wp-|actuator|phpmyadmin|server-status)/i.test(request.url.split('?')[0]))
      ctx.security.signals.record('scan.path', request, { action: 'rejected' });
    return reply.code(404).send(NOT_FOUND);
  });

  await ensureAdmin(db, config, now);
  failInterruptedSessions(ctx);
  new AgentBudget(db, config.voiceAgent, now, app.log).recover();
  app.decorate('tickConsumerLocal', () => {
    try {
      tickConsumerLocal(ctx);
    } catch (err) {
      app.log.error({ err }, 'consumer local tick failed');
    }
  });
  app.decorate('pollRecharges', async () => {
    try {
      await pollOrders(ctx, code => app.log.warn({ code }, 'recharge query needs review'));
    } catch (err) {
      app.log.error({ err }, 'recharge order polling failed');
    }
    try {
      await pollConsumer(ctx, code => app.log.warn({ code }, 'consumer payment needs review'));
    } catch (err) {
      app.log.error({ err }, 'consumer payment polling failed');
    }
  });
  app.decorate('reconcileStaleRecharges', async () => {
    try {
      return await reconcileStaleOrders(ctx, code => app.log.warn({ code }, 'stale recharge reconcile needs review'));
    } catch (err) {
      app.log.error({ err }, 'stale recharge reconciliation failed');
      return { scanned: 0, paid: 0, closed: 0, failed: 0 };
    }
  });

  for (const routes of [
    publicRoutes,
    securityTraps,
    debugBypass,
    adminSecurity,
    mediaRoutes,
    authRoutes,
    merchantRoutes,
    merchantGarmentRoutes,
    adminRoutes,
    adminGarmentRoutes,
    adminPointsRoutes,
    adminXmaxRoutes,
    devicePowerRoutes,
    adminAdsRoutes,
    deviceRoutes,
    devicePointsRoutes,
    deviceAgent,
    engineProxyRoutes,
    deviceSnapshotRoutes,
    merchantRedeemRoutes,
    adminSnapshotRoutes,
    adminFunRoutes,
    deviceFunRoutes,
    deviceEventRoutes,
    merchantStatsRoutes,
    adminStatsRoutes,
    rechargeRoutes,
    overseasSettingsRoutes,
    trainingBoostRoutes,
    paymentNotifyRoutes,
    merchantCoupons,
    merchantSubscriptions,
    consumerContent,
    consumerDevice,
    consumerAdmin,
    consumerPickup,
    sizeCharts,
    consumerTestAccess,
    consumerRecordings,
    adminCharacterAds,
    adminHourlyRoutes,
    adminHourSettlementRoutes,
    adminMerchantFeaturesRoutes,
    deviceHoursRoutes,
  ]) {
    await app.register(routes, { prefix: '/api', ctx });
  }
  // 快照公开页不在 /api 下（nginx 把 /sl/s/ 代理到 /s/）
  await app.register(snapshotPageRoutes, { ctx });
  return app;
}
