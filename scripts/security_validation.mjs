import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { makeApp, loginAdmin, registerMerchant, approve, cookieOf } from '../apps/server/test/helpers.js';
import { FailureLimiter, WindowLimiter } from '../apps/server/src/lib/limiter.js';
import { escapeHtml } from '../apps/server/src/routes/snapshotPage.js';
import { consumerFixture } from '../apps/server/test/consumerFixture.js';

const results = [];
const h = await makeApp({ env: { TRUST_PROXY: '1' } });
try {
  const admin = await loginAdmin(h.app);
  const shop = await registerMerchant(h.app);
  await approve(h.app, admin, shop.id);
  const device = (await h.app.inject({ method: 'POST', url: '/api/device/register' })).json();
  const bound = await h.app.inject({ method: 'POST', url: '/api/admin/devices/bind',
    headers: { cookie: admin }, payload: { code: device.code, name: '隔离审查设备', merchantId: shop.id } });
  assert.equal(bound.statusCode, 200);
  const headers = { authorization: `Bearer ${device.token}` };
  const key = await h.app.inject({ method: 'POST', url: '/api/device/xmax-key', headers });
  assert.equal(key.statusCode, 200);
  assert.equal(h.db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(shop.id), 0);
  assert.equal(h.db.prepare('SELECT count(*) FROM point_ledger').pluck().get(), 0);
  results.push({ id: 'KEY_WITHOUT_BALANCE_OR_LEDGER', status: key.statusCode,
    balanceMilli: 0, ledgerCount: 0, upstreamCalls: h.calls.length });
  assert.equal((await h.app.inject({ method: 'POST', url: `/api/admin/merchants/${shop.id}/disable`,
    headers: { cookie: admin }, payload: {} })).statusCode, 200);
  const disabledKey = await h.app.inject({ method: 'POST', url: '/api/device/xmax-key', headers });
  assert.equal(disabledKey.statusCode, 200);
  results.push({ id: 'DISABLED_MERCHANT_DEVICE_STILL_ISSUES_KEY', status: disabledKey.statusCode });
  assert.equal((await h.app.inject({ method: 'POST', url: `/api/admin/merchants/${shop.id}/enable`,
    headers: { cookie: admin }, payload: {} })).statusCode, 200);

  const ids = h.db.prepare("SELECT id FROM dict_item WHERE kind='category' LIMIT 1").get();
  const color = h.db.prepare("SELECT id FROM dict_item WHERE kind='color' LIMIT 1").get();
  const garment = h.db.prepare(`INSERT INTO garment(merchant_id,title,gender,set_type,category_id,color_id,
    scene_ids,image_key,status,available_at,created_at,updated_at)
    VALUES(?,'隔离审查服饰','female','single',?,?,'[]','garments/test.jpg','ready',0,0,0)`)
    .run(shop.id, ids.id, color.id).lastInsertRowid;
  const forged = await h.app.inject({ method: 'POST', url: '/api/device/tryon/segments', headers,
    payload: { sessionId: 'audit_session_123', segments: [
      { seq: 0, garmentId: Number(garment), durationMs: 600_000 },
      { seq: 1, garmentId: Number(garment), durationMs: 600_000 },
    ] } });
  assert.equal(forged.statusCode, 200, forged.body);
  const balance = h.db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(shop.id);
  assert.ok(balance < 0);
  results.push({ id: 'FORGED_DURATION_DEBIT', accepted: forged.json().accepted, balanceMilli: balance,
    serverClockAdvanced: false, generationStarted: false });

  const logged = await h.app.inject({ method: 'POST', url: '/api/auth/merchant/login',
    payload: { username: shop.username, password: shop.password } });
  assert.equal(logged.statusCode, 200);
  const wrongRole = await h.app.inject({ method: 'GET', url: '/api/admin/merchants',
    headers: { cookie: cookieOf(logged) } });
  assert.equal(wrongRole.statusCode, 403);
  const anonymous = await h.app.inject({ method: 'GET', url: '/api/admin/merchants' });
  assert.equal(anonymous.statusCode, 401);
  const injection = await h.app.inject({ method: 'POST', url: '/api/auth/admin/login',
    payload: { username: "' OR 1=1 --", password: 'audit-invalid' } });
  assert.equal(injection.statusCode, 401);
  const traversal = await h.app.inject({ method: 'GET', url: '/api/media/garments/%2e%2e%2f%2e%2e%2fetc%2fpasswd' });
  assert.ok(traversal.statusCode >= 400);
  const payment = await h.app.inject({ method: 'POST', url: '/api/payments/wechat/notify',
    payload: { out_trade_no: 'forged', trade_state: 'SUCCESS' } });
  assert.ok(payment.statusCode >= 400);
  assert.ok(!escapeHtml('<img src=x onerror=alert(1)>').includes('<img'));
  results.push({ id: 'NEGATIVE_SECURITY_CHECKS', wrongRole: wrongRole.statusCode,
    anonymous: anonymous.statusCode, sqlLogin: injection.statusCode, traversal: traversal.statusCode,
    unsignedPayment: payment.statusCode, htmlEscaped: true });

  const ip = '198.51.100.10';
  const statuses = [];
  for (let n = 0; n < 6; n++) {
    statuses.push((await h.app.inject({ method: 'POST', url: '/api/auth/admin/login',
      headers: { 'x-forwarded-for': ip }, payload: { username: 'root', password: 'invalid-audit' } })).statusCode);
  }
  const changedName = await h.app.inject({ method: 'POST', url: '/api/auth/admin/login',
    headers: { 'x-forwarded-for': ip }, payload: { username: 'another_audit_name', password: 'invalid-audit' } });
  assert.equal(statuses.at(-1), 429);
  assert.equal(changedName.statusCode, 401);
  results.push({ id: 'NO_IP_WIDE_AUTH_THROTTLE', sameUser: statuses, changedUser: changedName.statusCode,
    proxySimulationOnly: true });
} finally {
  await h.close();
}
const failure = new FailureLimiter();
const window = new WindowLimiter({ limit: 1, windowMs: 60_000 });
for (let n = 0; n < 10020; n++) {
  failure.fail(`audit-${n}`);
  window.hit(`audit-${n}`);
}
assert.equal(failure.entries.size, 10020);
assert.equal(window.entries.size, 10020);
results.push({ id: 'LIMITER_MAP_NOT_HARD_BOUNDED', failureKeys: failure.entries.size,
  windowKeys: window.entries.size, advertisedThreshold: 10000 });

let cleanup;
const c = await consumerFixture({ after(fn) { cleanup = fn; } }, { CONSUMER_TEST_DEVICE_IDS: '1' });
try {
  const paid = await c.paid('character');
  const started = await c.call('POST', 'character-sessions', { orderNo: paid.orderNo });
  assert.equal(started.statusCode, 201, started.body);
  const session = started.json().session;
  assert.equal((await c.call('POST', `character-sessions/${session.id}/ready`, {})).statusCode, 200);
  c.advance(5000);
  const failed = await c.call('POST', `character-sessions/${session.id}/end`, { reason: 'system_error' });
  assert.equal(failed.statusCode, 200, failed.body);
  const refund = c.h.db.prepare('SELECT status FROM consumer_refund WHERE order_no=?').get(paid.orderNo);
  assert.equal(refund.status, 'requested');
  results.push({ id: 'CLIENT_DECLARED_FAILURE_REFUND', activeSeconds: 5, refundStatus: refund.status,
    realPaymentCalls: 0, note: '只有模拟渠道；是否上游停费不在此验证范围' });
  const callsBefore = c.state.calls.length;
  for (let n = 0; n < 31; n++) {
    const response = await c.call('POST', 'consumer-test-access',
      { requestId: randomUUID(), kind: 'character', contentId: c.ids.character });
    assert.equal(response.statusCode, 201, response.body);
  }
  results.push({ id: 'TEST_CHARACTER_BYPASSES_KEY_LIMITER', successfulRequests: 31,
    upstreamCalls: c.state.calls.length - callsBefore, paidOrGenerated: false });
} finally {
  await cleanup?.();
}
const require = createRequire(import.meta.url);
const asar = require('../../magicmirror-dual/node_modules/@electron/asar/lib/asar.js');
const archive = new URL('../../magicmirror-dual/dist-pack/win-unpacked/resources/app.asar', import.meta.url);
const main = asar.extractFile(fileURLToPath(archive), 'electron/main.cjs').toString('utf8');
function sourceBetween(start, end) {
  const a = main.indexOf(start), b = main.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a);
  return main.slice(a, b);
}
const headers = {};
let changedWifi = false;
const context = {
  URL,
  SETTINGS_BRIDGE_HOST: '127.0.0.1', SETTINGS_BRIDGE_PORT: 17865,
  SETTINGS_BRIDGE_TRYON_PATH: '/v1/tryon-sdk-settings',
  SETTINGS_BRIDGE_PREFERENCES_PATH: '/v1/device-preferences',
  SETTINGS_BRIDGE_OFFLINE_PASSWORD_CACHE_PATH: '/v1/offline-password/cache',
  SETTINGS_BRIDGE_OFFLINE_PASSWORD_VERIFY_PATH: '/v1/offline-password/verify',
  SETTINGS_BRIDGE_NETWORK_STATUS_PATH: '/v1/network-status',
  SETTINGS_BRIDGE_WIFI_NETWORKS_PATH: '/v1/wifi-networks',
  SETTINGS_BRIDGE_WIFI_CONNECT_PATH: '/v1/wifi/connect',
  isConfiguredOrigin: () => false,
  readSettingsBridgeBody: async () => ({ ssid: 'audit-only-no-system-call' }),
  connectToWifi: async () => { changedWifi = true; return { simulated: true }; },
  sendSettingsBridgeJson: (_response, status, body) => { assert.equal(status, 200); assert.equal(body.simulated, true); },
};
const program = [
  sourceBetween('function isSettingsBridgeOriginAllowed(', 'function applySettingsBridgeCors('),
  sourceBetween('function applySettingsBridgeCors(', 'function sendSettingsBridgeJson('),
  sourceBetween('async function handleSettingsBridgeRequest(', 'async function startTryonSdkSettingsBridge('),
  'globalThis.handle = handleSettingsBridgeRequest;',
].join('\n');
runInNewContext(program, context);
await context.handle({ headers: { origin: 'null' }, method: 'POST', url: '/v1/wifi/connect' },
  { setHeader(key, value) { headers[key] = value; } });
assert.equal(changedWifi, true);
assert.equal(headers['Access-Control-Allow-Origin'], 'null');
assert.equal(headers['Access-Control-Allow-Private-Network'], 'true');
const packageInfo = JSON.parse(asar.extractFile(fileURLToPath(archive), 'package.json'));
results.push({ id: 'PACKAGED_LOCAL_BRIDGE_NULL_ORIGIN', packagedVersion: packageInfo.version,
  archiveSha256: createHash('sha256').update(fs.readFileSync(archive)).digest('hex'),
  nullOriginAccepted: true, wifiHandlerInvokedWithoutToken: changedWifi,
  headers, realWifiChanged: false, browserEndToEndTested: false });
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), isolated: true, results }, null, 2));
