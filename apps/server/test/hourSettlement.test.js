import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomToken, sha256 } from '../src/lib/tokens.js';
import { addHours } from '../src/lib/deviceHours.ts';
import { autoGenerateSettlements, dueAtOf, rechargeBlock } from '../src/lib/hourSettlement.ts';
import { currentMonth, monthRange, shiftMonth } from '../src/routes/adminHourly.ts';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

// 月度结算单：上月扫码充值小时 × 结算单价；5 日生成，15 日后未到账算逾期；待付款 → 已到账 → 已开票
const DAY = 86_400_000;

async function setup(t) {
  const h = await makeApp({ billing: 'hourly' });
  t.after(() => h.close());
  let admin = await loginAdmin(h.app);
  const hb = await registerMerchant(h.app, { username: 'suqian01', brandName: '汉邦' });
  await approve(h.app, admin, hb.id);
  const device = (merchantId, code) => Number(h.db.prepare(
    "INSERT INTO device(code,secret_hash,status,name,created_at,merchant_id) VALUES(?,?,'bound',?,?,?)",
  ).run(code, sha256(randomToken()), code, h.now(), merchantId).lastInsertRowid);
  const call = (method, url, payload, cookie = admin) => h.app.inject({ method, url, headers: { cookie }, payload });
  // 时钟一次拨过一个多月，登录会过期：拨完重新登录
  const goTo = async (ms) => { h.advance(ms - h.now()); admin = await loginAdmin(h.app); };
  return { h, hb, device, call, goTo };
}
const codeOf = (res) => res.json().code ?? res.json().error?.code;

test('结算单：月没过完不能生成；5 日自动生成且只生成一次；只算扫码充值不算线下已收；15 日后逾期并暂停充值', async t => {
  const { h, hb, device, call, goTo } = await setup(t);
  const d = device(hb.id, 'SUQIAN1');
  const month = currentMonth(h.now());
  addHours(h.db, { deviceId: d, bucket: 'paid', hours: 4, type: 'RECHARGE', orderNo: 'H-1', now: h.now() });
  addHours(h.db, { deviceId: d, bucket: 'paid', hours: 2, type: 'RECHARGE', orderNo: 'H-2', now: h.now() });
  await call('POST', `/api/admin/hourly/devices/${d}/adjust`, { kind: 'offline', hours: 10, note: '转账', amountFen: 28000, payMethod: 'bank' });

  const early = await call('POST', '/api/admin/hourly/settlements/generate', { month });
  assert.equal(early.statusCode, 400);
  assert.equal(codeOf(early), 'MONTH_NOT_FINISHED');

  const next = monthRange(shiftMonth(month, 1)).from;
  await goTo(next + 3 * DAY);
  assert.equal(autoGenerateSettlements(h.db, h.now()), 0, '5 日之前不生成');
  await goTo(next + 4 * DAY + 3600_000);
  assert.equal(autoGenerateSettlements(h.db, h.now()), 1);
  assert.equal(autoGenerateSettlements(h.db, h.now()), 0, '重复执行不多生成');
  assert.equal((await call('POST', '/api/admin/hourly/settlements/generate', { month })).json().created, 0);

  const list = (await call('GET', `/api/admin/hourly/settlements?month=${month}`)).json();
  assert.equal(list.items.length, 1);
  const s = list.items[0];
  assert.deepEqual([s.brandName, s.rechargeHours, s.amountFen, s.status, s.overdue, s.dueAt], ['汉邦', 6, 6 * 2800, 'unpaid', false, dueAtOf(month)]);
  assert.equal(list.summary.unpaidFen, 6 * 2800);
  assert.equal(rechargeBlock(h.db, hb.id, h.now()).blocked, false);

  await goTo(dueAtOf(month) + 1000);
  const overdue = (await call('GET', '/api/admin/hourly/settlements?status=overdue')).json();
  assert.equal(overdue.items.length, 1);
  assert.equal(overdue.summary.overdueFen, 6 * 2800);
  assert.match(rechargeBlock(h.db, hb.id, h.now()).reason, /逾期/);

  const paid = await call('POST', `/api/admin/hourly/settlements/${s.id}/paid`, { note: '对公转账' });
  assert.equal(paid.statusCode, 200, paid.body);
  assert.deepEqual([paid.json().settlement.status, paid.json().settlement.overdue], ['paid', false]);
  assert.equal(rechargeBlock(h.db, hb.id, h.now()).blocked, false, '确认到账后恢复充值');
});

test('结算单状态：开票要发票号，只能从已到账开票；只能从待付款作废且要原因；每步记操作日志；商家不能访问', async t => {
  const { h, hb, device, call, goTo } = await setup(t);
  const d = device(hb.id, 'SUQIAN1');
  const month = currentMonth(h.now());
  addHours(h.db, { deviceId: d, bucket: 'paid', hours: 3, type: 'RECHARGE', orderNo: 'H-1', now: h.now() });
  await goTo(monthRange(shiftMonth(month, 1)).from + 5 * DAY);
  assert.equal((await call('POST', '/api/admin/hourly/settlements/generate', { month })).json().created, 1);
  const id = (await call('GET', '/api/admin/hourly/settlements')).json().items[0].id;

  assert.equal((await call('POST', `/api/admin/hourly/settlements/${id}/invoiced`, { invoiceNo: 'FP-1' })).statusCode, 409, '没到账不能开票');
  assert.equal((await call('POST', `/api/admin/hourly/settlements/${id}/void`, { note: '' })).statusCode, 400, '作废要原因');
  assert.equal((await call('POST', `/api/admin/hourly/settlements/${id}/paid`, {})).statusCode, 200);
  assert.equal((await call('POST', `/api/admin/hourly/settlements/${id}/void`, { note: '算错了' })).statusCode, 409, '到账后不能作废');
  assert.equal((await call('POST', `/api/admin/hourly/settlements/${id}/invoiced`, { invoiceNo: '' })).statusCode, 400);
  const inv = await call('POST', `/api/admin/hourly/settlements/${id}/invoiced`, { invoiceNo: 'FP-1' });
  assert.deepEqual([inv.json().settlement.status, inv.json().settlement.invoiceNo], ['invoiced', 'FP-1']);
  const actions = h.db.prepare("SELECT action FROM audit_log WHERE action LIKE 'settlement.%' ORDER BY id").all().map(r => r.action);
  assert.deepEqual(actions, ['settlement.generate', 'settlement.paid', 'settlement.invoiced']);
  assert.equal((await call('POST', '/api/admin/hourly/settlements/999/paid', {})).statusCode, 404);
  assert.equal((await call('GET', '/api/admin/hourly/settlements', undefined, hb.cookie)).statusCode, 403);
});
