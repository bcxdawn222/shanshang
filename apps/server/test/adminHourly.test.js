import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomToken, sha256 } from '../src/lib/tokens.js';
import { WINDOW_MS, addHours, ensureWindow } from '../src/lib/deviceHours.ts';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

async function setup(t) {
  const h = await makeApp({ billing: 'hourly' });
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const hb = await registerMerchant(h.app, { username: 'suqian01', brandName: '汉邦' });
  const demo = await registerMerchant(h.app, { username: 'demo', brandName: '平台演示商家' });
  await approve(h.app, admin, hb.id);
  await approve(h.app, admin, demo.id);
  const device = (merchantId, code) => {
    const token = randomToken();
    const id = Number(h.db.prepare("INSERT INTO device(code,secret_hash,status,name,created_at,merchant_id) VALUES(?,?,'bound',?,?,?)")
      .run(code, sha256(token), code, h.now(), merchantId).lastInsertRowid);
    return { id, token };
  };
  const call = (method, url, payload) => h.app.inject({ method, url, headers: { cookie: admin }, payload });
  return { h, admin, hb, demo, device, call };
}

test('总后台：设备时长列表含赠送，人工调整必填原因且记操作日志，不能扣成负数', async t => {
  const { h, hb, device, call } = await setup(t);
  const d = device(hb.id, 'SUQIAN1');
  const list = (await call('GET', '/api/admin/hourly/devices')).json();
  assert.equal(list.mode, 'hourly');
  const row = list.items.find(i => i.deviceId === d.id);
  assert.deepEqual([row.brandName, row.giftHours, row.paidHours, row.isDemo], ['汉邦', 1, 0, false]);

  assert.equal((await call('POST', `/api/admin/hourly/devices/${d.id}/adjust`, { kind: 'correction', bucket: 'paid', hours: 5, note: '' })).statusCode, 400);
  assert.equal((await call('POST', `/api/admin/hourly/devices/${d.id}/adjust`, { kind: 'correction', bucket: 'paid', hours: 0, note: 'x' })).statusCode, 400);
  const added = await call('POST', `/api/admin/hourly/devices/${d.id}/adjust`, { kind: 'correction', bucket: 'paid', hours: 5, note: '宿迁试用' });
  assert.equal(added.statusCode, 200);
  assert.equal(added.json().device.paidHours, 5);
  const tooMuch = await call('POST', `/api/admin/hourly/devices/${d.id}/adjust`, { kind: 'correction', bucket: 'paid', hours: -6, note: '扣回' });
  assert.equal(tooMuch.statusCode, 409);
  const audit = h.db.prepare("SELECT detail FROM audit_log WHERE action = 'device.hours_adjust' AND target_id = ?").all(String(d.id));
  assert.equal(audit.length, 1);
  assert.match(audit[0].detail, /宿迁试用/);
});

test('总后台：演示机开关记操作日志；商家不能访问', async t => {
  const { h, demo, device, call } = await setup(t);
  const d = device(demo.id, 'ZSBPFF2P');
  const res = await call('PUT', `/api/admin/hourly/devices/${d.id}/demo`, { isDemo: true });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().device.isDemo, true);
  assert.equal(res.json().device.giftHours, 0, '演示机不送时长');
  assert.equal(h.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'device.demo'").get().n, 1);
  const asMerchant = await h.app.inject({ method: 'GET', url: '/api/admin/hourly/devices', headers: { cookie: demo.cookie } });
  assert.equal(asMerchant.statusCode, 403);
});

test('总后台：按月按商家统计充值、应结金额（充值 × 28）、使用（赠送/充值/演示）和剩余', async t => {
  const { h, hb, demo, device, call } = await setup(t);
  const a = device(hb.id, 'SUQIAN1'), b = device(hb.id, 'SUQIAN2'), demoDevice = device(demo.id, 'ZSBPFF2P');
  h.db.prepare('UPDATE device SET is_demo = 1 WHERE id = ?').run(demoDevice.id);
  await call('POST', `/api/admin/hourly/devices/${a.id}/adjust`, { kind: 'correction', bucket: 'paid', hours: 3, note: '补' });
  // 充值入账（收款接通后由支付回调调用同一个函数）
  addHours(h.db, { deviceId: b.id, bucket: 'paid', hours: 4, type: 'RECHARGE', orderNo: 'H-1', now: h.now() });
  ensureWindow(h.db, { deviceId: a.id, now: h.now(), rtSessionId: 's1' });
  ensureWindow(h.db, { deviceId: a.id, now: h.now() + WINDOW_MS, rtSessionId: 's2' });
  ensureWindow(h.db, { deviceId: demoDevice.id, now: h.now(), rtSessionId: 's3' });

  const stats = (await call('GET', '/api/admin/hourly/stats?month=2026-10')).json();
  const hbStat = stats.merchants.find(m => m.merchantId === hb.id);
  assert.equal(hbStat.rechargeHours, 4, '人工调整不算充值');
  assert.equal(hbStat.settleFen, 4 * 2800);
  assert.equal(hbStat.usedGift, 1);
  assert.equal(hbStat.usedPaid, 1);
  assert.equal(hbStat.giftHours, 2, '两台各送 1 小时');
  assert.equal(hbStat.remainingHours, (0 + 2) + (1 + 4));
  assert.equal(hbStat.devices.length, 2);
  const demoStat = stats.merchants.find(m => m.merchantId === demo.id);
  assert.equal(demoStat.usedDemo, 1);
  assert.equal(demoStat.settleFen, 0);
  assert.equal(stats.settleTotalFen, 4 * 2800);
  assert.equal((await call('GET', '/api/admin/hourly/stats?month=2026-13')).statusCode, 400);
  const empty = (await call('GET', '/api/admin/hourly/stats?month=2026-09')).json();
  assert.equal(empty.merchants.find(m => m.merchantId === hb.id).usedGift, 0, '上个月没有使用');
});

test('总后台：商家可设同屏商家，不能选自己或未审核商家', async t => {
  const { h, hb, demo, call } = await setup(t);
  const self = await call('PATCH', `/api/admin/merchants/${hb.id}`, { coDisplayMerchantId: hb.id });
  assert.equal(self.statusCode, 400);
  const pending = await registerMerchant(h.app, { username: 'pending1', brandName: '待审' });
  assert.equal((await call('PATCH', `/api/admin/merchants/${hb.id}`, { coDisplayMerchantId: pending.id })).statusCode, 400);
  const ok = await call('PATCH', `/api/admin/merchants/${hb.id}`, { coDisplayMerchantId: demo.id });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().merchant.coDisplayMerchantId, demo.id);
  const cleared = await call('PATCH', `/api/admin/merchants/${hb.id}`, { coDisplayMerchantId: null });
  assert.equal(cleared.json().merchant.coDisplayMerchantId, null);
});

test('设备：查自己的时长；全站按积分时返回 points', async t => {
  const { h, hb, device } = await setup(t);
  const d = device(hb.id, 'SUQIAN1');
  const get = () => h.app.inject({ method: 'GET', url: '/api/device/hours', headers: { authorization: `Bearer ${d.token}` } });
  const body = (await get()).json();
  assert.deepEqual([body.mode, body.giftHours, body.totalHours, body.promptRecharge, body.rechargeAvailable], ['hourly', 1, 1, false, false]);
  h.db.prepare("UPDATE setting SET value = 'points' WHERE key = 'domestic_billing'").run();
  assert.deepEqual((await get()).json(), { mode: 'points' });
});
