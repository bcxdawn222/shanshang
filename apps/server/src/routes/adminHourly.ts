import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireAccount } from '../lib/guards.js';
import { writeAudit } from '../lib/audit.js';
import { HttpError } from '../lib/http.js';
import { billingOptions, hoursView } from '../lib/deviceHours.ts';
import { ADJUST_KINDS, PAY_METHODS, adjustDeviceHours, deviceLedger, usageDetail, type AdjustKind } from '../lib/hourDetail.ts';
import { costPriceFen, profitBetween, remainingCost, setCostPriceFen } from '../lib/hourProfit.ts';
import type { PaymentContext } from '../payments/types.ts';

/** 总后台：设备时长、人工调整、演示机开关、按月按商家的时长统计（spec/changes/hourly-channel-billing） */
const SHANGHAI_OFFSET_MS = 8 * 3600_000;
const idParams = { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'integer', minimum: 1 } } };

export function currentMonth(nowMs: number): string {
  const d = new Date(nowMs + SHANGHAI_OFFSET_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** 北京时间自然月 [from, to) */
export function monthRange(month: string): { from: number; to: number } {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) throw new HttpError(400, 'BAD_REQUEST', '月份格式为 YYYY-MM');
  const y = Number(m[1]), mo = Number(m[2]);
  return { from: Date.UTC(y, mo - 1, 1) - SHANGHAI_OFFSET_MS, to: Date.UTC(y, mo, 1) - SHANGHAI_OFFSET_MS };
}

/** 往前或往后推 n 个月，YYYY-MM */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
const TREND_MONTHS = 6;

function actorId(request: FastifyRequest): number {
  if (!request.account) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录');
  return request.account.id;
}

interface DeviceRow { id: number; code: string; name: string; merchant_id: number | null; brand_name: string | null; is_demo: number }
interface UsageRow {
  merchant_id: number | null; device_id: number;
  recharge_hours: number; used_gift: number; used_paid: number; used_demo: number; gift_hours: number;
  offline_hours: number; offline_fen: number; compensation_hours: number; promo_hours: number;
}
/** rechargeHours 只含扫码充值（进应结）；线下收款单列 offlineHours / offlineFen（已收，不进应结） */
interface Usage {
  rechargeHours: number; usedGift: number; usedPaid: number; usedDemo: number; giftHours: number; remainingHours: number;
  offlineHours: number; offlineFen: number; compensationHours: number; promoHours: number;
}
const emptyUsage = (): Usage => ({ rechargeHours: 0, usedGift: 0, usedPaid: 0, usedDemo: 0, giftHours: 0, remainingHours: 0,
  offlineHours: 0, offlineFen: 0, compensationHours: 0, promoHours: 0 });
function addUsage(into: Usage, from: Usage): void {
  for (const key of Object.keys(into) as (keyof Usage)[]) into[key] += from[key];
}

export default async function adminHourlyRoutes(app: FastifyInstance, { ctx }: { ctx: PaymentContext }) {
  const { db, now } = ctx;
  app.addHook('preValidation', requireAccount('admin'));

  const DEVICE_SQL = `SELECT d.id, d.code, d.name, d.merchant_id, m.brand_name, d.is_demo
    FROM device d LEFT JOIN merchant m ON m.account_id = d.merchant_id`;
  const loadDevice = (id: number) => db.prepare<DeviceRow>(`${DEVICE_SQL} WHERE d.id = ?`).get(id);
  const lastUsed = db.prepare<{ at: number | null }>("SELECT MAX(created_at) AS at FROM hour_ledger WHERE device_id = ? AND type = 'CONSUME'");
  const deviceView = (d: DeviceRow, t: number) => {
    const v = d.merchant_id === null ? null : hoursView(db, d.id, t);
    return {
      deviceId: d.id, code: d.code, name: d.name, merchantId: d.merchant_id, brandName: d.brand_name ?? '',
      isDemo: Boolean(d.is_demo), giftHours: v?.giftHours ?? 0, paidHours: v?.paidHours ?? 0, totalHours: v?.totalHours ?? 0,
      windowEndsAt: v?.windowActive ? v.windowEndsAt : null, lastUsedAt: lastUsed.get(d.id)?.at ?? null,
    };
  };

  app.get('/admin/hourly/devices', async () => {
    const t = now();
    const rows = db.prepare<DeviceRow>(`${DEVICE_SQL} ORDER BY d.merchant_id IS NULL, m.brand_name, d.id`).all();
    return { mode: billingOptions(db).domesticBilling, items: rows.map(d => deviceView(d, t)) };
  });

  // 人工调整分四种：线下收款充值 / 补偿 / 活动赠送 / 纠错（规则见 lib/hourDetail.ts）
  type AdjustBody = {
    kind: AdjustKind; hours: number; note: string; bucket?: 'gift' | 'paid'; amountFen?: number; payMethod?: string; voucherNo?: string;
  };
  app.post<{ Params: { id: number }; Body: AdjustBody }>(
    '/admin/hourly/devices/:id/adjust',
    { schema: { params: idParams, body: {
      type: 'object', additionalProperties: false, required: ['kind', 'hours', 'note'],
      properties: {
        kind: { type: 'string', enum: Object.keys(ADJUST_KINDS) },
        hours: { type: 'integer', minimum: -1000, maximum: 1000, not: { const: 0 } },
        note: { type: 'string', minLength: 1, maxLength: 200 },
        bucket: { type: 'string', enum: ['gift', 'paid'] },
        amountFen: { type: 'integer', minimum: 1, maximum: 100_000_000 },
        payMethod: { type: 'string', enum: [...PAY_METHODS] },
        voucherNo: { type: 'string', maxLength: 64 },
      },
    } } },
    async request => {
      const device = loadDevice(request.params.id);
      if (!device) throw new HttpError(404, 'DEVICE_NOT_FOUND', '设备不存在');
      if (device.merchant_id === null) throw new HttpError(409, 'DEVICE_NOT_BOUND', '设备未绑定商家，不能调整时长');
      const note = request.body.note.trim();
      if (!note) throw new HttpError(400, 'BAD_REQUEST', '请填写调整原因');
      const { kind, hours, bucket, amountFen, payMethod, voucherNo } = request.body;
      const t = now();
      return db.transaction(() => {
        adjustDeviceHours(db, { deviceId: device.id, kind, hours, note, bucket, amountFen, payMethod, voucherNo, actorId: actorId(request), now: t });
        writeAudit(db, { actorId: actorId(request), action: 'device.hours_adjust', targetType: 'device', targetId: device.id,
          detail: { kind, bucket: ADJUST_KINDS[kind].bucket ?? bucket, hours, note, amountFen, payMethod, voucherNo }, ip: request.ip, now: t });
        return { device: deviceView(loadDevice(device.id)!, t) };
      })();
    },
  );

  const monthQuery = { type: 'object', additionalProperties: false, properties: {
    month: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$' },
    merchantId: { type: 'integer', minimum: 1 },
  } };

  // 设备流水：这台设备当月每一笔增减、余额、谁操作的、为什么；扣时长那一条带这一小时的使用情况
  app.get<{ Params: { id: number }; Querystring: { month?: string } }>(
    '/admin/hourly/devices/:id/ledger', { schema: { params: idParams, querystring: monthQuery } },
    async request => {
      const device = loadDevice(request.params.id);
      if (!device) throw new HttpError(404, 'DEVICE_NOT_FOUND', '设备不存在');
      const month = request.query.month ?? currentMonth(now());
      const { from, to } = monthRange(month);
      return { month, device: deviceView(device, now()), items: deviceLedger(db, device.id, from, to) };
    },
  );

  // 利润：当月按商家的收入（应结 + 线下已收）、成本（实际用掉 × 成本价）、毛利，最近 6 个月趋势，还没用掉的时长对应的成本
  app.get<{ Querystring: { month?: string } }>('/admin/hourly/profit', { schema: { querystring: monthQuery } }, async request => {
    const month = request.query.month ?? currentMonth(now());
    const cost = costPriceFen(db);
    const { from, to } = monthRange(month);
    const trend = Array.from({ length: TREND_MONTHS }, (_, i) => shiftMonth(month, i - TREND_MONTHS + 1)).map(m => {
      const r = monthRange(m);
      const t = profitBetween(db, r.from, r.to, cost).totals;
      return { month: m, revenueFen: t.revenueFen, costFen: t.costFen, grossFen: t.grossFen };
    });
    return { month, costPriceFen: cost, ...profitBetween(db, from, to, cost), trend, remaining: remainingCost(db, cost) };
  });

  app.put<{ Body: { costPriceFen: number } }>('/admin/hourly/cost-price', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['costPriceFen'],
    properties: { costPriceFen: { type: 'integer', minimum: 1, maximum: 1_000_000 } },
  } } }, async request => {
    const t = now();
    const before = costPriceFen(db);
    const next = request.body.costPriceFen;
    if (next !== before) {
      db.transaction(() => {
        setCostPriceFen(db, next, t);
        writeAudit(db, { actorId: actorId(request), action: 'hourly.cost_price', targetType: 'setting', targetId: 0,
          detail: { from: before, to: next }, ip: request.ip, now: t });
      })();
    }
    return { costPriceFen: next };
  });

  // 使用明细：当月每扣一小时一行，带试穿次数、实际用了多久；可按商家筛
  app.get<{ Querystring: { month?: string; merchantId?: number } }>(
    '/admin/hourly/usage', { schema: { querystring: monthQuery } },
    async request => {
      const month = request.query.month ?? currentMonth(now());
      const { from, to } = monthRange(month);
      return { month, ...usageDetail(db, { from, to, merchantId: request.query.merchantId ?? null }) };
    },
  );

  app.put<{ Params: { id: number }; Body: { isDemo: boolean } }>(
    '/admin/hourly/devices/:id/demo',
    { schema: { params: idParams, body: {
      type: 'object', additionalProperties: false, required: ['isDemo'], properties: { isDemo: { type: 'boolean' } },
    } } },
    async request => {
      const device = loadDevice(request.params.id);
      if (!device) throw new HttpError(404, 'DEVICE_NOT_FOUND', '设备不存在');
      const t = now();
      const next = request.body.isDemo ? 1 : 0;
      if (next !== device.is_demo) {
        db.transaction(() => {
          db.prepare('UPDATE device SET is_demo = ? WHERE id = ?').run(next, device.id);
          writeAudit(db, { actorId: actorId(request), action: 'device.demo', targetType: 'device', targetId: device.id,
            detail: { from: Boolean(device.is_demo), to: Boolean(next) }, ip: request.ip, now: t });
        })();
      }
      return { device: deviceView(loadDevice(device.id)!, t) };
    },
  );

  app.get<{ Querystring: { month?: string } }>('/admin/hourly/stats', { schema: { querystring: {
    type: 'object', additionalProperties: false, properties: { month: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$' } },
  } } }, async request => {
    const t = now();
    const month = request.query.month ?? currentMonth(t);
    const { from, to } = monthRange(month);
    const usage = db.prepare<UsageRow>(
      `SELECT merchant_id, device_id,
              COALESCE(SUM(CASE WHEN type = 'RECHARGE' THEN hours END), 0) AS recharge_hours,
              COALESCE(SUM(CASE WHEN type = 'CONSUME' AND bucket = 'gift' THEN 1 END), 0) AS used_gift,
              COALESCE(SUM(CASE WHEN type = 'CONSUME' AND bucket = 'paid' THEN 1 END), 0) AS used_paid,
              COALESCE(SUM(CASE WHEN type = 'CONSUME' AND bucket = 'demo' THEN 1 END), 0) AS used_demo,
              COALESCE(SUM(CASE WHEN type = 'GIFT' THEN hours END), 0) AS gift_hours,
              COALESCE(SUM(CASE WHEN type = 'ADJUST' AND source = 'offline' THEN hours END), 0) AS offline_hours,
              COALESCE(SUM(CASE WHEN type = 'ADJUST' AND source = 'offline' THEN amount_fen END), 0) AS offline_fen,
              COALESCE(SUM(CASE WHEN type = 'ADJUST' AND source = 'compensation' THEN hours END), 0) AS compensation_hours,
              COALESCE(SUM(CASE WHEN type = 'ADJUST' AND source = 'promo' THEN hours END), 0) AS promo_hours
         FROM hour_ledger WHERE created_at >= ? AND created_at < ? AND merchant_id IS NOT NULL
        GROUP BY merchant_id, device_id`,
    ).all(from, to);
    const remaining = db.prepare<{ merchant_id: number; device_id: number; remaining: number }>(
      'SELECT merchant_id, device_id, gift_hours + paid_hours AS remaining FROM device_hours WHERE merchant_id IS NOT NULL',
    ).all();
    const merchantInfo = db.prepare<{ brand_name: string; settle_price_fen: number }>(
      'SELECT brand_name, settle_price_fen FROM merchant WHERE account_id = ?');
    const deviceInfo = db.prepare<{ code: string; name: string; is_demo: number }>('SELECT code, name, is_demo FROM device WHERE id = ?');
    type DeviceStat = Usage & { deviceId: number; code: string; name: string; isDemo: boolean };
    const merchants = new Map<number, { devices: Map<number, DeviceStat> }>();
    const entry = (merchantId: number, deviceId: number): DeviceStat => {
      let m = merchants.get(merchantId);
      if (!m) merchants.set(merchantId, m = { devices: new Map() });
      let d = m.devices.get(deviceId);
      if (!d) {
        const info = deviceInfo.get(deviceId);
        d = { deviceId, code: info?.code ?? '', name: info?.name ?? '', isDemo: Boolean(info?.is_demo), ...emptyUsage() };
        m.devices.set(deviceId, d);
      }
      return d;
    };
    for (const u of usage) {
      addUsage(entry(u.merchant_id!, u.device_id), {
        rechargeHours: u.recharge_hours, usedGift: u.used_gift, usedPaid: u.used_paid, usedDemo: u.used_demo,
        giftHours: u.gift_hours, remainingHours: 0, offlineHours: u.offline_hours, offlineFen: u.offline_fen,
        compensationHours: u.compensation_hours, promoHours: u.promo_hours,
      });
    }
    for (const r of remaining) entry(r.merchant_id, r.device_id).remainingHours += r.remaining;
    const list = [...merchants.entries()].map(([merchantId, m]) => {
      const info = merchantInfo.get(merchantId);
      const totals = emptyUsage();
      const devices = [...m.devices.values()].sort((a, b) => a.deviceId - b.deviceId);
      for (const d of devices) addUsage(totals, d);
      const settlePriceFen = info?.settle_price_fen ?? 2800;
      return { merchantId, brandName: info?.brand_name ?? '', settlePriceFen, ...totals, settleFen: totals.rechargeHours * settlePriceFen, devices };
    }).sort((a, b) => a.brandName.localeCompare(b.brandName, 'zh') || a.merchantId - b.merchantId);
    return {
      month, mode: billingOptions(db).domesticBilling,
      settleTotalFen: list.reduce((sum, m) => sum + m.settleFen, 0),
      offlineTotalFen: list.reduce((sum, m) => sum + m.offlineFen, 0),
      merchants: list,
    };
  });
}
