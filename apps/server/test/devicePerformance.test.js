import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loginAdmin, makeApp, registerMerchant } from './helpers.js';

const sample = () => ({ state: 'running', scene: 'tryon', visible: true, sampleAgeMs: 100,
  uiDelayMs: 0, errorCode: null, captureFps: 24, encodeFps: 24, sendFps: 24,
  decodeFps: 24, renderFps: 24, bitrateKbps: 6000, packetLossPercent: 0,
  uplink: 'Good', downlink: 'Good' });

test('设备性能：认证、最新快照、阶段异常、最近异常保留与过期语义', async t => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const device = (await h.app.inject({ method: 'POST', url: '/api/device/register' })).json();
  const headers = { authorization: `Bearer ${device.token}` };
  const heartbeat = runtime => h.app.inject({ method: 'POST', url: '/api/device/heartbeat', headers,
    payload: { runtime } });
  const list = async () => (await h.app.inject({ url: '/api/admin/devices', headers: { cookie: admin } })).json().items[0];
  assert.equal((await list()).performance, null);
  assert.equal((await h.app.inject({ method: 'POST', url: '/api/device/heartbeat',
    payload: { runtime: sample() } })).statusCode, 401);
  assert.equal((await heartbeat(sample())).statusCode, 200);
  assert.equal((await list()).performance.status, 'normal');
  assert.equal((await list()).performance.lastIssue, null);
  const impaired = { ...sample(), captureFps: 7, sendFps: 4, decodeFps: 5, renderFps: 3, packetLossPercent: 8 };
  assert.equal((await heartbeat(impaired)).statusCode, 200);
  const bad = (await list()).performance;
  assert.equal(bad.status, 'warning');
  assert.deepEqual(bad.issues, ['capture', 'uplink', 'network', 'decode', 'render']);
  assert.equal(bad.lastIssue.sample.renderFps, 3);
  h.advance(10_000);
  await heartbeat(sample());
  assert.equal((await list()).performance.status, 'normal');
  assert.equal((await list()).performance.lastIssue.receivedAt, bad.receivedAt);
  assert.equal(h.db.prepare('SELECT COUNT(*) FROM device_performance').pluck().get(), 1);
  h.advance(46_000);
  assert.equal((await list()).performance.status, 'stale');
  await heartbeat({ ...sample(), state: 'idle', scene: null, sampleAgeMs: null });
  assert.equal((await list()).performance.status, 'idle');
  await heartbeat({ ...sample(), renderFps: null, decodeFps: null });
  assert.equal((await list()).performance.status, 'unknown');
  await heartbeat({ ...sample(), sampleAgeMs: 20_000 });
  assert.equal((await list()).performance.status, 'unknown');
  await heartbeat({ ...sample(), visible: false });
  assert.equal((await list()).performance.status, 'background');
  await heartbeat({ ...sample(), state: 'error', errorCode: 'sdk' });
  assert.deepEqual((await list()).performance.issues, ['session']);
  const merchant = await registerMerchant(h.app, { username: 'monitor_merchant' });
  assert.equal((await h.app.inject({ url: '/api/admin/devices', headers: { cookie: merchant.cookie } })).statusCode, 403);
  assert.equal(h.calls.length, 0, '仅采集数值，不调用生成或支付');
});

test('性能输入只允许约定数值字段，旧客户端空心跳继续可用', async t => {
  const h = await makeApp();
  t.after(() => h.close());
  const device = (await h.app.inject({ method: 'POST', url: '/api/device/register' })).json();
  const headers = { authorization: `Bearer ${device.token}` };
  for (const runtime of [{ ...sample(), userID: 'must-not-store' }, { ...sample(), captureFps: -1 },
    { ...sample(), renderFps: 'bad' }, { ...sample(), packetLossPercent: 101 }, { ...sample(), image: 'data:image/png' }]) {
    const result = await h.app.inject({ method: 'POST', url: '/api/device/heartbeat', headers, payload: { runtime } });
    assert.equal(result.statusCode, 400, result.body);
  }
  assert.equal((await h.app.inject({ method: 'POST', url: '/api/device/heartbeat', headers })).statusCode, 200);
  assert.equal(h.db.prepare('SELECT COUNT(*) FROM device_performance').pluck().get(), 0);
});
