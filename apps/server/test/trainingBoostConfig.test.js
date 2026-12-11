import assert from 'node:assert/strict';
import { test } from 'node:test';
import { overseasFixture } from './overseasHarness.js';

const malformed = [null, '', ' \t\r\n ', 'invalid', 'NaN', 'Infinity', '-Infinity', '1e309'];
const numericCases = [
  ['fast_train_min_minutes', [...malformed, '0', '-1', '61', '1.5']],
  ['fast_train_max_minutes', [...malformed, '0', '-1', '61', '1.5']],
  ['fast_train_price_minor', [...malformed.filter(value => value !== ''), '0', '-1', '100000001', '1.5']],
];
function stored(h, key, value) {
  if (value === null) h.db.prepare('DELETE FROM setting WHERE key=?').run(key);
  else h.db.prepare('INSERT INTO setting(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
    .run(key, value, h.now());
}
function assertConfigError(response, key) {
  assert.equal(response.statusCode, 500, response.body);
  assert.equal(response.json().error.code, 'CONFIG_INVALID');
  assert.ok(response.json().error.message.includes(key), response.body);
}
const save = (h, patch) => h.inject('PUT', '/api/admin/training-boost/config', patch, h.admin);
const create = (h, id) => h.inject('POST', '/api/merchant/training-boost/orders', { garmentIds: [id] });
function snapshot(h) {
  return Object.fromEntries(['setting', 'training_boost_order', 'training_boost_order_item', 'garment', 'point_ledger', 'merchant', 'audit_log']
    .map(table => [table, h.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
}

for (const [key, values] of numericCases) {
  test(`加速训练 ${key} 异常时拒绝读取与下单，不被本地模拟掩盖`, async t => {
    const h = await overseasFixture(t, { PAYMENT_MOCK_ENABLED: '1' });
    const id = h.garment();
    for (const value of values) {
      await t.test(value === null ? '缺失' : JSON.stringify(value), async () => {
        stored(h, key, value);
        assertConfigError(await h.inject('GET', '/api/admin/training-boost/config', undefined, h.admin), key);
        assertConfigError(await h.inject('GET', '/api/merchant/training-boost/config'), key);
        const before = snapshot(h);
        assertConfigError(await create(h, id), key);
        assert.deepEqual(snapshot(h), before);
      });
    }
  });
}

test('加速训练持久窗口倒置拒绝读取，新提交的倒置窗口仍返回400且不写入', async t => {
  const h = await overseasFixture(t, { PAYMENT_MOCK_ENABLED: '1' });
  const id = h.garment();
  const before = snapshot(h);
  for (const patch of [{ minMinutes: 6 }, { maxMinutes: 2 }, { minMinutes: 5, maxMinutes: 3 }]) {
    const rejected = await save(h, patch);
    assert.equal(rejected.statusCode, 400, rejected.body);
    assert.equal(rejected.json().error.code, 'BAD_REQUEST');
    assert.deepEqual(snapshot(h), before);
  }
  stored(h, 'fast_train_min_minutes', '6');
  assertConfigError(await h.inject('GET', '/api/merchant/training-boost/config'), 'fast_train_min_minutes');
  const corrupt = snapshot(h);
  assertConfigError(await create(h, id), 'fast_train_min_minutes');
  assert.deepEqual(snapshot(h), corrupt);
});

test('空价格保留未配置含义，合法上下界可用且模拟付款语义不变', async t => {
  const h = await overseasFixture(t, { PAYMENT_MOCK_ENABLED: '1' });
  let response = await h.inject('GET', '/api/merchant/training-boost/config');
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().priceMinor, null);
  assert.equal(response.json().currency, null);
  assert.equal(response.json().configured, false);
  assert.deepEqual([response.json().minMinutes, response.json().maxMinutes], [3, 5]);
  const id = h.garment();
  const created = await create(h, id);
  assert.equal(created.statusCode, 200, created.body);
  assert.equal(created.json().order.amountMinor, 0);
  assert.equal(created.json().order.currency, 'XXX');
  const paid = await h.inject('POST', `/api/merchant/training-boost/orders/${created.json().order.orderNo}/mock-pay`);
  assert.equal(paid.statusCode, 200, paid.body);
  for (const [priceMinor, minutes] of [[1, 1], [100000000, 60]]) {
    response = await save(h, { provider: 'mock', currency: 'USD', priceMinor, minMinutes: minutes, maxMinutes: minutes });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().configured, true);
    assert.deepEqual([response.json().priceMinor, response.json().minMinutes, response.json().maxMinutes], [priceMinor, minutes, minutes]);
  }
  assert.equal((await save(h, { priceMinor: null })).json().configured, false);
});

test('明确提交修正值可修复损坏的加速数值配置，未修复字段仍拒绝且无部分写入', async t => {
  const h = await overseasFixture(t);
  stored(h, 'fast_train_min_minutes', 'invalid');
  stored(h, 'fast_train_max_minutes', null);
  stored(h, 'fast_train_price_minor', 'NaN');
  const before = snapshot(h);
  assertConfigError(await save(h, { provider: 'factory_qr' }), 'fast_train_price_minor');
  assert.deepEqual(snapshot(h), before);
  const repaired = await save(h, { minMinutes: 3, maxMinutes: 5, priceMinor: null });
  assert.equal(repaired.statusCode, 200, repaired.body);
  assert.deepEqual([repaired.json().priceMinor, repaired.json().minMinutes, repaired.json().maxMinutes], [null, 3, 5]);
  assert.equal(repaired.json().provider, 'unconfigured');
});

test('付款前配置损坏不改变订单、服饰或账本，修复后可重试', async t => {
  const h = await overseasFixture(t, { PAYMENT_MOCK_ENABLED: '1' });
  const id = h.garment();
  const order = (await create(h, id)).json().order;
  const pay = () => h.inject('POST', `/api/merchant/training-boost/orders/${order.orderNo}/mock-pay`);
  for (const [key, value, restored] of [
    ['fast_train_min_minutes', null, '3'],
    ['fast_train_max_minutes', 'Infinity', '5'],
    ['fast_train_price_minor', 'NaN', ''],
    ['fast_train_min_minutes', '6', '3'],
  ]) {
    stored(h, key, value);
    const before = snapshot(h);
    assertConfigError(await pay(), key);
    assert.deepEqual(snapshot(h), before);
    stored(h, key, restored);
  }
  const response = await pay();
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().order.status, 'paid');
  assert.equal(response.json().order.appliedCount, 1);
  assert.equal((await pay()).statusCode, 409);
  assert.equal(h.db.prepare('SELECT count(*) FROM point_ledger').pluck().get(), 0);
});

test('加速配置保存的响应读取失败时，配置和审计必须一起回滚', async t => {
  const h = await overseasFixture(t);
  stored(h, 'fast_train_vendor_config', '{broken');
  const before = snapshot(h);
  const response = await save(h, { priceMinor: 123 });
  assert.equal(response.statusCode, 500, response.body);
  assert.deepEqual(snapshot(h), before);
  const repaired = await save(h, { priceMinor: 123, vendorConfig: { productId: 'factory' } });
  assert.equal(repaired.statusCode, 200, repaired.body);
  assert.equal(repaired.json().priceMinor, 123);
  assert.deepEqual(repaired.json().vendorConfig, { productId: 'factory' });
});
