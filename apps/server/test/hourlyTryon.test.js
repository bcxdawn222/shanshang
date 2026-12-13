import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeRtRef } from '../../../packages/shared/src/rtCodec.ts';
import { WINDOW_MS, addHours } from '../src/lib/deviceHours.ts';
import { deviceGarments } from '../src/lib/garments.js';
import { fakeEngine, securityFixture } from './securityFixture.js';

const session = (h, d, token) => h.app.inject({
  method: 'POST', url: '/api/device/rt/session', headers: h.headers(d, token), payload: { model: 'x2.1' },
});
const heartbeat = (h, d, token) => h.app.inject({
  method: 'PUT', url: '/api/device/rt/session/session-001/heartbeat', headers: h.headers(d, token),
});
const relay = (h, d, token, url) => h.app.inject({
  method: 'POST', url: '/api/device/rt/client-event/relay', headers: h.headers(d, token),
  payload: { sessionId: 'session-001', modelId: 'x2.1', data: { event: 'start', params: { ref_image_path: encodeRtRef(url) } } },
});
const hours = (h, deviceId) => h.db.prepare('SELECT type, bucket, hours FROM hour_ledger WHERE device_id = ? ORDER BY id')
  .all(deviceId).map(r => `${r.type}:${r.bucket}:${r.hours}`);
const pointsConsumed = (h, deviceId) => h.db.prepare(
  "SELECT COUNT(*) AS n FROM point_ledger WHERE device_id = ? AND type = 'TRYON_CONSUME'").get(deviceId).n;
const sessionCreates = engine => engine.calls.filter(c => c.url.endsWith('/session') && c.init?.method === 'POST').length;

async function hourly(t) {
  const engine = fakeEngine();
  const h = await securityFixture(t, { fetchImpl: engine.fetchImpl, billing: 'hourly' });
  return { h, engine };
}

test('按小时：送的 1 小时扣完、到点没时长就关会话并拒绝新会话，全程不扣积分', async t => {
  const { h, engine } = await hourly(t);
  const owner = h.merchant('hanbang', 0), d = h.device(owner), url = 'https://cdn.example.test/hb.png';
  h.garment(owner, url);
  let token = (await h.issue(d)).token;
  assert.equal((await session(h, d, token)).statusCode, 200);
  assert.deepEqual(hours(h, d.id), ['GIFT:gift:1', 'CONSUME:gift:-1']);
  assert.equal((await relay(h, d, token, url)).statusCode, 200, '0 积分的国内商家服饰照样能换');
  h.advance(10 * 60_000);
  assert.equal((await heartbeat(h, d, token)).statusCode, 200);
  assert.equal(hours(h, d.id).length, 2, '窗口内不再扣');

  h.advance(WINDOW_MS);
  token = (await h.issue(d)).token;
  const res = await heartbeat(h, d, token);
  assert.equal(res.statusCode, 402);
  assert.match(res.body, /HOURS_EXHAUSTED/);
  assert.ok(h.db.prepare("SELECT closed_at FROM tryon_billing_session WHERE rt_session_id = 'session-001'").get().closed_at);

  const before = sessionCreates(engine);
  const again = await session(h, d, token);
  assert.equal(again.statusCode, 402);
  assert.match(again.body, /HOURS_EXHAUSTED/);
  assert.equal(sessionCreates(engine), before, '没时长时不去调上游建会话');
  assert.equal(pointsConsumed(h, d.id), 0);
});

test('按小时：有充值时长，到点自动续扣 1 小时，试穿不中断', async t => {
  const { h } = await hourly(t);
  const owner = h.merchant('hanbang', 0), d = h.device(owner);
  let token = (await h.issue(d)).token;
  assert.equal((await session(h, d, token)).statusCode, 200);
  addHours(h.db, { deviceId: d.id, bucket: 'paid', hours: 2, type: 'RECHARGE', orderNo: 'HT1', now: h.now() });
  h.advance(WINDOW_MS + 1000);
  token = (await h.issue(d)).token;
  assert.equal((await heartbeat(h, d, token)).statusCode, 200);
  assert.deepEqual(hours(h, d.id), ['GIFT:gift:1', 'CONSUME:gift:-1', 'RECHARGE:paid:2', 'CONSUME:paid:-1']);
  assert.equal(h.db.prepare("SELECT closed_at FROM tryon_billing_session WHERE rt_session_id = 'session-001'").get().closed_at, null);
});

test('按小时：演示机 0 余额也能试，不扣时长，每个窗口记一条使用', async t => {
  const { h } = await hourly(t);
  const owner = h.merchant('demo', 0), d = h.device(owner);
  h.db.prepare('UPDATE device SET is_demo = 1 WHERE id = ?').run(d.id);
  let token = (await h.issue(d)).token;
  assert.equal((await session(h, d, token)).statusCode, 200);
  h.advance(WINDOW_MS + 1000);
  token = (await h.issue(d)).token;
  assert.equal((await heartbeat(h, d, token)).statusCode, 200);
  assert.deepEqual(hours(h, d.id), ['CONSUME:demo:0', 'CONSUME:demo:0']);
});

test('同屏：汉邦设备显示演示商家服饰且汉邦的排前面；演示商家设备不显示汉邦的', async t => {
  const { h } = await hourly(t);
  const demo = h.merchant('demo', 0), hb = h.merchant('hanbang', 0);
  h.db.prepare('UPDATE merchant SET co_display_merchant_id = ? WHERE account_id = ?').run(demo, hb);
  const demoGarment = h.garment(demo, 'https://cdn.example.test/demo.png');
  const hbGarment = h.garment(hb, 'https://cdn.example.test/hb.png');
  assert.deepEqual(deviceGarments(h.db, h.now(), hb).map(g => g.id), [hbGarment, demoGarment]);
  assert.deepEqual(deviceGarments(h.db, h.now(), demo).map(g => g.id), [demoGarment]);
  const d = h.device(hb), token = (await h.issue(d)).token;
  assert.equal((await session(h, d, token)).statusCode, 200);
  assert.equal((await relay(h, d, token, 'https://cdn.example.test/demo.png')).statusCode, 200, '汉邦设备能换演示商家的服饰');
});

test('全站开关为 points 时照旧按积分扣，不产生时长流水', async t => {
  const engine = fakeEngine();
  const h = await securityFixture(t, { fetchImpl: engine.fetchImpl });
  const owner = h.merchant('old', 10_000), d = h.device(owner), url = 'https://cdn.example.test/old.png';
  h.garment(owner, url);
  const token = (await h.issue(d)).token;
  assert.equal((await session(h, d, token)).statusCode, 200);
  assert.equal((await relay(h, d, token, url)).statusCode, 200);
  h.advance(60_000);
  assert.equal((await heartbeat(h, d, token)).statusCode, 200);
  assert.ok(pointsConsumed(h, d.id) > 0);
  assert.deepEqual(hours(h, d.id), []);
});
