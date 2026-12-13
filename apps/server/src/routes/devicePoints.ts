import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import { deviceAuthFor, requireBound } from '../lib/deviceGuard.js';
import { pointsSnapshot, isHidden, getPointsConfig, isSponsored, pointsPayerId } from '../lib/points.js';
import { queryLedger, consumptionSummary } from '../lib/pointLedger.ts';
import { HttpError } from '../lib/http.js';
import type { PaymentContext } from '../payments/types.ts';

export default async function devicePointsRoutes(app: FastifyInstance, { ctx }: { ctx: PaymentContext }) {
  app.get<{ Querystring: { scope: 'merchant' | 'device'; limit: number; offset: number } }>('/device/points/dashboard', {
    preValidation: deviceAuthFor(ctx), schema: { querystring: {
      type: 'object', additionalProperties: false, properties: {
        scope: { type: 'string', enum: ['merchant', 'device'], default: 'merchant' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
        offset: { type: 'integer', minimum: 0, default: 0 },
      },
    } },
  }, async request => {
    requireBound(request);
    const device = request.device;
    if (!device || device.merchant_id === null) throw new HttpError(403, 'DEVICE_NOT_BOUND', '设备未绑定商家');
    const { scope, limit, offset } = request.query;
    const deviceId = scope === 'device' ? device.id : null;
    // 被代付：看代付方账本里本商家名下设备的记录，不下发余额、隐藏状态、提醒和充值码
    if (isSponsored(ctx.db, device.merchant_id)) {
      const payerId = pointsPayerId(ctx.db, device.merchant_id);
      const ledger = queryLedger(ctx.db, { merchantId: payerId, deviceId, deviceOwnerId: device.merchant_id, type: 'TRYON_CONSUME',
        view: 'sessions', pageSize: limit, offset });
      return {
        ...pointsSnapshot(ctx.db, null), balance: null, lowPointsAlert: false, hidden: false,
        summary: consumptionSummary(ctx.db, payerId, ctx.now(), deviceId, device.merchant_id), total: ledger.total,
        items: ledger.items.map(item => ({
          id: item.id, createdAt: item.createdAt, occurredAt: item.occurredAt, settledAt: item.settledAt,
          segmentCount: item.segmentCount, type: item.type, garmentId: item.garmentId, garmentTitle: item.garmentTitle,
          garmentImageUrl: item.garmentImageUrl, garmentGender: item.garmentGender, durationMs: item.durationMs,
          consumedPoints: item.consumedPoints, amount: item.amount,
          deviceId: item.deviceId, isThisDevice: item.deviceId === device.id,
        })),
        recharge: null,
      };
    }
    const ledger = queryLedger(ctx.db, { merchantId: device.merchant_id, deviceId, type: 'TRYON_CONSUME',
      view: 'sessions', pageSize: limit, offset });
    const pointsConfig = getPointsConfig(ctx.db);
    const { rechargeContact, rechargeQrUrl } = pointsConfig;
    const balanceRow = ctx.db.prepare<{ balance_milli: number }>('SELECT balance_milli FROM merchant WHERE account_id=?').get(device.merchant_id);
    if (!balanceRow) throw new HttpError(404, 'MERCHANT_NOT_FOUND', '商家不存在');
    const portalUrl = ctx.config.adminPortalUrl || null;
    return {
      ...pointsSnapshot(ctx.db, device.merchant_id), hidden: isHidden(balanceRow.balance_milli, pointsConfig),
      summary: consumptionSummary(ctx.db, device.merchant_id, ctx.now(), deviceId), total: ledger.total,
      items: ledger.items.map(item => ({
        id: item.id, createdAt: item.createdAt, occurredAt: item.occurredAt, settledAt: item.settledAt,
        segmentCount: item.segmentCount, type: item.type, garmentId: item.garmentId, garmentTitle: item.garmentTitle,
        garmentImageUrl: item.garmentImageUrl, garmentGender: item.garmentGender, durationMs: item.durationMs,
        consumedPoints: item.consumedPoints, amount: item.amount, balanceAfter: item.balanceAfter,
        deviceId: item.deviceId, isThisDevice: item.deviceId === device.id,
      })),
      recharge: { contact: rechargeContact, qrUrl: rechargeQrUrl || null, portalUrl,
        portalQrDataUrl: portalUrl ? await QRCode.toDataURL(portalUrl) : null },
    };
  });
}
