import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireAccount } from '../lib/guards.js';
import { writeAudit } from '../lib/audit.js';
import { HttpError } from '../lib/http.js';
import { generateSettlements, listSettlements, markInvoiced, markPaid, voidSettlement } from '../lib/hourSettlement.ts';
import type { PaymentContext } from '../payments/types.ts';

/** 总后台：按小时计费的月度结算单（生成、确认到账、开票、作废），每一步记操作日志 */
const idParams = { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'integer', minimum: 1 } } };
const month = { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$' };
const noteBody = (key: string, required: boolean) => ({
  type: 'object', additionalProperties: false, ...(required ? { required: [key] } : {}),
  properties: { [key]: { type: 'string', maxLength: 200 } },
});

function actorId(request: FastifyRequest): number {
  if (!request.account) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录');
  return request.account.id;
}

export default async function adminHourSettlementRoutes(app: FastifyInstance, { ctx }: { ctx: PaymentContext }) {
  const { db, now } = ctx;
  app.addHook('preValidation', requireAccount('admin'));

  app.get<{ Querystring: { month?: string; status?: string } }>('/admin/hourly/settlements', { schema: { querystring: {
    type: 'object', additionalProperties: false,
    properties: { month, status: { type: 'string', enum: ['unpaid', 'overdue', 'paid', 'invoiced', 'void'] } },
  } } }, async request => listSettlements(db, { month: request.query.month ?? null, status: request.query.status ?? null }, now()));

  // 手动生成：平时由定时任务在每月 5 日生成；重复生成不会多出账单
  app.post<{ Body: { month: string } }>('/admin/hourly/settlements/generate', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['month'], properties: { month },
  } } }, async request => {
    const t = now();
    return db.transaction(() => {
      const created = generateSettlements(db, request.body.month, t);
      if (created) {
        writeAudit(db, { actorId: actorId(request), action: 'settlement.generate', targetType: 'settlement', targetId: 0,
          detail: { month: request.body.month, created }, ip: request.ip, now: t });
      }
      return { created };
    })();
  });

  const transition = (
    url: string, action: string, key: string, required: boolean,
    run: (id: number, text: string, t: number) => { after: unknown; before: { status: string; amount_fen: number; month: string } },
  ) => app.post<{ Params: { id: number }; Body: Record<string, string> }>(url, { schema: { params: idParams, body: noteBody(key, required) } },
    async request => {
      const text = (request.body?.[key] ?? '').trim();
      if (required && !text) throw new HttpError(400, 'BAD_REQUEST', key === 'invoiceNo' ? '请填写发票号' : '请填写原因');
      const t = now();
      return db.transaction(() => {
        const { before, after } = run(request.params.id, text, t);
        writeAudit(db, { actorId: actorId(request), action, targetType: 'settlement', targetId: request.params.id,
          detail: { month: before.month, amountFen: before.amount_fen, from: before.status, [key]: text }, ip: request.ip, now: t });
        return { settlement: after };
      })();
    });

  transition('/admin/hourly/settlements/:id/paid', 'settlement.paid', 'note', false, (id, text, t) => markPaid(db, id, text, t));
  transition('/admin/hourly/settlements/:id/invoiced', 'settlement.invoiced', 'invoiceNo', true, (id, text, t) => markInvoiced(db, id, text, t));
  transition('/admin/hourly/settlements/:id/void', 'settlement.void', 'note', true, (id, text, t) => voidSettlement(db, id, text, t));
}
