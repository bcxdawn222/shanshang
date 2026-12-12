import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomToken, sha256 } from '../src/lib/tokens.js';
import { WINDOW_MS, addHours, ensureWindow } from '../src/lib/deviceHours.ts';
import { currentMonth, shiftMonth } from '../src/routes/adminHourly.ts';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

// 利润：收入 = 扫码充值 × 结算单价 + 线下已收；成本 = 实际用掉的小时 × 成本价（默认 20 元，可改）
async function setup(t) {
  const h = await makeApp({ billing: 'hourly' });
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const hb = await registerMerchant(h.app, { username: 'suqian01', brandName: '汉邦' });
  const demo = await registerMerchant(h.app, { username: 'demo', brandName: '平台演示商家' });
  await approve(h.app, admin, hb.id);
  await approve(h.app, admin, demo.id);
  const device = (merchantId, code) => Number(h.db.prepare(
    "INSERT INTO device(code,secret_hash,status,name,created_at,merchant_id) VALUES(?,?,'bound',?,?,?)",
  ).run(code, sha256(randomToken()), code, h.now(), merchantId).lastInsertRowid);
  const call = (method, url, payload, cookie = admin) => h.app.inject({ method, url, headers: { cookie }, payload });
  return { h, hb, demo, device, call };
}

test('利润：收入含应结和线下已收，成本按实际用掉（含赠送、演示），毛利与毛利率；6 个月趋势；剩余时长对应成本', async t => {
  const { h, hb, demo, device, call } = await setup(t);
  const a = device(hb.id, 'SUQIAN1'), b = device(hb.id, 'SUQIAN2'), d = device(demo.id, 'ZSBPFF2P');
  h.db.prepare('UPDATE device SET is_demo = 1 WHERE id = ?').run(d);
  await call('POST', `/api/admin/hourly/devices/${a}/adjust`, { kind: 'offline', hours: 10, note: '转账', amountFen: 28000, payMethod: 'bank' });
  addHours(h.db, { deviceId: b, bucket: 'paid', hours: 4, type: 'RECHARGE', orderNo: 'H-1', now: h.now() });
  ensureWindow(h.db, { deviceId: a, now: h.now(), rtSessionId: 's1' });
  ensureWindow(h.db, { deviceId: a, now: h.now() + WINDOW_MS, rtSessionId: 's2' });
  ensureWindow(h.db, { deviceId: d, now: h.now(), rtSessionId: 's3' });

  const month = currentMonth(h.now());
  const res = await call('GET', `/api/admin/hourly/profit?month=${month}`);
  assert.equal(res.statusCode, 200, res.body);
  const p = res.json();
  assert.equal(p.costPriceFen, 2000);
  const hbRow = p.merchants.find(m => m.merchantId === hb.id);
  assert.deepEqual(
    [hbRow.settleFen, hbRow.offlineFen, hbRow.revenueFen, hbRow.usedGift, hbRow.usedPaid, hbRow.costFen, hbRow.grossFen],
    [4 * 2800, 28000, 4 * 2800 + 28000, 1, 1, 2 * 2000, 4 * 2800 + 28000 - 2 * 2000],
  );
  const demoRow = p.merchants.find(m => m.merchantId === demo.id);
  assert.deepEqual([demoRow.revenueFen, demoRow.usedDemo, demoRow.costFen, demoRow.marginRate], [0, 1, 2000, null], '演示机只有成本');
  assert.deepEqual([p.totals.costPaidFen, p.totals.costGiftFen, p.totals.costDemoFen], [2000, 2000, 2000]);
  assert.equal(p.totals.grossFen, 4 * 2800 + 28000 - 3 * 2000);
  assert.equal(p.trend.length, 6);
  assert.equal(p.trend.at(-1).month, month);
  assert.equal(p.trend[0].month, shiftMonth(month, -5));
  assert.equal(p.trend.at(-1).grossFen, p.totals.grossFen);
  // a：送 1 用 1、线下 10 用 1 → 剩 9；b：送 1 + 充值 4 → 剩 5
  assert.deepEqual([p.remaining.giftHours, p.remaining.paidHours, p.remaining.costFen], [1, 9 + 4, (1 + 13) * 2000]);
});

test('成本价：总后台可改并记操作日志，改后成本按新价算；非法值拒绝；商家不能看利润', async t => {
  const { h, hb, device, call } = await setup(t);
  const a = device(hb.id, 'SUQIAN1');
  ensureWindow(h.db, { deviceId: a, now: h.now(), rtSessionId: 's1' });
  assert.equal((await call('PUT', '/api/admin/hourly/cost-price', { costPriceFen: 0 })).statusCode, 400);
  assert.equal((await call('PUT', '/api/admin/hourly/cost-price', { costPriceFen: 2500 })).statusCode, 200);
  const p = (await call('GET', '/api/admin/hourly/profit')).json();
  assert.equal(p.costPriceFen, 2500);
  assert.equal(p.merchants.find(m => m.merchantId === hb.id).costFen, 2500);
  assert.equal(h.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'hourly.cost_price'").get().n, 1);
  assert.equal((await call('GET', '/api/admin/hourly/profit', undefined, hb.cookie)).statusCode, 403);
});
