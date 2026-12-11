import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loginAdmin, registerMerchant } from './helpers.js';
import { securityFixture, fakeEngine } from './securityFixture.js';

const endpoints = [['GET', 'overview'], ['PUT', 'mode'], ['GET', 'events'], ['GET', 'timeline?ip=192.0.2.1'],
  ['GET', 'ip-rules'], ['POST', 'ip-rules'], ['PATCH', 'ip-rules/1'], ['DELETE', 'ip-rules/1'],
  ['POST', 'ip-rules/clear-auto'], ['GET', 'protected-ips'], ['GET', 'devices'],
  ['POST', 'devices/1/rt-epoch'], ['POST', 'devices/1/revoke'], ['GET', 'honeypots']];
const call = (h, cookie, method, path, payload) => h.app.inject({
  method, url: `/api/admin/security/${path}`, headers: cookie ? { cookie } : {}, payload,
});
test('全部14个安全接口要求管理员，未登录401、商家403', async t => {
  const h = await securityFixture(t), merchant = await registerMerchant(h.app);
  for (const [method, path] of endpoints) {
    assert.equal((await call(h, null, method, path)).statusCode, 401, path);
    assert.equal((await call(h, merchant.cookie, method, path)).statusCode, 403, path);
  }
});
test('规则CRUD和模式切换写审计，clear-auto仅删除自动封禁', async t => {
  const h = await securityFixture(t), admin = await loginAdmin(h.app);
  const mode = await call(h, admin, 'PUT', 'mode', { mode: 'enforce' });
  assert.equal(mode.statusCode, 200, mode.body);
  const created = await call(h, admin, 'POST', 'ip-rules',
    { cidr: '192.0.2.50/24', kind: 'block', reason: 'manual', expiresInMinutes: 30 });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().rule.id;
  assert.equal(created.json().rule.cidr, '192.0.2.0/24');
  assert.equal((await call(h, admin, 'POST', 'ip-rules',
    { cidr: '192.0.2.0/24', kind: 'block', reason: 'update' })).statusCode, 200);
  const patched = await call(h, admin, 'PATCH', `ip-rules/${id}`, { expiresInMinutes: null, reason: 'permanent' });
  assert.equal(patched.json().rule.expiresAt, null);
  h.block('198.51.100.1', { source: 'auto', expires_at: h.now() + 60_000, strikes: 1 });
  const allow = await call(h, admin, 'POST', 'ip-rules', { cidr: '203.0.113.1', kind: 'allow', reason: 'allow' });
  assert.equal(allow.statusCode, 201);
  assert.deepEqual((await call(h, admin, 'POST', 'ip-rules/clear-auto')).json(), { removed: 1 });
  assert.equal((await call(h, admin, 'GET', 'ip-rules')).json().total, 2);
  assert.equal((await call(h, admin, 'DELETE', `ip-rules/${id}`)).statusCode, 204);
  const actions = h.db.prepare("SELECT DISTINCT action FROM audit_log WHERE action LIKE 'security.%'").all().map(r => r.action);
  for (const action of ['mode', 'ip_rule.create', 'ip_rule.update', 'ip_rule.delete', 'ip_rule.clear_auto'])
    assert.ok(actions.includes(`security.${action}`), action);
  assert.equal((await call(h, admin, 'POST', 'ip-rules', { cidr: 'bad', kind: 'block', reason: 'bad' })).statusCode, 400);
});
test('活跃设备出口、覆盖网段、自身IP一律409且不接受强行确认', async t => {
  const h = await securityFixture(t), admin = await loginAdmin(h.app), d = h.device();
  await h.app.inject({ method: 'POST', url: '/api/device/heartbeat', headers: h.headers(d), remoteAddress: '192.0.2.30' });
  for (const cidr of ['192.0.2.30', '192.0.2.0/24', '127.0.0.1/32']) {
    const response = await call(h, admin, 'POST', 'ip-rules', { cidr, kind: 'block', reason: 'blocked' });
    assert.equal(response.statusCode, 409, response.body);
    assert.equal(response.json().error.code, 'IP_PROTECTED');
    assert.ok(Array.isArray(response.json().devices));
  }
  assert.equal((await call(h, admin, 'POST', 'ip-rules',
    { cidr: '192.0.2.30', kind: 'block', reason: 'blocked', confirmProtected: true })).statusCode, 400);
  const protectedIps = (await call(h, admin, 'GET', 'protected-ips')).json().items;
  assert.equal(protectedIps.find(i => i.ip === '192.0.2.30').devices[0].id, d.id);
  assert.equal(protectedIps.find(i => i.ip === '127.0.0.1').adminSession, true);
});
test('overview/events/timeline/devices/honeypots返回契约字段与聚合计数', async t => {
  const h = await securityFixture(t), admin = await loginAdmin(h.app), d = h.device();
  await h.app.inject({ method: 'POST', url: '/api/device/heartbeat', headers: h.headers(d), remoteAddress: '192.0.2.40' });
  for (let i = 0; i < 3; i++) h.app.security.signals.emit({ signal: 'rt.forged', ip: '192.0.2.41',
    deviceId: d.id, pathGroup: 'E', path: '/api/device/rt/session', action: 'rejected' });
  await h.app.inject('/api/device/xmax-key');
  const overview = await call(h, admin, 'GET', 'overview');
  assert.equal(overview.statusCode, 200, overview.body);
  assert.equal(overview.json().engineConfigured, true);
  assert.equal(overview.json().last24h.forgedTokens, 3);
  assert.equal(overview.json().trend.length, 24);
  const events = await call(h, admin, 'GET', `events?deviceId=${d.id}&signal=rt.forged&pageSize=1`);
  assert.equal(events.json().total, 2);
  const allEvents = await call(h, admin, 'GET', `events?deviceId=${d.id}&signal=rt.forged`);
  assert.equal(allEvents.json().items.reduce((sum, e) => sum + e.count, 0), 3);
  assert.equal(events.json().items[0].deviceCode, d.code);
  const timeline = await call(h, admin, 'GET', `timeline?deviceId=${d.id}`);
  assert.equal(timeline.json().items.length, 2);
  assert.ok(timeline.json().devices.some(v => v.ip === '192.0.2.40'));
  assert.equal((await call(h, admin, 'GET', 'timeline')).statusCode, 400);
  assert.equal((await call(h, admin, 'GET', `timeline?ip=192.0.2.40&deviceId=${d.id}`)).statusCode, 400);
  const devices = await call(h, admin, 'GET', 'devices?risky=1');
  assert.equal(devices.json().total, 1);
  assert.equal(devices.json().items[0].score7d, 120);
  assert.equal(devices.json().items[0].lastSeenIp, '192.0.2.40');
  assert.equal(typeof devices.json().items[0].hwObserved, 'boolean');
  const hp = await call(h, admin, 'GET', 'honeypots');
  assert.equal(hp.json().items.length, 5);
  assert.equal(hp.json().items.find(v => v.label === '/api/device/xmax-key').hits24h, 1);
});
test('环境变量覆盖模式；重置epoch令旧票据失效、吊销使原Bearer401并审计', async t => {
  const h = await securityFixture(t, { env: { SECURITY_MODE: 'observe' }, fetchImpl: fakeEngine().fetchImpl });
  const admin = await loginAdmin(h.app), d = h.device(), token = (await h.issue(d)).token;
  assert.equal((await call(h, admin, 'PUT', 'mode', { mode: 'off' })).statusCode, 409);
  assert.deepEqual((await call(h, admin, 'POST', `devices/${d.id}/rt-epoch`)).json(), { rtEpoch: 1 });
  const res = await h.app.inject({ method: 'POST', url: '/api/device/rt/session',
    headers: h.headers(d, token), payload: { model: 'x2.1' } });
  assert.equal(res.statusCode, 401);
  assert.equal((await call(h, admin, 'POST', `devices/${d.id}/revoke`, { confirm: false })).statusCode, 400);
  assert.equal((await call(h, admin, 'POST', `devices/${d.id}/revoke`, { confirm: true })).statusCode, 200);
  assert.equal((await h.app.inject({ method: 'POST', url: '/api/device/heartbeat', headers: h.headers(d) })).statusCode, 401);
  assert.equal(h.db.prepare('SELECT rt_epoch FROM device WHERE id=?').get(d.id).rt_epoch, 2);
  for (const action of ['security.device.rt_epoch', 'security.device.revoke'])
    assert.equal(h.db.prepare('SELECT count(*) AS n FROM audit_log WHERE action=?').get(action).n, 1);
});
