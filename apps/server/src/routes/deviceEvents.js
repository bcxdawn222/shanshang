import { deviceAuthFor, requireBound } from '../lib/deviceGuard.js';
import { EVENT_TYPES, ingestEvents } from '../lib/stats.js';

const id = { type: 'integer', minimum: 1 };

const eventsBody = {
  type: 'object',
  required: ['sessionId', 'events'],
  additionalProperties: false,
  properties: {
    sessionId: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,64}$' },
    events: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: {
        type: 'object',
        required: ['seq', 'type', 'ts'],
        additionalProperties: false,
        allOf: [{ if: { properties: { type: { const: 'garment_impression' } } },
          then: { required: ['garmentId', 'viewKey'] } }],
        properties: {
          seq: { type: 'integer', minimum: 0 },
          type: { type: 'string', enum: EVENT_TYPES },
          // 设备时间（毫秒）；偏差过大时服务端改用收到的时间
          ts: { type: 'integer', minimum: 0 },
          merchantId: id,
          garmentId: id,
          viewKey: { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' },
          garmentIds: { type: 'array', maxItems: 50, items: id },
          snapshotId: id,
          // 上报原值，汇总时按口径截断（品牌停留、试穿单次 10 分钟）
          durationMs: { type: 'integer', minimum: 0, maximum: 24 * 3600_000 },
          questionKey: { type: 'string', maxLength: 64 },
          sourceKey: { type: 'string', enum: ['', 'male', 'female', 'kid', 'hot', 'ai', 'fun', 'other'] },
        },
      },
    },
  },
};

/**
 * 设备埋点上报（STA-01）：每批 1~50 条，按 device_id + session_id + seq 去重，入库同时累加 stat_daily。
 * 不扣费（扣费只走 /device/tryon/segments）。鉴权口径与 routes/device.js 一致：Bearer 设备令牌，必须已绑定。
 */
export default async function deviceEventRoutes(app, { ctx }) {
  const { db, now } = ctx;
  const auth = [deviceAuthFor(ctx), async (request) => { requireBound(request); }];

  app.post('/device/events', { preValidation: auth, schema: { body: eventsBody } }, async (request) =>
    ingestEvents(db, {
      deviceId: request.device.id,
      scopeMerchantId: request.device.merchant_id,
      sessionId: request.body.sessionId,
      events: request.body.events,
      now: now(),
    }),
  );
}
