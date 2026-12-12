import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomToken, sha256 } from '../src/lib/tokens.js';
import { WINDOW_MS, ensureWindow } from '../src/lib/deviceHours.ts';
import { currentMonth } from '../src/routes/adminHourly.ts';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

// 按小时计费细账：人工调整四种、设备流水、逐小时使用明细
const MIN = 60_000;

async function setup(t) {
  const h = await makeApp({ billing: 'hourly' });
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const hb = await registerMerchant(h.app, { username: 'suqian01', brandName: '汉邦' });
  await approve(h.app, admin, hb.id);
  const device = (merchantId, code) => Number(h.db.prepare(
    "INSERT INTO device(code,secret_hash,status,name,created_at,merchant_id) VALUES(?,?,'bound',?,?,?)",
  ).run(code, sha256(randomToken()), code, h.now(), merchantId).lastInsertRowid);
  const call = (method, url, payload, cookie = admin) => h.app.inject({ method, url, headers: { cookie }, payload });
  const adjust = (id, body) => call('POST', `/api/admin/hourly/devices/${id}/adjust`, body);
  return { h, hb, device, call, adjust };
}
const codeOf = (res) => res.json().code ?? res.json().error?.code;

test('人工调整四种：线下收款进充值并记金额、凭证号不能重复；补偿和活动赠送进赠送且只能加；纠错要选加到哪', async t => {
  const { h, hb, device, call, adjust } = await setup(t);
  const d = device(hb.id, 'SUQIAN1');
  assert.equal((await adjust(d, { kind: 'offline', hours: 10, note: '汉邦转账', payMethod: 'bank' })).statusCode, 400, '缺金额');
  assert.equal((await adjust(d, { kind: 'offline', hours: 10, note: '汉邦转账', amountFen: 28000 })).statusCode, 400, '缺收款方式');
  const paid = await adjust(d, { kind: 'offline', hours: 10, note: '汉邦转账', amountFen: 28000, payMethod: 'bank', voucherNo: 'BK-001' });
  assert.equal(paid.statusCode, 200, paid.body);
  assert.equal(paid.json().device.paidHours, 10);
  const dup = await adjust(d, { kind: 'offline', hours: 10, note: '重复登记', amountFen: 28000, payMethod: 'bank', voucherNo: 'BK-001' });
  assert.equal(dup.statusCode, 409);
  assert.equal(codeOf(dup), 'VOUCHER_DUPLICATE');
  assert.equal(h.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'device.hours_adjust'").get().n, 1, '重复登记整笔回滚，不留操作日志');

  assert.equal((await adjust(d, { kind: 'compensation', hours: 2, note: '设备故障' })).json().device.giftHours, 1 + 2);
  assert.equal((await adjust(d, { kind: 'promo', hours: 1, note: '双十二' })).json().device.giftHours, 1 + 2 + 1);
  assert.equal((await adjust(d, { kind: 'promo', hours: -1, note: '扣回' })).statusCode, 400, '活动赠送不能扣');
  assert.equal((await adjust(d, { kind: 'correction', hours: -1, note: '多加了' })).statusCode, 400, '纠错要选桶');
  assert.equal((await adjust(d, { kind: 'correction', bucket: 'paid', hours: -1, note: '多加了' })).json().device.paidHours, 9);
  assert.equal((await adjust(d, { kind: 'correction', bucket: 'paid', hours: -100, note: '扣光' })).statusCode, 409, '不能扣成负数');

  const stats = (await call('GET', `/api/admin/hourly/stats?month=${currentMonth(h.now())}`)).json();
  const m = stats.merchants.find(x => x.merchantId === hb.id);
  assert.deepEqual(
    [m.rechargeHours, m.settleFen, m.offlineHours, m.offlineFen, m.compensationHours, m.promoHours],
    [0, 0, 10, 28000, 2, 1],
    '线下收款算已收、不进应结；补偿和活动赠送单列',
  );
  assert.equal(stats.offlineTotalFen, 28000);
});

test('设备流水写明类型和操作人；扣时长那条带这一小时的试穿次数和实际用时；使用明细可按商家筛', async t => {
  const { h, hb, device, call, adjust } = await setup(t);
  const d = device(hb.id, 'SUQIAN1');
  await adjust(d, { kind: 'offline', hours: 3, note: '微信转账', amountFen: 8400, payMethod: 'wechat' });
  const t0 = h.now();
  ensureWindow(h.db, { deviceId: d, now: t0, rtSessionId: 'rs1' });
  const session = (id, start, end, closed) => {
    h.db.prepare("INSERT INTO rt_capability(token_id,device_id,scope,entitlement_type,entitlement_id,model,max_deadline_at,created_at) VALUES(?,?,'tryon','tryon',?,'m',?,?)")
      .run(`tk-${id}`, d, id, start + WINDOW_MS, start);
    h.db.prepare('INSERT INTO tryon_billing_session(device_id,rt_session_id,token_id,started_at,last_heartbeat_at,closed_at) VALUES(?,?,?,?,?,?)')
      .run(d, id, `tk-${id}`, start, end, closed ? end : null);
  };
  session('rs1', t0, t0 + 10 * MIN, true);
  session('rs2', t0 + 20 * MIN, t0 + 25 * MIN, false);
  session('rs3', t0 + 55 * MIN, t0 + 70 * MIN, true);
  session('rs0', t0 - 30 * MIN, t0 - 20 * MIN, true);

  const month = currentMonth(t0);
  const ledger = (await call('GET', `/api/admin/hourly/devices/${d}/ledger?month=${month}`)).json();
  const consume = ledger.items.find(i => i.type === 'CONSUME');
  assert.equal(consume.label, '试穿扣时长');
  assert.deepEqual(consume.usage, { tryonCount: 3, usedMs: 20 * MIN }, '跨出这一小时的只算重叠部分，之前的会话不算');
  const offline = ledger.items.find(i => i.source === 'offline');
  assert.deepEqual([offline.label, offline.amountFen, offline.payMethod, offline.hours], ['线下收款充值', 8400, 'wechat', 3]);
  assert.ok(offline.actorName, '记下操作人');
  assert.ok(ledger.items.some(i => i.label === '新设备赠送'));

  const usage = (await call('GET', `/api/admin/hourly/usage?month=${month}&merchantId=${hb.id}`)).json();
  assert.equal(usage.items.length, 1);
  assert.deepEqual([usage.items[0].code, usage.items[0].tryonCount, usage.items[0].usedMs], ['SUQIAN1', 3, 20 * MIN]);
  assert.deepEqual([usage.summary.windows, usage.summary.avgUsedMs, usage.summary.lowUseWindows], [1, 20 * MIN, 0]);
  const other = (await call('GET', `/api/admin/hourly/usage?month=${month}&merchantId=999999`)).json();
  assert.equal(other.items.length, 0);
  assert.equal((await call('GET', `/api/admin/hourly/usage?month=${month}`, undefined, '')).statusCode, 401);
});
