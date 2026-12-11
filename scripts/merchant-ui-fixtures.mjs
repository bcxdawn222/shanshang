import assert from 'node:assert/strict';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { openDb } from '../apps/server/src/db.js';
import { addStat, shanghaiDay } from '../apps/server/src/lib/stats.js';

/** 仅向隔离预览库写入验收数据，结束时恢复商家原始日汇总并删除验收快照。 */
export function prepareMerchantUiFixtures(root) {
  const db = openDb(path.join(root, 'logs/preview-data/preview.db'));
  const merchantId = db.prepare("SELECT id FROM account WHERE username = 'preview_shop'").pluck().get();
  assert.ok(merchantId, '隔离预览商家不存在');
  const garments = db.prepare('SELECT id, title, image_key FROM garment WHERE merchant_id = ? AND deleted_at IS NULL ORDER BY id').all(merchantId);
  assert.ok(garments.length >= 3, '请先通过 role-ui-check 准备隔离服饰数据');
  const previous = db.prepare('SELECT * FROM stat_daily WHERE merchant_id = ?').all(merchantId);
  const snapshotIds = [];
  const token = randomBytes(32).toString('hex');
  let code;
  do { code = String(Math.floor(Math.random() * 1000000)).padStart(6, '0'); }
  while (db.prepare('SELECT 1 FROM snapshot WHERE code = ?').get(code));
  const restore = db.transaction(() => {
    for (const id of snapshotIds) db.prepare('DELETE FROM snapshot WHERE id = ?').run(id);
    db.prepare('DELETE FROM stat_daily WHERE merchant_id = ?').run(merchantId);
    const insert = db.prepare(`INSERT INTO stat_daily
      (day, merchant_id, garment_id, device_id, brand_clicks, brand_dwell_ms, tryon_count, tryon_ms, redeem_count, recommend_count)
      VALUES (@day, @merchant_id, @garment_id, @device_id, @brand_clicks, @brand_dwell_ms, @tryon_count, @tryon_ms, @redeem_count, @recommend_count)`);
    for (const row of previous) insert.run(row);
  });
  db.transaction(() => {
    for (let day = 0; day < 7; day++) {
      for (let i = 0; i < garments.length; i++) {
        const count = (7 - day) * (i + 1);
        addStat(db, { day: shanghaiDay(Date.now() - day * 86400000), merchantId, garmentId: garments[i].id,
          tryonCount: count, tryonMs: count * 45000, redeemCount: i + 1, recommendCount: day + i });
      }
      addStat(db, { day: shanghaiDay(Date.now() - day * 86400000), merchantId, brandClicks: 50 - day * 3, brandDwellMs: 180000 });
    }
    const result = db.prepare(`INSERT INTO snapshot
      (token, code, garment_id, merchant_id, image_key, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(token, code, garments[0].id, merchantId, garments[0].image_key,
        Date.now(), Date.now() + 86400000);
    snapshotIds.push(result.lastInsertRowid);
  })();
  return { code, token, garmentCount: garments.length, cleanup() { restore(); db.close(); } };
}
