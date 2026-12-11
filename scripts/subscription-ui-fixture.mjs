import assert from 'node:assert/strict';
import { makeApp, registerMerchant, approve, loginAdmin } from '../apps/server/test/helpers.js';
import { ingestEvents } from '../apps/server/src/lib/stats.js';
import { randomUUID } from 'node:crypto';

/** 内存数据库与假Xmax，不连接生产、不创建真实充值。 */
export async function subscriptionFixture() {
  const h = await makeApp();
  const now = Date.UTC(2026, 10, 5, 8);
  h.advance(now - Date.UTC(2026, 9, 30, 8));
  const admin = await loginAdmin(h.app);
  const shop = await registerMerchant(h.app);
  await approve(h.app, admin, shop.id);
  h.db.prepare("UPDATE setting SET value=? WHERE key='garment_impression_since'").run(String(now - 3 * 86400000));
  h.db.prepare('UPDATE merchant SET balance_milli=100000 WHERE account_id=?').run(shop.id);
  const address = await h.app.listen({ host: '127.0.0.1', port: 0 });
  const dictionary = (await h.app.inject('/api/dicts')).json();
  const garment = h.db.prepare(`INSERT INTO garment
    (merchant_id,title,gender,set_type,category_id,color_id,image_key,status,available_at,created_at,updated_at)
    VALUES(?,'隔离效果样本','male','single',?,?,'test.jpg','ready',0,0,0) RETURNING id`)
    .get(shop.id, dictionary.category[0].id, dictionary.color[0].id);
  const device = h.db.prepare(`INSERT INTO device(code,secret_hash,status,created_at) VALUES('SUBUITEST','sub-ui','bound',0) RETURNING id`).get();
  return { h, shop, address, now, seed() {
    const events = [];
    let seq = 1;
    for (let d = 0; d < 3; d++) for (let i = 0; i < 10 + d * 7; i++) {
      const viewKey = randomUUID(), ts = now - (3 - d) * 86400000;
      events.push({ seq: seq++, type: 'garment_impression', garmentId: garment.id, viewKey, ts });
      if (i % 3 === 0) events.push({ seq: seq++, type: 'garment_click', garmentId: garment.id, viewKey, ts });
    }
    ingestEvents(h.db, { deviceId: device.id, sessionId: 'subscription-ui', events, now });
    for (let d = 0; d < 3; d++) h.db.prepare(`INSERT INTO stat_daily(day,merchant_id,garment_id,redeem_count)
      VALUES(?,?,?,?)`).run(new Date(now + 28800000 - (3 - d) * 86400000).toISOString().slice(0, 10), shop.id, garment.id, d + 1);
    assert.equal(h.calls.length, 0, '本功能不调用Xmax');
  } };
}
