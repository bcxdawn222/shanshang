import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setupPayment } from './rechargeHarness.ts';
import { registerMerchant, approve, makeApp, loginAdmin } from './helpers.js';

test('支付闭环：签名下单、加密通知、重复通知与查单只产生一笔积分', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const order = await s.create();
  assert.equal(order.amountFen, 3900); assert.equal(order.pointsMilli, 60000);
  assert.ok(order.qrDataUrl.startsWith('data:image/png;base64,'));
  assert.equal((await s.create()).orderNo, order.orderNo, '重复建单复用同一未付订单');
  const n = s.notification(order.orderNo);
  const results = await Promise.all([s.notify(n), s.notify(n)]);
  assert.deepEqual(results.map(r => r.statusCode), [204, 204]);
  s.advance(6000);
  const sync = await s.inject('POST', `/api/merchant/recharge/orders/${order.orderNo}/sync`);
  assert.equal(sync.json().order.status, 'paid'); assert.equal(s.balance(), 60000);
  const ledger = s.h.db.prepare('SELECT * FROM point_ledger WHERE merchant_id=?').all(s.merchant.id);
  assert.equal(ledger.length, 1); assert.equal(ledger[0].actor_id, null); assert.match(ledger[0].note, new RegExp(order.orderNo));
  const row = s.h.db.prepare('SELECT * FROM recharge_order WHERE order_no=?').get(order.orderNo);
  assert.equal(row.ledger_id, ledger[0].id);
  const recon = await s.inject('GET', '/api/admin/points/reconcile', s.admin);
  assert.equal(recon.json().items[0].diffMilli, 0);
});

test('ledger endpoints distinguish online recharges from manual credits in both views', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const order = await s.create();
  assert.equal((await s.notify(s.notification(order.orderNo))).statusCode, 204);
  const onlineId = s.h.db.prepare('SELECT ledger_id FROM recharge_order WHERE order_no=?').pluck().get(order.orderNo);
  const credit = await s.inject('POST', `/api/admin/merchants/${s.merchant.id}/points`, s.admin,
    { type: 'add', amount: 3, note: `在线充值 ${order.orderNo}` });
  assert.equal(credit.statusCode, 200, credit.body);
  for (const [role, cookie] of [['admin', s.admin], ['merchant', s.merchant.cookie]]) {
    for (const view of ['raw', 'sessions']) {
      const res = await s.inject('GET', `/api/${role}/points/ledger?view=${view}&type=ADMIN_ADD`, cookie);
      assert.equal(res.statusCode, 200, res.body);
      const { items, total } = res.json();
      assert.equal(total, 2);
      assert.deepEqual(items.map(row => [row.type, row.source]), [['ADMIN_ADD', null], ['ADMIN_ADD', 'online_recharge']]);
      assert.equal(items[1].id, onlineId);
      assert.equal(items[0].note, items[1].note);
    }
  }
});

test('签名错误、探测签名、过期时间、公钥编号错误、密文篡改不得到账', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const o = await s.create();
  for (const patch of [
    { 'wechatpay-signature': 'AAAA' }, { 'wechatpay-signature': 'WECHATPAY/SIGNTEST/abc' },
    { 'wechatpay-timestamp': '1' }, { 'wechatpay-serial': 'OTHER_KEY' },
  ]) {
    const n = s.notification(o.orderNo); Object.assign(n.headers, patch);
    assert.equal((await s.notify(n)).statusCode, 401);
  }
  const n = s.notification(o.orderNo);
  n.raw = n.raw.replace('"nonce":"', '"nonce":"x');
  n.headers = s.headers(n.raw);
  assert.equal((await s.notify(n)).statusCode, 400);
  assert.equal(s.balance(), 0);
});

test('金额、币种、AppID、商户号、交易号不匹配与未知订单不得到账', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const o = await s.create();
  for (const patch of [
    { amount: { total: 1, currency: 'CNY' } }, { amount: { total: 3900, currency: 'USD' } },
    { appid: 'another-app' }, { mchid: 'another-mch' }, { transaction_id: '' },
    { out_trade_no: `SL${'f'.repeat(30)}` },
  ]) assert.notEqual((await s.notify(s.notification(o.orderNo, patch))).statusCode, 204);
  assert.equal(s.balance(), 0);
  assert.equal((await s.notify(s.notification(o.orderNo))).statusCode, 204);
  assert.equal((await s.notify(s.notification(o.orderNo, { transaction_id: 'OTHER_TRANSACTION' }))).statusCode, 400);
  assert.equal(s.balance(), 60000);
});

test('记账后写订单失败应回滚余额和流水，微信重试可再次履约', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const o = await s.create();
  s.h.db.exec(`CREATE TRIGGER fail_recharge BEFORE UPDATE OF ledger_id ON recharge_order
    BEGIN SELECT RAISE(ABORT, 'test transaction failure'); END`);
  const n = s.notification(o.orderNo);
  assert.equal((await s.notify(n)).statusCode, 500);
  assert.equal(s.balance(), 0);
  assert.equal(s.h.db.prepare('SELECT COUNT(*) FROM point_ledger').pluck().get(), 0);
  s.h.db.exec('DROP TRIGGER fail_recharge');
  assert.equal((await s.notify(n)).statusCode, 204);
  assert.equal(s.balance(), 60000);
});

test('权限隔离、未审核不能建单、禁止客户端指定金额或商家、停用后付款仍到账', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const other = await registerMerchant(s.h.app, { username: 'other_shop' });
  assert.equal((await s.inject('POST', '/api/merchant/recharge/orders', other.cookie, { packageId: 'compute-1h' })).statusCode, 403);
  await approve(s.h.app, s.admin, other.id);
  const o = await s.create();
  for (const suffix of ['', '/sync']) {
    assert.equal((await s.inject(suffix ? 'POST' : 'GET', `/api/merchant/recharge/orders/${o.orderNo}${suffix}`, other.cookie)).statusCode, 404);
  }
  const list = await s.inject('GET', '/api/merchant/recharge/orders', other.cookie);
  assert.equal(list.json().total, 0);
  assert.equal((await s.inject('GET', '/api/admin/points/recharges')).statusCode, 403);
  assert.equal((await s.inject('GET', '/api/admin/points/payment-status', null)).statusCode, 401);
  assert.equal((await s.inject('POST', '/api/merchant/recharge/orders', s.merchant.cookie,
    { packageId: 'compute-1h', amountFen: 1, merchantId: other.id })).statusCode, 400);
  s.h.db.prepare("UPDATE account SET status='disabled' WHERE id=?").run(s.merchant.id);
  assert.equal((await s.notify(s.notification(o.orderNo))).statusCode, 204);
  assert.equal(s.balance(), 60000);
  assert.equal((await s.inject('POST', '/api/merchant/recharge/orders', s.merchant.cookie, { packageId: 'compute-1h' })).statusCode, 403);
});

test('未配置支付不建订单，默认套餐关闭，状态接口只显示配置名称', async t => {
  const h = await makeApp(); t.after(() => h.close());
  const admin = await loginAdmin(h.app), m = await registerMerchant(h.app);
  await approve(h.app, admin, m.id);
  const r = await h.app.inject({ method: 'POST', url: '/api/merchant/recharge/orders',
    headers: { cookie: m.cookie }, payload: { packageId: 'compute-1h' } });
  assert.equal(r.statusCode, 503);
  assert.equal(h.db.prepare('SELECT COUNT(*) FROM recharge_order').pluck().get(), 0);
  const state = await h.app.inject({ url: '/api/admin/points/payment-status', headers: { cookie: admin } });
  assert.equal(state.json().configured, false);
  assert.ok(state.json().missing.includes('WECHAT_APP_ID'));
});

test('两组商业套餐可独立保存和指定，费用分列、冲突规则为草稿、不自动发放', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const initial = (await s.inject('GET', '/api/admin/points/plans', s.admin)).json().items;
  assert.equal(initial.filter(p => p.family === 'park').length, 7);
  assert.equal(initial.filter(p => p.family === 'standard').length, 6);
  assert.equal(initial.find(p => p.id === 'pro-custom').giftStatus, 'draft');
  assert.ok(initial.every(p => !p.enabled));
  for (const id of ['park-display-self', 'pro-basic']) {
    const plan = initial.find(p => p.id === id);
    assert.equal((await s.inject('PUT', `/api/admin/merchants/${s.merchant.id}/plan`, s.admin, { planId: id })).statusCode, 400);
    const saved = await s.inject('PUT', '/api/admin/points/plans', s.admin, { ...plan, enabled: true });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal((await s.inject('PUT', `/api/admin/merchants/${s.merchant.id}/plan`, s.admin, { planId: id })).statusCode, 200);
    const view = (await s.inject('GET', '/api/merchant/recharge')).json();
    assert.equal(view.plan.id, id); assert.ok('softwareFee' in view.plan); assert.ok('sceneFee' in view.plan);
  }
  assert.equal(s.balance(), 0);
  assert.equal(s.h.db.prepare('SELECT slot_quota FROM merchant WHERE account_id=?').pluck().get(s.merchant.id), 18);
  assert.equal((await s.inject('PUT', `/api/admin/merchants/${s.merchant.id}/plan`, s.admin, { planId: null })).statusCode, 200);
});

test('套餐仅接受39元/小时，重复编号/非法类型被拒，改套餐不影响旧订单', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const o = await s.create();
  for (const rechargePackages of [
    [{ ...s.enabledPackage, amountFen: 1 }], [s.enabledPackage, s.enabledPackage],
    [{ ...s.enabledPackage, amountFen: 1.1 }], [{ ...s.enabledPackage, extra: true }],
  ]) assert.equal((await s.inject('PUT', '/api/admin/points/config', s.admin, { rechargePackages })).statusCode, 400);
  const changed = await s.inject('PUT', '/api/admin/points/config', s.admin,
    { rechargePackages: [{ ...s.enabledPackage, name: '两小时', amountFen: 7800, pointsMilli: 120000 }] });
  assert.equal(changed.statusCode, 200);
  assert.equal((await s.inject('PUT', '/api/admin/points/config', s.admin, { pointsPerMinute: 2 })).statusCode, 400);
  assert.equal((await s.notify(s.notification(o.orderNo))).statusCode, 204);
  assert.equal(s.balance(), 60000);
  assert.equal((await s.inject('GET', `/api/merchant/recharge/orders/${o.orderNo}`)).json().order.packageName, '1小时算力');
});
