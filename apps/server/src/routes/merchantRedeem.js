import { writeAudit } from '../lib/audit.js';
import { requireAccount } from '../lib/guards.js';
import { HttpError } from '../lib/http.js';
import { PENDING_SQL, UPLOAD_WINDOW_MS, VALID_SQL, imagePath, publicState } from '../lib/snapshots.js';
import { recordRedeem, sendWorkbook, shanghaiDay, spreadsheetXml } from '../lib/stats.js';
import { likeParam, shanghaiTime } from '../lib/routeHelpers.js';
import { couponRule, redeemCoupon, snapshotCoupon } from '../merchandising/coupons.ts';

// { code } 或 { token } 二选一
const targetBody = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  oneOf: [{ required: ['code'] }, { required: ['token'] }],
  properties: {
    code: { type: 'string', pattern: '^\\d{6}$' },
    token: { type: 'string', pattern: '^[A-Za-z0-9_-]{16,128}$' },
    orderFen: { type: 'integer', minimum: 0, maximum: 100000000 },
  },
};

// 日期范围分别对应首次扫码时间和核销时间，keyword 按服饰名匹配。
const recordFilter = {
  from: { type: 'integer', minimum: 0 },
  to: { type: 'integer', minimum: 0 },
  keyword: { type: 'string', maxLength: 50 },
};

const pageQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    page: { type: 'integer', minimum: 1, default: 1 },
    pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
    ...recordFilter,
  },
};

// 导出：筛选与列表一致（不分页），不接受 merchantId，最多 REDEEM_EXPORT_MAX 行
const exportQuery = { type: 'object', additionalProperties: false, properties: { ...recordFilter } };
export const REDEEM_EXPORT_MAX = 10_000;

const notFound = () => new HttpError(404, 'SNAPSHOT_NOT_FOUND', '快照不存在，请核对短码');
const redeemedError = () => new HttpError(409, 'SNAPSHOT_REDEEMED', '该优惠已核销，不能重复核销');
const expiredError = () => new HttpError(410, 'SNAPSHOT_EXPIRED', '该优惠已过期或已作废');
const pendingError = () => new HttpError(409, 'SNAPSHOT_PENDING', '照片还在生成中，请稍后再查');

/**
 * 商家核销（Phase 5 §4）：只能查、核自己服饰的快照，跨商家统一 404，不泄露是否存在。
 * 查询和核销共用每账号每分钟 20 次限流，防止穷举短码。
 */
export default async function merchantRedeemRoutes(app, { ctx }) {
  const { db, config, now, limiters } = ctx;
  app.addHook('preValidation', requireAccount('merchant', { approved: true }));

  const base = `SELECT s.*, g.title AS garment_title FROM snapshot s JOIN garment g ON g.id = s.garment_id`;
  const byToken = db.prepare(`${base} WHERE s.merchant_id = @m AND s.token = @token`);
  // 同一短码可能对应多条历史快照（只在未核销且未过期的快照里唯一）：优先可核销，其次生成中，再按最新
  const byCode = db.prepare(
    `${base} WHERE s.merchant_id = @m AND s.code = @code
      ORDER BY CASE WHEN ${VALID_SQL} THEN 0 WHEN ${PENDING_SQL} THEN 1 ELSE 2 END,
               s.id DESC
      LIMIT 1`,
  );
  const byId = db.prepare(`${base} WHERE s.id = ?`);

  function find(request) {
    if (!limiters.redeemLookup.hit(String(request.account.id))) {
      throw new HttpError(429, 'TOO_MANY_REQUESTS', '查询过于频繁，请 1 分钟后再试');
    }
    const m = request.account.id;
    const { code, token } = request.body;
    const t = now();
    const row = token ? byToken.get({ m, token }) : byCode.get({ m, code, now: t, voidBefore: t - UPLOAD_WINDOW_MS });
    if (!row) throw notFound();
    return row;
  }

  const view = (row, t) => ({
    id: row.id,
    code: row.code,
    garmentTitle: row.garment_title,
    imageUrl: imagePath(config, row, t),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    redeemedAt: row.redeemed_at,
    state: publicState(row, t),
    coupon: snapshotCoupon(db, row.id),
  });

  app.post('/merchant/redeem/lookup', { schema: { body: targetBody } }, async (request) => view(find(request), now()));

  app.post('/merchant/redeem', { schema: { body: targetBody } }, async (request) => {
    const row = find(request);
    const t = now();
    const check = (r) => {
      const state = publicState(r, t);
      if (state === 'redeemed') throw redeemedError();
      if (state === 'expired') throw expiredError();
      if (state === 'pending') throw pendingError();
    };
    check(row);
    // 条件 UPDATE：并发核销时先锁定 snapshot 行，确认修改成功再写 coupon_claim（异常时整个事务回滚）
    const changed = db.transaction(() => {
      const r = db
        .prepare(
          `UPDATE snapshot AS s SET redeemed_at = @t, redeemed_by = @by
            WHERE s.id = @id AND s.merchant_id = @by AND ${VALID_SQL}`,
        )
        .run({ t, by: request.account.id, id: row.id, now: t });
      if (!r.changes) return false;
      redeemCoupon(db, row.id, request.body.orderFen, t);
      writeAudit(db, {
        actorId: request.account.id,
        action: 'snapshot.redeem',
        targetType: 'snapshot',
        targetId: row.id,
        detail: { code: row.code, garmentId: row.garment_id },
        ip: request.ip,
        now: t,
      });
      // Phase 7：核销件数计入 stat_daily（核销当天 × 服饰所属商家 × 快照来源设备）
      recordRedeem(db, { merchantId: row.merchant_id, garmentId: row.garment_id, deviceId: row.device_id, now: t });
      return true;
    })();
    const fresh = byId.get(row.id);
    if (!changed) {
      check(fresh);
      throw redeemedError();
    }
    return view(fresh, t);
  });

  const activityWhere = (field) => `WHERE s.merchant_id = @m AND s.${field} IS NOT NULL
      AND (@from IS NULL OR s.${field} >= @from)
      AND (@to IS NULL OR s.${field} <= @to)
      AND (@kw IS NULL OR g.title LIKE @kw ESCAPE '\\')`;
  const recordWhere = activityWhere('redeemed_at');
  const recordParams = (request) => {
    const { from = null, to = null, keyword } = request.query;
    return { m: request.account.id, from, to, kw: likeParam(keyword) };
  };
  const countRecords = db.prepare(`SELECT COUNT(*) FROM snapshot s JOIN garment g ON g.id = s.garment_id ${recordWhere}`).pluck();
  const countScans = db.prepare(`SELECT COUNT(*) FROM snapshot s JOIN garment g ON g.id = s.garment_id ${activityWhere('first_scanned_at')}`).pluck();
  const listRecords = db.prepare(
    `SELECT s.*, g.title AS garment_title,
            c.id AS coupon_id, c.name AS coupon_name, c.kind AS coupon_kind, c.amount_fen AS coupon_amount_fen,
            c.min_spend_fen AS coupon_min_spend_fen, c.discount AS coupon_discount, c.weekdays AS coupon_weekdays,
            c.start_minute AS coupon_start_minute, c.end_minute AS coupon_end_minute,
            cc.expires_at AS coupon_expires_at, cc.order_fen AS coupon_order_fen, cc.discount_fen AS coupon_discount_fen
       FROM snapshot s
       JOIN garment g ON g.id = s.garment_id
       LEFT JOIN coupon_claim cc ON cc.snapshot_id = s.id
       LEFT JOIN coupon c ON c.id = cc.coupon_id
      ${recordWhere}
      ORDER BY s.redeemed_at DESC, s.id DESC LIMIT @limit OFFSET @offset`,
  );

  const joinedCoupon = (r) =>
    r.coupon_id == null
      ? null
      : {
          id: r.coupon_id,
          name: r.coupon_name,
          rule: couponRule({
            kind: r.coupon_kind,
            min_spend_fen: r.coupon_min_spend_fen,
            amount_fen: r.coupon_amount_fen,
            discount: r.coupon_discount,
          }),
          expiresAt: r.coupon_expires_at,
          minSpendFen: r.coupon_min_spend_fen,
          orderFen: r.coupon_order_fen,
          discountFen: r.coupon_discount_fen,
          weekdays: JSON.parse(r.coupon_weekdays),
          startMinute: r.coupon_start_minute,
          endMinute: r.coupon_end_minute,
        };

  app.get('/merchant/redemptions', { schema: { querystring: pageQuery } }, async (request) => {
    const { page, pageSize } = request.query;
    const params = recordParams(request);
    const total = countRecords.get(params);
    const items = listRecords
      .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize })
      .map((r) => ({ id: r.id, code: r.code, garmentTitle: r.garment_title, createdAt: r.created_at,
        redeemedAt: r.redeemed_at, operatorId: r.redeemed_by, coupon: joinedCoupon(r) }));
    return { items, total, scannedTotal: countScans.get(params) };
  });

  // 导出自己的核销记录（.xls）：筛选同列表，新的在前，最多 REDEEM_EXPORT_MAX 行
  app.get('/merchant/redemptions/export', { schema: { querystring: exportQuery } }, async (request, reply) => {
    const rows = listRecords.all({ ...recordParams(request), limit: REDEEM_EXPORT_MAX, offset: 0 });
    const xml = spreadsheetXml([
      {
        name: '核销记录',
        header: ['编号', '核销时间（北京时间）', '短码', '服饰 ID', '服饰', '生成时间（北京时间）', '券名称', '订单金额（元）', '优惠金额（元）', '核销人'],
        rows: rows.map((r) => [
          r.id,
          shanghaiTime(r.redeemed_at),
          r.code,
          r.garment_id,
          r.garment_title ?? '',
          shanghaiTime(r.created_at),
          r.coupon_name ?? '',
          r.coupon_order_fen == null ? '' : r.coupon_order_fen / 100,
          r.coupon_discount_fen == null ? '' : r.coupon_discount_fen / 100,
          r.redeemed_by,
        ]),
      },
    ]);
    return sendWorkbook(reply, xml, `核销记录_${shanghaiDay(now())}.xls`);
  });
}
