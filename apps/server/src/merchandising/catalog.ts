import { HttpError } from '../lib/http.js';
import type { Db } from '../payments/types.ts';
import { effectiveSlotQuota } from '../lib/merchantFeatures.ts';

export const COLLECTIONS = ['male', 'female', 'kid', 'suit', 'hot', 'other'] as const;
export type Collection = typeof COLLECTIONS[number];
export type Placement = 'display' | 'warehouse';
export const COLLECTION_SQL = "COALESCE(NULLIF(collection_key,''),CASE WHEN set_type='suit' THEN 'suit' ELSE gender END)";
interface CatalogRow {
  id: number; merchant_id: number; collection_key: string; gender: string; set_type: string | null;
  placement: Placement; publish_at: number | null; schedule_state: string;
}
export function collectionKey(row: { collection_key: string; gender: string; set_type: string | null }): string {
  return row.collection_key || (row.set_type === 'suit' ? 'suit' : row.gender);
}
export function catalogInput(fields: Record<string, string>, now: number) {
  const collection = fields.collectionKey || (fields.setType === 'suit' ? 'suit' : fields.gender);
  if (!COLLECTIONS.some(key => key === collection)) throw new HttpError(400, 'BAD_REQUEST', '请选择服饰分类');
  const placement = fields.placement || 'display';
  if (placement !== 'display' && placement !== 'warehouse') throw new HttpError(400, 'BAD_REQUEST', '存放区域不正确');
  if (['male', 'female', 'kid'].includes(collection) && fields.gender !== collection)
    throw new HttpError(400, 'BAD_REQUEST', '上传性别必须与所选分类一致');
  if (collection === 'suit' && fields.setType?.trim() && fields.setType !== 'suit')
    throw new HttpError(400, 'BAD_REQUEST', '套装分类请选择套装类型');
  const publishAt = fields.publishAt ? Number(fields.publishAt) : null;
  if (publishAt !== null && (!Number.isSafeInteger(publishAt) || publishAt <= now || publishAt > now + 366 * 86400000))
    throw new HttpError(400, 'BAD_REQUEST', '上新时间须在未来一年内');
  if (publishAt !== null && placement !== 'warehouse')
    throw new HttpError(400, 'BAD_REQUEST', '定时上新文件应先存入仓库');
  return { collection, placement, publishAt };
}
export function checkCapacity(db: Db, merchantId: number, collection: string, placement: string, excludeId = 0, now = Date.now()) {
  if (placement === 'display') {
    // 实际格位含训练包、扩容；到期后格位变少时已展示的不动，只是新的进不了展示区
    const { quota } = effectiveSlotQuota(db, merchantId, now);
    const used = db.prepare<{ n: number }>("SELECT COUNT(*) n FROM garment WHERE merchant_id=? AND deleted_at IS NULL AND placement='display' AND id<>?")
      .get(merchantId, excludeId)!.n;
    if (quota !== 0 && used >= quota) throw new HttpError(409, 'SLOT_FULL', '展示格位已用完，可开通训练包或格位扩容，或联系我们');
  }
}
export function uploadPlacement(db: Db, merchantId: number, catalog: ReturnType<typeof catalogInput>, overflow: boolean) {
  try {
    checkCapacity(db, merchantId, catalog.collection, catalog.placement);
    return catalog.placement;
  } catch (error) {
    if (overflow && error instanceof HttpError && error.code === 'SLOT_FULL') return 'warehouse';
    throw error;
  }
}
export function publishDue(db: Db, now: number) {
  const pending = db.prepare<CatalogRow>(`SELECT * FROM garment WHERE deleted_at IS NULL AND schedule_state='pending'
    AND publish_at<=? AND status='ready' ORDER BY publish_at,id`).all(now);
  if (!pending.length) return;
  db.transaction(() => {
    for (const row of pending) {
      try { checkCapacity(db, row.merchant_id, collectionKey(row), 'display', row.id, now); }
      catch (error) {
        if (error instanceof HttpError && ['SLOT_FULL', 'COLLECTION_FULL'].includes(error.code)) continue;
        throw error;
      }
      db.prepare("UPDATE garment SET placement='display',schedule_state='published',updated_at=? WHERE id=?").run(now, row.id);
    }
  })();
}
