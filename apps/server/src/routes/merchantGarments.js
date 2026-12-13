import { closeInvalidBoostOrders } from '../payments/boostInvalidation.ts';
import { writeAudit } from '../lib/audit.js';
import { deleteGarment } from '../lib/garmentDeletion.js';
import {
  garmentView,
  loadDicts,
  promoteDue,
  slotUsage,
} from '../lib/garments.js';
import { createGarment, prepareReference as sharedPrepareReference, readUpload } from '../lib/garmentUpload.js';
import { requireAccount } from '../lib/guards.js';
import { HttpError } from '../lib/http.js';
import { detectImage } from '../lib/images.js';
import { uploadImage } from '../lib/xmax.js';
import { checkCapacity, collectionKey } from '../merchandising/catalog.ts';

const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'integer', minimum: 1 } },
};

// 商家服饰：只能操作自己的，merchant_id 一律取登录态（GAR-01~08）
export default async function merchantGarmentRoutes(app, { ctx }) {
  const { db, now, storage } = ctx;
  app.addHook('preValidation', requireAccount('merchant', { approved: true }));

  const audit = (request, action, targetId, detail) =>
    writeAudit(db, { actorId: request.account.id, action, targetType: 'garment', targetId, detail, ip: request.ip, now: now() });

  function own(request) {
    const g = db
      .prepare('SELECT * FROM garment WHERE id = ? AND merchant_id = ? AND deleted_at IS NULL')
      .get(request.params.id, request.account.id);
    if (!g) throw new HttpError(404, 'GARMENT_NOT_FOUND', '服饰不存在');
    return g;
  }

  const view = (id) => garmentView(db.prepare('SELECT * FROM garment WHERE id = ?').get(id), loadDicts(db), now(), db);

  app.post('/merchant/garments/batch', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['ids', 'action'],
    properties: { ids: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'integer', minimum: 1 } },
      action: { type: 'string', enum: ['delete'] } },
  } } }, async request => {
    const ok = [], skipped = [];
    for (const id of new Set(request.body.ids)) {
      try {
        await deleteGarment(ctx, request, id, { merchantId: request.account.id });
        ok.push(id);
      } catch (error) {
        if (!(error instanceof HttpError)) request.log.error(error);
        skipped.push({ id, reason: error instanceof HttpError ? error.message : '服务器错误' });
      }
    }
    return { ok, skipped, slots: slotUsage(db, request.account.id) };
  });

  app.post('/merchant/garments/confirm', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['ids'],
    properties: { ids: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true,
      items: { type: 'integer', minimum: 1 } } },
  } } }, async request => {
    const ok = [], skipped = [];
    db.transaction(() => {
      for (const id of request.body.ids) {
        const garment = db.prepare('SELECT * FROM garment WHERE id=? AND merchant_id=? AND deleted_at IS NULL').get(id, request.account.id);
        const reason = !garment ? 'NOT_FOUND' : garment.status !== 'reviewing' ? 'NOT_REVIEWING' :
          garment.confirm_mode !== 'manual' ? 'NOT_MANUAL' : garment.available_at > now() ? 'TRAINING_NOT_DONE' : null;
        if (reason) { skipped.push({ id, reason }); continue; }
        db.prepare("UPDATE garment SET status='ready',confirmed_at=?,advance_review_requested_at=NULL,updated_at=? WHERE id=?").run(now(), now(), id);
        audit(request, 'garment.confirm', id, {});
        ok.push(id);
      }
      closeInvalidBoostOrders(db);
    })();
    return { ok, skipped };
  });

  app.post('/merchant/garments/advance-review', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['ids'],
    properties: { ids: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true,
      items: { type: 'integer', minimum: 1 } } },
  } } }, async request => {
    promoteDue(db, now());
    const ok = [];
    const skipped = [];
    for (const id of request.body.ids) {
      const garment = db.prepare('SELECT * FROM garment WHERE id=? AND merchant_id=? AND deleted_at IS NULL')
        .get(id, request.account.id);
      if (!garment) { skipped.push({ id, reason: '服饰不存在' }); continue; }
      if (garment.status !== 'reviewing') {
        skipped.push({ id, reason: '仅训练等待中的服饰可以申请提前通过' });
        continue;
      }
      if (garment.advance_review_requested_at !== null) {
        skipped.push({ id, reason: '已申请，请等待管理员审核' });
        continue;
      }
      const t = now();
      db.transaction(() => {
        db.prepare('UPDATE garment SET advance_review_requested_at=?,updated_at=? WHERE id=?')
          .run(t, t, id);
        audit(request, 'garment.advance_review.request', id, { from: 'reviewing' });
      })();
      ok.push(id);
    }
    return { ok, skipped };
  });

  const prepareReference = (file, image) => sharedPrepareReference(ctx, file, image);

  app.get('/merchant/garments', async (request) => {
    promoteDue(db, now());
    const dicts = loadDicts(db);
    const rows = db
      .prepare('SELECT * FROM garment WHERE merchant_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC')
      .all(request.account.id);
    return { items: rows.map((g) => garmentView(g, dicts, now(), db)), slots: slotUsage(db, request.account.id) };
  });

  app.post('/merchant/garments', async (request, reply) => {
    const merchantId = request.account.id;
    const id = await createGarment(ctx, request, merchantId, await readUpload(request, true));
    reply.code(201);
    return { garment: view(id), slots: slotUsage(db, merchantId) };
  });

  app.put('/merchant/garments/:id/tryon-reference', { schema: { params: idParams } }, async request => {
    own(request);
    const { file } = await readUpload(request);
    if (!file?.length) throw new HttpError(400, 'BAD_REQUEST', '请选择试穿参考图');
    const image = detectImage(file);
    if (!image) throw new HttpError(400, 'UNSUPPORTED_MEDIA', '只支持 JPG、PNG、WebP 图片');
    const prepared = await prepareReference(file, image);
    let previousKey = null;
    let currentImageKey = null;
    try {
      db.transaction(() => {
        const current = own(request);
        previousKey = current.tryon_reference_key;
        currentImageKey = current.image_key;
        db.prepare('UPDATE garment SET tryon_reference_key=?,xmax_url=?,updated_at=? WHERE id=? AND deleted_at IS NULL')
          .run(prepared.key, prepared.xmaxUrl, now(), current.id);
        audit(request, 'garment.tryon_reference.replace', current.id, { replaced: Boolean(previousKey) });
      })();
    } catch (error) {
      await storage.remove(prepared.key).catch(() => {});
      throw error;
    }
    if (previousKey && previousKey !== currentImageKey && previousKey !== prepared.key) {
      await storage.remove(previousKey).catch(() => {});
    }
    return { garment: view(request.params.id) };
  });

  app.put('/merchant/garments/:id/display-image', { schema: { params: idParams } }, async request => {
    own(request);
    const { file } = await readUpload(request);
    if (!file?.length) throw new HttpError(400, 'BAD_REQUEST', '请选择展示图');
    const image = detectImage(file);
    if (!image) throw new HttpError(400, 'UNSUPPORTED_MEDIA', '只支持 JPG、PNG、WebP 图片');
    const key = await storage.put('garments', file, image.ext);
    let retained = null;
    let previousImageKey = null;
    try {
      db.transaction(() => {
        const current = own(request);
        previousImageKey = current.image_key;
        retained = current.tryon_reference_key ?? current.image_key;
        db.prepare('UPDATE garment SET image_key=?,tryon_reference_key=?,updated_at=? WHERE id=? AND deleted_at IS NULL')
          .run(key, retained, now(), current.id);
        audit(request, 'garment.display.replace', current.id, {});
      })();
    } catch (error) {
      await storage.remove(key).catch(() => {});
      throw error;
    }
    if (previousImageKey && previousImageKey !== retained && previousImageKey !== key) {
      await storage.remove(previousImageKey).catch(() => {});
    }
    return { garment: view(request.params.id) };
  });

  app.delete('/merchant/garments/:id/tryon-reference', { schema: { params: idParams } }, async request => {
    const g = own(request);
    if (!g.tryon_reference_key) return { garment: view(g.id) };
    let original;
    try {
      original = await storage.read(g.image_key);
    } catch {
      throw new HttpError(500, 'INVALID_STORED_IMAGE', '原展示图文件缺失，无法恢复试穿参考图');
    }
    const image = detectImage(original);
    if (!image) throw new HttpError(500, 'INVALID_STORED_IMAGE', '原展示图无法作为试穿参考图');
    const xmaxUrl = await uploadImage(ctx, original, image.mime);
    let removedKey = null;
    db.transaction(() => {
      const current = own(request);
      if (current.image_key !== g.image_key) {
        throw new HttpError(409, 'GARMENT_CONFLICT', '展示图已变更，请重试恢复试穿参考图');
      }
      if (!current.tryon_reference_key) return;
      removedKey = current.tryon_reference_key !== current.image_key ? current.tryon_reference_key : null;
      db.prepare('UPDATE garment SET tryon_reference_key=NULL,xmax_url=?,updated_at=? WHERE id=? AND deleted_at IS NULL')
        .run(xmaxUrl, now(), current.id);
      audit(request, 'garment.tryon_reference.reset', current.id, {});
    })();
    if (removedKey) await storage.remove(removedKey).catch(() => {});
    return { garment: view(g.id) };
  });

  app.patch('/merchant/garments/:id/placement', { schema: { params: idParams, body: {
    type: 'object', additionalProperties: false, required: ['placement'],
    properties: { placement: { type: 'string', enum: ['display', 'warehouse'] } },
  } } }, async request => {
    const g = own(request);
    const { placement } = request.body;
    db.transaction(() => {
      checkCapacity(db, request.account.id, collectionKey(g), placement, g.id);
      db.prepare(`UPDATE garment SET placement=?,schedule_state=CASE WHEN schedule_state='pending' THEN 'cancelled'
        ELSE schedule_state END,updated_at=? WHERE id=?`).run(placement, now(), g.id);
      audit(request, 'garment.move', g.id, { placement });
    })();
    return { garment: view(g.id), slots: slotUsage(db, request.account.id) };
  });

  app.patch('/merchant/garments/:id/schedule', { schema: { params: idParams, body: {
    type: 'object', additionalProperties: false, required: ['publishAt'],
    properties: { publishAt: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }] } },
  } } }, async request => {
    const g = own(request);
    const { publishAt } = request.body;
    const t = now();
    if (publishAt !== null && (publishAt <= t || publishAt > t + 366 * 86400000))
      throw new HttpError(400, 'BAD_REQUEST', '上新时间须在未来一年内');
    if (publishAt !== null && g.placement !== 'warehouse')
      throw new HttpError(409, 'INVALID_STATUS', '请先将服饰移入仓库');
    if (publishAt === null && g.schedule_state !== 'pending')
      throw new HttpError(409, 'INVALID_STATUS', '该计划已结束');
    db.transaction(() => {
      db.prepare('UPDATE garment SET publish_at=?,schedule_state=?,updated_at=? WHERE id=?')
        .run(publishAt ?? g.publish_at, publishAt === null ? 'cancelled' : 'pending', t, g.id);
      audit(request, 'garment.schedule', g.id, { publishAt });
    })();
    return { garment: view(g.id) };
  });

  app.post('/merchant/garments/:id/offline', { schema: { params: idParams } }, async (request) => {
    const g = own(request);
    if (!['reviewing', 'ready'].includes(g.status)) throw new HttpError(409, 'INVALID_STATUS', '当前状态不能下架');
    db.transaction(() => {
      db.prepare("UPDATE garment SET status = 'offline', offline_by = 'merchant', advance_review_requested_at = NULL, updated_at = ? WHERE id = ?").run(now(), g.id);
      closeInvalidBoostOrders(db);
      audit(request, 'garment.offline', g.id, { from: g.status });
    })();
    return { garment: view(g.id) };
  });

  // 重新上架：审核期没到的回到审核期，到了直接上架；平台下架的不能自己恢复
  app.post('/merchant/garments/:id/online', { schema: { params: idParams } }, async (request) => {
    const g = own(request);
    if (g.status !== 'offline') throw new HttpError(409, 'INVALID_STATUS', '服饰未下架');
    if (g.offline_by === 'admin') throw new HttpError(403, 'GARMENT_LOCKED', '该服饰已被平台下架，请联系管理员');
    const t = now();
    const target = g.confirm_mode === 'manual' && g.confirmed_at === null ? 'reviewing' : g.available_at <= t ? 'ready' : 'reviewing';
    db.transaction(() => {
      db.prepare('UPDATE garment SET status = ?, offline_by = NULL, updated_at = ? WHERE id = ?').run(target, t, g.id);
      audit(request, 'garment.online', g.id, { to: target });
    })();
    return { garment: view(g.id) };
  });

  // 删除释放格位（软删除，保留记录用于统计和审计；原图删除）
  app.delete('/merchant/garments/:id', { schema: { params: idParams } }, async (request) => {
    await deleteGarment(ctx, request, request.params.id, { merchantId: request.account.id });
    return { ok: true, slots: slotUsage(db, request.account.id) };
  });
}
