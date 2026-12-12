import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { migrate } from '../src/db.js';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

const JPEG = Buffer.concat([Buffer.from([255, 216, 255, 224]), Buffer.alloc(32, 1)]);
const HOUR = 3600000;
const DAY = 24 * HOUR;
function form(fields, image = JPEG) {
  const boundary = '----catalog-test-boundary';
  const parts = Object.entries(fields).map(([key, value]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
    image, Buffer.from(`\r\n--${boundary}--\r\n`));
  return { headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: Buffer.concat(parts) };
}
async function setup(t) {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const merchant = await registerMerchant(h.app);
  await approve(h.app, admin, merchant.id);
  h.db.prepare('UPDATE merchant SET balance_milli=100000 WHERE account_id=?').run(merchant.id);
  const dict = (await h.app.inject('/api/dicts')).json();
  const device = (await h.app.inject({ method: 'POST', url: '/api/device/register' })).json();
  const request = (method, url, body, cookie = merchant.cookie) => h.app.inject({ method, url: `/api/${url}`, headers: { cookie }, payload: body });
  await request('POST', 'admin/devices/bind', { code: device.code, name: '隔离测试设备' }, admin);
  const upload = async (fields = {}) => {
    const data = form({ title: '款式A', gender: 'female', setType: 'single', categoryId: dict.category[0].id,
      colorId: dict.color[0].id, collectionKey: 'female', ...fields });
    return h.app.inject({ method: 'POST', url: '/api/merchant/garments',
      headers: { cookie: merchant.cookie, ...data.headers }, payload: data.payload });
  };
  const deviceGet = async () => (await h.app.inject({ url: '/api/device/garments', headers: { authorization: `Bearer ${device.token}` } })).json().items;
  const coupon = (overrides = {}) => request('POST', 'merchant/coupons', {
    name: '秋季满减', kind: 'reduce', amountFen: 2000, minSpendFen: 10000, discount: 90,
    totalCount: 2, validDays: 3, startsAt: Date.UTC(2026, 9, 29), endsAt: Date.UTC(2026, 10, 20),
    collectionKey: 'female', weekdays: [1, 2, 3, 4, 5, 6, 7], startMinute: 0, endMinute: 1440, ...overrides,
  });
  const reserve = async garmentId => {
    const result = await h.app.inject({ method: 'POST', url: '/api/device/snapshots',
      headers: { authorization: `Bearer ${device.token}` }, payload: { garmentId } });
    assert.equal(result.statusCode, 201, result.body);
    return result.json();
  };
  const uploadSnapshot = async id => {
    const data = form({});
    return h.app.inject({ method: 'PUT', url: `/api/device/snapshots/${id}/image`,
      headers: { authorization: `Bearer ${device.token}`, ...data.headers }, payload: data.payload });
  };
  return { h, admin, merchant, request, upload, deviceGet, device, coupon, reserve, uploadSnapshot };
}

test('仓库独立容量、分类匹配与商家归属；仓库不进设备清单', async t => {
  const s = await setup(t);
  const uploaded = await s.upload({ placement: 'warehouse' });
  assert.equal(uploaded.statusCode, 201, uploaded.body);
  const id = uploaded.json().garment.id;
  assert.equal(uploaded.json().slots.used, 0);
  s.h.advance(2 * HOUR);
  assert.deepEqual(await s.deviceGet(), []);
  assert.equal((await s.request('PATCH', `merchant/garments/${id}/placement`, { placement: 'display' })).statusCode, 200);
  assert.equal((await s.deviceGet()).length, 1);
  assert.equal((await s.upload({ gender: 'male' })).statusCode, 400);
  const other = await registerMerchant(s.h.app, { username: 'other01' });
  await approve(s.h.app, s.admin, other.id);
  assert.equal((await s.request('PATCH', `merchant/garments/${id}/placement`, { placement: 'warehouse' }, other.cookie)).statusCode, 404);
});
test('文件夹仓库不受99张限制，展示不受28张限制但遵守管理员设置的格位', async t => {
  const s = await setup(t);
  const initial = (await s.upload({ placement: 'warehouse' })).json().garment;
  const clone = s.h.db.prepare(`INSERT INTO garment
    (merchant_id,title,gender,set_type,category_id,color_id,image_key,status,available_at,created_at,updated_at,placement,collection_key)
    SELECT merchant_id,title,gender,set_type,category_id,color_id,image_key,status,available_at,created_at,updated_at,?,collection_key
    FROM garment WHERE id=?`);
  for (let i = 1; i < 99; i++) clone.run('warehouse', initial.id);
  assert.equal((await s.upload({ placement: 'warehouse' })).statusCode, 201);
  assert.equal((await s.request('PATCH', `merchant/garments/${initial.id}/placement`, { placement: 'display' })).statusCode, 200);
  assert.equal((await s.upload({ placement: 'warehouse' })).statusCode, 201);
  s.h.db.prepare('UPDATE merchant SET slot_quota=100 WHERE account_id=?').run(s.merchant.id);
  for (let i = 1; i < 28; i++) clone.run('display', initial.id);
  assert.equal((await s.upload()).statusCode, 201);
  s.h.db.prepare('UPDATE merchant SET slot_quota=29 WHERE account_id=?').run(s.merchant.id);
  assert.equal((await s.upload()).json().error.code, 'SLOT_FULL');
});
test('批量明确允许溢出仓库时不丢图片，单张上传仍保留展示格位检查', async t => {
  const s = await setup(t);
  s.h.db.prepare('UPDATE merchant SET slot_quota=1 WHERE account_id=?').run(s.merchant.id);
  const first = await s.upload({ overflowToWarehouse: 'true' });
  const second = await s.upload({ overflowToWarehouse: 'true' });
  assert.equal(first.statusCode, 201, first.body);
  assert.equal(second.statusCode, 201, second.body);
  assert.equal(first.json().garment.placement, 'display');
  assert.equal(second.json().garment.placement, 'warehouse');
  assert.equal(second.json().slots.used, 1);
  assert.equal((await s.upload()).json().error.code, 'SLOT_FULL');
});
test('总后台可设置展示格位或不限，商户不能改，缩小不能低于已使用数量', async t => {
  const s = await setup(t);
  const url = `admin/merchants/${s.merchant.id}/slots`;
  const set = quota => s.request('PUT', url, { quota }, s.admin);
  const initial = await set(35);
  assert.equal(initial.statusCode, 200, initial.body);
  assert.deepEqual(initial.json().slots, { quota: 35, used: 0, base: 35, tier: null, expand: false });
  assert.equal((await s.request('PUT', url, { quota: 0 })).statusCode, 403);
  assert.equal((await set(-1)).statusCode, 400);
  assert.equal((await set(1.5)).statusCode, 400);
  const g = (await s.upload()).json().garment;
  s.h.db.prepare(`INSERT INTO garment
    (merchant_id,title,gender,image_key,status,available_at,created_at,updated_at,placement,collection_key)
    SELECT merchant_id,title,gender,image_key,status,available_at,created_at,updated_at,placement,collection_key
    FROM garment WHERE id=?`).run(g.id);
  assert.equal((await set(1)).statusCode, 409);
  assert.equal((await set(0)).statusCode, 200);
  assert.equal((await s.upload()).statusCode, 201);
  assert.equal(s.h.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action='merchant.set_slots'").pluck().get(), 2);
  assert.equal((await s.request('PUT', 'admin/merchants/999999/slots', { quota: 0 }, s.admin)).statusCode, 404);
});
test('定时上新等待审核、到期只执行一次、取消与重建持久保存', async t => {
  const s = await setup(t);
  const at = Date.UTC(2026, 9, 30, 8) + HOUR;
  const uploaded = await s.upload({ placement: 'warehouse', publishAt: at });
  assert.equal(uploaded.statusCode, 201, uploaded.body);
  const id = uploaded.json().garment.id;
  assert.deepEqual(await s.deviceGet(), []);
  s.h.advance(30 * 60000);
  assert.deepEqual(await s.deviceGet(), []);
  s.h.advance(2 * HOUR);
  assert.equal((await s.deviceGet()).length, 1);
  assert.equal((await s.deviceGet()).length, 1);
  const row = s.h.db.prepare('SELECT * FROM garment WHERE id=?').get(id);
  assert.equal(row.schedule_state, 'published');
  assert.equal(row.publish_at, at);
  const second = (await s.upload({ placement: 'warehouse', publishAt: at + DAY })).json().garment;
  assert.equal((await s.request('PATCH', `merchant/garments/${second.id}/schedule`, { publishAt: null })).statusCode, 200);
  s.h.advance(2 * DAY);
  assert.equal((await s.deviceGet()).length, 1);
  assert.equal(s.h.db.prepare('SELECT schedule_state FROM garment WHERE id=?').pluck().get(second.id), 'cancelled');
  assert.equal((await s.request('PATCH', `merchant/garments/${second.id}/schedule`, { publishAt: at })).statusCode, 400);
});
test('格位满的定时任务保持仓库；释放格位后再发布', async t => {
  const s = await setup(t);
  s.h.db.prepare('UPDATE merchant SET slot_quota=1 WHERE account_id=?').run(s.merchant.id);
  await s.upload();
  const pending = (await s.upload({ placement: 'warehouse', publishAt: Date.UTC(2026, 9, 30, 9) })).json().garment;
  s.h.advance(2 * HOUR);
  assert.equal((await s.deviceGet()).length, 1);
  assert.equal(s.h.db.prepare('SELECT schedule_state FROM garment WHERE id=?').pluck().get(pending.id), 'pending');
  s.h.db.prepare("UPDATE garment SET placement='warehouse' WHERE id<>?").run(pending.id);
  assert.equal((await s.deviceGet())[0].id, pending.id);
});
test('优惠券领取与核销：只在图片成功后计数量，门槛、金额、重复与越权', async t => {
  const s = await setup(t);
  const g = (await s.upload()).json().garment;
  s.h.advance(2 * HOUR);
  assert.equal((await s.coupon()).statusCode, 201);
  const snap = await s.reserve(g.id);
  assert.equal((await s.request('GET', 'merchant/coupons')).json().items[0].issuedCount, 0);
  assert.equal((await s.uploadSnapshot(snap.id)).statusCode, 200);
  assert.equal((await s.request('GET', 'merchant/coupons')).json().items[0].issuedCount, 1);
  const lookup = await s.request('POST', 'merchant/redeem/lookup', { code: snap.code });
  assert.equal(lookup.json().coupon.name, '秋季满减');
  assert.equal((await s.request('POST', 'merchant/redeem', { code: snap.code })).json().error.code, 'ORDER_AMOUNT_REQUIRED');
  assert.equal((await s.request('POST', 'merchant/redeem', { code: snap.code, orderFen: 9999 })).statusCode, 409);
  assert.equal(s.h.db.prepare('SELECT redeemed_at FROM snapshot WHERE id=?').pluck().get(snap.id), null);
  const balance = s.h.db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(s.merchant.id);
  const redeemed = await s.request('POST', 'merchant/redeem', { code: snap.code, orderFen: 12000 });
  assert.equal(redeemed.statusCode, 200, redeemed.body);
  assert.equal(redeemed.json().coupon.discountFen, 2000);
  assert.equal((await s.request('POST', 'merchant/redeem', { code: snap.code, orderFen: 12000 })).statusCode, 409);
  assert.equal(s.h.db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(s.merchant.id), balance);
  const records = (await s.request('GET', 'merchant/redemptions')).json().items;
  assert.equal(records[0].coupon.orderFen, 12000);
  assert.equal(records[0].operatorId, s.merchant.id);
  const other = await registerMerchant(s.h.app, { username: 'other02' });
  await approve(s.h.app, s.admin, other.id);
  assert.equal((await s.request('PATCH', `merchant/coupons/${lookup.json().coupon.id}`, { enabled: false }, other.cookie)).statusCode, 404);
  assert.equal((await s.request('POST', 'merchant/redeem/lookup', { code: snap.code }, other.cookie)).statusCode, 404);
  const html = await s.h.app.inject(new URL(snap.url).pathname);
  assert.ok(html.body.includes('满 ¥100.00减 ¥20.00'));
});
test('停发不作废已领取券，数量用完不再发放；已过有效期不能核销', async t => {
  const s = await setup(t);
  const g = (await s.upload()).json().garment;
  s.h.advance(2 * HOUR);
  const coupon = (await s.coupon({ totalCount: 1, validDays: 1 })).json().item;
  const first = await s.reserve(g.id);
  await s.uploadSnapshot(first.id);
  const second = await s.reserve(g.id);
  await s.uploadSnapshot(second.id);
  assert.equal((await s.request('POST', 'merchant/redeem/lookup', { code: second.code })).json().coupon, null);
  await s.request('PATCH', `merchant/coupons/${coupon.id}`, { enabled: false });
  assert.equal((await s.request('POST', 'merchant/redeem/lookup', { code: first.code })).json().coupon.id, coupon.id);
  s.h.advance(DAY + 1);
  assert.equal((await s.request('POST', 'merchant/redeem', { code: first.code, orderFen: 10000 })).json().error.code, 'COUPON_EXPIRED');
});
test('优惠券日期、星期、时段、折扣精度与体验券金额规则', async t => {
  const s = await setup(t);
  const g = (await s.upload()).json().garment;
  s.h.advance(2 * HOUR);
  assert.equal((await s.coupon({ name: ' ' })).statusCode, 400);
  assert.equal((await s.coupon({ startMinute: 600, endMinute: 500 })).statusCode, 400);
  assert.equal((await s.coupon({ amountFen: 20000 })).statusCode, 400);
  await s.coupon({ weekdays: [1] });
  const mondayOnly = await s.reserve(g.id);
  await s.uploadSnapshot(mondayOnly.id);
  assert.equal((await s.request('POST', 'merchant/redeem/lookup', { code: mondayOnly.code })).json().coupon, null);
  await s.coupon({ kind: 'discount', discount: 95, minSpendFen: 0 });
  const discount = await s.reserve(g.id);
  await s.uploadSnapshot(discount.id);
  assert.equal((await s.request('POST', 'merchant/redeem', { code: discount.code, orderFen: 201 })).json().coupon.discountFen, 10);
  await s.coupon({ kind: 'experience', amountFen: 2000, minSpendFen: 0 });
  const experience = await s.reserve(g.id);
  await s.uploadSnapshot(experience.id);
  assert.equal((await s.request('POST', 'merchant/redeem', { code: experience.code, orderFen: 1200 })).json().coupon.discountFen, 1200);
});
test('统计来源、真实点击、时段、重复事件与Excel导出', async t => {
  const s = await setup(t);
  const g = (await s.upload()).json().garment;
  const events = [{ seq: 1, type: 'garment_click', sourceKey: 'hot', garmentId: g.id, ts: Date.UTC(2026, 9, 30, 8) },
    { seq: 2, type: 'tryon_start', sourceKey: 'hot', garmentId: g.id, ts: Date.UTC(2026, 9, 30, 8) }];
  const post = () => s.h.app.inject({ method: 'POST', url: '/api/device/events', headers: { authorization: `Bearer ${s.device.token}` },
    payload: { sessionId: 'catalog-stats-test', events } });
  assert.equal((await post()).json().accepted, 2);
  assert.equal((await post()).json().duplicates, 2);
  const result = (await s.request('GET', 'merchant/stats/categories?from=2026-10-30&to=2026-10-30')).json();
  const hot = result.groups.find(group => group.key === 'hot');
  assert.equal(hot.count, 1);
  assert.equal(hot.items[0].clickCount, 1);
  assert.equal(hot.items[0].share, 1);
  assert.equal(result.hourly.find(hour => hour.hour === 16).value, 1);
  assert.equal(result.groups.find(group => group.key === 'male').count, 0);
  const exported = await s.request('GET', 'merchant/stats/categories/export?from=2026-10-30&to=2026-10-30');
  assert.equal(exported.statusCode, 200);
  assert.ok(exported.body.includes('时段分布'));
});
test('新增迁移完整保留历史事件、日汇总和去重约束', () => {
  const db = new Database(':memory:');
  try {
    const directory = new URL('../src/migrations/', import.meta.url);
    db.exec('CREATE TABLE schema_migration(name TEXT PRIMARY KEY,applied_at INTEGER NOT NULL)');
    for (const name of fs.readdirSync(directory).filter(name => name < '009_' && name.endsWith('.sql')).sort()) {
      db.exec(fs.readFileSync(new URL(name, directory), 'utf8'));
      db.prepare('INSERT INTO schema_migration VALUES(?,0)').run(name);
    }
    db.exec(`INSERT INTO device(id,code,secret_hash,status,created_at) VALUES(1,'OLD','OLD','bound',0);
      INSERT INTO event(device_id,session_id,seq,type,ts,day,merchant_id,garment_id,counted,created_at)
      VALUES(1,'old-session',7,'tryon_start',1,'2026-10-30',2,3,1,1);
      INSERT INTO stat_daily(day,merchant_id,garment_id,tryon_count) VALUES('2026-10-30',2,3,9);`);
    migrate(db);
    assert.equal(db.prepare('SELECT COUNT(*) FROM event').pluck().get(), 1);
    assert.equal(db.prepare('SELECT source_key FROM event').pluck().get(), '');
    assert.equal(db.prepare('SELECT tryon_count FROM stat_daily').pluck().get(), 9);
    assert.throws(() => db.exec(`INSERT INTO event(device_id,session_id,seq,type,ts,day,created_at)
      VALUES(1,'old-session',7,'garment_click',2,'2026-10-30',2)`), /UNIQUE/);
    assert.equal(db.prepare('PRAGMA integrity_check').pluck().get(), 'ok');
  } finally { db.close(); }
});
