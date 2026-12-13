import type { FastifyInstance } from 'fastify';
import { deviceAuthFor, requireBound } from '../lib/deviceGuard.js';
import { HttpError } from '../lib/http.js';
import { PROMPT_BEFORE_MS, billingModeForDevice, billingOptions, hoursView } from '../lib/deviceHours.ts';
import type { PaymentContext } from '../payments/types.ts';

/** 设备看自己的时长：时长页、低时长弹码、没时长跳充值都读这里 */
export default async function deviceHoursRoutes(app: FastifyInstance, { ctx }: { ctx: PaymentContext }) {
  app.get('/device/hours', { preValidation: deviceAuthFor(ctx) }, async request => {
    requireBound(request);
    const device = request.device;
    if (!device || device.merchant_id === null) throw new HttpError(403, 'DEVICE_NOT_BOUND', '设备未绑定商家');
    if (billingModeForDevice(ctx.db, billingOptions(ctx.db), device.id) !== 'hourly') return { mode: 'points' };
    const v = hoursView(ctx.db, device.id, ctx.now());
    return {
      mode: 'hourly',
      isDemo: v.isDemo,
      giftHours: v.giftHours,
      paidHours: v.paidHours,
      totalHours: v.totalHours,
      windowEndsAt: v.windowActive ? v.windowEndsAt : null,
      windowRemainingMs: v.windowRemainingMs,
      promptRecharge: v.promptRecharge,
      promptBeforeMs: PROMPT_BEFORE_MS,
      // 商家收款还没接：设备上不出二维码，只提示联系销售；总后台人工加时长
      rechargeAvailable: false,
      rechargeHint: '时长不足，请联系销售充值',
    };
  });
}
