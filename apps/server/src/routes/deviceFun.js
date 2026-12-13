import { deviceAuthFor, requireBound } from '../lib/deviceGuard.js';
import { deviceFunConfig } from '../lib/fun.js';

/**
 * 设备玩法配置（Phase 6）：星座轮盘、AI 推荐选项、运势文案库。
 * 鉴权口径与 routes/device.js 一致：Bearer 设备令牌，必须已绑定。
 * 未配置的字段为 null，设备用 packages/shared 的默认值。
 */
export default async function deviceFunRoutes(app, { ctx }) {
  const { db } = ctx;
  const auth = [deviceAuthFor(ctx), async (request) => { requireBound(request); }];

  app.get('/device/fun/config', { preValidation: auth }, async () => deviceFunConfig(db));
}
