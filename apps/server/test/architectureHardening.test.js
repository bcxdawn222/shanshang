import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { encodeRtRef } from '../../../packages/shared/src/rtCodec.ts';
import { consumerFixture } from './consumerFixture.js';
import { loginAdmin, makeApp } from './helpers.js';
import { setupPayment } from './rechargeHarness.ts';
import { fakeEngine, securityFixture } from './securityFixture.js';

const rtSession = (h, token, d, payload = { model: 'x2.1' }) => h.app.inject({
  method: 'POST',
  url: '/api/device/rt/session',
  headers: { 'x-rt-token': token, ...(d ? h.headers(d) : {}) },
  payload,
});

const rtRelay = (h, token, d, sessionId, refUrl, modelId = 'x2.1') => h.app.inject({
  method: 'POST',
  url: '/api/device/rt/client-event/relay',
  headers: h.headers(d, token),
  payload: {
    sessionId,
    modelId,
    data: { event: 'switch', params: { ref_image_path: encodeRtRef(refUrl) } },
  },
});

const rtHeartbeat = (h, token, d, sessionId) => h.app.inject({
  method: 'PUT',
  url: `/api/device/rt/session/${sessionId}/heartbeat`,
  headers: h.headers(d, token),
});

const rtClose = (h, token, d, sessionId) => h.app.inject({
  method: 'DELETE',
  url: `/api/device/rt/session/${sessionId}`,
  headers: h.headers(d, token),
});

test('S-C01：服务端代理权威试穿计费（切衣+心跳水位+关闭+防双扣）与未授权自报拦截', async (t) => {
  const prodCfg = loadConfig({ XMAX_API_KEY: 'k', XMAX_API_BASE: 'https://xmax.example.test' });
  assert.equal(prodCfg.billing.tryonMode, 'authoritative');

  const engine = fakeEngine();
  const h = await securityFixture(t, {
    fetchImpl: engine.fetchImpl,
    env: { TRYON_BILLING_MODE: 'authoritative' },
  });
  const m1 = h.merchant();
  const m2 = h.merchant();
  const d = h.device();
  const urlA = 'https://cdn.example.test/g-a.png';
  const urlB = 'https://cdn.example.test/g-b.png';
  const gA = h.garment(m1, urlA);
  const gB = h.garment(m2, urlB);

  // 未建立有效 RT 代理会话前，单批伪造上报 500 分钟（50 × 10 分钟）必须 403 BILLING_MISMATCH、商家余额纹丝不动并记录 billing.tamper
  const forged500Min = await h.app.inject({
    method: 'POST',
    url: '/api/device/tryon/segments',
    headers: h.headers(d),
    payload: {
      sessionId: 'forged-sess-01',
      segments: Array.from({ length: 50 }, (_, seq) => ({ seq, garmentId: gA, durationMs: 600_000 })),
    },
  });
  assert.equal(forged500Min.statusCode, 403, forged500Min.body);
  assert.equal(forged500Min.json().error.code, 'BILLING_MISMATCH');
  assert.equal(h.db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(m1), 10_000);
  h.app.security.flush();
  assert.ok(h.db.prepare("SELECT 1 FROM security_event WHERE signal='billing.tamper'").get());

  const token = (await h.issue(d)).token;
  assert.equal((await rtSession(h, token, d)).statusCode, 200);
  // 切换服饰 A 并停留 60 秒
  assert.equal((await rtRelay(h, token, d, 'session-001', urlA)).statusCode, 200);
  h.advance(60_000);
  // 切换到服饰 B -> 自动按服务端时钟落账服饰 A 60s (-1000 毫积分)
  assert.equal((await rtRelay(h, token, d, 'session-001', urlB)).statusCode, 200);
  assert.equal(h.db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(m1), 9_000);

  // 服饰 B 心跳推进 30s 水位 -> 落账 30s (-500 毫积分)
  h.advance(30_000);
  assert.equal((await rtHeartbeat(h, token, d, 'session-001')).statusCode, 200);
  assert.equal(h.db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(m2), 9_500);

  // 再过 15s 关闭会话 -> 结算尾段 15s (-250 毫积分)
  h.advance(15_000);
  assert.equal((await rtClose(h, token, d, 'session-001')).statusCode, 200);
  assert.equal(h.db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(m2), 9_250);

  // 兼容客户端补报 segments 时去重确认，严禁二次扣费
  const compat = await h.app.inject({
    method: 'POST',
    url: '/api/device/tryon/segments',
    headers: h.headers(d),
    payload: { sessionId: 'legacy-client-01', segments: [{ seq: 0, garmentId: gA, durationMs: 60_000 }] },
  });
  assert.equal(compat.statusCode, 200, compat.body);
  assert.deepEqual(compat.json(), { accepted: 0, duplicates: 1, skipped: 0, balance: null, lowPointsAlert: false });
  assert.equal(h.db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(m1), 9_000);
});

test('S-C01：试穿失联 45 秒后由服务端本地清扫自动结算尾段（防拔网逃费）', async (t) => {
  const engine = fakeEngine();
  const h = await securityFixture(t, { fetchImpl: engine.fetchImpl });
  const m = h.merchant();
  const d = h.device(m);
  const url = 'https://cdn.example.test/evade.png';
  h.garment(m, url);

  const token = (await h.issue(d)).token;
  assert.equal((await rtSession(h, token, d)).statusCode, 200);
  assert.equal((await rtRelay(h, token, d, 'session-001', url)).statusCode, 200);

  // 客户端直接断网不再发心跳与关闭，推进 60 秒触发 45 秒失联清扫（结算 last_heartbeat + 15s + 强制上游 DELETE 关房）
  h.advance(60_000);
  h.app.tickConsumerLocal();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const row = h.db.prepare('SELECT * FROM tryon_billing_session WHERE rt_session_id=?').get('session-001');
  assert.ok(row.closed_at !== null);
  assert.equal(row.billed_ms, 15_000);
  assert.equal(h.db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(m), 9_750);
  assert.ok(
    engine.calls.some((c) => c.init?.method === 'DELETE' && c.url.endsWith('/session/session-001')),
    '45 秒失联清扫必须同步向实时引擎发送 DELETE 关房',
  );

  // V-1 回归：已清扫关闭的试穿会话必须立即拒绝后续 relay 与 heartbeat（403 CAPABILITY_REVOKED），不得继续白嫖上游渲染
  const postSweepRelay = await rtRelay(h, token, d, 'session-001', url);
  assert.equal(postSweepRelay.statusCode, 403, postSweepRelay.body);
  assert.equal(postSweepRelay.json().errorCode, 'CAPABILITY_REVOKED');
  const postSweepHb = await rtHeartbeat(h, token, d, 'session-001');
  assert.equal(postSweepHb.statusCode, 403, postSweepHb.body);
  assert.equal(postSweepHb.json().errorCode, 'CAPABILITY_REVOKED');
});

test('S-C01：hybrid 兼容模式校验服饰在架可见性、单批上界及 RT 代理真实活跃时长上界', async (t) => {
  const engine = fakeEngine();
  const h = await securityFixture(t, {
    fetchImpl: engine.fetchImpl,
    env: { TRYON_BILLING_MODE: 'hybrid' },
  });
  const m = h.merchant();
  const d = h.device(m);
  const readyId = h.garment(m, 'https://cdn.example.test/ready.png');
  const offlineId = h.garment(m, 'https://cdn.example.test/off.png');
  const warehouseId = h.garment(m, 'https://cdn.example.test/wh.png');
  h.db.prepare("UPDATE garment SET status='offline' WHERE id=?").run(offlineId);
  h.db.prepare("UPDATE garment SET placement='warehouse' WHERE id=?").run(warehouseId);

  // 下架或仓库服饰不得被扣费（计入 skipped）
  const vis = await h.app.inject({
    method: 'POST',
    url: '/api/device/tryon/segments',
    headers: h.headers(d),
    payload: {
      sessionId: 'hybrid-vis-01',
      segments: [
        { seq: 0, garmentId: offlineId, durationMs: 30_000 },
        { seq: 1, garmentId: warehouseId, durationMs: 30_000 },
        { seq: 2, garmentId: readyId, durationMs: 30_000 },
      ],
    },
  });
  assert.equal(vis.statusCode, 200, vis.body);
  assert.deepEqual(vis.json(), { accepted: 1, duplicates: 0, skipped: 2, balance: 9.5, lowPointsAlert: true });

  // 单批上报 500 分钟（50 × 10 分钟）必须 403 BILLING_MISMATCH
  const overBatch = await h.app.inject({
    method: 'POST',
    url: '/api/device/tryon/segments',
    headers: h.headers(d),
    payload: {
      sessionId: 'hybrid-over-01',
      segments: Array.from({ length: 50 }, (_, seq) => ({ seq, garmentId: readyId, durationMs: 600_000 })),
    },
  });
  assert.equal(overBatch.statusCode, 403);
  assert.equal(overBatch.json().error.code, 'BILLING_MISMATCH');

  // 存在 RT 代理记录（仅活跃 10s，含 60s 宽限上限 70s）时，上报 120s 必须被 403 BILLING_MISMATCH 拦截
  h.db.prepare(
    `INSERT INTO rt_session_usage (device_id, session_id, scope, model, first_seen_at, last_heartbeat_at, heartbeats, closed_at)
     VALUES (?, 'proxy-s1', 'tryon', 'x2.1', ?, ?, 1, ?)`,
  ).run(d.id, h.now() - 20_000, h.now() - 10_000, h.now() - 10_000);
  const overProxy = await h.app.inject({
    method: 'POST',
    url: '/api/device/tryon/segments',
    headers: h.headers(d),
    payload: {
      sessionId: 'hybrid-proxy-01',
      segments: [{ seq: 0, garmentId: readyId, durationMs: 120_000 }],
    },
  });
  assert.equal(overProxy.statusCode, 403, overProxy.body);
  assert.equal(overProxy.json().error.code, 'BILLING_MISMATCH');
});

test('S-C02：付费角色与测试能力票据强绑单上游房间，结束/退款/停用设备即时吊销并强制关闭上游', async (t) => {
  const f = await consumerFixture(t, { CONSUMER_TEST_DEVICE_IDS: '1' });

  // 付费角色：首开房间 200，重复开房间 409，跨 sessionId 中继 409，结束后 403
  const order = await f.paid('character');
  const started = await f.call('POST', 'character-sessions', { orderNo: order.orderNo });
  assert.equal(started.statusCode, 201, started.body);
  const paidToken = started.json().connection.temporaryApiKey;
  const paidSessionId = started.json().session.id;

  const s1 = await f.h.app.inject({
    method: 'POST',
    url: '/api/device/rt/session',
    headers: { authorization: `Bearer ${f.device.token}`, 'x-rt-token': paidToken },
    payload: { model: started.json().connection.model },
  });
  assert.equal(s1.statusCode, 200, s1.body);
  const upstreamId = s1.json().data.sessionUid;
  assert.ok(upstreamId);

  const s2 = await f.h.app.inject({
    method: 'POST',
    url: '/api/device/rt/session',
    headers: { authorization: `Bearer ${f.device.token}`, 'x-rt-token': paidToken },
    payload: { model: started.json().connection.model },
  });
  assert.equal(s2.statusCode, 409, s2.body);
  assert.equal(s2.json().errorCode, 'CAPABILITY_SESSION_BOUND');

  const wrongSession = await f.h.app.inject({
    method: 'PUT',
    url: '/api/device/rt/session/other-room-999/heartbeat',
    headers: { authorization: `Bearer ${f.device.token}`, 'x-rt-token': paidToken },
  });
  assert.equal(wrongSession.statusCode, 409, wrongSession.body);
  assert.equal(wrongSession.json().errorCode, 'SESSION_MISMATCH');

  const okHb = await f.h.app.inject({
    method: 'PUT',
    url: `/api/device/rt/session/${upstreamId}/heartbeat`,
    headers: { authorization: `Bearer ${f.device.token}`, 'x-rt-token': paidToken },
  });
  assert.equal(okHb.statusCode, 200, okHb.body);

  // 结束付费体验 -> 立刻吊销能力票据 + 异步发出 DELETE 上游关房
  const ended = await f.call('POST', `character-sessions/${paidSessionId}/end`, { reason: 'user_stop' });
  assert.equal(ended.statusCode, 200, ended.body);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(
    f.state.calls.some((entry) => entry.startsWith('DELETE ') && entry.endsWith(`/session/${upstreamId}`)),
    `结束角色体验后必须异步向实时引擎发送 DELETE 关房，实际 calls=${JSON.stringify(f.state.calls)}`,
  );
  const afterEnd = await f.h.app.inject({
    method: 'PUT',
    url: `/api/device/rt/session/${upstreamId}/heartbeat`,
    headers: { authorization: `Bearer ${f.device.token}`, 'x-rt-token': paidToken },
  });
  assert.equal(afterEnd.statusCode, 403, afterEnd.body);
  assert.equal(afterEnd.json().errorCode, 'CAPABILITY_REVOKED');

  // 免费测试体验：同样强制单房间 + 结束即时吊销
  const free = await f.call('POST', 'consumer-test-access', {
    requestId: randomUUID(),
    kind: 'character',
    contentId: f.ids.character,
  });
  assert.equal(free.statusCode, 201, free.body);
  const testToken = free.json().connection.temporaryApiKey;
  const testId = free.json().access.id;
  const ts1 = await f.h.app.inject({
    method: 'POST',
    url: '/api/device/rt/session',
    headers: { authorization: `Bearer ${f.device.token}`, 'x-rt-token': testToken },
    payload: { model: free.json().connection.model },
  });
  assert.equal(ts1.statusCode, 200, ts1.body);
  const ts2 = await f.h.app.inject({
    method: 'POST',
    url: '/api/device/rt/session',
    headers: { authorization: `Bearer ${f.device.token}`, 'x-rt-token': testToken },
    payload: { model: free.json().connection.model },
  });
  assert.equal(ts2.statusCode, 409, ts2.body);
  assert.equal((await f.call('POST', `consumer-test-access/${testId}/end`, { reason: 'user_stop' })).statusCode, 200);
  const afterTestEnd = await f.h.app.inject({
    method: 'PUT',
    url: `/api/device/rt/session/${ts1.json().data.sessionUid}/heartbeat`,
    headers: { authorization: `Bearer ${f.device.token}`, 'x-rt-token': testToken },
  });
  assert.equal(afterTestEnd.statusCode, 403, afterTestEnd.body);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(
    f.state.calls.some((entry) => entry.startsWith('DELETE ') && entry.endsWith(`/session/${ts1.json().data.sessionUid}`)),
    '结束测试体验后必须异步发送上游 DELETE 关房',
  );

  // 连接超时触发自动退款（requestRefund）时也必须即时吊销能力票据并关房
  const refundOrder = await f.paid('character');
  const rs = await f.call('POST', 'character-sessions', { orderNo: refundOrder.orderNo });
  assert.equal(rs.statusCode, 201, rs.body);
  const refundToken = rs.json().connection.temporaryApiKey;
  const rs1 = await f.h.app.inject({
    method: 'POST',
    url: '/api/device/rt/session',
    headers: { authorization: `Bearer ${f.device.token}`, 'x-rt-token': refundToken },
    payload: { model: rs.json().connection.model },
  });
  assert.equal(rs1.statusCode, 200, rs1.body);
  const refundRoom = rs1.json().data.sessionUid;
  // 超过 45 秒准备期触发 tickConsumerLocal -> endSession('system_error') + requestRefund
  f.advance(46_000);
  f.h.app.tickConsumerLocal();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(
    f.state.calls.some((entry) => entry.startsWith('DELETE ') && entry.endsWith(`/session/${refundRoom}`)),
    '触发自动退款后必须异步发送上游 DELETE 关房',
  );
  const afterRefund = await f.h.app.inject({
    method: 'PUT',
    url: `/api/device/rt/session/${refundRoom}/heartbeat`,
    headers: { authorization: `Bearer ${f.device.token}`, 'x-rt-token': refundToken },
  });
  assert.equal(afterRefund.statusCode, 403, afterRefund.body);
});

test('S-C02：管理员停用设备时立即吊销全部能力票据并结算在途试穿会话', async (t) => {
  const engine = fakeEngine();
  const h = await securityFixture(t, { fetchImpl: engine.fetchImpl });
  const m = h.merchant();
  const d = h.device(m);
  const url = 'https://cdn.example.test/disable-settle.png';
  h.garment(m, url);

  const token = (await h.issue(d)).token;
  assert.equal((await rtSession(h, token, d)).statusCode, 200);
  assert.equal((await rtRelay(h, token, d, 'session-001', url)).statusCode, 200);
  h.advance(30_000);

  const admin = await loginAdmin(h.app);
  const dis = await h.app.inject({
    method: 'POST',
    url: `/api/admin/devices/${d.id}/disable`,
    headers: { cookie: admin },
  });
  assert.equal(dis.statusCode, 200, dis.body);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const cap = h.db.prepare('SELECT revoked_at, revoke_reason FROM rt_capability WHERE device_id=?').get(d.id);
  assert.ok(cap.revoked_at !== null);
  assert.equal(cap.revoke_reason, 'device_disabled');
  const tryon = h.db.prepare('SELECT closed_at, billed_ms FROM tryon_billing_session WHERE rt_session_id=?').get('session-001');
  assert.ok(tryon.closed_at !== null);
  assert.equal(tryon.billed_ms, 30_000);
  // V-2 回归：停用设备时对在途试穿会话同样必须异步发送上游 DELETE 关房
  assert.ok(
    engine.calls.some((c) => c.init?.method === 'DELETE' && c.url.endsWith('/session/session-001')),
    '停用设备时必须向实时引擎发送在途试穿会话 DELETE 关房',
  );
});

test('S-C02：上游强制关房返回非 2xx 时必须显式记录告警，不静默吞错', async (t) => {
  const warnings = [];
  const origWarn = console.warn;
  const f = await consumerFixture(t, { CONSUMER_TEST_DEVICE_IDS: '1' });
  const order = await f.paid('character');
  const started = await f.call('POST', 'character-sessions', { orderNo: order.orderNo });
  const paidToken = started.json().connection.temporaryApiKey;
  const paidSessionId = started.json().session.id;
  const s1 = await f.h.app.inject({
    method: 'POST',
    url: '/api/device/rt/session',
    headers: { authorization: `Bearer ${f.device.token}`, 'x-rt-token': paidToken },
    payload: { model: started.json().connection.model },
  });
  const room = s1.json().data.sessionUid;
  // 注入直接验证：forceCloseUpstream 在非 2xx 时调用日志告警
  const { revokeEntitlementCapabilities } = await import('../src/lib/rtCapability.ts');
  const fakeCtx = {
    db: f.h.db,
    now: f.h.now,
    config: loadConfig({ XMAX_API_KEY: 'test-permanent-key', XMAX_API_BASE: 'https://xmax.example.test/open/api/v1' }),
    fetchImpl: async () => new Response('boom', { status: 503 }),
    log: { warn: (obj, msg) => warnings.push({ obj, msg }) },
  };
  try {
    revokeEntitlementCapabilities(fakeCtx, 'character_order', order.orderNo, 'test_non_2xx');
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(
      warnings.some((w) => w.obj?.sessionId === room && w.obj?.status === 503),
      `非 2xx 上游关房响应必须记录告警，实际 warnings=${JSON.stringify(warnings)}`,
    );
  } finally {
    console.warn = origWarn;
  }
  void paidSessionId;
});

test('S-M06：6 小时独立长尾补单对账可修复超过 10 次短周期重试的遗漏单，后台触发写审计', async (t) => {
  const s = await setupPayment();
  t.after(() => s.close());
  const latePaid = await s.create();
  s.state.query = 'timeout';
  for (let i = 0; i < 12; i += 1) {
    s.advance(3_600_000);
    await s.h.app.pollRecharges();
  }
  const staleRow = s.h.db.prepare('SELECT * FROM recharge_order WHERE order_no=?').get(latePaid.orderNo);
  assert.equal(staleRow.check_attempts, 10);
  assert.equal(staleRow.status, 'pending');

  // 网络恢复且用户已付款，短周期 pollRecharges 不再扫描，长尾 reconcileStaleRecharges 负责补单入账
  s.state.query = 'SUCCESS';
  await s.h.app.pollRecharges();
  assert.equal(s.balance(), 0);
  const first = await s.h.app.reconcileStaleRecharges();
  assert.deepEqual(first, { scanned: 1, paid: 1, closed: 0, failed: 0 });
  assert.equal(s.balance(), 60_000);

  // 再造一笔过期未付卡死单，验证管理员接口鉴权、手动触发与审计日志
  const lateExpired = await s.create();
  s.state.query = 'timeout';
  for (let i = 0; i < 12; i += 1) {
    s.advance(3_600_000);
    await s.h.app.pollRecharges();
  }
  s.state.query = 'NOTPAY';
  assert.equal((await s.inject('POST', '/api/admin/recharges/reconcile-stale')).statusCode, 403);
  const manual = await s.h.app.inject({
    method: 'POST',
    url: '/api/admin/recharges/reconcile-stale',
    headers: { cookie: s.admin },
  });
  assert.equal(manual.statusCode, 200, manual.body);
  assert.deepEqual(manual.json(), { scanned: 1, paid: 0, closed: 1, failed: 0 });
  assert.equal(
    s.h.db.prepare('SELECT status FROM recharge_order WHERE order_no=?').pluck().get(lateExpired.orderNo),
    'closed',
  );
  assert.ok(s.h.db.prepare("SELECT 1 FROM audit_log WHERE action='recharge.reconcile_stale'").get());
});

test('D-V12：设备维护 PIN 盐值哈希存储（永不回传明文）、校验与 5 错锁 60 秒', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const dev = (await h.app.inject({ method: 'POST', url: '/api/device/register' })).json();
  await h.app.inject({
    method: 'POST',
    url: '/api/admin/devices/bind',
    headers: { cookie: admin },
    payload: { code: dev.code, name: '门店大屏1' },
  });
  const bearer = { authorization: `Bearer ${dev.token}` };

  // 初始未自定义时 maintenancePinConfigured=false，支持默认初始 PIN 886629
  const cfg0 = (await h.app.inject({ method: 'GET', url: '/api/device/config', headers: bearer })).json();
  assert.equal(cfg0.maintenancePinConfigured, false);
  const okDefault = await h.app.inject({
    method: 'POST',
    url: '/api/device/maintenance/verify',
    headers: bearer,
    payload: { pin: '886629' },
  });
  assert.equal(okDefault.statusCode, 200, okDefault.body);
  assert.equal(okDefault.json().ok, true);
  assert.ok(okDefault.json().verifier.startsWith('pbkdf2$'));

  // 管理员修改为自定义 6 位 PIN，接口与审计均不泄露明文或哈希
  const badPin = await h.app.inject({
    method: 'PUT',
    url: '/api/admin/settings',
    headers: { cookie: admin },
    payload: { deviceMaintenancePin: '12345' },
  });
  assert.equal(badPin.statusCode, 400);
  const setPin = await h.app.inject({
    method: 'PUT',
    url: '/api/admin/settings',
    headers: { cookie: admin },
    payload: { deviceMaintenancePin: '246810' },
  });
  assert.equal(setPin.statusCode, 200, setPin.body);
  assert.equal(setPin.json().maintenancePinConfigured, true);
  assert.ok(!setPin.body.includes('246810'));
  assert.ok(!setPin.body.includes('pbkdf2$'));
  const auditRow = h.db.prepare("SELECT detail FROM audit_log WHERE action='settings.update' ORDER BY id DESC LIMIT 1").get();
  assert.ok(!auditRow.detail.includes('246810'));

  const cfg1 = (await h.app.inject({ method: 'GET', url: '/api/device/config', headers: bearer })).json();
  assert.equal(cfg1.maintenancePinConfigured, true);
  assert.ok(!JSON.stringify(cfg1).includes('246810'));

  // 旧 PIN 拒绝，连续 5 次错误触发 429 PIN_LOCKED 锁 60 秒
  for (let i = 0; i < 4; i += 1) {
    const fail = await h.app.inject({
      method: 'POST',
      url: '/api/device/maintenance/verify',
      headers: bearer,
      payload: { pin: '886629' },
    });
    assert.equal(fail.statusCode, 403);
    assert.equal(fail.json().error.code, 'INVALID_PIN');
  }
  const fifth = await h.app.inject({
    method: 'POST',
    url: '/api/device/maintenance/verify',
    headers: bearer,
    payload: { pin: '886629' },
  });
  assert.equal(fifth.statusCode, 429);
  assert.equal(fifth.json().error.code, 'PIN_LOCKED');

  // 锁定期间即使输入正确 PIN 也拒绝 429
  const duringLock = await h.app.inject({
    method: 'POST',
    url: '/api/device/maintenance/verify',
    headers: bearer,
    payload: { pin: '246810' },
  });
  assert.equal(duringLock.statusCode, 429);

  // 推进 61 秒后解锁，输入新 PIN 成功
  h.advance(61_000);
  const okCustom = await h.app.inject({
    method: 'POST',
    url: '/api/device/maintenance/verify',
    headers: bearer,
    payload: { pin: '246810' },
  });
  assert.equal(okCustom.statusCode, 200, okCustom.body);
  assert.equal(okCustom.json().ok, true);
});
