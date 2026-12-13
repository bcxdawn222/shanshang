import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256 } from '../src/lib/tokens.js';
import { HONEYPOT_PATHS } from '../src/routes/securityTraps.ts';
import { securityFixture } from './securityFixture.js';
import { loginAdmin } from './helpers.js';

test('四条蜜罐所有方法与notFound响应逐字节一致并记录hp.path', async t => {
  const h = await securityFixture(t);
  const missing = await h.app.inject('/api/not-a-route');
  const stable = headers => Object.fromEntries(Object.entries(headers).filter(([key]) => key !== 'date'));
  for (const url of HONEYPOT_PATHS) for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
    const res = await h.app.inject({ url, method, payload: method === 'POST' ? '{bad json' : undefined,
      headers: method === 'POST' ? { 'content-type': 'application/json' } : {} });
    assert.equal(res.statusCode, missing.statusCode);
    assert.equal(res.body, missing.body);
    assert.deepEqual(stable(res.headers), stable(missing.headers));
  }
  h.app.security.flush();
  assert.equal(h.db.prepare("SELECT SUM(count) AS n FROM security_event WHERE signal='hp.path'").get().n, 16);
});
test('静默信标合法、非法JSON、错误字段、超额和超大体均204，仅合法未限流记录', async t => {
  const h = await securityFixture(t), d = h.device();
  const post = (payload, extra = {}) => h.app.inject({ method: 'POST', url: '/api/sec/b',
    headers: { 'content-type': 'application/json', ...h.headers(d) }, payload, ...extra });
  assert.equal((await post({ k: 'dt', c: 3, a: 'device' })).statusCode, 204);
  for (const payload of ['{', { k: 'wrong', a: 'admin' }, { k: 'dt', a: 'device', extra: 1 },
    { k: 'dt', a: 'device', c: 16 }]) assert.equal((await post(payload)).statusCode, 204);
  for (let i = 0; i < 25; i++) assert.equal((await post({ k: 'dt', a: 'device' })).body, '');
  assert.equal((await post('x'.repeat(70_000), { remoteAddress: '192.0.2.4' })).statusCode, 204);
  h.app.security.flush();
  const result = h.db.prepare("SELECT SUM(count) AS n,device_key FROM security_event WHERE signal='beacon.devtool'").get();
  assert.equal(result.n, 16);
  assert.equal(result.device_key, d.id);
});
test('扫描特征记scan.path，诱饵票据在解封前记hp.canary', async t => {
  const canary = 'rt1.test-canary-value';
  const h = await securityFixture(t, { env: { SECURITY_CANARY_SHA256: sha256(canary) } });
  await h.app.inject('/api/.env?password=not-stored');
  const res = await h.app.inject({ method: 'POST', url: '/api/device/rt/session',
    headers: { 'x-rt-token': canary }, payload: { model: 'x2.1' } });
  assert.equal(res.statusCode, 401);
  h.app.security.flush();
  assert.equal(h.db.prepare("SELECT count(*) AS n FROM security_event WHERE signal='hp.canary'").get().n, 1);
  assert.equal(h.db.prepare("SELECT path FROM security_event WHERE signal='scan.path'").get().path, '/api/.env');
  assert.equal(JSON.stringify(h.db.prepare('SELECT * FROM security_event').all()).includes(canary), false);
});

test('信标携带构建号与已验证 canary 时只落标记，不落原始 token', async t => {
  const canary = 'rt1.beacon-canary-value';
  const h = await securityFixture(t, { env: { SECURITY_CANARY_SHA256: sha256(canary) } }), d = h.device();
  const response = await h.app.inject({ method: 'POST', url: '/api/sec/b',
    headers: { ...h.headers(d), 'x-guard-build': 'device-test-01', 'x-guard-token': canary },
    payload: { k: 'dt', c: 10, a: 'device' } });
  assert.equal(response.statusCode, 204);
  h.app.security.flush();
  const row = h.db.prepare("SELECT note,device_key FROM security_event WHERE signal='beacon.devtool'").get();
  assert.match(row.note, /build=device-test-01/);
  assert.match(row.note, /canary=verified/);
  assert.equal(row.device_key, d.id);
  assert.equal(JSON.stringify(row).includes(canary), false);
});

test('管理员蜜罐仅A类记录，管理员出口的信标降为skipped_allow', async t => {
  const h = await securityFixture(t, { env: { SECURITY_MODE: 'enforce' } });
  const cookie = await loginAdmin(h.app);
  await h.app.inject({ url: '/api/admin/debug/env', headers: { cookie } });
  await h.app.inject({ method: 'POST', url: '/api/sec/b', payload: { k: 'dt', a: 'admin' } });
  h.app.security.flush();
  const hp = h.db.prepare("SELECT level,score FROM security_event WHERE signal='hp.path'").get();
  assert.deepEqual(hp, { level: 'A', score: 0 });
  assert.equal(h.db.prepare("SELECT action FROM security_event WHERE signal='beacon.devtool'").get().action, 'skipped_allow');
  assert.equal(h.app.security.rules.activeBlock('127.0.0.1'), undefined);
});

test('已封禁IP的静默信标仍恒204，拒绝解析与记录信标', async t => {
  const h = await securityFixture(t);
  h.block('192.0.2.24');
  const response = await h.app.inject({ method: 'POST', url: '/api/sec/b', remoteAddress: '192.0.2.24',
    payload: '{bad', headers: { 'content-type': 'application/json' } });
  assert.equal(response.statusCode, 204);
  h.app.security.flush();
  assert.equal(h.db.prepare("SELECT count(*) AS n FROM security_event WHERE signal='beacon.devtool'").get().n, 0);
});

test('既有登录/改密/设备注册限流拒绝发出固定信号', async t => {
  const h = await securityFixture(t);
  for (let i = 0; i < 31; i++) await h.app.inject({ method: 'POST', url: '/api/auth/admin/login',
    remoteAddress: '192.0.2.31', payload: { username: `unknown-${i}`, password: 'wrong' } });
  for (let i = 0; i < 11; i++) await h.app.inject({ method: 'POST', url: '/api/device/register', remoteAddress: '192.0.2.32' });
  const cookie = await loginAdmin(h.app);
  for (let i = 0; i < 6; i++) await h.app.inject({ method: 'POST', url: '/api/auth/password',
    headers: { cookie }, payload: { oldPassword: 'wrong', newPassword: 'another-password' } });
  h.app.security.flush();
  assert.ok(h.db.prepare("SELECT 1 FROM security_event WHERE signal='auth.limited' AND ip='192.0.2.31'").get());
  assert.ok(h.db.prepare("SELECT 1 FROM security_event WHERE signal='auth.limited' AND path='/api/auth/password'").get());
  assert.ok(h.db.prepare("SELECT 1 FROM security_event WHERE signal='reg.limited'").get());
});
