import type { FastifyInstance } from 'fastify';
import { requireAccount } from '../lib/guards.js';
import { HttpError } from '../lib/http.js';
import { writeAudit } from '../lib/audit.js';
import { getOrder, orderView, requestRefund } from '../consumer/orders.ts';
import { range, settlement, type ReportQuery } from '../consumer/report.ts';
import { endSession } from '../consumer/sessions.ts';
import type { CharacterSession, Context, Order } from '../consumer/types.ts';

const properties = { page: { type: 'integer', minimum: 1, default: 1 }, pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
  kind: { enum: ['online', 'character'] }, deviceId: { type: 'integer', minimum: 1 },
  dateFrom: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, dateTo: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
  paymentStatus: { enum: ['pending', 'paid', 'closed'] }, refundStatus: { enum: ['none', 'requested', 'processing', 'success', 'attention'] } };
export default async function consumerAdmin(app: FastifyInstance, { ctx }: { ctx: Context }) {
  app.addHook('preValidation', requireAccount('admin'));
  app.get<{ Querystring: ReportQuery }>('/admin/consumer-orders', { schema: { querystring: { type: 'object', additionalProperties: false, properties } } }, async req => {
    const { from, to } = range(ctx, req.query), page = req.query.page ?? 1, pageSize = req.query.pageSize ?? 20;
    const { kind, deviceId, paymentStatus, refundStatus } = req.query;
    const clauses = ['o.created_at>=?', 'o.created_at<?'];
    const args: unknown[] = [from, to];
    if (kind) { clauses.push('o.kind=?'); args.push(kind); }
    if (deviceId !== undefined) { clauses.push('o.device_id=?'); args.push(deviceId); }
    if (paymentStatus) { clauses.push('o.payment_status=?'); args.push(paymentStatus); }
    if (refundStatus) { clauses.push("COALESCE(r.status,'none')=?"); args.push(refundStatus); }
    const filter = ` FROM consumer_order o LEFT JOIN consumer_refund r ON r.order_no=o.order_no WHERE ${clauses.join(' AND ')}`;
    const rows = ctx.db.prepare<Order>(`SELECT o.*${filter} ORDER BY o.created_at DESC,o.order_no LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize);
    const items = await Promise.all(rows.map(async r => ({ ...await orderView(ctx, r), deviceId: r.device_id,
      transactionId: r.provider_transaction_id, lastErrorCode: r.last_error_code })));
    return { items, total: ctx.db.prepare<{ n: number }>(`SELECT COUNT(*) n${filter}`).get(...args)?.n ?? 0, page, pageSize };
  });
  app.post<{ Params: { orderNo: string }; Body: { reason: string } }>('/admin/consumer-orders/:orderNo/refund',
    { schema: { params: { type: 'object', required: ['orderNo'], properties: { orderNo: { type: 'string', pattern: '^SC[a-f0-9]{28}$' } } },
      body: { type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: { type: 'string', minLength: 1, maxLength: 80 } } } } },
    async req => {
      const row = getOrder(ctx, req.params.orderNo);
      if (row.payment_status !== 'paid') throw new HttpError(409, 'ORDER_NOT_PAID', '仅已支付订单可发起退款');
      const existingRefund = ctx.db.prepare<{ status: string }>('SELECT status FROM consumer_refund WHERE order_no=?').get(row.order_no);
      if (existingRefund?.status === 'success') throw new HttpError(409, 'REFUND_COMPLETED', '该订单已完成退款');
      const session = ctx.db.prepare<CharacterSession>('SELECT * FROM character_session WHERE order_no=?').get(row.order_no);
      if (session) endSession(ctx, session, 'system_error');
      requestRefund(ctx, row, req.body.reason);
      ctx.db.prepare("UPDATE consumer_refund SET status='requested',next_check_at=? WHERE order_no=? AND status='attention'")
        .run(ctx.now(), row.order_no);
      writeAudit(ctx.db, { actorId: req.account!.id, action: 'consumer.refund', targetType: 'consumer_order',
        targetId: row.order_no, detail: { reason: req.body.reason }, ip: req.ip, now: ctx.now() });
      return { order: await orderView(ctx, getOrder(ctx, row.order_no)) };
    });
  for (const exporting of [false, true]) app.get<{ Querystring: ReportQuery }>(
    `/admin/consumer-settlement${exporting ? '/export' : ''}`, { schema: { querystring: { type: 'object', additionalProperties: false, properties } } },
    async (req, reply) => {
      const result = settlement(ctx, req.query);
      if (!exporting) return result;
      const cell = (value: string | number) => {
        if (typeof value === 'number' && Number.isFinite(value)) return String(value);
        return `"${String(value).replace(/^[\s\t\r\n]*[=+\-@]|^[\t\r\n]/, "'$&").replaceAll('"', '""')}"`;
      };
      const lines = [['日期', '类型', '内容ID', '名称', '设备ID', '实收笔数', '实收分', '完成数', '导流数', '退款处理中', '已退分', '净额分'],
        ...result.groups.map(g => [g.date, g.kind, g.contentId, g.title, g.deviceId, g.paidCount, g.paidFen,
          g.fulfilledCount, g.redirectCount, g.refundPendingCount, g.refundedFen, g.netFen])];
      return reply.type('text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="consumer-settlement.csv"')
        .send('\uFEFF' + lines.map(row => row.map(cell).join(',')).join('\r\n'));
    });
}
