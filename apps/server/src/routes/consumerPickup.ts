import type { FastifyInstance } from 'fastify';
import '@fastify/cookie';
import { HttpError } from '../lib/http.js';
import { randomToken, sha256 } from '../lib/tokens.js';
import { escapeHtml } from './snapshotPage.js';
import { event } from '../consumer/orders.ts';
import type { Context, Order } from '../consumer/types.ts';

const params = { type: 'object', required: ['token'], properties: { token: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' } } };
export default async function consumerPickup(app: FastifyInstance, { ctx }: { ctx: Context }) {
  // 领取表单无业务字段；保留正文解析仅为接受浏览器原生form提交。
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, _body, done) => done(null, ''));
  const load = (token: string) => {
    const row = ctx.db.prepare<Order>('SELECT * FROM consumer_order WHERE pickup_token=?').get(token);
    if (!row) throw new HttpError(404, 'ORDER_NOT_FOUND', '领取链接不存在');
    return row;
  };
  const available = (row: Order) => {
    if (row.payment_status !== 'paid') throw new HttpError(403, 'PAYMENT_REQUIRED', '订单尚未确认付款');
    if (ctx.db.prepare<{ order_no: string }>('SELECT order_no FROM consumer_refund WHERE order_no=?').get(row.order_no))
      throw new HttpError(410, 'ENTITLEMENT_EXPIRED', '该订单正在退款或已退款');
    if ((row.use_expires_at ?? 0) <= ctx.now()) throw new HttpError(410, 'ENTITLEMENT_EXPIRED', '领取已过期，未使用款项将原路退款');
  };
  app.get<{ Params: { token: string } }>('/consumer/pickup/:token', { schema: { params }, logLevel: 'silent' }, async (req, reply) => {
    const row = load(req.params.token);
    let browser = req.cookies.sl_pickup;
    if (!browser || !/^[A-Za-z0-9_-]{43}$/.test(browser)) browser = randomToken();
    reply.setCookie('sl_pickup', browser, { secure: true, httpOnly: true, sameSite: 'lax', path: '/', maxAge: 600 });
    let message = '已支付 ¥1.00，确认后打开所选款式的购买页面。', allow = true;
    try {
      available(row);
      if (row.claim_browser_hash && row.claim_browser_hash !== sha256(browser)) { allow = false; message = '该链接已由其他手机领取'; }
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      allow = false; message = error.message;
    }
    return reply.type('text/html; charset=utf-8').header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer')
      .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
      .send(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>款式购买链接</title><style>body{margin:0;background:#f5f5f7;color:#1d1d1f;font:16px -apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif}
      main{max-width:440px;margin:12vh auto;padding:24px}h1{font-size:26px;overflow-wrap:anywhere}p{line-height:1.7;color:#555}
      button{width:100%;padding:14px;border:0;border-radius:8px;background:#007aff;color:white;font:inherit}small{display:block;margin-top:24px;color:#777;overflow-wrap:anywhere}</style>
      <main><h1>${escapeHtml(row.title_snapshot)}</h1><p>${escapeHtml(message)}</p>${allow ? '<form method="post" action="' +
        escapeHtml(`${ctx.config.publicBaseUrl}/api/consumer/pickup/${req.params.token}/claim`) +
        '"><button>确认打开购买页面</button></form>' : ''}<small>订单：${escapeHtml(row.order_no)}<br>本费用用于获取购买链接，不含商品价格。</small></main></html>`);
  });
  app.post<{ Params: { token: string } }>('/consumer/pickup/:token/claim', { schema: { params }, logLevel: 'silent' }, async (req, reply) => {
    const origin = req.headers.origin;
    if (origin !== new URL(ctx.config.publicBaseUrl).origin) throw new HttpError(403, 'FORBIDDEN', '请在原领取页面确认');
    const browser = req.cookies.sl_pickup;
    if (!browser || !/^[A-Za-z0-9_-]{43}$/.test(browser)) throw new HttpError(403, 'FORBIDDEN', '请允许浏览器保存领取状态并重新扫码');
    const target = ctx.db.transaction(() => {
      const row = load(req.params.token);
      available(row);
      const hash = sha256(browser);
      if (row.claim_browser_hash && row.claim_browser_hash !== hash) throw new HttpError(409, 'ALREADY_CLAIMED', '该订单已由其他手机领取');
      if (!row.target_url_snapshot) throw new Error('Online order has no target URL');
      if (!row.claim_browser_hash) {
        ctx.db.prepare("UPDATE consumer_order SET claim_browser_hash=?,claimed_at=?,fulfillment_status='completed' WHERE order_no=?")
          .run(hash, ctx.now(), row.order_no);
        event(ctx, row.order_no, 'redirect');
      }
      return row.target_url_snapshot;
    })();
    return reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer').code(303).header('Location', target).send();
  });
}
