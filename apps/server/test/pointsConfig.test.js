import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getPointsConfig, pointsSnapshot } from '../src/lib/points.js';
import { overseasFixture } from './overseasHarness.js';

const malformed = [null, '', ' \t\r\n ', 'invalid', 'NaN', 'Infinity', '-Infinity', '1e309'];
const numericCases = [
  ['points_per_minute', ['0', '-1', '0.009', '100.01']],
  ['hide_threshold', ['-0.01', '100000.01']],
  ['tryon_max_minutes', ['0', '-1', '31', '1.5']],
  ['idle_minutes', ['0', '-1', '61', '1.5']],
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
function balance(h) {
  return h.db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(h.merchant.id);
}
function ledgerCount(h) {
  return h.db.prepare('SELECT COUNT(*) FROM point_ledger').pluck().get();
}

for (const [key, outOfRange] of numericCases) {
  test(`积分数值配置 ${key} 非法时拒绝读取和扣费`, async t => {
    const h = await overseasFixture(t);
    const device = h.device();
    const garmentId = h.garment({ status: 'ready', minutes: -1 });
    h.db.prepare('UPDATE merchant SET balance_milli=100000 WHERE account_id=?').run(h.merchant.id);
    for (const [index, value] of [...malformed, ...outOfRange].entries()) {
      await t.test(value === null ? '缺失' : JSON.stringify(value), async () => {
        stored(h, key, value);
        assert.throws(() => getPointsConfig(h.db), { status: 500, code: 'CONFIG_INVALID', message: new RegExp(key) });
        assertConfigError(await h.inject('GET', '/api/admin/points/config', undefined, h.admin), key);
        assertConfigError(await h.inject('GET', '/api/merchant/points'), key);
        assertConfigError(await h.deviceRequest(device, 'GET', '/api/device/config'), key);
        const before = { balance: balance(h), ledger: ledgerCount(h) };
        const response = await h.deviceRequest(device, 'POST', '/api/device/tryon/segments', {
          sessionId: `invalid-${key}-${index}`, segments: [{ seq: 0, garmentId, durationMs: 60000 }],
        });
        assertConfigError(response, key);
        assert.deepEqual({ balance: balance(h), ledger: ledgerCount(h) }, before);
      });
    }
  });
}

test('低积分预警配置非法时绑定与未绑定快照及设备接口明确失败', async t => {
  const h = await overseasFixture(t);
  const key = 'low_points_warn_threshold';
  const device = h.device();
  const garmentId = h.garment({ status: 'ready', minutes: -1 });
  h.db.prepare('UPDATE merchant SET balance_milli=100000 WHERE account_id=?').run(h.merchant.id);
  for (const [index, value] of [...malformed, '-0.01', '100000.01'].entries()) {
    await t.test(value === null ? '缺失' : JSON.stringify(value), async () => {
      stored(h, key, value);
      for (const merchantId of [h.merchant.id, null]) {
        assert.throws(() => pointsSnapshot(h.db, merchantId), { status: 500, code: 'CONFIG_INVALID', message: new RegExp(key) });
      }
      assertConfigError(await h.inject('GET', '/api/merchant/points'), key);
      assertConfigError(await h.deviceRequest(device, 'GET', '/api/device/points/dashboard'), key);
      assertConfigError(await h.deviceRequest(device, 'POST', '/api/device/heartbeat'), key);
      const before = { balance: balance(h), ledger: ledgerCount(h) };
      const response = await h.deviceRequest(device, 'POST', '/api/device/tryon/segments', {
        sessionId: `invalid-warning-${index}`, segments: [{ seq: 0, garmentId, durationMs: 60000 }],
      });
      assertConfigError(response, key);
      assert.deepEqual({ balance: balance(h), ledger: ledgerCount(h) }, before);
    });
  }
});

test('预警读取失败不留下扣费，修复后同一分段可重试且不重复扣费', async t => {
  const h = await overseasFixture(t);
  const device = h.device();
  const garmentId = h.garment({ status: 'ready', minutes: -1 });
  h.db.prepare('UPDATE merchant SET balance_milli=100000 WHERE account_id=?').run(h.merchant.id);
  const report = () => h.deviceRequest(device, 'POST', '/api/device/tryon/segments', {
    sessionId: 'retry-after-config-fix', segments: [{ seq: 0, garmentId, durationMs: 60000 }],
  });
  stored(h, 'low_points_warn_threshold', null);
  const rejected = await report();
  assert.equal(rejected.statusCode, 500, rejected.body);
  assert.equal(balance(h), 100000);
  assert.equal(ledgerCount(h), 0);
  assertConfigError(rejected, 'low_points_warn_threshold');
  stored(h, 'low_points_warn_threshold', '350');
  const retried = await report();
  assert.equal(retried.statusCode, 200, retried.body);
  assert.equal(retried.json().accepted, 1);
  assert.equal(balance(h), 99000);
  assert.equal(ledgerCount(h), 1);
  const duplicate = await report();
  assert.equal(duplicate.statusCode, 200, duplicate.body);
  assert.equal(duplicate.json().duplicates, 1);
  assert.equal(balance(h), 99000);
  assert.equal(ledgerCount(h), 1);
});

test('配置更新的返回值读取失败时回滚写入和审计，明确修复后可保存', async t => {
  const h = await overseasFixture(t);
  stored(h, 'points_per_minute', 'invalid');
  const before = h.db.prepare('SELECT * FROM setting ORDER BY key').all();
  const auditBefore = h.db.prepare('SELECT COUNT(*) FROM audit_log').pluck().get();
  const rejected = await h.inject('PUT', '/api/admin/points/config', { idleMinutes: 9, rechargeContact: 'must roll back' }, h.admin);
  assertConfigError(rejected, 'points_per_minute');
  assert.deepEqual(h.db.prepare('SELECT * FROM setting ORDER BY key').all(), before);
  assert.equal(h.db.prepare('SELECT COUNT(*) FROM audit_log').pluck().get(), auditBefore);
  const fixed = await h.inject('PUT', '/api/admin/points/config', { pointsPerMinute: 1 }, h.admin);
  assert.equal(fixed.statusCode, 200, fixed.body);
  assert.equal(fixed.json().pointsPerMinute, 1);
  assert.equal(fixed.json().idleMinutes, 4);
  assert.equal(fixed.json().rechargeContact, '');
});

test('合法数值边界、小数、零阈值及文本空值保持兼容', async t => {
  const h = await overseasFixture(t);
  for (const key of ['xmax_ratio', 'recharge_contact', 'recharge_qr_url']) stored(h, key, null);
  for (const [rate, hidden, maxMinutes, idle, warning] of [
    [0.01, 0, 1, 1, 0], [100, 100000, 30, 60, 100000], [0.5, 0.25, 5, 4, 350.5],
  ]) {
    const expected = { pointsPerMinute: rate, hideThreshold: hidden, tryonMaxMinutes: maxMinutes, idleMinutes: idle };
    const saved = await h.inject('PUT', '/api/admin/points/config', expected, h.admin);
    assert.equal(saved.statusCode, 200, saved.body);
    for (const [key, value] of Object.entries(expected)) assert.equal(saved.json()[key], value);
    const config = getPointsConfig(h.db);
    assert.deepEqual(config, { ...expected, computeRatio: '', rechargeContact: '', rechargeQrUrl: '' });
    stored(h, 'low_points_warn_threshold', String(warning));
    h.db.prepare('UPDATE merchant SET balance_milli=? WHERE account_id=?').run(warning * 1000, h.merchant.id);
    assert.deepEqual(pointsSnapshot(h.db, h.merchant.id), { balance: warning, lowPointsWarnThreshold: warning, lowPointsAlert: warning > 0 });
    assert.deepEqual(pointsSnapshot(h.db, null), { balance: null, lowPointsWarnThreshold: warning, lowPointsAlert: false });
    const response = await h.inject('GET', '/api/merchant/points');
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().lowPointsAlert, warning > 0);
  }
});
