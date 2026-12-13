import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loginAdmin, makeApp } from './helpers.js';

async function registerDevice(app) {
  const r = await app.inject({ method: 'POST', url: '/api/device/register' });
  assert.equal(r.statusCode, 201);
  return r.json();
}

const bearer = (token) => ({ authorization: `Bearer ${token}` });

async function bind(app, admin, code, name = '1 号机') {
  return app.inject({
    method: 'POST',
    url: '/api/admin/devices/bind',
    headers: { cookie: admin },
    payload: { code, name, location: '商场 1F 中庭' },
  });
}

test('设备注册：拿到 8 位设备码和令牌，库里只存令牌哈希', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const d = await registerDevice(h.app);
  assert.match(d.code, /^[A-HJKMNP-Z2-9]{8}$/);
  assert.ok(d.token.length >= 40);
  const stored = h.db.prepare('SELECT secret_hash FROM device WHERE code = ?').pluck().get(d.code);
  assert.notEqual(stored, d.token);

  const status = await h.app.inject({ method: 'GET', url: '/api/device/status', headers: bearer(d.token) });
  assert.equal(status.json().status, 'pending');
});

test('未绑定设备拿不到临时凭证，也不调用上游（DVC-02）', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const d = await registerDevice(h.app);

  const r = await h.app.inject({ method: 'POST', url: '/api/device/rt-token', headers: bearer(d.token) });
  assert.equal(r.statusCode, 403);
  assert.equal(r.json().error.code, 'DEVICE_NOT_BOUND');
  assert.equal(h.calls.length, 0);
  // 旧路径已移除，避免暴露上游命名
  const legacy = await h.app.inject({ method: 'POST', url: '/api/device/xmax-key', headers: bearer(d.token) });
  assert.equal(legacy.statusCode, 404);
});

test('无凭证、错误凭证被拒', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const none = await h.app.inject({ method: 'POST', url: '/api/device/rt-token' });
  assert.equal(none.statusCode, 401);
  const wrong = await h.app.inject({ method: 'POST', url: '/api/device/rt-token', headers: bearer('forged') });
  assert.equal(wrong.statusCode, 401);
  assert.equal(h.calls.length, 0);
});

test('绑定后可换封装票据，原始临时密钥与永久密钥均不下发前端（DVC-01）', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const d = await registerDevice(h.app);

  const bound = await bind(h.app, admin, d.code.toLowerCase());
  assert.equal(bound.statusCode, 200, '设备码不区分大小写');
  assert.equal(bound.json().device.status, 'bound');
  assert.equal(bound.json().device.location, '商场 1F 中庭');
  assert.equal((await bind(h.app, admin, d.code)).statusCode, 409, '重复绑定被拒');

  const r = await h.app.inject({ method: 'POST', url: '/api/device/rt-token', headers: bearer(d.token) });
  assert.equal(r.statusCode, 200);
  assert.match(r.json().token, /^rt1\.[A-Za-z0-9_-]+$/);
  assert.ok(!r.body.includes('test-permanent-key'), '响应不含永久密钥');
  assert.ok(!r.body.includes('test-temporary-key'), '响应不含上游明文临时密钥');

  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, 'https://xmax.example.test/open/api/v1/temporary-api-key');
  assert.equal(h.calls[0].init.headers['X-Api-Key'], 'test-permanent-key');
  assert.deepEqual(JSON.parse(h.calls[0].init.body), { expireSeconds: 3600, pointsLimit: 200 });
});

test('不存在的设备码绑定返回 404', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  assert.equal((await bind(h.app, admin, 'ZZZZZZZZ')).statusCode, 404);
});

test('停用设备后立刻拿不到票据；启用后恢复为已绑定', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const d = await registerDevice(h.app);
  const id = (await bind(h.app, admin, d.code)).json().device.id;

  const off = await h.app.inject({ method: 'POST', url: `/api/admin/devices/${id}/disable`, headers: { cookie: admin } });
  assert.equal(off.statusCode, 200);
  const hbOff = await h.app.inject({ method: 'POST', url: '/api/device/heartbeat', headers: bearer(d.token) });
  assert.equal(hbOff.statusCode, 200);
  assert.equal(hbOff.json().status, 'disabled');
  const denied = await h.app.inject({ method: 'POST', url: '/api/device/rt-token', headers: bearer(d.token) });
  assert.equal(denied.statusCode, 403);

  const on = await h.app.inject({ method: 'POST', url: `/api/admin/devices/${id}/enable`, headers: { cookie: admin } });
  assert.equal(on.json().device.status, 'bound');
  const hbOn = await h.app.inject({ method: 'POST', url: '/api/device/heartbeat', headers: bearer(d.token) });
  assert.equal(hbOn.statusCode, 200);
  assert.equal(hbOn.json().status, 'bound');
  const ok = await h.app.inject({ method: 'POST', url: '/api/device/rt-token', headers: bearer(d.token) });
  assert.equal(ok.statusCode, 200);
});

test('同源代理转发 /device/rt/* 并在服务端还原凭据、参考图及清洗上游品牌报错，停用设备实时阻断', async (t) => {
  const upstream = [];
  const h = await makeApp({
    fetchImpl: async (url, init) => {
      upstream.push({ url, init });
      if (url.endsWith('/temporary-api-key')) {
        return Response.json({ code: 0, data: { temporaryApiKey: 'tk-real-upstream', expireTimestamp: Date.now() + 3600_000 } });
      }
      if (url.endsWith('/session')) {
        return Response.json({ success: true, code: 200, data: { sessionUid: 'sess-001', status: 'Active' } });
      }
      if (url.endsWith('/session/sess-001/heartbeat')) {
        return Response.json({ success: true, code: 200, data: { sessionUid: 'sess-001', status: 'Active' } });
      }
      if (url.endsWith('/session/sess-001')) {
        return Response.json({ success: true, code: 200, data: { closed: true } });
      }
      if (url.endsWith('/client-event/relay')) {
        return Response.json({ success: false, code: 500, message: 'Xmax 22duck internal fail' }, { status: 500 });
      }
      return new Response('', { status: 404 });
    },
  });
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const d = await registerDevice(h.app);
  const id = (await bind(h.app, admin, d.code)).json().device.id;

  const issued = await h.app.inject({ method: 'POST', url: '/api/device/rt-token', headers: bearer(d.token) });
  assert.equal(issued.statusCode, 200);
  const rtToken = issued.json().token;
  assert.ok(rtToken.startsWith('rt1.') && !rtToken.includes('tk-real-upstream'));

  // 1. POST /device/rt/session
  const sess = await h.app.inject({
    method: 'POST',
    url: '/api/device/rt/session',
    headers: { 'x-rt-token': rtToken, 'content-type': 'application/json' },
    payload: { model: 'x2.1' },
  });
  assert.equal(sess.statusCode, 200);
  assert.equal(upstream[1].url, 'https://xmax.example.test/open/api/v1/session');
  assert.equal(upstream[1].init.headers['X-Api-Key'], 'tk-real-upstream');
  assert.equal(upstream[1].init.headers['X-SDK-Version'], '1.1.4');

  // 2. PUT heartbeat with Content-Type: application/json and empty body
  const hb = await h.app.inject({
    method: 'PUT',
    url: '/api/device/rt/session/sess-001/heartbeat',
    headers: { 'x-rt-token': rtToken, 'content-type': 'application/json' },
  });
  assert.equal(hb.statusCode, 200);

  // 3. POST relay unwraps rtref1: and scrubs brand words from upstream error
  const { encodeRtRef } = await import('../../../packages/shared/src/rtCodec.ts');
  const secretUrl = 'https://xmax-nj-1256661457.cos.ap-nanjing.myqcloud.com/open/resource/u/test.png';
  h.db.exec(`INSERT INTO account(id,role,username,password_hash,status,created_at,updated_at)
    VALUES(99,'merchant','proxy-fixture','test','approved',1,1)`);
  h.db.prepare(`INSERT INTO garment(merchant_id,title,gender,image_key,status,available_at,xmax_url,created_at,updated_at)
    VALUES(99,'test','female','test.jpg','ready',0,?,1,1)`).run(secretUrl);
  const encoded = encodeRtRef(secretUrl);
  assert.ok(encoded.startsWith('rtref1:') && !encoded.includes('xmax') && !encoded.includes('myqcloud'));
  const relay = await h.app.inject({
    method: 'POST',
    url: '/api/device/rt/client-event/relay',
    headers: { 'x-rt-token': rtToken, 'content-type': 'application/json' },
    payload: { sessionId: 'sess-001', modelId: 'x2.1', data: { event: 'start', xid: '1', params: { ref_image_path: encoded } } },
  });
  assert.equal(relay.statusCode, 500);
  assert.ok(!/xmax|22duck/i.test(relay.body), '上游报错中的品牌词必须被清洗');
  const sentToUpstream = JSON.parse(upstream.at(-1).init.body);
  assert.equal(sentToUpstream.data.params.ref_image_path, secretUrl, '代理必须将 rtref1 还原为真实地址再转发上游');

  // 3.5 DELETE close with Content-Type: application/json and empty body
  const del = await h.app.inject({
    method: 'DELETE',
    url: '/api/device/rt/session/sess-001',
    headers: { 'x-rt-token': rtToken, 'content-type': 'application/json' },
  });
  assert.equal(del.statusCode, 200);

  // 4. 停用设备后，即使用未过期 rt1 票据也立刻被拒 403
  await h.app.inject({ method: 'POST', url: `/api/admin/devices/${id}/disable`, headers: { cookie: admin } });
  const cut = await h.app.inject({
    method: 'PUT',
    url: '/api/device/rt/session/sess-001/heartbeat',
    headers: { 'x-rt-token': rtToken, 'content-type': 'application/json' },
  });
  assert.equal(cut.statusCode, 403);
});

test('上游异常时返回 502，不泄露上游内容', async (t) => {
  const h = await makeApp({
    fetchImpl: async () => new Response('upstream secret detail', { status: 500 }),
  });
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const d = await registerDevice(h.app);
  await bind(h.app, admin, d.code);
  const r = await h.app.inject({ method: 'POST', url: '/api/device/rt-token', headers: bearer(d.token) });
  assert.equal(r.statusCode, 502);
  assert.ok(!r.body.includes('upstream secret detail'));
});

test('未配置上游密钥时返回 503，health 不暴露配置状态', async (t) => {
  const h = await makeApp({ env: { XMAX_API_KEY: '' } });
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const d = await registerDevice(h.app);
  await bind(h.app, admin, d.code);
  const r = await h.app.inject({ method: 'POST', url: '/api/device/rt-token', headers: bearer(d.token) });
  assert.equal(r.statusCode, 503);
  const health = await h.app.inject({ method: 'GET', url: '/api/health' });
  assert.deepEqual(Object.keys(health.json()).sort(), ['now', 'ok']);
  assert.equal(health.json().ok, true);
});

test('单台设备领票据限流：1 小时 30 次', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const d = await registerDevice(h.app);
  await bind(h.app, admin, d.code);
  for (let i = 0; i < 30; i += 1) {
    const r = await h.app.inject({ method: 'POST', url: '/api/device/rt-token', headers: bearer(d.token) });
    assert.equal(r.statusCode, 200);
  }
  const over = await h.app.inject({ method: 'POST', url: '/api/device/rt-token', headers: bearer(d.token) });
  assert.equal(over.statusCode, 429);
  assert.equal(h.calls.length, 30);
});

test('同一 IP 注册设备限流：1 小时 10 台', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  for (let i = 0; i < 10; i += 1) await registerDevice(h.app);
  const over = await h.app.inject({ method: 'POST', url: '/api/device/register' });
  assert.equal(over.statusCode, 429);
});

test('删除设备：只能删待绑定的，已绑定返回 409，写审计（DVC-01）', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const pending = await registerDevice(h.app);
  const bound = await registerDevice(h.app);
  assert.equal((await bind(h.app, admin, bound.code)).statusCode, 200);
  const idOf = (code) => h.db.prepare('SELECT id FROM device WHERE code = ?').pluck().get(code);
  const del = (id) => h.app.inject({ method: 'DELETE', url: `/api/admin/devices/${id}`, headers: { cookie: admin } });

  const boundId = idOf(bound.code);
  assert.equal((await del(boundId)).statusCode, 409);
  const pendingId = idOf(pending.code);
  assert.equal((await del(pendingId)).statusCode, 200);
  assert.equal(idOf(pending.code), undefined);
  assert.equal((await del(pendingId)).statusCode, 404);

  const logs = (await h.app.inject({ method: 'GET', url: '/api/admin/audit-logs?action=device.delete', headers: { cookie: admin } })).json().items;
  assert.equal(logs.length, 1);
  assert.equal(logs[0].detail.code, pending.code);
});

test('试穿诊断只接受已绑定设备和固定字段，不接收密钥及自由文本', async t => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const device = await registerDevice(h.app);
  const payload = { reason: 'session_inactive', serverCloseReason: 'quota_exhausted' };
  const call = body => h.app.inject({ method: 'POST', url: '/api/device/tryon/error',
    headers: bearer(device.token), payload: body });
  assert.equal((await call(payload)).statusCode, 403);
  await bind(h.app, admin, device.code);
  assert.equal((await call(payload)).statusCode, 200);
  assert.equal((await call({ ...payload, occurredAt: 1794270000000 })).statusCode, 200, '恢复联网的历史诊断携带发生时间');
  assert.equal((await call({ ...payload, occurredAt: 'not-a-time' })).statusCode, 400);
  assert.equal((await call({ ...payload, token: 'tk-secret' })).statusCode, 400);
  assert.equal((await call({ reason: 'error', errorCode: 'tk-secret' })).statusCode, 400);
  assert.equal((await call({ ...payload, serverCloseReason: 'unexpected free text' })).statusCode, 400);
  assert.equal(h.calls.length, 0);
});

test('服务端统一补充防探测安全响应头，且不覆盖媒体静态缓存', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const health = await h.app.inject({ method: 'GET', url: '/api/health' });
  assert.equal(health.statusCode, 200);
  assert.equal(health.headers['x-content-type-options'], 'nosniff');
  assert.equal(health.headers['x-download-options'], 'noopen');
  assert.equal(health.headers['x-permitted-cross-domain-policies'], 'none');
  assert.equal(health.headers['referrer-policy'], 'no-referrer');
  assert.equal(health.headers['x-frame-options'], 'DENY');
  assert.equal(health.headers['cache-control'], 'no-store');
});

test('设备配置中语音与免费体验名单独立，达到预算后关闭、次日恢复', async t => {
  const h = await makeApp({ env: { CONSUMER_TEST_DEVICE_IDS: '1,6,14,15', VOICE_AGENT_DEVICE_IDS: '2', VOICE_AGENT_DEV_TEXT: '1' } });
  t.after(() => h.close());
  const admin = await loginAdmin(h.app), first = await registerDevice(h.app), second = await registerDevice(h.app);
  await bind(h.app, admin, first.code); await bind(h.app, admin, second.code);
  const config = async token => (await h.app.inject({ url: '/api/device/config', headers: bearer(token) })).json().voiceAgent;
  assert.deepEqual(await config(first.token), { enabled: false, devTextInput: false, maxAudioSeconds: 15, maxTextLength: 200 });
  assert.deepEqual(await config(second.token), { enabled: true, devTextInput: true, maxAudioSeconds: 15, maxTextLength: 200 });
  h.db.prepare('INSERT INTO agent_daily_usage(usage_date,device_id,cost_micro,updated_at) VALUES(?,?,?,?)')
    .run('2026-10-30', 2, 5000000, h.now());
  assert.equal((await config(second.token)).enabled, false);
  h.advance(86400000);
  assert.equal((await config(second.token)).enabled, true);
});

test('设备出口变化立即写入，固定出口15秒内不重复写；观察硬件与多IP', async t => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app), d = await registerDevice(h.app);
  const id = (await bind(h.app, admin, d.code)).json().device.id;
  const heartbeat = (ip, hw) => h.app.inject({ method: 'POST', url: '/api/device/heartbeat',
    remoteAddress: ip, headers: { ...bearer(d.token), ...(hw ? { 'x-device-hw': hw } : {}) } });
  h.db.exec(`CREATE TABLE device_touch_count(n INTEGER); INSERT INTO device_touch_count VALUES(0);
    CREATE TRIGGER count_device_touch AFTER UPDATE OF last_seen_at ON device
    BEGIN UPDATE device_touch_count SET n=n+1; END;`);
  assert.equal((await heartbeat('::ffff:192.0.2.10')).statusCode, 200);
  h.advance(5000);
  await heartbeat('192.0.2.10');
  assert.equal(h.db.prepare('SELECT n FROM device_touch_count').get().n, 1);
  await heartbeat('192.0.2.11', 'a'.repeat(64));
  assert.deepEqual(h.db.prepare('SELECT last_seen_ip,hw_hash FROM device WHERE id=?').get(id),
    { last_seen_ip: '192.0.2.11', hw_hash: 'a'.repeat(64) });
  assert.equal(h.app.security.rules.isProtected('192.0.2.11'), true);
  await heartbeat('192.0.2.11', 'b'.repeat(64));
  h.app.security.flush();
  assert.equal(h.db.prepare("SELECT count(*) AS n FROM security_event WHERE signal='dev.multi_ip'").get().n, 1);
  assert.equal(h.db.prepare("SELECT count(*) AS n FROM security_event WHERE signal='hw.change'").get().n, 1);
});
