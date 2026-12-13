import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomToken, sha256 } from '../src/lib/tokens.js';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

// 待机视频（没人操作自动轮播）后台可调：开关、秒数、音量；设备随心跳领取并上报当前实际设置
async function setup(t) {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const m = await registerMerchant(h.app, { username: 'cafe01', brandName: '咖啡店' });
  const other = await registerMerchant(h.app, { username: 'other01', brandName: '别家' });
  await approve(h.app, admin, m.id);
  await approve(h.app, admin, other.id);
  const token = randomToken();
  const id = Number(h.db.prepare(
    "INSERT INTO device(code,secret_hash,status,name,created_at,bound_at,merchant_id) VALUES('CAFE0001',?,'bound','公司',?,?,?)",
  ).run(sha256(token), h.now(), h.now(), m.id).lastInsertRowid);
  const heartbeat = (idleAd) => h.app.inject({ method: 'POST', url: '/api/device/heartbeat',
    headers: { authorization: `Bearer ${token}` }, payload: idleAd ? { idleAd } : {} });
  const call = (method, url, payload, cookie = admin) => h.app.inject({ method, url, headers: { cookie }, payload });
  return { h, m, other, id, heartbeat, call };
}

test('后台没设过：心跳不下发；设备上报的当前设置在后台能看到，没变化不重复写', async t => {
  const { h, id, heartbeat, call } = await setup(t);
  const first = await heartbeat({ enabled: true, seconds: 240, volume: 0 });
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(first.json().idleAd, null);
  const state = (await call('GET', `/api/admin/devices/${id}/power`)).json();
  assert.equal(state.idleAd.setting, null);
  assert.deepEqual(state.idleAd.reported, { enabled: true, seconds: 240, volume: 0, at: h.now() });
  const at = h.now();
  h.advance(60_000);
  await heartbeat({ enabled: true, seconds: 240, volume: 0 });
  assert.equal((await call('GET', `/api/admin/devices/${id}/power`)).json().idleAd.reported.at, at, '没变化不更新');
  await heartbeat({ enabled: false, seconds: 240, volume: 0 });
  assert.equal((await call('GET', `/api/admin/devices/${id}/power`)).json().idleAd.reported.enabled, false, '现场改了能看到');
  assert.equal((await heartbeat()).statusCode, 200, '旧版设备不上报也照常');
});

test('总后台保存：心跳带上设置和修改时间，记操作日志；超出范围拒绝', async t => {
  const { h, id, heartbeat, call } = await setup(t);
  assert.equal((await call('PUT', `/api/admin/devices/${id}/idle-ad`, { enabled: true, seconds: 0, volume: 0 })).statusCode, 400);
  assert.equal((await call('PUT', `/api/admin/devices/${id}/idle-ad`, { enabled: true, seconds: 30, volume: 101 })).statusCode, 400);
  assert.equal((await call('PUT', `/api/admin/devices/${id}/idle-ad`, { enabled: true, seconds: 30 })).statusCode, 400);
  const saved = await call('PUT', `/api/admin/devices/${id}/idle-ad`, { enabled: false, seconds: 30, volume: 20 });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual(saved.json().idleAd.setting, { enabled: false, seconds: 30, volume: 20, updatedAt: h.now() });
  assert.deepEqual((await heartbeat()).json().idleAd, { enabled: false, seconds: 30, volume: 20, updatedAt: h.now() });
  h.advance(1000);
  await call('PUT', `/api/admin/devices/${id}/idle-ad`, { enabled: false, seconds: 30, volume: 20 });
  assert.equal((await heartbeat()).json().idleAd.updatedAt, h.now(), '再保存一次时间会变，设备会重新照后台的来');
  assert.equal(h.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'device.idle_ad'").get().n, 2);
});

test('商家只能改自己的设备；设备列表带上待机视频设置', async t => {
  const { id, m, other, call } = await setup(t);
  const mine = await call('PUT', `/api/merchant/devices/${id}/idle-ad`, { enabled: true, seconds: 60, volume: 0 }, m.cookie);
  assert.equal(mine.statusCode, 200, mine.body);
  const list = (await call('GET', '/api/merchant/devices', undefined, m.cookie)).json().items;
  assert.equal(list[0].idleAd.setting.seconds, 60);
  assert.equal((await call('PUT', `/api/merchant/devices/${id}/idle-ad`, { enabled: true, seconds: 60, volume: 0 }, other.cookie)).statusCode, 404);
});
