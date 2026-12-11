import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

async function setup({ sponsor = true, warn = 20 } = {}) {
  const h = await makeApp();
  const admin = await loginAdmin(h.app);
  const demo = await registerMerchant(h.app, { username: 'demo01', brandName: '平台演示商家' });
  const hanbang = await registerMerchant(h.app, { username: 'hanbang01', brandName: '汉邦' });
  const other = await registerMerchant(h.app, { username: 'other01', brandName: '其他商家' });
  for (const m of [demo, hanbang, other]) await approve(h.app, admin, m.id);
  const inject = (method, url, cookie, payload) => h.app.inject({ method, url, headers: { cookie }, ...(payload !== undefined ? { payload } : {}) });
  await inject('PUT', '/api/admin/points/config', admin, { hideThreshold: 5 });
  h.db.prepare("UPDATE setting SET value = ? WHERE key = 'low_points_warn_threshold'").run(String(warn));
  if (sponsor) {
    const r = await inject('PATCH', `/api/admin/merchants/${hanbang.id}`, admin, { pointsPayerId: demo.id });
    assert.equal(r.statusCode, 200, r.body);
  }
  const setBalance = (id, points) => h.db.prepare('UPDATE merchant SET balance_milli = ? WHERE account_id = ?').run(points * 1000, id);
  const alerts = async (cookie = admin) => inject('GET', '/api/admin/points/sponsor-alerts', cookie);
  return { h, admin, demo, hanbang, other, setBalance, alerts };
}

test('代付方余额高于提醒线：items 为空', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  s.setBalance(s.demo.id, 21);
  const r = await s.alerts();
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json(), { items: [] });
});

test('余额不高于提醒线：level=low，sponsored=["汉邦"]', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  s.setBalance(s.demo.id, 20);
  const { items } = (await s.alerts()).json();
  assert.deepEqual(items, [{ id: s.demo.id, brandName: '平台演示商家', balance: 20, level: 'low', lowPointsWarnThreshold: 20, hideThreshold: 5, sponsored: ['汉邦'] }]);
});

test('余额低于展示阈值：level=hidden', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  s.setBalance(s.demo.id, 4);
  const { items } = (await s.alerts()).json();
  assert.equal(items.length, 1);
  assert.equal(items[0].level, 'hidden');
  assert.equal(items[0].balance, 4);
});

test('提醒线为 0 且余额不低于展示阈值：items 为空；低于展示阈值仍出 hidden', async (t) => {
  const s = await setup({ warn: 0 });
  t.after(() => s.h.close());
  s.setBalance(s.demo.id, 5);
  assert.deepEqual((await s.alerts()).json(), { items: [] });
  s.setBalance(s.demo.id, 4.99);
  assert.equal((await s.alerts()).json().items[0].level, 'hidden');
});

test('没有被代付商家的普通商家余额再低也不列', async (t) => {
  const s = await setup({ sponsor: false });
  t.after(() => s.h.close());
  s.setBalance(s.demo.id, 0);
  s.setBalance(s.other.id, -10);
  assert.deepEqual((await s.alerts()).json(), { items: [] });
});

test('商家账号调用返回 403', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  assert.equal((await s.alerts(s.hanbang.cookie)).statusCode, 403);
});
