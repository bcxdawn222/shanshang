import { getAccountView } from '../lib/accounts.js';
import { writeAudit } from '../lib/audit.js';
import { HttpError } from '../lib/http.js';
import { detectImage } from '../lib/images.js';
import { readImage } from '../lib/routeHelpers.js';
import { requireAccount } from '../lib/guards.js';
import { LEDGER_TYPES, getPointsConfig, isSponsored, merchantPoints, pointsSponsoredError, queryLedger, toPoints } from '../lib/points.js';
import { sendWorkbook, shanghaiDay, spreadsheetXml } from '../lib/stats.js';
import { rechargeCatalog, merchantPlan } from '../payments/catalog.ts';

// 与 adminPoints.js 的流水导出同口径；不导出 Xmax 相关字段
const LEDGER_EXPORT_MAX = 10_000;
const LEDGER_TYPE_TEXT = { ADMIN_ADD: '平台加积分', ADMIN_DEDUCT: '平台扣积分', TRYON_CONSUME: '试穿消耗', REFUND: '退还' };
// 毫秒时间戳 → 北京时间 YYYY-MM-DD HH:mm:ss
const shanghaiTime = (ms) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');

const profileBody = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    nickname: { type: 'string', minLength: 1, maxLength: 30 },
    shopLocation: { type: 'string', maxLength: 60 },
  },
};

// 商家接口：一律以登录态里的账号 id 为准，不接受前端传 merchant_id
export default async function merchantRoutes(app, { ctx }) {
  const { db, now, storage } = ctx;
  app.addHook('preValidation', requireAccount('merchant'));

  // 待审核 / 已驳回也能看，用来显示“审核中”或驳回原因
  app.get('/merchant/profile', async (request) => ({ account: getAccountView(db, request.account.id) }));

  // 品牌名不在这里改，商家只能改昵称和店铺位置（SET-01、SET-09）
  app.put(
    '/merchant/profile',
    { schema: { body: profileBody }, preValidation: requireAccount('merchant', { approved: true }) },
    async (request) => {
      const id = request.account.id;
      const { nickname, shopLocation } = request.body;
      const t = now();
      db.transaction(() => {
        if (nickname !== undefined) {
          db.prepare('UPDATE account SET nickname = ?, updated_at = ? WHERE id = ?').run(nickname.trim(), t, id);
        }
        if (shopLocation !== undefined) {
          db.prepare('UPDATE merchant SET shop_location = ? WHERE account_id = ?').run(shopLocation.trim(), id);
        }
      })();
      return { account: getAccountView(db, id) };
    },
  );

  // 商家自己的标志：按文件头校验，存 media/merchant-logo/，换新的删旧的；记操作日志
  const LOGO_MAX_BYTES = 2 * 1024 * 1024;
  const logoKeyOf = (id) => db.prepare('SELECT logo_key FROM merchant WHERE account_id = ?').pluck().get(id) ?? null;
  const setLogo = (request, key) => {
    const id = request.account.id;
    const t = now();
    return db.transaction(() => {
      const prev = logoKeyOf(id);
      db.prepare('UPDATE merchant SET logo_key = ? WHERE account_id = ?').run(key, id);
      writeAudit(db, { actorId: id, action: 'merchant.logo', targetType: 'merchant', targetId: id,
        detail: { action: key ? 'upload' : 'remove' }, ip: request.ip, now: t });
      return prev;
    })();
  };
  const approvedOnly = { preValidation: requireAccount('merchant', { approved: true }) };
  app.post('/merchant/logo', approvedOnly, async (request) => {
    const file = await readImage(request);
    if (!file?.length) throw new HttpError(400, 'BAD_REQUEST', '请选择图片');
    if (file.length > LOGO_MAX_BYTES) throw new HttpError(413, 'FILE_TOO_LARGE', '标志图片不能超过 2MB');
    const image = detectImage(file);
    if (!image) throw new HttpError(400, 'UNSUPPORTED_MEDIA', '只支持 JPG、PNG、WebP 图片');
    const key = await storage.put('merchant-logo', file, image.ext);
    let prev = null;
    try {
      prev = setLogo(request, key);
    } catch (error) {
      await storage.remove(key).catch(() => {});
      throw error;
    }
    if (prev && prev !== key) await storage.remove(prev).catch(() => {});
    return { account: getAccountView(db, request.account.id) };
  });
  app.delete('/merchant/logo', approvedOnly, async (request) => {
    const prev = setLogo(request, null);
    if (prev) await storage.remove(prev).catch(() => {});
    return { account: getAccountView(db, request.account.id) };
  });

  // ---------- 积分（PT-01~06）：只看自己的，不返回 xmaxRatio、Xmax 积分 ----------
  const approved = { preValidation: requireAccount('merchant', { approved: true }) };

  app.get('/merchant/points', approved, async (request) => merchantPoints(db, request.account.id, now()));

  app.get(
    '/merchant/points/ledger',
    {
      ...approved,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            page: { type: 'integer', minimum: 1, default: 1 },
            pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
            // 可选：按流水类型筛选
            type: { type: 'string', enum: LEDGER_TYPES },
            view: { type: 'string', enum: ['raw', 'sessions'], default: 'raw' },
          },
        },
      },
    },
    async (request) => {
      const { page, pageSize, type = null, view } = request.query;
      const id = request.account.id;
      if (isSponsored(db, id)) {
        // 被代付：只列自己服饰的试穿消耗；不下发余额、商家 id 和品牌名（流水记在代付方名下）
        if (type !== null && type !== 'TRYON_CONSUME') return { items: [], total: 0 };
        const ledger = queryLedger(db, { merchantId: null, garmentOwnerId: id, type: 'TRYON_CONSUME', page, pageSize, view });
        return {
          total: ledger.total,
          items: ledger.items.map(({ balanceAfter: _b, merchantId: _m, brandName: _n, ...item }) => item),
        };
      }
      return queryLedger(db, { merchantId: id, type, page, pageSize, view });
    },
  );

  // 导出自己的积分流水（.xls）：只按登录态商家 id 查，可按 type 筛选，新的在前，最多 LEDGER_EXPORT_MAX 行
  app.get(
    '/merchant/points/ledger/export',
    {
      ...approved,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: { type: { type: 'string', enum: LEDGER_TYPES } },
        },
      },
    },
    async (request, reply) => {
      const { type = null } = request.query;
      if (isSponsored(db, request.account.id)) {
        const own = type === null || type === 'TRYON_CONSUME'
          ? db
            .prepare(
              `SELECT l.*, g.title AS garment_title
                 FROM point_ledger l
                 JOIN garment g ON g.id = l.garment_id
                WHERE g.merchant_id = ? AND l.type = 'TRYON_CONSUME'
                ORDER BY l.id DESC LIMIT ?`,
            )
            .all(request.account.id, LEDGER_EXPORT_MAX)
          : [];
        const xml = spreadsheetXml([
          {
            name: '试穿消耗',
            header: ['ID', '时间（北京时间）', '类型', '消耗积分', '服饰 ID', '服饰', '时长（秒）'],
            rows: own.map((r) => [
              r.id,
              shanghaiTime(r.created_at),
              LEDGER_TYPE_TEXT[r.type] ?? r.type,
              toPoints(-r.amount_milli),
              r.garment_id ?? '',
              r.garment_title ?? '',
              r.duration_ms ? Math.round(r.duration_ms / 1000) : '',
            ]),
          },
        ]);
        return sendWorkbook(reply, xml, `试穿消耗_${shanghaiDay(now())}.xls`);
      }
      const rows = db
        .prepare(
          `SELECT l.*, g.title AS garment_title
             FROM point_ledger l
             LEFT JOIN garment g ON g.id = l.garment_id
            WHERE l.merchant_id = @merchantId AND (@type IS NULL OR l.type = @type)
            ORDER BY l.id DESC LIMIT @limit`,
        )
        .all({ merchantId: request.account.id, type, limit: LEDGER_EXPORT_MAX });
      const xml = spreadsheetXml([
        {
          name: '积分流水',
          header: ['ID', '时间（北京时间）', '类型', '变动积分', '变动后余额', '服饰 ID', '服饰', '时长（秒）', '备注'],
          rows: rows.map((r) => [
            r.id,
            shanghaiTime(r.created_at),
            LEDGER_TYPE_TEXT[r.type] ?? r.type,
            toPoints(r.amount_milli),
            toPoints(r.balance_after_milli),
            r.garment_id ?? '',
            r.garment_title ?? '',
            r.duration_ms ? Math.round(r.duration_ms / 1000) : '',
            r.note ?? '',
          ]),
        },
      ]);
      return sendWorkbook(reply, xml, `积分流水_${shanghaiDay(now())}.xls`);
    },
  );

  // 充值方式：联系方式 + 收款码，线下付款后由管理员手动加积分
  app.get('/merchant/recharge', approved, async (request) => {
    if (isSponsored(db, request.account.id)) throw pointsSponsoredError();
    const { rechargeContact, rechargeQrUrl } = getPointsConfig(db);
    return { contact: rechargeContact, qrUrl: rechargeQrUrl,
      ...rechargeCatalog(ctx, request.account.id), plan: merchantPlan(db, request.account.id) };
  });
}
