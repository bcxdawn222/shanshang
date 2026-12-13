import { writeAudit } from '../lib/audit.js';
import { requireAccount } from '../lib/guards.js';
import { HttpError } from '../lib/http.js';
import { detectImage } from '../lib/images.js';
import {
  LEDGER_TYPES,
  appendEntry,
  getPointsConfig,
  isHidden,
  queryLedger,
  consumptionSummary,
  sponsorBalanceAlerts,
  toMilli,
  toPoints,
  updatePointsConfig,
} from '../lib/points.js';
import { sendWorkbook, shanghaiDay, spreadsheetXml } from '../lib/stats.js';
import { readImage, shanghaiTime } from '../lib/routeHelpers.js';
import { packages, packageSchema, savePackages } from '../payments/catalog.ts';

const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'integer', minimum: 1 } },
};

const adjustBody = {
  type: 'object',
  required: ['type', 'amount', 'note'],
  additionalProperties: false,
  properties: {
    type: { type: 'string', enum: ['add', 'deduct'] },
    amount: { type: 'number', minimum: 0.01, maximum: 1_000_000 },
    note: { type: 'string', minLength: 1, maxLength: 200 },
  },
};

const ledgerQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    merchantId: { type: 'integer', minimum: 1 },
    type: { type: 'string', enum: LEDGER_TYPES },
    view: { type: 'string', enum: ['raw', 'sessions'], default: 'raw' },
    page: { type: 'integer', minimum: 1, default: 1 },
    pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
  },
};

// 流水导出：筛选与列表一致（不分页），最多导出 LEDGER_EXPORT_MAX 行
const ledgerExportQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    merchantId: ledgerQuery.properties.merchantId,
    type: ledgerQuery.properties.type,
  },
};
export const LEDGER_EXPORT_MAX = 10_000;
const LEDGER_TYPE_TEXT = { ADMIN_ADD: '平台加积分', ADMIN_DEDUCT: '平台扣积分', TRYON_CONSUME: '试穿消耗', REFUND: '退还' };
const RECHARGE_MEDIA_RE = /^media\/recharge\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)?$/;

const configBody = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    pointsPerMinute: { type: 'number', minimum: 0.01, maximum: 100 },
    hideThreshold: { type: 'number', minimum: 0, maximum: 100_000 },
    computeRatio: { type: 'string', maxLength: 20 },
    rechargeContact: { type: 'string', maxLength: 200 },
    // 空串、单层站内收款码路径或 http(s) 地址（禁止 .. 与跨目录路径）
    rechargeQrUrl: { type: 'string', maxLength: 500, pattern: '^(|media/recharge/[A-Za-z0-9_-]+(\\.[A-Za-z0-9]+)?|https?://\\S+)$' },
    tryonMaxMinutes: { type: 'integer', minimum: 1, maximum: 30 },
    idleMinutes: { type: 'integer', minimum: 1, maximum: 60 },
    rechargePackages: { type: 'array', maxItems: 30, items: packageSchema },
  },
};

// 总后台积分：商家余额、手动加扣、流水、积分配置、收款码（PT-01~06、SET-02~03）
export default async function adminPointsRoutes(app, { ctx }) {
  const { db, now, storage } = ctx;
  app.addHook('preValidation', requireAccount('admin'));

  const audit = (request, action, targetType, targetId, detail) =>
    writeAudit(db, { actorId: request.account.id, action, targetType, targetId, detail, ip: request.ip, now: now() });

  // 工作台顶部：正在替别的商家付积分的商家余额偏低时提醒（被代付商家自己看不到余额）
  app.get('/admin/points/sponsor-alerts', async () => ({ items: sponsorBalanceAlerts(db) }));

  app.get('/admin/points/merchants', async () => {
    const config = getPointsConfig(db);
    const rows = db
      .prepare(
        `SELECT a.id, a.username, a.status, m.brand_name, m.balance_milli,
                (SELECT COALESCE(SUM(duration_ms), 0) FROM point_ledger l
                  WHERE l.merchant_id = a.id AND l.type = 'TRYON_CONSUME') AS usage_ms
           FROM account a JOIN merchant m ON m.account_id = a.id
          WHERE a.role = 'merchant'
          ORDER BY a.created_at DESC, a.id DESC LIMIT 500`,
      )
      .all();
    return {
      items: rows.map((r) => ({
        merchantId: r.id,
        username: r.username,
        brandName: r.brand_name,
        status: r.status,
        balance: toPoints(r.balance_milli),
        balanceMilli: r.balance_milli,
        usageMs: r.usage_ms,
        hidden: isHidden(r.balance_milli, config),
      })),
    };
  });

  // PT-06 积分对账（只读）：余额快照 vs 流水之和，diffMilli = balance - ledgerSum，非 0 即不一致
  app.get('/admin/points/reconcile', async () => {
    const rows = db
      .prepare(
        `SELECT a.id, m.brand_name, m.balance_milli,
                (SELECT COALESCE(SUM(amount_milli), 0) FROM point_ledger l WHERE l.merchant_id = a.id) AS ledger_sum
           FROM account a JOIN merchant m ON m.account_id = a.id
          WHERE a.role = 'merchant'
          ORDER BY a.id`,
      )
      .all();
    return {
      items: rows.map((r) => ({
        merchantId: r.id,
        brandName: r.brand_name,
        balanceMilli: r.balance_milli,
        ledgerSumMilli: r.ledger_sum,
        diffMilli: r.balance_milli - r.ledger_sum,
      })),
    };
  });

  // 手动加 / 扣积分，备注必填；扣到负数也允许（与试穿透支口径一致）
  app.post('/admin/merchants/:id/points', { schema: { params: idParams, body: adjustBody } }, async (request) => {
    const id = request.params.id;
    const exists = db
      .prepare("SELECT 1 FROM account a JOIN merchant m ON m.account_id = a.id WHERE a.id = ? AND a.role = 'merchant'")
      .get(id);
    if (!exists) throw new HttpError(404, 'MERCHANT_NOT_FOUND', '商家不存在');
    const note = request.body.note.trim();
    if (!note) throw new HttpError(400, 'BAD_REQUEST', '请填写备注');
    const milli = toMilli(request.body.amount);
    if (milli <= 0) throw new HttpError(400, 'BAD_REQUEST', '积分数量不正确');
    const add = request.body.type === 'add';
    const balanceMilli = db.transaction(() => {
      const { balance } = appendEntry(db, {
        merchantId: id,
        type: add ? 'ADMIN_ADD' : 'ADMIN_DEDUCT',
        amountMilli: add ? milli : -milli,
        note,
        actorId: request.account.id,
        now: now(),
      });
      audit(request, add ? 'points.add' : 'points.deduct', 'merchant', id, {
        amountMilli: milli,
        balanceAfterMilli: balance,
        note,
      });
      return balance;
    })();
    return { balance: toPoints(balanceMilli), balanceMilli };
  });

  app.get('/admin/points/ledger', { schema: { querystring: ledgerQuery } }, async (request) => {
    const { merchantId = null, type = null, page, pageSize, view } = request.query;
    return { ...queryLedger(db, { merchantId, type, page, pageSize, view }),
      summary: merchantId === null ? null : consumptionSummary(db, merchantId, now()) };
  });

  // 导出积分流水（.xls），筛选同列表，新的在前，最多 LEDGER_EXPORT_MAX 行
  app.get('/admin/points/ledger/export', { schema: { querystring: ledgerExportQuery } }, async (request, reply) => {
    const { merchantId = null, type = null } = request.query;
    const clauses = [];
    const args = [];
    if (merchantId !== null) { clauses.push('l.merchant_id = ?'); args.push(merchantId); }
    if (type !== null) { clauses.push('l.type = ?'); args.push(type); }
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT l.*, m.brand_name, g.title AS garment_title
           FROM point_ledger l
           JOIN merchant m ON m.account_id = l.merchant_id
           LEFT JOIN garment g ON g.id = l.garment_id
          ${whereSql}
          ORDER BY l.id DESC LIMIT ?`,
      )
      .all(...args, LEDGER_EXPORT_MAX);
    const xml = spreadsheetXml([
      {
        name: '积分流水',
        header: ['ID', '时间（北京时间）', '商家 ID', '商家', '类型', '变动积分', '变动后余额', '服饰 ID', '服饰', '设备 ID', '时长（秒）', '备注'],
        rows: rows.map((r) => [
          r.id,
          shanghaiTime(r.created_at),
          r.merchant_id,
          r.brand_name,
          LEDGER_TYPE_TEXT[r.type] ?? r.type,
          toPoints(r.amount_milli),
          toPoints(r.balance_after_milli),
          r.garment_id ?? '',
          r.garment_title ?? '',
          r.device_id ?? '',
          r.duration_ms ? Math.round(r.duration_ms / 1000) : '',
          r.note ?? '',
        ]),
      },
    ]);
    audit(request, 'points.ledger_export', 'point_ledger', '', { merchantId, type, rows: rows.length });
    return sendWorkbook(reply, xml, `积分流水_${shanghaiDay(now())}.xls`);
  });

  app.get('/admin/points/config', async () => ({ ...getPointsConfig(db), rechargePackages: packages(db) }));

  app.put('/admin/points/config', { schema: { body: configBody } }, async (request) => {
    const patch = { ...request.body };
    for (const k of ['computeRatio', 'rechargeContact']) {
      if (patch[k] !== undefined) patch[k] = patch[k].trim();
    }
    const { changed, config } = db.transaction(() => {
      if (patch.rechargePackages !== undefined) savePackages(db, patch.rechargePackages);
      if (patch.pointsPerMinute !== undefined && patch.pointsPerMinute !== 1 &&
          (packages(db).some(p => p.enabled) || db.prepare('SELECT 1 FROM recharge_order LIMIT 1').get())) {
        throw new HttpError(400, 'RATE_IN_USE', '在线充值启用或存在充值订单时，每分钟扣费须保持1积分');
      }
      if (patch.rechargePackages?.some(p => p.enabled) &&
          (patch.pointsPerMinute ?? getPointsConfig(db).pointsPerMinute) !== 1) {
        throw new HttpError(400, 'RATE_IN_USE', '启用39元/小时充值前须将每分钟扣费设为1积分');
      }
      const fields = updatePointsConfig(db, patch, now());
      if (patch.rechargePackages !== undefined) fields.push('rechargePackages');
      audit(request, 'points.config', 'setting', '', { changed: fields });
      return { changed: fields, config: { ...getPointsConfig(db), rechargePackages: packages(db) } };
    })();
    request.log.info({ changed }, 'points config updated');
    return config;
  });

  // 上传充值收款码：按文件头识别类型，存到 media/recharge/，旧图删除
  app.post('/admin/points/recharge-qr', async (request) => {
    const file = await readImage(request);
    if (!file?.length) throw new HttpError(400, 'BAD_REQUEST', '请选择收款码图片');
    const image = detectImage(file);
    if (!image) throw new HttpError(400, 'UNSUPPORTED_MEDIA', '只支持 JPG、PNG、WebP 图片');
    const key = await storage.put('recharge', file, image.ext);
    const url = `media/${key}`;
    let old = '';
    try {
      old = db.transaction(() => {
        const prev = getPointsConfig(db).rechargeQrUrl;
        updatePointsConfig(db, { rechargeQrUrl: url }, now());
        audit(request, 'points.config', 'setting', '', { changed: ['rechargeQrUrl'] });
        return prev;
      })();
    } catch (error) {
      await storage.remove(key).catch(() => {});
      throw error;
    }
    if (RECHARGE_MEDIA_RE.test(old) && old !== url) {
      await storage.remove(old.slice('media/'.length)).catch(() => {});
    }
    return getPointsConfig(db);
  });
}
