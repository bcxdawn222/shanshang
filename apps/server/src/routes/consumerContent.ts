import type { FastifyInstance } from 'fastify';
import '@fastify/multipart';
import { requireAccount } from '../lib/guards.js';
import { deviceAuthFor, requireBound } from '../lib/deviceGuard.js';
import { detectImage } from '../lib/images.js';
import { uploadImage } from '../lib/xmax.js';
import { writeAudit } from '../lib/audit.js';
import { HttpError } from '../lib/http.js';
import { assetView, contentSchema, idParams, pageQuery, saveAsset, type ContentInput } from '../consumer/catalog.ts';
import { readiness } from '../consumer/orders.ts';
import { tableFor, type Asset, type Context } from '../consumer/types.ts';
import { testAllowed } from '../consumer/testAccess.ts';
import { characterAdView, type CharacterFloatingAdRow } from './adminCharacterAds.ts';

export default async function consumerContent(app: FastifyInstance, { ctx }: { ctx: Context }) {
  const admin = requireAccount('admin'), device = deviceAuthFor(ctx);
  for (const kind of ['online', 'character'] as const) {
    const url = kind === 'online' ? '/admin/online-styles' : '/admin/characters', table = tableFor(kind);
    app.get<{ Querystring: { page: number; pageSize: number; category?: string } }>(url,
      { preValidation: admin, schema: { querystring: pageQuery } }, async req => {
        const { page, pageSize, category } = req.query;
        const filter = kind === 'character' && category ? ' WHERE category=?' : '';
        const values = filter ? [category] : [];
        const items = ctx.db.prepare<Asset>(`SELECT * FROM ${table}${filter} ORDER BY sort,id DESC LIMIT ? OFFSET ?`)
          .all(...values, pageSize, (page - 1) * pageSize).map(row => assetView(ctx, kind, row, true));
        const total = ctx.db.prepare<{ n: number }>(`SELECT COUNT(*) n FROM ${table}${filter}`).get(...values)?.n ?? 0;
        return { items, total, page, pageSize };
      });
    for (const update of [false, true]) app.route<{ Params: { id: number }; Body: ContentInput }>({
      method: update ? 'PATCH' : 'POST', url: update ? `${url}/:id` : url, preValidation: admin,
      schema: { body: contentSchema(kind), ...(update ? { params: idParams } : {}) },
      handler: async (req, reply) => {
        const item = saveAsset(ctx, kind, req.body, update ? req.params.id : undefined);
        writeAudit(ctx.db, { actorId: req.account!.id, action: `consumer.${kind}.save`, targetId: item.id,
          targetType: table, detail: { title: item.title }, ip: req.ip, now: ctx.now() });
        return reply.code(update ? 200 : 201).send(item);
      },
    });
    app.post<{ Params: { id: number } }>(`${url}/:id/image`, { preValidation: admin, schema: { params: idParams } }, async req => {
      if (!ctx.db.prepare<Asset>(`SELECT * FROM ${table} WHERE id=?`).get(req.params.id)) throw new HttpError(404, 'NOT_FOUND', '内容不存在');
      const part = await req.file();
      if (!part) throw new HttpError(400, 'BAD_REQUEST', '请选择图片');
      const buffer = await part.toBuffer(), format = detectImage(buffer);
      if (!format) throw new HttpError(400, 'UNSUPPORTED_MEDIA', '只支持JPG、PNG、WebP图片');
      const xmaxUrl = kind === 'character' ? await uploadImage(ctx, buffer, format.mime) : null;
      const key = await ctx.storage.put(kind === 'online' ? 'online' : 'characters', buffer, format.ext);
      let previousKey: string | null = null;
      try {
        ctx.db.transaction(() => {
          const current = ctx.db.prepare<Asset>(`SELECT * FROM ${table} WHERE id=?`).get(req.params.id);
          if (!current) throw new HttpError(404, 'NOT_FOUND', '内容不存在');
          previousKey = current.image_path;
          if (kind === 'online') ctx.db.prepare('UPDATE online_style SET image_path=?,updated_at=? WHERE id=?').run(key, ctx.now(), req.params.id);
          else ctx.db.prepare('UPDATE character_asset SET image_path=?,xmax_url=?,updated_at=? WHERE id=?').run(key, xmaxUrl, ctx.now(), req.params.id);
          writeAudit(ctx.db, { actorId: req.account!.id, action: `consumer.${kind}.image`, targetType: table,
            targetId: req.params.id, ip: req.ip, now: ctx.now() });
        })();
      } catch (error) {
        await ctx.storage.remove(key).catch(() => {});
        throw error;
      }
      if (previousKey && previousKey !== key) await ctx.storage.remove(previousKey).catch(() => {});
      return { imageUrl: `media/${key}` };
    });
  }
  app.get('/admin/consumer-readiness', { preValidation: admin }, async () => readiness(ctx));
  app.get('/device/consumer-catalog', { preValidation: device }, async req => {
    requireBound(req);
    const list = (kind: 'online' | 'character') => ctx.db.prepare<Asset>(`SELECT a.* FROM ${tableFor(kind)} a
      JOIN device_content d ON d.content_id=a.id AND d.kind=? WHERE d.device_id=? AND a.enabled=1 AND a.image_path IS NOT NULL
      ${kind === 'character' ? 'AND a.xmax_url IS NOT NULL' : ''} ORDER BY a.sort,a.id`).all(kind, req.device!.id)
      .map(row => assetView(ctx, kind, row));
    const ready = readiness(ctx);
    const free = testAllowed(ctx, req.device!.id);
    const paid = ready.paymentConfigured && ready.paymentBlockers.length === 0;
    const characterAds = ctx.db
      .prepare<CharacterFloatingAdRow>('SELECT * FROM character_floating_ad WHERE enabled=1 ORDER BY sort ASC, id ASC LIMIT 50')
      .all()
      .map(row => characterAdView(row, false));
    return { online: list('online'), characters: list('character'), characterAds, priceFen: 100, characterSeconds: 20,
      accessMode: { online: free ? 'test' : paid && ready.onlineEnabled ? 'paid' : 'disabled',
        character: !ready.characterConfigured ? 'disabled' : free ? 'test' : paid && ready.characterEnabled ? 'paid' : 'disabled' },
      paymentAvailable: paid,
      onlineEnabled: ready.onlineEnabled, characterEnabled: ready.characterEnabled && ready.characterConfigured };
  });
}
