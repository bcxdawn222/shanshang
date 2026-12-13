import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

const bearer = token => ({ authorization: `Bearer ${token}` });
const installationToken = 'native-installation-secret-'.padEnd(43, 'x');
const shellCode = 'AABBCCDDEE';

test('客户端固定凭证重复登记保持同一设备，不能改变绑定或停用状态', async t => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const register = () => h.app.inject({ method: 'POST', url: '/api/device/register',
    payload: { installationToken, shellCode } });
  const first = await register();
  assert.equal(first.statusCode, 201, first.body);
  const device = first.json();
  const bound = await h.app.inject({ method: 'POST', url: '/api/admin/devices/bind',
    headers: { cookie: admin }, payload: { code: device.code, name: '固定广告机' } });
  assert.equal(bound.statusCode, 200);
  for (let i = 0; i < 15; i++) {
    const again = await register();
    assert.equal(again.statusCode, 200, again.body);
    assert.equal(again.json().code, device.code);
    assert.equal(again.json().token, device.token);
  }
  assert.equal(h.db.prepare('SELECT COUNT(*) FROM device').pluck().get(), 1);
  const id = bound.json().device.id;
  await h.app.inject({ method: 'POST', url: `/api/admin/devices/${id}/disable`, headers: { cookie: admin } });
  await register();
  const status = await h.app.inject({ method: 'GET', url: '/api/device/status', headers: bearer(device.token) });
  assert.equal(status.json().status, 'disabled');
  assert.equal(status.json().shellCode, shellCode);
});

test('公开硬件码不能取代秘密凭证，错误格式不能登记', async t => {
  const h = await makeApp(); t.after(() => h.close());
  for (const payload of [{ installationToken: shellCode }, { installationToken, shellCode: 'bad' }]) {
    assert.equal((await h.app.inject({ method: 'POST', url: '/api/device/register', payload })).statusCode, 400);
  }
  const first = (await h.app.inject({ method: 'POST', url: '/api/device/register',
    payload: { installationToken, shellCode } })).json();
  const other = (await h.app.inject({ method: 'POST', url: '/api/device/register',
    payload: { installationToken: 'other-native-token-'.padEnd(43, 'y'), shellCode } })).json();
  assert.notEqual(other.code, first.code);
  const denied = await h.app.inject({ method: 'GET', url: '/api/device/status', headers: bearer(shellCode) });
  assert.equal(denied.statusCode, 401);
});

async function scopedFixture(t) {
  const h = await makeApp(); t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const demo = await registerMerchant(h.app, { username: 'demo', brandName: 'demo商户' });
  const other = await registerMerchant(h.app, { username: 'other', brandName: '其他商户' });
  for (const merchant of [demo, other]) {
    await approve(h.app, admin, merchant.id);
    h.db.prepare('UPDATE merchant SET balance_milli=100000 WHERE account_id=?').run(merchant.id);
  }
  const category = h.db.prepare("SELECT id FROM dict_item WHERE kind='category' LIMIT 1").pluck().get();
  const color = h.db.prepare("SELECT id FROM dict_item WHERE kind='color' LIMIT 1").pluck().get();
  const add = merchantId => Number(h.db.prepare(
    `INSERT INTO garment (merchant_id,title,gender,set_type,category_id,color_id,image_key,status,
       available_at,created_at,updated_at) VALUES (?, '测试衣服','female','single',?,?,'test.jpg','ready',0,0,0)`,
  ).run(merchantId, category, color).lastInsertRowid);
  const own = add(demo.id), foreign = add(other.id);
  const device = (await h.app.inject({ method: 'POST', url: '/api/device/register' })).json();
  const bound = await h.app.inject({ method: 'POST', url: '/api/admin/devices/bind',
    headers: { cookie: admin }, payload: { code: device.code, name: 'demo广告机', merchantId: demo.id } });
  assert.equal(bound.statusCode, 200, bound.body);
  assert.equal(bound.json().device.merchantId, demo.id);
  const id = bound.json().device.id;
  const call = (url, payload) => h.app.inject({ method: payload ? 'POST' : 'GET', url: `/api/device/${url}`,
    headers: bearer(device.token), ...(payload ? { payload } : {}) });
  return { h, admin, demo, other, own, foreign, device, id, call };
}

test('设备按商户过滤服装、热门榜、专题、快照、计费与统计', async t => {
  const f = await scopedFixture(t);
  const { h, own, foreign, call, demo, other } = f;
  assert.deepEqual((await call('garments')).json().items.map(g => g.id), [own]);
  const status = (await call('status')).json();
  assert.equal(status.merchantId, demo.id);
  h.db.prepare('INSERT INTO hot_override(garment_id,pin_order,updated_at) VALUES (?,1,0),(?,2,0)').run(own, foreign);
  assert.deepEqual((await call('hot')).json().items.map(g => g.id), [own]);
  h.db.prepare(`INSERT INTO drama(title,poster_key,garment_ids,sort,enabled,created_at,updated_at)
    VALUES ('专题','test.jpg',?,0,1,0,0)`).run(JSON.stringify([foreign, own]));
  assert.deepEqual((await call('dramas')).json().items[0].garmentIds, [own]);
  assert.equal((await call('snapshots', { garmentId: foreign })).statusCode, 404);
  assert.equal((await call('snapshots', { garmentId: own })).statusCode, 201);
  const billed = await call('tryon/segments', { sessionId: 'scope-test', segments: [
    { seq: 1, garmentId: foreign, durationMs: 60000 }, { seq: 2, garmentId: own, durationMs: 60000 },
  ] });
  assert.deepEqual(billed.json(), { accepted: 1, duplicates: 0, skipped: 1, balance: 99, lowPointsAlert: true });
  assert.equal(h.db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(other.id), 100000);
  const events = await call('events', { sessionId: 'scope-test', events: [
    { seq: 1, type: 'garment_click', garmentId: foreign, ts: 0 },
    { seq: 2, type: 'brand_click', merchantId: other.id, ts: 0 },
    { seq: 3, type: 'ai_recommend', garmentIds: [own, foreign], ts: 0 },
  ] });
  assert.deepEqual(events.json(), { accepted: 1, duplicates: 0, skipped: 2 });
  assert.equal(h.db.prepare('SELECT garment_ids FROM event').pluck().get(), JSON.stringify([own]));
});

test('修改商户立即应用；不存在的商户、非管理员修改被拒', async t => {
  const f = await scopedFixture(t);
  const patch = (payload, cookie = f.admin) => f.h.app.inject({ method: 'PATCH',
    url: `/api/admin/devices/${f.id}`, headers: { cookie }, payload });
  assert.equal((await patch({ merchantId: 99999 })).statusCode, 404);
  assert.equal((await patch({ merchantId: f.other.id }, f.demo.cookie)).statusCode, 403);
  const updated = await patch({ merchantId: f.other.id });
  assert.equal(updated.statusCode, 200, updated.body);
  assert.equal(updated.json().device.merchantId, f.other.id);
  assert.deepEqual((await f.call('garments')).json().items.map(g => g.id), [f.foreign]);
  assert.equal((await f.call('status')).json().merchantId, f.other.id);
  const list = await f.h.app.inject({ method: 'GET', url: '/api/admin/devices', headers: { cookie: f.admin } });
  assert.equal(list.statusCode, 200, list.body);
  assert.equal(list.json().items[0].merchantAccount, 'other');
});

test('指定商户余额不足仍遵守展示门槛，不回退到其他商户', async t => {
  const f = await scopedFixture(t);
  f.h.db.prepare('UPDATE merchant SET balance_milli=0 WHERE account_id=?').run(f.demo.id);
  assert.deepEqual((await f.call('garments')).json().items, []);
});
