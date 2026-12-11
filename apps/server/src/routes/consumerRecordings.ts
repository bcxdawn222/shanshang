import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { deviceAuthFor, requireBound } from '../lib/deviceGuard.js';
import { HttpError } from '../lib/http.js';
import { publicOrigin } from '../lib/snapshots.js';
import { parseRange } from './media.js';
import { sessionDuration, sessionFor } from '../consumer/sessions.ts';
import { testFor } from '../consumer/testAccess.ts';
import { getOrder } from '../consumer/orders.ts';
import { convertRecording, recordingView, saveRecording, withConversionSlot, type Recording } from '../consumer/recordings.ts';
import type { Context } from '../consumer/types.ts';

export default async function consumerRecordings(app: FastifyInstance, { ctx }: { ctx: Context }) {
  const uploading = new Set<string>();
  for (const free of [false, true]) {
    const base = free ? 'consumer-test-access' : 'character-sessions';
    app.post<{ Params: { id: number } }>(`/device/${base}/:id/recording`, {
      logLevel: 'silent',
      preValidation: [deviceAuthFor(ctx), async req => { requireBound(req); }],
      schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } },
    }, async (req, reply) => {
      const deviceId = req.device!.id, id = req.params.id;
      const row = free ? testFor(ctx, id, deviceId) : sessionFor(ctx, id, deviceId);
      const seconds = 'kind' in row ? row.duration_seconds : sessionDuration(ctx, row);
      if (row.state !== 'ended' || row.end_reason !== 'completed' || row.started_at === null ||
          row.deadline_at === null || seconds === null || row.deadline_at - row.started_at !== seconds * 1000 ||
          ('kind' in row && row.kind !== 'character'))
        throw new HttpError(409, 'SESSION_NOT_FINISHED', '只有完整结束的角色体验可以领取录像');
      if ('order_no' in row) {
        const order = getOrder(ctx, row.order_no, deviceId);
        if (order.payment_status !== 'paid' || order.fulfillment_status !== 'completed' ||
            ctx.db.prepare('SELECT 1 FROM consumer_refund WHERE order_no=?').get(row.order_no))
          throw new HttpError(409, 'RECORDING_NOT_AVAILABLE', '订单尚未完成或退款中');
      }
      const column = free ? 'test_access_id' : 'session_id';
      const origin = publicOrigin(ctx.config, req);
      const previous = ctx.db.prepare<Recording>(`SELECT * FROM character_recording WHERE ${column}=?`).get(id);
      if (previous) return { recording: await recordingView(ctx, previous, origin) };
      if (row.ended_at === null || ctx.now() - row.ended_at > 600000)
        throw new HttpError(410, 'RECORDING_UPLOAD_EXPIRED', '录像上传期限已过');
      const lock = `${base}:${id}`;
      if (uploading.has(lock)) throw new HttpError(409, 'RECORDING_PROCESSING', '视频正在处理，请稍后重试');
      uploading.add(lock);
      try {
        // 先抢占全局转码并发/排队配额，再读取 32MB Multipart 缓冲，防止高并发无界占内存 OOM
        return await withConversionSlot(async () => {
          let bytes: Buffer | undefined;
          for await (const part of req.parts({ limits: { files: 1, fields: 0, fileSize: 32 * 1024 * 1024 } })) {
            if (part.type !== 'file' || part.fieldname !== 'video' || !['video/webm', 'video/mp4'].includes(part.mimetype))
              throw new HttpError(415, 'UNSUPPORTED_RECORDING', '请上传WebM或MP4录像');
            bytes = await part.toBuffer();
          }
          if (!bytes?.length) throw new HttpError(400, 'RECORDING_REQUIRED', '缺少录像文件');
          const converted = await convertRecording(bytes, seconds, app.log, { slotted: true });
          if ('order_no' in row) {
            const latestOrder = getOrder(ctx, row.order_no, deviceId);
            if (latestOrder.payment_status !== 'paid' || latestOrder.fulfillment_status !== 'completed' ||
                ctx.db.prepare('SELECT 1 FROM consumer_refund WHERE order_no=?').get(row.order_no))
              throw new HttpError(409, 'RECORDING_NOT_AVAILABLE', '订单尚未完成或退款中');
          }
          const recording = await saveRecording(ctx, deviceId,
            { sessionId: free ? null : id, testId: free ? id : null }, converted, bytes, seconds);
          return reply.code(201).send({ recording: await recordingView(ctx, recording, origin) });
        });
      } finally { uploading.delete(lock); }
    });
  }
  const params = { type: 'object', required: ['token'], properties: { token: { type: 'string', pattern: '^[a-f0-9]{64}$' } } };
  for (const file of [false, true]) {
    app.get<{ Params: { token: string }; Querystring: { download?: string } }>(
      `/consumer/recordings/:token${file ? '/file' : ''}`, { logLevel: 'silent', schema: { params } }, async (req, reply) => {
        reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer')
          .header('X-Content-Type-Options', 'nosniff').header('X-Robots-Tag', 'noindex, nofollow');
        const row = ctx.db.prepare<Recording>('SELECT * FROM character_recording WHERE token=?').get(req.params.token);
        if (!row) throw new HttpError(404, 'RECORDING_NOT_FOUND', '视频不存在');
        if (row.expires_at <= ctx.now() || row.purged_at !== null)
          throw new HttpError(410, 'RECORDING_EXPIRED', '视频领取已过期');
        if (!file) {
          const nonce = randomBytes(16).toString('hex');
          reply.header('Content-Security-Policy',
            `default-src 'none'; media-src 'self'; style-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`);
          const href = `${publicOrigin(ctx.config, req)}/api/consumer/recordings/${row.token}/file`;
          // 地址由运维配置和固定十六进制令牌构成，仍按HTML属性编码。
          const escaped = href.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
          return reply.type('text/html; charset=utf-8').send(`<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>角色体验视频</title>
<style nonce="${nonce}">*{box-sizing:border-box}body{margin:0;padding:24px;font:16px/1.6 system-ui,sans-serif;color:#202126;background:#f5f6f8}
main{max-width:640px;margin:auto}h1{font-size:24px}video{display:block;width:100%;max-height:65vh;background:#111}
a{display:block;text-align:center;padding:14px;margin:20px 0;background:#08795a;color:white;border-radius:6px;text-decoration:none}p{color:#555}</style>
</head><body><main><h1>角色体验 · ${row.duration_seconds}秒</h1><video controls playsinline preload="metadata" src="${escaped}"></video>
<a href="${escaped}?download=1" download="character-${row.duration_seconds}s.mp4">保存视频</a>
<p>请在24小时内保存。微信内无法下载时，可在手机浏览器打开后保存；相册保存方式以手机提示为准。请勿公开分享领取码。</p>
</main></body></html>`);
        }
        const size = await ctx.storage.size(row.storage_key);
        if (size === null) throw new HttpError(404, 'RECORDING_NOT_FOUND', '视频文件不存在');
        reply.type('video/mp4').header('Accept-Ranges', 'bytes');
        if (req.query.download === '1') reply.header('Content-Disposition', `attachment; filename="character-${row.duration_seconds}s.mp4"`);
        const range = req.headers.range ? parseRange(req.headers.range, size) : null;
        if (range === 'unsatisfiable') return reply.code(416).header('Content-Range', `bytes */${size}`).send();
        if (range) reply.code(206).header('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
        reply.header('Content-Length', range ? range.end - range.start + 1 : size);
        return reply.send(ctx.storage.open(row.storage_key, range || undefined));
      });
  }
}
