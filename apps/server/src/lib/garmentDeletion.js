import { closeInvalidBoostOrders } from '../payments/boostInvalidation.ts';
import { writeAudit } from './audit.js';
import { HttpError } from './http.js';

/** 软删除保留统计归属，媒体只删除该服饰自己的两个存储键。 */
export async function deleteGarment(ctx, request, id, merchantId = null) {
  const { db, storage, now } = ctx;
  const garment = db.prepare(`SELECT * FROM garment WHERE id=? AND deleted_at IS NULL
    AND (? IS NULL OR merchant_id=?)`).get(id, merchantId, merchantId);
  if (!garment) throw new HttpError(404, 'GARMENT_NOT_FOUND', '服饰不存在');
  const t = now();
  db.transaction(() => {
    db.prepare('UPDATE garment SET deleted_at=?,advance_review_requested_at=NULL,updated_at=? WHERE id=?')
      .run(t, t, id);
    closeInvalidBoostOrders(db);
    writeAudit(db, { actorId: request.account.id, action: 'garment.delete', targetType: 'garment',
      targetId: id, detail: { title: garment.title }, ip: request.ip, now: t });
  })();
  await storage.remove(garment.image_key).catch(() => {});
  if (garment.tryon_reference_key && garment.tryon_reference_key !== garment.image_key)
    await storage.remove(garment.tryon_reference_key).catch(() => {});
}
