import assert from 'node:assert/strict';
import { test } from 'node:test';
import { overseasFixture } from './overseasHarness.js';

async function setup(t) {
  const h = await overseasFixture(t);
  const created = await h.inject('POST', '/api/merchant/subscriptions', {
    amountFen: 289900, cycleMonths: 3, startDay: '2026-10-30',
  });
  assert.equal(created.statusCode, 201, created.body);
  const path = `/api/merchant/subscriptions/${created.json().item.id}/effect`;
  return { ...h, path };
}
function stored(h, value) {
  if (value === null) h.db.prepare("DELETE FROM setting WHERE key='garment_impression_since'").run();
  else h.db.prepare("INSERT INTO setting(key,value,updated_at) VALUES ('garment_impression_since',?,0) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(value);
}

test('订阅统计起始时间异常时拒绝报表与导出，不把空白当成1970年', async t => {
  const h = await setup(t);
  for (const value of [null, '', ' \t\r\n ', 'invalid', 'NaN', 'Infinity', '-Infinity', '1e309', '1e20', '1.5', '8640000000000000', '253402300800000']) {
    await t.test(value === null ? '缺失' : JSON.stringify(value), async () => {
      stored(h, value);
      const before = h.db.prepare('SELECT * FROM audit_log ORDER BY id').all();
      for (const suffix of ['', '/export']) {
        const response = await h.inject('GET', h.path + suffix);
        assert.equal(response.statusCode, 500, response.body);
        assert.equal(response.json().error.code, 'CONFIG_INVALID');
        assert.ok(response.json().error.message.includes('garment_impression_since'));
      }
      assert.deepEqual(h.db.prepare('SELECT * FROM audit_log ORDER BY id').all(), before);
    });
  }
});

test('订阅统计合法起始时间与零值保留，采集前历史不能假报完整', async t => {
  const h = await setup(t);
  for (const [value, sinceDay] of [['0', '1970-01-01'], [String(h.now()), '2026-10-30']]) {
    stored(h, value);
    const response = await h.inject('GET', h.path);
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().measurement.sinceDay, sinceDay);
  }
  stored(h, String(h.now() + 86400000));
  const response = await h.inject('GET', h.path);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().measurement.historyComplete, false);
  assert.equal(response.json().totals.impressions, null);
  assert.ok(response.json().daily.every(day => day.impressions === null));
});
