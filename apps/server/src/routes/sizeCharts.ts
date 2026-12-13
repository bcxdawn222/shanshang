import type { FastifyInstance } from 'fastify';
import { requireAccount } from '../lib/guards.js';
import { deviceAuthFor, requireBound } from '../lib/deviceGuard.js';
import { deviceGarments } from '../lib/garments.js';
import { writeAudit } from '../lib/audit.js';
import { HttpError } from '../lib/http.js';
import { verifyMaintenancePin } from '../lib/maintenancePin.ts';
import { resolveRange } from '../lib/stats.js';
import {
  categoryRuleSchema,
  chartSchema,
  linkGarmentSizeChart,
  loadCategoryRules,
  loadChartsByIds,
  loadChartsPage,
  querySizingStats,
  recordSizingEvent,
  saveCategoryRule,
  saveChart,
  sizingTelemetrySchema,
  type SizeChartInput,
  type SizingTelemetryInput,
} from '../sizing/charts.ts';
import type { Context } from '../consumer/types.ts';
import { idParams } from '../consumer/catalog.ts';
import { buildCalibration } from '../../../../packages/shared/src/bodySizingEngine.ts';
import type { GarmentFit, GarmentGroup, SizeDimKey } from '../../../../packages/shared/src/consumer.ts';

const dayPattern = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };

const calibrationBody = {
  type: 'object',
  additionalProperties: false,
  required: ['pin', 'referenceHeightCm', 'headYNorm', 'footYNorm', 'shoulderTiltDeg', 'frameWidth', 'frameHeight'],
  properties: {
    pin: { type: 'string', pattern: '^\\d{6}$' },
    referenceHeightCm: { type: 'number', minimum: 100, maximum: 220 },
    headYNorm: { type: 'number', minimum: 0.005, maximum: 0.50 },
    footYNorm: { type: 'number', minimum: 0.50, maximum: 1.85 },
    shoulderTiltDeg: { type: 'number', minimum: -15, maximum: 15 },
    frameWidth: { type: 'integer', minimum: 160, maximum: 4096 },
    frameHeight: { type: 'integer', minimum: 160, maximum: 4096 },
  },
};

const pinOnlyBody = {
  type: 'object',
  additionalProperties: false,
  required: ['pin'],
  properties: { pin: { type: 'string', pattern: '^\\d{6}$' } },
};

const linkBody = {
  type: 'object',
  additionalProperties: false,
  required: ['sizeChartId'],
  properties: { sizeChartId: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 1 }] } },
};

export default async function sizeCharts(app: FastifyInstance, { ctx }: { ctx: Context }) {
  const admin = requireAccount('admin');
  const merchantApproved = requireAccount('merchant', { approved: true });
  const deviceAuth = deviceAuthFor(ctx);

  function merchantScopeFor(accountId: number) {
    const row = ctx.db.prepare<{ brand_name: string }>('SELECT brand_name FROM merchant WHERE account_id=?').get(accountId);
    if (!row || !row.brand_name.trim()) throw new HttpError(400, 'BAD_REQUEST', '商家尚未设置品牌名称');
    return { merchantId: accountId, brandName: row.brand_name.trim() };
  }

  function verifyPinOrThrow(deviceId: number, pin: string, reply: { header: (k: string, v: number) => void }) {
    const key = String(deviceId);
    const locked = ctx.limiters.maintenancePin.lockedFor(key);
    if (locked > 0) {
      const seconds = Math.ceil(locked / 1000);
      reply.header('Retry-After', seconds);
      throw new HttpError(429, 'PIN_LOCKED', `PIN 连续错误过多，请 ${seconds} 秒后重试`);
    }
    const checked = verifyMaintenancePin(ctx.db, pin, ctx.config.deviceMaintenance?.defaultPin);
    if (!checked.ok) {
      ctx.limiters.maintenancePin.fail(key);
      const nowLocked = ctx.limiters.maintenancePin.lockedFor(key);
      if (nowLocked > 0) {
        const seconds = Math.ceil(nowLocked / 1000);
        reply.header('Retry-After', seconds);
        throw new HttpError(429, 'PIN_LOCKED', `PIN 连续错误过多，请 ${seconds} 秒后重试`);
      }
      throw new HttpError(403, 'INVALID_PIN', '维护 PIN 码不正确');
    }
    ctx.limiters.maintenancePin.reset(key);
  }

  // ---------- 总后台尺码表与品类规则 ----------

  app.get<{ Querystring: { page: number; pageSize: number; brand?: string; categoryId?: number } }>(
    '/admin/size-charts',
    {
      preValidation: admin,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            page: { type: 'integer', minimum: 1, default: 1 },
            pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
            brand: { type: 'string', maxLength: 80 },
            categoryId: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
    async req => {
      const { page, pageSize, brand, categoryId } = req.query;
      const { items, total } = loadChartsPage(ctx.db, page, pageSize, { brand, categoryId });
      return { items, total, page, pageSize };
    },
  );

  for (const update of [false, true]) {
    app.route<{ Params: { id: number }; Body: SizeChartInput }>({
      method: update ? 'PUT' : 'POST',
      url: update ? '/admin/size-charts/:id' : '/admin/size-charts',
      preValidation: admin,
      schema: { body: chartSchema, ...(update ? { params: idParams } : {}) },
      handler: async (req, reply) => {
        const chart = saveChart(ctx.db, req.body, ctx.now(), update ? req.params.id : undefined);
        writeAudit(ctx.db, {
          actorId: req.account!.id,
          action: 'size_chart.save',
          targetType: 'size_chart',
          targetId: chart.id,
          detail: { brand: chart.brand, rows: chart.rows.length, measurementKind: chart.measurementKind },
          ip: req.ip,
          now: ctx.now(),
        });
        return reply.code(update ? 200 : 201).send(chart);
      },
    });
  }

  app.patch<{ Params: { id: number }; Body: { sizeChartId: number | null } }>(
    '/admin/garments/:id/size-chart',
    { preValidation: admin, schema: { params: idParams, body: linkBody } },
    async req => {
      linkGarmentSizeChart(ctx.db, req.params.id, req.body.sizeChartId);
      writeAudit(ctx.db, {
        actorId: req.account!.id,
        action: 'garment.size_chart',
        targetType: 'garment',
        targetId: req.params.id,
        detail: { sizeChartId: req.body.sizeChartId },
        ip: req.ip,
        now: ctx.now(),
      });
      return { ok: true };
    },
  );

  app.get('/admin/size-category-rules', { preValidation: admin }, async () => ({
    items: loadCategoryRules(ctx.db),
  }));

  app.put<{
    Params: { categoryId: number };
    Body: { garmentGroup: GarmentGroup; weights: Partial<Record<SizeDimKey, number>>; ease: Record<GarmentFit, Partial<Record<SizeDimKey, number>>> };
  }>(
    '/admin/size-category-rules/:categoryId',
    {
      preValidation: admin,
      schema: {
        params: { type: 'object', required: ['categoryId'], properties: { categoryId: { type: 'integer', minimum: 1 } } },
        body: categoryRuleSchema,
      },
    },
    async req => {
      const rule = saveCategoryRule(ctx.db, req.params.categoryId, req.body, ctx.now());
      writeAudit(ctx.db, {
        actorId: req.account!.id,
        action: 'size_category_rule.save',
        targetType: 'dict_item',
        targetId: req.params.categoryId,
        detail: { garmentGroup: rule.garmentGroup },
        ip: req.ip,
        now: ctx.now(),
      });
      return rule;
    },
  );

  // ---------- 商家分后台尺码表（服务端强制按登录商家隔离） ----------

  app.get<{ Querystring: { page: number; pageSize: number; categoryId?: number } }>(
    '/merchant/size-charts',
    {
      preValidation: merchantApproved,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            page: { type: 'integer', minimum: 1, default: 1 },
            pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
            categoryId: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
    async req => {
      const scope = merchantScopeFor(req.account!.id);
      const { page, pageSize, categoryId } = req.query;
      const { items, total } = loadChartsPage(ctx.db, page, pageSize, { categoryId, merchantScope: scope });
      return { items, total, page, pageSize, brandName: scope.brandName };
    },
  );

  for (const update of [false, true]) {
    app.route<{ Params: { id: number }; Body: SizeChartInput }>({
      method: update ? 'PUT' : 'POST',
      url: update ? '/merchant/size-charts/:id' : '/merchant/size-charts',
      preValidation: merchantApproved,
      schema: { body: chartSchema, ...(update ? { params: idParams } : {}) },
      handler: async (req, reply) => {
        const scope = merchantScopeFor(req.account!.id);
        const chart = saveChart(ctx.db, req.body, ctx.now(), update ? req.params.id : undefined, scope);
        writeAudit(ctx.db, {
          actorId: req.account!.id,
          action: 'merchant.size_chart.save',
          targetType: 'size_chart',
          targetId: chart.id,
          detail: { brand: chart.brand, rows: chart.rows.length },
          ip: req.ip,
          now: ctx.now(),
        });
        return reply.code(update ? 200 : 201).send(chart);
      },
    });
  }

  app.patch<{ Params: { id: number }; Body: { sizeChartId: number | null } }>(
    '/merchant/garments/:id/size-chart',
    { preValidation: merchantApproved, schema: { params: idParams, body: linkBody } },
    async req => {
      const scope = merchantScopeFor(req.account!.id);
      linkGarmentSizeChart(ctx.db, req.params.id, req.body.sizeChartId, scope);
      writeAudit(ctx.db, {
        actorId: req.account!.id,
        action: 'merchant.garment.size_chart',
        targetType: 'garment',
        targetId: req.params.id,
        detail: { sizeChartId: req.body.sizeChartId },
        ip: req.ip,
        now: ctx.now(),
      });
      return { ok: true };
    },
  );

  // ---------- 设备端尺码表、单机标定与匿名需求统计 ----------

  app.get('/device/size-charts', { preValidation: deviceAuth }, async req => {
    requireBound(req);
    const rules = loadCategoryRules(ctx.db);
    const garments = deviceGarments(ctx.db, ctx.now(), req.device!.merchant_id);
    if (!garments.length) return { items: [], rules, garments: [] };
    const placeholders = garments.map(() => '?').join(',');
    const chartMap = new Map<number, number | null>(
      ctx.db
        .prepare<{ id: number; size_chart_id: number | null }>(`SELECT id, size_chart_id FROM garment WHERE id IN (${placeholders})`)
        .all(...garments.map((g: { id: number }) => g.id))
        .map(row => [row.id, row.size_chart_id]),
    );
    const ids: number[] = [];
    const mapped = garments.map((g: {
      id: number; title: string; gender?: string; categoryId?: number; categoryName?: string; imagePath?: string;
    }) => {
      const id = chartMap.get(g.id) ?? null;
      if (id !== null) ids.push(id);
      return {
        id: g.id,
        title: g.title,
        gender: g.gender ?? 'female',
        categoryId: g.categoryId ?? 0,
        categoryName: g.categoryName ?? '',
        imagePath: g.imagePath ?? '',
        sizeChartId: id,
      };
    });
    return { items: loadChartsByIds(ctx.db, ids, true), rules, garments: mapped };
  });

  app.put<{
    Body: {
      pin: string; referenceHeightCm: number; headYNorm: number; footYNorm: number;
      shoulderTiltDeg: number; frameWidth: number; frameHeight: number;
    };
  }>(
    '/device/sizing/calibration',
    { preValidation: deviceAuth, schema: { body: calibrationBody } },
    async (req, reply) => {
      requireBound(req);
      reply.header('Cache-Control', 'no-store');
      verifyPinOrThrow(req.device!.id, req.body.pin, reply);
      let calibration;
      try {
        calibration = buildCalibration({
          referenceHeightCm: req.body.referenceHeightCm,
          headYNorm: req.body.headYNorm,
          footYNorm: req.body.footYNorm,
          shoulderTiltDeg: req.body.shoulderTiltDeg,
          frameWidth: req.body.frameWidth,
          frameHeight: req.body.frameHeight,
          calibratedAt: ctx.now(),
        });
      } catch (error) {
        throw new HttpError(400, 'BAD_REQUEST', error instanceof Error ? error.message : '标定参数无效');
      }
      ctx.db.prepare('UPDATE device SET sizing_calibration_json=? WHERE id=?').run(JSON.stringify(calibration), req.device!.id);
      return { ok: true, calibration };
    },
  );

  app.delete<{ Body: { pin: string } }>(
    '/device/sizing/calibration',
    { preValidation: deviceAuth, schema: { body: pinOnlyBody } },
    async (req, reply) => {
      requireBound(req);
      reply.header('Cache-Control', 'no-store');
      verifyPinOrThrow(req.device!.id, req.body.pin, reply);
      ctx.db.prepare('UPDATE device SET sizing_calibration_json=NULL WHERE id=?').run(req.device!.id);
      return { ok: true, calibration: null };
    },
  );

  app.post<{ Body: SizingTelemetryInput }>(
    '/device/sizing-events',
    { preValidation: deviceAuth, schema: { body: sizingTelemetrySchema } },
    async req => {
      requireBound(req);
      return recordSizingEvent(ctx.db, {
        deviceId: req.device!.id,
        scopeMerchantId: req.device!.merchant_id ?? null,
        input: req.body,
        now: ctx.now(),
      });
    },
  );

  // ---------- 尺码需求匿名分布报表 ----------

  app.get<{ Querystring: { from?: string; to?: string; merchantId?: number; deviceId?: number; categoryId?: number } }>(
    '/admin/stats/sizing',
    {
      preValidation: admin,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            from: dayPattern,
            to: dayPattern,
            merchantId: { type: 'integer', minimum: 1 },
            deviceId: { type: 'integer', minimum: 1 },
            categoryId: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
    async req => {
      const range = resolveRange(req.query, ctx.now());
      return querySizingStats(ctx.db, {
        from: range.from,
        to: range.to,
        merchantId: req.query.merchantId ?? null,
        deviceId: req.query.deviceId ?? null,
        categoryId: req.query.categoryId ?? null,
      });
    },
  );

  app.get<{ Querystring: { from?: string; to?: string; categoryId?: number } }>(
    '/merchant/stats/sizing',
    {
      preValidation: merchantApproved,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            from: dayPattern,
            to: dayPattern,
            categoryId: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
    async req => {
      const range = resolveRange(req.query, ctx.now());
      return querySizingStats(ctx.db, {
        from: range.from,
        to: range.to,
        merchantId: req.account!.id,
        categoryId: req.query.categoryId ?? null,
      });
    },
  );
}
