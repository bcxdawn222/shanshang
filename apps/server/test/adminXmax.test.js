import assert from 'node:assert/strict';
import test from 'node:test';
import { loginAdmin, makeApp, registerMerchant } from './helpers.js';

function fakeXmax(balances) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const value = balances.length > 1 ? balances.shift() : balances[0];
    if (value instanceof Error) throw value;
    return Response.json({ success: true, code: 200, data: { userId: 'u1', currentBalance: value } });
  };
  return { calls, fetchImpl };
}

async function setup(t, balances, env) {
  const xmax = fakeXmax(balances);
  const h = await makeApp({ fetchImpl: xmax.fetchImpl, env });
  t.after(() => h.close());
  const cookie = await loginAdmin(h.app);
  const inject = (method, url, payload, c = cookie) =>
    h.app.inject({ method, url, headers: c ? { cookie: c } : {}, ...(payload ? { payload } : {}) });
  return { h, xmax, inject };
}

test('总后台查询 Xmax 余额：默认阈值 5000，只用 GET 且带永久密钥', async (t) => {
  const { xmax, inject } = await setup(t, [16022]);
  const res = await inject('GET', '/api/admin/compute/balance');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { configured: true, balance: 16022, warnThreshold: 5000, lowAlert: false, checkedAt: res.json().checkedAt });
  assert.equal(typeof res.json().checkedAt, 'number');
  assert.equal(xmax.calls.length, 1);
  assert.equal(xmax.calls[0].url, 'https://xmax.example.test/open/api/v1/points/balance');
  assert.equal(xmax.calls[0].init.method, 'GET');
  assert.equal(xmax.calls[0].init.headers['X-Api-Key'], 'test-permanent-key');
  assert.equal(xmax.calls[0].init.body, undefined);
});

test('Xmax 余额 60 秒内复用缓存，refresh=1 强制刷新', async (t) => {
  const { h, xmax, inject } = await setup(t, [9000, 4000, 3000]);
  assert.equal((await inject('GET', '/api/admin/compute/balance')).json().balance, 9000);
  assert.equal((await inject('GET', '/api/admin/compute/balance')).json().balance, 9000);
  assert.equal(xmax.calls.length, 1);
  const forced = (await inject('GET', '/api/admin/compute/balance?refresh=1')).json();
  assert.equal(forced.balance, 4000);
  assert.equal(forced.lowAlert, true);
  h.advance(61_000);
  assert.equal((await inject('GET', '/api/admin/compute/balance')).json().balance, 3000);
  assert.equal(xmax.calls.length, 3);
  assert.equal((await inject('GET', '/api/admin/compute/balance?refresh=2')).statusCode, 400);
});

test('低余额阈值可改、可设 0 关闭，并写审计', async (t) => {
  const { h, inject } = await setup(t, [1200]);
  assert.equal((await inject('GET', '/api/admin/compute/balance')).json().lowAlert, true);
  for (const bad of [-1, 1.5, 'abc', 100_000_001]) {
    assert.equal((await inject('PUT', '/api/admin/compute/alert', { warnThreshold: bad })).statusCode, 400, String(bad));
  }
  assert.equal((await inject('PUT', '/api/admin/compute/alert', {})).statusCode, 400);
  const saved = await inject('PUT', '/api/admin/compute/alert', { warnThreshold: 1000 });
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(saved.json(), { warnThreshold: 1000 });
  let info = (await inject('GET', '/api/admin/compute/balance')).json();
  assert.equal(info.warnThreshold, 1000);
  assert.equal(info.lowAlert, false);
  await inject('PUT', '/api/admin/compute/alert', { warnThreshold: 0 });
  info = (await inject('GET', '/api/admin/compute/balance')).json();
  assert.equal(info.lowAlert, false);
  assert.equal(h.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'compute.alert_config'").pluck().get(), 2);
});

test('Xmax 上游异常或返回无效余额时返回 502，不泄露密钥', async (t) => {
  const { inject } = await setup(t, [new Error('network'), 'abc']);
  const failed = await inject('GET', '/api/admin/compute/balance');
  assert.equal(failed.statusCode, 502);
  assert.doesNotMatch(failed.body, /test-permanent-key/);
  const invalid = await inject('GET', '/api/admin/compute/balance');
  assert.equal(invalid.statusCode, 502);
  assert.doesNotMatch(invalid.body, /test-permanent-key/);
});

test('未配置 Xmax 密钥时不请求上游', async (t) => {
  const { xmax, inject } = await setup(t, [100], { XMAX_API_KEY: '' });
  const res = await inject('GET', '/api/admin/compute/balance');
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().configured, false);
  assert.equal(res.json().balance, null);
  assert.equal(xmax.calls.length, 0);
});

test('Xmax 余额接口只对管理员开放', async (t) => {
  const { h, inject } = await setup(t, [100]);
  const merchant = await registerMerchant(h.app);
  for (const cookie of [null, merchant.cookie]) {
    assert.ok([401, 403].includes((await inject('GET', '/api/admin/compute/balance', undefined, cookie)).statusCode));
    assert.ok([401, 403].includes((await inject('PUT', '/api/admin/compute/alert', { warnThreshold: 1 }, cookie)).statusCode));
  }
});
