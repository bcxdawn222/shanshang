import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { sealRtToken, unsealRtTokenResult } from '../src/lib/rtToken.js';
import { shanghaiDay } from '../src/lib/stats.js';
import { encodeRtRef, decodeRtRefStrict } from '../../../packages/shared/src/rtCodec.ts';
import { consumerFixture } from './consumerFixture.js';
import { securityFixture, fakeEngine } from './securityFixture.js';

const session = (h, token, d, payload = { model: 'x2.1' }) => h.app.inject({
  method: 'POST', url: '/api/device/rt/session', headers: { 'x-rt-token': token, ...(d ? h.headers(d) : {}) }, payload,
});
function legacyToken(config, payload) {
  const key = createHash('sha256').update(`shanshang-rt-seal:v1:${config.xmax.apiKey}`).digest();
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  return `rt1.${Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url')}`;
}
test('票据硬到期、旧有限票据兼容、旧null票据和部分新载荷拒绝', () => {
  const config = loadConfig({ XMAX_API_KEY: 'test', XMAX_KEY_EXPIRE_SECONDS: '60' }), now = 1_800_000;
  const token = sealRtToken(config, { key: 'temporary', deviceId: 1, exp: null,
    epoch: 0, model: 'x2.1', scope: 'tryon', refHash: null, nowMs: now });
  assert.equal(unsealRtTokenResult(config, token, now).payload.exp, now + 60_000);
  assert.equal(unsealRtTokenResult(config, token, now + 121_000, 60_000).reason, 'expired');
  assert.equal(unsealRtTokenResult(config, `${token}x`, now).reason, 'forged');
  const legacy = legacyToken(config, { k: 'old', d: 1, e: now + 60_000 });
  assert.equal(unsealRtTokenResult(config, legacy, now).payload.legacy, true);
  for (const payload of [{ k: 'old', d: 1, e: null }, { k: 'new', d: 1, e: now + 60_000, p: 0 }])
    assert.equal(unsealRtTokenResult(config, legacyToken(config, payload), now).reason, 'forged');
});
test('无Bearer的warn允许/require拒绝；Bearer设备不匹配拒绝并记录', async t => {
  for (const policy of ['warn', 'require']) {
    const h = await securityFixture(t, { fetchImpl: fakeEngine().fetchImpl, env: { SECURITY_RT_BEARER: policy } });
    const d = h.device(), other = h.device(), token = (await h.issue(d)).token;
    assert.equal((await session(h, token)).statusCode, policy === 'warn' ? 200 : 401);
    assert.equal((await session(h, token, other)).statusCode, 401);
    assert.equal((await session(h, token, { token: 'wrong' })).statusCode, 401);
    h.app.security.flush();
    assert.ok(h.db.prepare("SELECT 1 FROM security_event WHERE signal='rt.no_bearer'").get());
    assert.ok(h.db.prepare("SELECT 1 FROM security_event WHERE signal='rt.mismatch'").get());
  }
});
test('签发缓存随epoch失效；旧票据401且过期票据不计forged；off不跳过代理校验', async t => {
  const engine = fakeEngine(), h = await securityFixture(t, {
    fetchImpl: engine.fetchImpl, env: { XMAX_KEY_EXPIRE_SECONDS: '60', SECURITY_MODE: 'off' },
  });
  const d = h.device(), first = await h.issue(d, true), cached = await h.issue(d, true);
  assert.equal(first.token, cached.token);
  h.db.prepare('UPDATE device SET rt_epoch=rt_epoch+1 WHERE id=?').run(d.id);
  assert.equal((await session(h, first.token, d)).statusCode, 401);
  const fresh = await h.issue(d, true);
  assert.notEqual(first.token, fresh.token);
  assert.equal((await session(h, fresh.token, d, { model: 'unauthorized' })).statusCode, 403);
  h.advance(121_000);
  assert.equal((await session(h, fresh.token, d)).statusCode, 401);
  assert.equal(h.db.prepare("SELECT count(*) AS n FROM security_event").get().n, 0);
});
test('模型、字段、心跳边界、明文参考图与跨商户参考图均拒绝', async t => {
  const engine = fakeEngine(), h = await securityFixture(t, { fetchImpl: engine.fetchImpl });
  const owner = h.merchant(), other = h.merchant(), d = h.device(owner);
  const ownUrl = 'https://cdn.example.test/own.png', otherUrl = 'https://cdn.example.test/other.png';
  h.garment(owner, ownUrl); h.garment(other, otherUrl);
  const token = (await h.issue(d)).token;
  assert.equal((await session(h, token, d, { model: 'character' })).statusCode, 403);
  assert.equal((await session(h, token, d, { model: 'x2.1', extra: true })).statusCode, 400);
  assert.equal((await session(h, token, d)).statusCode, 200);
  const relay = ref => h.app.inject({ method: 'POST', url: '/api/device/rt/client-event/relay',
    headers: h.headers(d, token), payload: { sessionId: 'session-001', modelId: 'x2.1',
      data: { event: 'start', params: { ref_image_path: ref } } } });
  assert.equal((await relay(ownUrl)).statusCode, 400);
  assert.equal((await relay(encodeRtRef(otherUrl))).statusCode, 400);
  assert.equal((await relay(encodeRtRef(ownUrl))).statusCode, 200);
  assert.equal(JSON.parse(engine.calls.at(-1).init.body).data.params.ref_image_path, ownUrl);
  // 下架、仓库或余额低于阈值的服饰参考图不可通过代理绕过设备可见性
  const hiddenUrl = 'https://cdn.example.test/offline.png';
  const hiddenId = h.garment(owner, hiddenUrl);
  h.db.prepare("UPDATE garment SET status='offline' WHERE id=?").run(hiddenId);
  assert.equal((await relay(encodeRtRef(hiddenUrl))).statusCode, 400);
  h.db.prepare("UPDATE garment SET status='ready',placement='warehouse' WHERE id=?").run(hiddenId);
  assert.equal((await relay(encodeRtRef(hiddenUrl))).statusCode, 400);
  h.db.prepare('UPDATE merchant SET balance_milli=0 WHERE account_id=?').run(owner);
  assert.equal((await relay(encodeRtRef(ownUrl))).statusCode, 400);
  h.db.prepare('UPDATE merchant SET balance_milli=10000 WHERE account_id=?').run(owner);
  for (const grace of [-1, 601, 1.5]) assert.equal((await h.app.inject({
    method: 'PUT', url: '/api/device/rt/session/session-001/heartbeat', headers: h.headers(d, token),
    payload: { firstHeartbeatGraceSeconds: grace },
  })).statusCode, 400);
  assert.equal((await h.app.inject({ method: 'DELETE', url: '/api/device/rt/session/session-001',
    headers: h.headers(d, token), payload: { extra: true } })).statusCode, 400);
  h.app.security.flush();
  for (const signal of ['rt.fields', 'rt.model', 'rt.ref'])
    assert.ok(h.db.prepare('SELECT 1 FROM security_event WHERE signal=?').get(signal));
  assert.equal(decodeRtRefStrict('https://cdn.example.test/ref.png'), null);
  assert.equal(decodeRtRefStrict(`${encodeRtRef(ownUrl)}!`), null);
});
test('上游递归清洗嵌套字段和数组，保留RTC不透明字段原值', async t => {
  const opaque = 'credential-xmax-22duck';
  const engine = fakeEngine();
  const h = await securityFixture(t, { fetchImpl: async (url, init) => url.endsWith('/temporary-api-key') ?
    engine.fetchImpl(url, init) : Response.json({ success: true,
      data: { sessionUid: 'sess', nested: { message: 'xmax failure' }, host: 'api.xmax.example',
        list: [{ detail: '22duck failed' }, 'xmax list'] }, modelExtra: opaque, credentials: { token: opaque } }),
  });
  const d = h.device(), token = (await h.issue(d)).token;
  const res = await session(h, token, d), body = res.json();
  assert.equal(res.statusCode, 200);
  assert.equal(body.modelExtra, opaque);
  assert.deepEqual(body.credentials, { token: opaque });
  delete body.modelExtra; delete body.credentials;
  assert.equal(/xmax|22duck/i.test(JSON.stringify(body)), false);
});
test('代理记录创建/心跳/关闭，与账本按上海日期对账仅前日缺口告警', async t => {
  const h = await securityFixture(t, { fetchImpl: fakeEngine().fetchImpl });
  const merchantId = h.merchant(), d = h.device(merchantId), token = (await h.issue(d)).token;
  const day = shanghaiDay(h.now());
  await session(h, token, d);
  h.advance(10 * 60_000);
  await h.app.inject({ method: 'PUT', url: '/api/device/rt/session/session-001/heartbeat', headers: h.headers(d, token) });
  await h.app.inject({ method: 'DELETE', url: '/api/device/rt/session/session-001', headers: h.headers(d, token) });
  h.db.prepare(`INSERT INTO point_ledger(merchant_id,type,amount_milli,balance_after_milli,device_id,duration_ms,created_at)
    VALUES(?,'TRYON_CONSUME',-1,0,?,120000,?)`).run(merchantId, d.id, h.now());
  assert.equal(h.app.security.usage.reconcile(day, true)[0].gapMs, 480_000);
  h.app.security.flush();
  assert.equal(h.db.prepare("SELECT count(*) AS n FROM security_event WHERE signal='usage.gap'").get().n, 0);
  h.advance(86400_000);
  h.app.security.usage.reconcile(day, true); h.app.security.usage.reconcile(day, true);
  h.app.security.flush();
  assert.equal(h.db.prepare("SELECT SUM(count) AS n FROM security_event WHERE signal='usage.gap'").get().n, 1);
  const row = h.db.prepare('SELECT * FROM rt_session_usage').get();
  assert.equal(row.heartbeats, 1); assert.equal(row.closed_at, row.last_heartbeat_at);
  h.db.prepare("UPDATE point_ledger SET duration_ms=600000 WHERE device_id=?").run(d.id);
  assert.equal(h.app.security.usage.reconcile(day)[0].gapMs, 0);
});
test('付费和免费角色签发的模型与参考图范围可正常代理，缺少模型返回410', async t => {
  const f = await consumerFixture(t, { CONSUMER_TEST_DEVICE_IDS: '1' });
  const order = await f.paid('character');
  const paid = await f.call('POST', 'character-sessions', { orderNo: order.orderNo });
  assert.equal(paid.statusCode, 201, paid.body);
  const free = await f.call('POST', 'consumer-test-access',
    { requestId: randomUUID(), kind: 'character', contentId: f.ids.character });
  assert.equal(free.statusCode, 201, free.body);
  for (const connection of [paid.json().connection, free.json().connection]) {
    const res = await f.h.app.inject({ method: 'POST', url: '/api/device/rt/client-event/relay',
      headers: { authorization: `Bearer ${f.device.token}`, 'x-rt-token': connection.temporaryApiKey },
      payload: { sessionId: 'role-001', modelId: connection.model,
        data: { params: { ref_image_path: connection.referenceImageUrl } } } });
    assert.equal(res.statusCode, 200, res.body);
  }
  const invalid = await f.paid('character');
  f.h.db.prepare('UPDATE consumer_order SET model_snapshot=NULL WHERE order_no=?').run(invalid.orderNo);
  assert.equal((await f.call('POST', 'character-sessions', { orderNo: invalid.orderNo })).statusCode, 410);
});

test('先检查票据再检查请求体，诱饵引用按无效参考图拒绝且不转发', async t => {
  const ref = encodeRtRef('https://cdn.example.test/canary.png');
  const hash = createHash('sha256').update(ref).digest('hex');
  const engine = fakeEngine(), h = await securityFixture(t, { fetchImpl: engine.fetchImpl,
    env: { SECURITY_CANARY_SHA256: hash } });
  const invalid = await session(h, 'rt1.invalid', undefined, { extra: true });
  assert.equal(invalid.statusCode, 401);
  const d = h.device(), token = (await h.issue(d)).token;
  const res = await h.app.inject({ method: 'POST', url: '/api/device/rt/client-event/relay',
    headers: h.headers(d, token), payload: { sessionId: 'canary', modelId: 'x2.1', data: { params: { ref_image_path: ref } } } });
  assert.equal(res.statusCode, 400);
  assert.equal(engine.calls.length, 1);
  h.app.security.flush();
  assert.ok(h.db.prepare("SELECT 1 FROM security_event WHERE signal='hp.canary'").get());
});
