import { HttpError } from '../lib/http.js';
import { shanghaiDay } from '../lib/stats.js';
import { inDeviceScope } from '../lib/points.js';
import type { Db } from '../payments/types.ts';
import {
  BODY_SHAPES,
  CHART_GENDERS,
  GARMENT_FITS,
  GARMENT_GROUPS,
  MEASUREMENT_KINDS,
  SIZE_DIM_KEYS,
  SIZE_SYSTEMS,
  SIZING_CONFIDENCES,
  isCalibration,
  type BodyShapeCode,
  type Bounds,
  type CategoryRule,
  type ChartGender,
  type DeviceSizingCalibration,
  type GarmentFit,
  type GarmentGroup,
  type MeasurementKind,
  type SizeChart,
  type SizeDimKey,
  type SizeDimMap,
  type SizeRow,
  type SizeSystem,
  type SizingConfidence,
} from '../../../../packages/shared/src/consumer.ts';
import { defaultCategoryRule } from '../../../../packages/shared/src/bodySizingEngine.ts';

export type { Bounds, SizeRow, SizeChart, CategoryRule };

export interface SizeChartInput {
  brand?: string;
  categoryId: number;
  audience: 'adult' | 'child';
  gender?: ChartGender;
  fit?: GarmentFit;
  sizeSystem?: SizeSystem;
  measurementKind?: MeasurementKind;
  sourceNote: string;
  enabled: boolean;
  rows: Array<{
    label: string;
    height?: Bounds | null;
    chest?: Bounds | null;
    waist?: Bounds | null;
    hip?: Bounds | null;
    dims?: SizeDimMap;
  }>;
}

interface ChartRecord {
  id: number;
  merchant_id: number | null;
  brand: string;
  category_id: number;
  audience: 'adult' | 'child';
  gender: ChartGender;
  fit: GarmentFit;
  size_system?: SizeSystem;
  measurement_kind: MeasurementKind;
  source_note: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}

interface RowRecord {
  id: number;
  chart_id: number;
  label: string;
  height_min: number | null;
  height_max: number | null;
  chest_min: number | null;
  chest_max: number | null;
  waist_min: number | null;
  waist_max: number | null;
  hip_min: number | null;
  hip_max: number | null;
}

interface DimRecord {
  row_id: number;
  dim: SizeDimKey;
  min_val: number;
  max_val: number;
}

interface RuleRecord {
  category_id: number;
  category_name: string;
  garment_group: GarmentGroup;
  weights_json: string;
  ease_json: string;
}

const boundSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['min', 'max'],
  properties: {
    min: { type: 'number', exclusiveMinimum: 0, maximum: 300 },
    max: { type: 'number', exclusiveMinimum: 0, maximum: 300 },
  },
};
const nullableBoundSchema = { anyOf: [{ type: 'null' }, boundSchema] };
const dimsSchema = {
  type: 'object',
  additionalProperties: false,
  properties: Object.fromEntries(SIZE_DIM_KEYS.map(key => [key, nullableBoundSchema])),
};

export const chartSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['categoryId', 'audience', 'sourceNote', 'enabled', 'rows'],
  properties: {
    brand: { type: 'string', minLength: 1, maxLength: 80 },
    categoryId: { type: 'integer', minimum: 1 },
    audience: { enum: ['adult', 'child'] },
    gender: { enum: [...CHART_GENDERS] },
    fit: { enum: [...GARMENT_FITS] },
    sizeSystem: { enum: [...SIZE_SYSTEMS] },
    measurementKind: { enum: [...MEASUREMENT_KINDS] },
    sourceNote: { type: 'string', minLength: 1, maxLength: 500 },
    enabled: { type: 'boolean' },
    rows: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label'],
        properties: {
          label: { type: 'string', minLength: 1, maxLength: 20 },
          height: nullableBoundSchema,
          chest: nullableBoundSchema,
          waist: nullableBoundSchema,
          hip: nullableBoundSchema,
          dims: dimsSchema,
        },
      },
    },
  },
};

export const categoryRuleSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['garmentGroup', 'weights', 'ease'],
  properties: {
    garmentGroup: { enum: [...GARMENT_GROUPS] },
    weights: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(SIZE_DIM_KEYS.map(key => [key, { type: 'number', minimum: 0, maximum: 10 }])),
    },
    ease: {
      type: 'object',
      additionalProperties: false,
      required: [...GARMENT_FITS],
      properties: Object.fromEntries(
        GARMENT_FITS.map(fit => [
          fit,
          {
            type: 'object',
            additionalProperties: false,
            properties: Object.fromEntries(SIZE_DIM_KEYS.map(key => [key, { type: 'number', minimum: -10, maximum: 50 }])),
          },
        ]),
      ),
    },
  },
};

export function parseCalibrationJson(raw: string | null | undefined, log?: { warn?: (...args: unknown[]) => void }): DeviceSizingCalibration | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isCalibration(parsed)) return parsed;
    log?.warn?.({ rawLength: raw.length }, 'invalid device sizing calibration payload ignored');
    return null;
  } catch (error) {
    log?.warn?.({ err: error }, 'corrupt device sizing calibration JSON ignored');
    return null;
  }
}

function hydrateCharts(db: Db, charts: ChartRecord[], viewerMerchantId?: number): SizeChart[] {
  if (!charts.length) return [];
  const placeholders = charts.map(() => '?').join(',');
  const rowRecords = db
    .prepare<RowRecord>(`SELECT * FROM size_chart_row WHERE chart_id IN (${placeholders}) ORDER BY chart_id, sort, id`)
    .all(...charts.map(c => c.id));

  const dimsByRow = new Map<number, SizeDimMap>();
  if (rowRecords.length) {
    const rowPlaceholders = rowRecords.map(() => '?').join(',');
    const dimRecords = db
      .prepare<DimRecord>(`SELECT row_id, dim, min_val, max_val FROM size_chart_dim WHERE row_id IN (${rowPlaceholders})`)
      .all(...rowRecords.map(r => r.id));
    for (const d of dimRecords) {
      let map = dimsByRow.get(d.row_id);
      if (!map) { map = {}; dimsByRow.set(d.row_id, map); }
      map[d.dim] = { min: d.min_val, max: d.max_val };
    }
  }

  const byChart = new Map<number, SizeRow[]>();
  const legacyBound = (min: number | null, max: number | null): Bounds | null =>
    min === null || max === null ? null : { min, max };

  for (const r of rowRecords) {
    const dims: SizeDimMap = { ...(dimsByRow.get(r.id) ?? {}) };
    const height = dims.height ?? legacyBound(r.height_min, r.height_max);
    const chest = dims.chest ?? legacyBound(r.chest_min, r.chest_max);
    const waist = dims.waist ?? legacyBound(r.waist_min, r.waist_max);
    const hip = dims.hip ?? legacyBound(r.hip_min, r.hip_max);
    if (height) dims.height = height;
    if (chest) dims.chest = chest;
    if (waist) dims.waist = waist;
    if (hip) dims.hip = hip;

    let list = byChart.get(r.chart_id);
    if (!list) { list = []; byChart.set(r.chart_id, list); }
    list.push({ label: r.label, height, chest, waist, hip, dims });
  }

  return charts.map(c => ({
    id: c.id,
    merchantId: c.merchant_id ?? null,
    ...(viewerMerchantId !== undefined ? { readOnly: c.merchant_id !== viewerMerchantId } : {}),
    brand: c.brand,
    categoryId: c.category_id,
    audience: c.audience,
    gender: c.gender ?? 'unisex',
    fit: c.fit ?? 'regular',
    sizeSystem: c.size_system ?? 'INTL',
    measurementKind: c.measurement_kind ?? 'body',
    sourceNote: c.source_note,
    enabled: Boolean(c.enabled),
    createdAt: c.created_at,
    updatedAt: c.updated_at,
    rows: byChart.get(c.id) ?? [],
  }));
}

export function loadCharts(db: Db): SizeChart[] {
  return hydrateCharts(db, db.prepare<ChartRecord>('SELECT * FROM size_chart ORDER BY id DESC').all());
}

export function loadChartsPage(
  db: Db,
  page: number,
  pageSize: number,
  filter: { brand?: string; categoryId?: number; merchantScope?: { merchantId: number; brandName: string } } = {},
): { items: SizeChart[]; total: number } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.merchantScope) {
    clauses.push('(merchant_id = ? OR (merchant_id IS NULL AND brand = ?))');
    params.push(filter.merchantScope.merchantId, filter.merchantScope.brandName);
  }
  if (filter.brand?.trim()) {
    clauses.push('brand LIKE ?');
    params.push(`%${filter.brand.trim()}%`);
  }
  if (filter.categoryId !== undefined) {
    clauses.push('category_id = ?');
    params.push(filter.categoryId);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const total = db.prepare<{ n: number }>(`SELECT COUNT(*) n FROM size_chart ${where}`).get(...params)?.n ?? 0;
  const charts = db
    .prepare<ChartRecord>(`SELECT * FROM size_chart ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...params, pageSize, (page - 1) * pageSize);
  return { items: hydrateCharts(db, charts, filter.merchantScope?.merchantId), total };
}

export function loadChartsByIds(db: Db, ids: number[], onlyEnabled = false): SizeChart[] {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const placeholders = unique.map(() => '?').join(',');
  const enabledSql = onlyEnabled ? ' AND enabled=1' : '';
  const charts = db.prepare<ChartRecord>(`SELECT * FROM size_chart WHERE id IN (${placeholders})${enabledSql} ORDER BY id DESC`).all(...unique);
  return hydrateCharts(db, charts);
}

export function loadChart(db: Db, id: number, viewerMerchantId?: number): SizeChart | null {
  const row = db.prepare<ChartRecord>('SELECT * FROM size_chart WHERE id=?').get(id);
  return row ? hydrateCharts(db, [row], viewerMerchantId)[0] : null;
}

function normalizeRowDims(row: SizeChartInput['rows'][number]): SizeDimMap {
  const dims: SizeDimMap = {};
  if (row.dims) {
    for (const key of SIZE_DIM_KEYS) {
      const bound = row.dims[key];
      if (bound) dims[key] = { min: bound.min, max: bound.max };
    }
  }
  for (const key of ['height', 'chest', 'waist', 'hip'] as const) {
    const bound = row[key];
    if (bound && !dims[key]) dims[key] = { min: bound.min, max: bound.max };
  }
  return dims;
}

export function saveChart(
  db: Db,
  input: SizeChartInput,
  now: number,
  id?: number,
  merchantScope?: { merchantId: number; brandName: string },
): SizeChart {
  const category = db.prepare<{ id: number }>("SELECT id FROM dict_item WHERE id=? AND kind='category'").get(input.categoryId);
  const brand = (merchantScope ? merchantScope.brandName : input.brand ?? '').trim();
  const sourceNote = input.sourceNote.trim();
  if (!category || !brand || !sourceNote) {
    throw new HttpError(400, 'BAD_REQUEST', '品牌、品类和来源必须有效');
  }

  const gender: ChartGender = input.gender ?? 'unisex';
  const fit: GarmentFit = input.fit ?? 'regular';
  const sizeSystem: SizeSystem = input.sizeSystem ?? 'INTL';
  const measurementKind: MeasurementKind = input.measurementKind ?? 'body';
  const labels = new Set<string>();
  const normalizedRows = input.rows.map(r => {
    const label = r.label.trim();
    const dims = normalizeRowDims(r);
    const entries = Object.values(dims);
    if (!label || labels.has(label) || !entries.length) {
      throw new HttpError(400, 'BAD_REQUEST', '尺码名称须唯一，每行至少填写一项有效尺寸');
    }
    labels.add(label);
    for (const b of entries) {
      if (b.min <= 0 || b.min > b.max) {
        throw new HttpError(400, 'BAD_REQUEST', '尺寸最小值必须大于 0 且不能大于最大值');
      }
    }
    return { label, dims };
  });

  return db.transaction(() => {
    let chartId = id;
    if (chartId !== undefined) {
      const existing = db.prepare<ChartRecord>('SELECT * FROM size_chart WHERE id=?').get(chartId);
      if (!existing) throw new HttpError(404, 'NOT_FOUND', '尺码表不存在');
      if (merchantScope) {
        if (existing.merchant_id === null) {
          throw new HttpError(403, 'FORBIDDEN', '平台公用尺码表不可由商家修改，请新建本店尺码表');
        }
        if (existing.merchant_id !== merchantScope.merchantId) {
          throw new HttpError(404, 'NOT_FOUND', '尺码表不存在');
        }
      }
      const linked = db.prepare<{ brand_name: string; category_id: number; gender: string }>(
        `SELECT m.brand_name, g.category_id, g.gender FROM garment g
           JOIN merchant m ON m.account_id = g.merchant_id
          WHERE g.size_chart_id = ? AND g.deleted_at IS NULL`,
      ).all(chartId);
      if (linked.some(g => g.brand_name !== brand || g.category_id !== input.categoryId)) {
        throw new HttpError(409, 'SIZE_CHART_LINKED', '已有服饰关联，不能改成其他品牌或品类');
      }
      db.prepare(
        `UPDATE size_chart
            SET brand=?, category_id=?, audience=?, gender=?, fit=?, size_system=?, measurement_kind=?, source_note=?, enabled=?, updated_at=?
          WHERE id=?`,
      ).run(brand, input.categoryId, input.audience, gender, fit, sizeSystem, measurementKind, sourceNote, Number(input.enabled), now, chartId);
    } else {
      chartId = Number(
        db.prepare(
          `INSERT INTO size_chart (merchant_id, brand, category_id, audience, gender, fit, size_system, measurement_kind, source_note, enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          merchantScope ? merchantScope.merchantId : null,
          brand, input.categoryId, input.audience, gender, fit, sizeSystem, measurementKind, sourceNote, Number(input.enabled), now, now,
        ).lastInsertRowid,
      );
    }

    db.prepare('DELETE FROM size_chart_row WHERE chart_id=?').run(chartId);
    const insertRow = db.prepare(
      `INSERT INTO size_chart_row (chart_id, label, sort, height_min, height_max, chest_min, chest_max, waist_min, waist_max, hip_min, hip_max)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertDim = db.prepare('INSERT INTO size_chart_dim (row_id, dim, min_val, max_val) VALUES (?, ?, ?, ?)');
    for (const [sort, r] of normalizedRows.entries()) {
      const rowId = Number(
        insertRow.run(
          chartId, r.label, sort,
          r.dims.height?.min ?? null, r.dims.height?.max ?? null,
          r.dims.chest?.min ?? null, r.dims.chest?.max ?? null,
          r.dims.waist?.min ?? null, r.dims.waist?.max ?? null,
          r.dims.hip?.min ?? null, r.dims.hip?.max ?? null,
        ).lastInsertRowid,
      );
      for (const [dim, bound] of Object.entries(r.dims) as [SizeDimKey, Bounds][]) {
        insertDim.run(rowId, dim, bound.min, bound.max);
      }
    }
    return loadChart(db, chartId, merchantScope?.merchantId)!;
  })();
}

/** 要挂尺码表的那件衣服：所属商家、品牌名、品类、性别（kid 表示童装） */
export interface ChartTarget { merchantId: number; brandName: string; categoryId: number | null; gender: string }

/** 尺码表能否挂到这件衣服：启用、平台公用或该商家自建、同品牌同品类、成人/儿童与性别一致。挂表与列可选项共用这一条规则 */
export function chartFits(chart: SizeChart, t: ChartTarget): boolean {
  const owner = chart.merchantId ?? null;
  const ownerOk = owner === null || owner === t.merchantId;
  const audienceOk = t.gender === 'kid' ? chart.audience === 'child' : chart.audience === 'adult';
  const gender = chart.gender ?? 'unisex';
  const genderOk = t.gender === 'kid' || gender === 'unisex' || gender === t.gender;
  return Boolean(chart.enabled) && ownerOk && chart.brand === t.brandName && chart.categoryId === t.categoryId && audienceOk && genderOk;
}

/** 能挂到这件衣服上的全部尺码表（新建的在前）；没选品类时为空 */
export function fittingCharts(db: Db, t: ChartTarget): SizeChart[] {
  if (t.categoryId === null) return [];
  const rows = db.prepare<ChartRecord>(
    `SELECT * FROM size_chart
      WHERE enabled = 1 AND brand = ? AND category_id = ? AND (merchant_id IS NULL OR merchant_id = ?)
      ORDER BY id DESC`,
  ).all(t.brandName, t.categoryId, t.merchantId);
  return hydrateCharts(db, rows).filter(c => chartFits(c, t));
}

export function linkGarmentSizeChart(
  db: Db,
  garmentId: number,
  sizeChartId: number | null,
  merchantScope?: { merchantId: number; brandName: string },
) {
  const g = db.prepare<{ merchant_id: number; brand_name: string; category_id: number; gender: string }>(
    `SELECT g.merchant_id, g.category_id, g.gender, m.brand_name FROM garment g
       JOIN merchant m ON m.account_id = g.merchant_id
      WHERE g.id = ? AND g.deleted_at IS NULL`,
  ).get(garmentId);
  if (!g || (merchantScope && g.merchant_id !== merchantScope.merchantId)) {
    throw new HttpError(404, 'NOT_FOUND', '服饰不存在');
  }
  if (sizeChartId !== null) {
    const chart = loadChart(db, sizeChartId);
    if (!chart || !chartFits(chart, { merchantId: g.merchant_id, brandName: g.brand_name, categoryId: g.category_id, gender: g.gender })) {
      throw new HttpError(400, 'SIZE_CHART_MISMATCH', '请选择本品牌、品类及性别/人群一致的启用尺码表');
    }
  }
  db.prepare('UPDATE garment SET size_chart_id = ? WHERE id = ?').run(sizeChartId, garmentId);
}

export function loadCategoryRules(db: Db): CategoryRule[] {
  const categories = db.prepare<{ id: number; name: string }>(
    "SELECT id, name FROM dict_item WHERE kind = 'category' ORDER BY sort, id",
  ).all();
  const rows = db.prepare<RuleRecord>(
    `SELECT r.category_id, d.name AS category_name, r.garment_group, r.weights_json, r.ease_json
       FROM size_category_rule r JOIN dict_item d ON d.id = r.category_id`,
  ).all();
  const byId = new Map<number, RuleRecord>(rows.map(r => [r.category_id, r]));
  return categories.map(cat => {
    const saved = byId.get(cat.id);
    if (!saved) {
      return { ...defaultCategoryRule(cat.id, 'top'), categoryName: cat.name };
    }
    return {
      categoryId: cat.id,
      categoryName: cat.name,
      garmentGroup: saved.garment_group,
      weights: JSON.parse(saved.weights_json) as Partial<Record<SizeDimKey, number>>,
      ease: JSON.parse(saved.ease_json) as Record<GarmentFit, Partial<Record<SizeDimKey, number>>>,
    };
  });
}

export function saveCategoryRule(
  db: Db,
  categoryId: number,
  input: { garmentGroup: GarmentGroup; weights: Partial<Record<SizeDimKey, number>>; ease: Record<GarmentFit, Partial<Record<SizeDimKey, number>>> },
  now: number,
): CategoryRule {
  const cat = db.prepare<{ id: number; name: string }>("SELECT id, name FROM dict_item WHERE id=? AND kind='category'").get(categoryId);
  if (!cat) throw new HttpError(404, 'NOT_FOUND', '品类不存在');
  const weightSum = Object.values(input.weights).reduce((s, v) => s + (typeof v === 'number' ? v : 0), 0);
  if (weightSum <= 0) throw new HttpError(400, 'BAD_REQUEST', '至少设置一项大于 0 的维度权重');
  db.prepare(
    `INSERT INTO size_category_rule (category_id, garment_group, weights_json, ease_json, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (category_id) DO UPDATE SET
       garment_group = excluded.garment_group,
       weights_json = excluded.weights_json,
       ease_json = excluded.ease_json,
       updated_at = excluded.updated_at`,
  ).run(categoryId, input.garmentGroup, JSON.stringify(input.weights), JSON.stringify(input.ease), now);
  return { categoryId, categoryName: cat.name, garmentGroup: input.garmentGroup, weights: input.weights, ease: input.ease };
}

export interface SizingTelemetryInput {
  requestId: string;
  categoryId?: number | null;
  garmentId?: number | null;
  recommendedLabel?: string | null;
  alternateLabel?: string | null;
  confidence: SizingConfidence;
  bodyShape: BodyShapeCode;
  usedSideView: boolean;
  manualAdjusted: boolean;
  durationBucket: 'fast' | 'normal' | 'slow';
}

export const sizingTelemetrySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['requestId', 'confidence', 'bodyShape', 'usedSideView', 'manualAdjusted', 'durationBucket'],
  properties: {
    requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,64}$' },
    categoryId: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }] },
    garmentId: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }] },
    recommendedLabel: { anyOf: [{ type: 'string', minLength: 1, maxLength: 20 }, { type: 'null' }] },
    alternateLabel: { anyOf: [{ type: 'string', minLength: 1, maxLength: 20 }, { type: 'null' }] },
    confidence: { enum: [...SIZING_CONFIDENCES] },
    bodyShape: { enum: [...BODY_SHAPES] },
    usedSideView: { type: 'boolean' },
    manualAdjusted: { type: 'boolean' },
    durationBucket: { enum: ['fast', 'normal', 'slow'] },
  },
};

export function recordSizingEvent(
  db: Db,
  params: { deviceId: number; scopeMerchantId: number | null; input: SizingTelemetryInput; now: number },
): { ok: true; counted: boolean } {
  const { deviceId, scopeMerchantId, input, now } = params;
  return db.transaction(() => {
    const exists = db.prepare<{ one: number }>('SELECT 1 AS one FROM sizing_event_dedup WHERE device_id=? AND request_id=?')
      .get(deviceId, input.requestId);
    if (exists) return { ok: true as const, counted: false };

    let merchantId = scopeMerchantId ?? 0;
    let categoryId = input.categoryId ?? 0;
    if (input.garmentId != null) {
      const g = db.prepare<{ merchant_id: number; category_id: number | null }>('SELECT merchant_id, category_id FROM garment WHERE id=? AND deleted_at IS NULL')
        .get(input.garmentId);
      if (g && inDeviceScope(db, scopeMerchantId, g.merchant_id)) {
        merchantId = g.merchant_id;
        if (!categoryId && g.category_id) categoryId = g.category_id;
      }
    }
    const day = shanghaiDay(now);
    const label = (input.recommendedLabel ?? '').trim() || 'NONE';

    db.prepare('DELETE FROM sizing_event_dedup WHERE created_at < ?').run(now - 24 * 3600_000);
    db.prepare('INSERT INTO sizing_event_dedup (device_id, request_id, created_at) VALUES (?, ?, ?)').run(deviceId, input.requestId, now);
    db.prepare(
      `INSERT INTO sizing_stat_daily
         (day, merchant_id, device_id, category_id, size_label, confidence, body_shape, count, manual_adjusted_count, side_view_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT (day, merchant_id, device_id, category_id, size_label, confidence, body_shape)
       DO UPDATE SET
         count = count + 1,
         manual_adjusted_count = manual_adjusted_count + excluded.manual_adjusted_count,
         side_view_count = side_view_count + excluded.side_view_count`,
    ).run(day, merchantId, deviceId, categoryId, label, input.confidence, input.bodyShape, Number(input.manualAdjusted), Number(input.usedSideView));
    return { ok: true as const, counted: true };
  })();
}

export function querySizingStats(
  db: Db,
  filter: { from: string; to: string; merchantId?: number | null; deviceId?: number | null; categoryId?: number | null },
) {
  const clauses = ['s.day >= ? AND s.day <= ?'];
  const params: unknown[] = [filter.from, filter.to];
  if (filter.merchantId != null) { clauses.push('s.merchant_id = ?'); params.push(filter.merchantId); }
  if (filter.deviceId != null) { clauses.push('s.device_id = ?'); params.push(filter.deviceId); }
  if (filter.categoryId != null) { clauses.push('s.category_id = ?'); params.push(filter.categoryId); }
  const where = clauses.join(' AND ');

  const totals = db.prepare<{ total: number; manual: number; side: number }>(
    `SELECT COALESCE(SUM(s.count), 0) AS total,
            COALESCE(SUM(s.manual_adjusted_count), 0) AS manual,
            COALESCE(SUM(s.side_view_count), 0) AS side
       FROM sizing_stat_daily s WHERE ${where}`,
  ).get(...params) ?? { total: 0, manual: 0, side: 0 };

  const bySize = db.prepare<{ category_id: number; category_name: string | null; size_label: string; count: number }>(
    `SELECT s.category_id, d.name AS category_name, s.size_label, SUM(s.count) AS count
       FROM sizing_stat_daily s
       LEFT JOIN dict_item d ON d.id = s.category_id
      WHERE ${where}
      GROUP BY s.category_id, s.size_label
      ORDER BY count DESC, s.category_id, s.size_label`,
  ).all(...params).map(r => ({
    categoryId: r.category_id,
    categoryName: r.category_name ?? '通用',
    label: r.size_label,
    count: r.count,
  }));

  const confRows = db.prepare<{ confidence: string; count: number }>(
    `SELECT s.confidence, SUM(s.count) AS count FROM sizing_stat_daily s WHERE ${where} GROUP BY s.confidence`,
  ).all(...params);
  const byConfidence: Record<string, number> = { high: 0, medium: 0, low: 0, none: 0 };
  for (const r of confRows) byConfidence[r.confidence] = r.count;

  const shapeRows = db.prepare<{ body_shape: string; count: number }>(
    `SELECT s.body_shape, SUM(s.count) AS count FROM sizing_stat_daily s WHERE ${where} GROUP BY s.body_shape`,
  ).all(...params);
  const byBodyShape: Record<string, number> = { H: 0, X: 0, A: 0, O: 0, V: 0, unknown: 0 };
  for (const r of shapeRows) byBodyShape[r.body_shape] = r.count;

  return {
    from: filter.from,
    to: filter.to,
    totalSessions: totals.total,
    manualAdjustedSessions: totals.manual,
    sideViewSessions: totals.side,
    bySize,
    byConfidence,
    byBodyShape,
  };
}
