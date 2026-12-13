import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { approve, loginAdmin, makeApp, registerMerchant } from '../apps/server/test/helpers.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright');
const base = new URL(process.env.BILLING_AUDIT_BASE || 'http://127.0.0.1:15190/');
assert.ok(['127.0.0.1', 'localhost'].includes(base.hostname), '仅允许本地隔离验证');
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const results = [];
const cases = [
  { name: '短时试穿', elapsed: 45_000 },
  { name: '开机空队列补报后首次试穿', elapsed: 45_000, preflush: true },
  { name: '十分钟边界', elapsed: 600_000 },
  { name: '超过十分钟一毫秒', elapsed: 600_001 },
  { name: '同件十二分钟', elapsed: 720_000 },
  { name: '同件三十分钟', elapsed: 1_800_000 },
  { name: '零时长不入队', elapsed: 0 },
  { name: '换衣保持归属', elapsed: 45_000, second: 60_000 },
  { name: '失败保留并补报', elapsed: 45_000, retry: true },
  { name: '重复关闭不重复上报', elapsed: 45_000, twice: true },
  { name: '队列清空后再次试穿', elapsed: 45_000, repeatElapsed: 60_000 },
];

try {
  for (const scenario of cases) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const requests = [];
    const errors = [];
    let responseStatus = scenario.retry ? 503 : 200;
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== base.origin) {
        errors.push(`意外外部请求: ${url.origin}`);
        await route.abort();
      } else if (url.pathname === '/__billing_audit__') {
        await route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Billing audit</title>' });
      } else if (url.pathname.startsWith('/api/')) {
        if (url.pathname !== '/api/device/tryon/segments') {
          errors.push(`意外接口: ${url.pathname}`);
          await route.abort();
          return;
        }
        requests.push({ body: route.request().postDataJSON(), status: responseStatus });
        await route.fulfill({ status: responseStatus, json: responseStatus === 200
          ? { accepted: 1, duplicates: 0, skipped: 0 } : { error: { message: '隔离网络失败' } } });
      } else {
        await route.continue();
      }
    });
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(new URL('/__billing_audit__', base).href);
    const observation = await page.evaluate(async scenario => {
      const { createBilling, flushSegments } = await import('/src/segments.js');
      const { setToken } = await import('/src/api.js');
      setToken('isolated-billing-audit');
      localStorage.clear();
      if (scenario.preflush) {
        await flushSegments();
        await flushSegments();
      }
      let clock = 0;
      Object.defineProperty(performance, 'now', { value: () => clock });
      const events = [];
      const billing = createBilling({ onEnd: event => events.push(event) });
      billing.open(11);
      clock = scenario.elapsed;
      if (scenario.second !== undefined) {
        billing.open(22);
        clock += scenario.second;
      }
      billing.close();
      if (scenario.twice) billing.close();
      await flushSegments();
      if (scenario.repeatElapsed !== undefined) {
        billing.open(11);
        clock += scenario.repeatElapsed;
        billing.close();
        await flushSegments();
      }
      return { events, queue: JSON.parse(localStorage.getItem('shanshang.segments.v1') || '[]'),
        active: billing.activeGarmentId };
    }, scenario);
    let afterRetry = null;
    let reloadRecovery = null;
    if (scenario.retry) {
      responseStatus = 200;
      afterRetry = await page.evaluate(async () => {
        const { flushSegments } = await import('/src/segments.js');
        await flushSegments();
        return JSON.parse(localStorage.getItem('shanshang.segments.v1') || '[]');
      });
    }
    const requestsBeforeReload = requests.length;
    if (scenario.preflush) {
      await page.reload();
      reloadRecovery = await page.evaluate(async () => {
        const { setToken } = await import('/src/api.js');
        const { flushSegments } = await import('/src/segments.js');
        setToken('isolated-billing-audit');
        await flushSegments();
        return JSON.parse(localStorage.getItem('shanshang.segments.v1') || '[]');
      });
    }
    const successful = requests.slice(0, requestsBeforeReload).filter(request => request.status === 200);
    const segments = successful.flatMap(request => request.body.segments);
    const expected = scenario.elapsed + (scenario.second || 0) + (scenario.repeatElapsed || 0);
    const actual = segments.reduce((sum, segment) => sum + segment.durationMs, 0);
    const failures = [];
    const beforeReloadMs = scenario.preflush ? observation.queue.reduce((sum, segment) => sum + segment.durationMs, 0) : 0;
    if (actual !== expected) failures.push(`应上报${expected}ms，实际上报${actual}ms`);
    if (scenario.preflush && beforeReloadMs) failures.push(`刷新前未发送${beforeReloadMs}ms`);
    if (observation.active !== null) failures.push('关闭后仍有活动服饰');
    if (segments.some(segment => segment.durationMs > 600_000)) failures.push('违反接口单段上限');
    if (scenario.elapsed === 0 && requests.length) failures.push('零时长仍发起请求');
    if (scenario.retry && (observation.queue.length !== 1 || afterRetry.length !== 0)) failures.push('补报队列状态错误');
    if (scenario.retry && JSON.stringify(requests[0].body) !== JSON.stringify(requests.at(-1).body)) failures.push('补报改变了原始段或幂等键');
    if (scenario.preflush && reloadRecovery.length) failures.push('刷新后历史队列仍未恢复发送');
    if (!scenario.retry && observation.queue.length) failures.push('首次补报结束后仍有待上报数据');
    if (new Set(segments.map(segment => segment.seq)).size !== segments.length) failures.push('序号重复');
    if (scenario.second !== undefined && segments.map(segment => segment.garmentId).join(',') !== '11,22') failures.push('换衣归属错误');
    if (observation.events.reduce((sum, event) => sum + event.durationMs, 0) !== actual) failures.push('计时回调与消费段时长不一致');
    failures.push(...errors);
    results.push({ name: scenario.name, expectedMs: expected, actualMs: actual, passed: failures.length === 0,
      failures, requests, observation, afterRetry, reloadRecovery });
    console.log(`${failures.length ? 'FAIL' : 'PASS'} ${scenario.name}: ${actual}/${expected}ms ${failures.join('; ')}`);
    if (scenario.preflush) console.log(`OBSERVED 刷新恢复: 请求${requests.length - requestsBeforeReload}次，剩余${reloadRecovery.length}段`);
    await context.close();
  }
} finally {
  await browser.close();
}
// 内存API验证现有协议能承载完整时长，不表示设备已经采用分段修正。
const server = await makeApp({ fetchImpl: async () => { throw new Error('禁止外部请求'); } });
try {
  const admin = await loginAdmin(server.app);
  const merchant = await registerMerchant(server.app);
  await approve(server.app, admin, merchant.id);
  const category = server.db.prepare("SELECT id FROM dict_item WHERE kind='category' LIMIT 1").pluck().get();
  const color = server.db.prepare("SELECT id FROM dict_item WHERE kind='color' LIMIT 1").pluck().get();
  const garmentId = Number(server.db.prepare(`INSERT INTO garment
    (merchant_id,title,gender,set_type,category_id,color_id,image_key,status,available_at,created_at,updated_at)
    VALUES (?,'隔离计费服饰','female','single',?,?,'garments/audit.jpg','ready',0,0,0)`)
    .run(merchant.id, category, color).lastInsertRowid);
  const registration = await server.app.inject({ method: 'POST', url: '/api/device/register' });
  assert.equal(registration.statusCode, 201, registration.body);
  const device = registration.json();
  const binding = await server.app.inject({ method: 'POST', url: '/api/admin/devices/bind',
    headers: { cookie: admin }, payload: { code: device.code, name: '隔离计费设备' } });
  assert.equal(binding.statusCode, 200, binding.body);
  const payload = { sessionId: 'audit-split-12m', segments: [
    { seq: 0, garmentId, durationMs: 600_000 }, { seq: 1, garmentId, durationMs: 120_000 },
  ] };
  const report = () => server.app.inject({ method: 'POST', url: '/api/device/tryon/segments',
    headers: { authorization: `Bearer ${device.token}` }, payload });
  const first = await report();
  assert.equal(first.statusCode, 200, first.body);
  assert.deepEqual(first.json(), { accepted: 2, duplicates: 0, skipped: 0, balance: null, lowPointsAlert: false });
  const second = await report();
  assert.equal(second.statusCode, 200, second.body);
  assert.deepEqual(second.json(), { accepted: 0, duplicates: 2, skipped: 0, balance: null, lowPointsAlert: false });
  const ledger = server.db.prepare(`SELECT COUNT(*) AS entries, SUM(duration_ms) AS durationMs,
    SUM(amount_milli) AS amountMilli FROM point_ledger WHERE type='TRYON_CONSUME'`).get();
  assert.deepEqual(ledger, { entries: 2, durationMs: 720_000, amountMilli: -12_000 });
  assert.equal(server.db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(merchant.id), -12_000);
  const eventResponse = await server.app.inject({ method: 'POST', url: '/api/device/events',
    headers: { authorization: `Bearer ${device.token}` }, payload: { sessionId: 'audit-events-12m',
      events: [{ seq: 0, type: 'tryon_end', ts: Date.UTC(2026, 9, 30, 8), garmentId, durationMs: 720_000 }] } });
  assert.equal(eventResponse.statusCode, 200, eventResponse.body);
  assert.deepEqual(eventResponse.json(), { accepted: 1, duplicates: 0, skipped: 0 });
  const rawEventMs = server.db.prepare("SELECT duration_ms FROM event WHERE type='tryon_end'").pluck().get();
  const aggregateMs = server.db.prepare('SELECT SUM(tryon_ms) FROM stat_daily').pluck().get();
  assert.equal(rawEventMs, 720_000);
  assert.equal(aggregateMs, 600_000);
  results.push({ name: '现有API承载十二分钟分段及重复补报', passed: true, ledger,
    firstResponse: first.json(), duplicateResponse: second.json(),
    statisticsObservation: { rawEventMs, aggregateMs, note: '现有统计单事件截断，与完整消费时长不同；这是现状证据，不表示统计修正通过' } });
  console.log('PASS 内存API: 十二分钟完整记账，重复补报不重复扣费');
  console.log(`OBSERVED 统计现状: 事件原值${rawEventMs}ms，汇总${aggregateMs}ms`);
  for (const durationMs of [600_001, 720_000, 1_800_000]) {
    const sessionId = `audit-proposed-${durationMs}`;
    const parts = [];
    for (let remaining = durationMs; remaining > 0;) {
      const part = Math.min(remaining, 600_000);
      parts.push({ seq: parts.length, garmentId, durationMs: part });
      remaining -= part;
    }
    const headers = { authorization: `Bearer ${device.token}` };
    const consume = () => server.app.inject({ method: 'POST', url: '/api/device/tryon/segments',
      headers, payload: { sessionId, segments: parts } });
    const beforeStats = server.db.prepare('SELECT SUM(tryon_ms) AS ms,SUM(tryon_count) AS count FROM stat_daily').get();
    const consumed = await consume();
    assert.equal(consumed.statusCode, 200, consumed.body);
    assert.equal(consumed.json().accepted, parts.length);
    const events = [{ seq: 0, type: 'tryon_start', garmentId, ts: Date.UTC(2026, 9, 30, 8) },
      ...parts.map(part => ({ seq: part.seq + 1, type: 'tryon_end', garmentId, durationMs: part.durationMs,
        ts: Date.UTC(2026, 9, 30, 8) + durationMs }))];
    const sendEvents = () => server.app.inject({ method: 'POST', url: '/api/device/events',
      headers, payload: { sessionId, events } });
    const ingested = await sendEvents();
    assert.equal(ingested.statusCode, 200, ingested.body);
    assert.equal(ingested.json().accepted, events.length);
    const afterStats = server.db.prepare('SELECT SUM(tryon_ms) AS ms,SUM(tryon_count) AS count FROM stat_daily').get();
    assert.equal(afterStats.ms - beforeStats.ms, durationMs);
    assert.equal(afterStats.count - beforeStats.count, 1);
    const splitLedger = server.db.prepare(`SELECT COUNT(*) AS entries,SUM(duration_ms) AS durationMs,
      SUM(amount_milli) AS amountMilli FROM point_ledger WHERE session_id=?`).get(sessionId);
    assert.equal(splitLedger.durationMs, durationMs);
    assert.equal(splitLedger.entries, parts.length);
    const expectedMilli = parts.reduce((sum, part) => sum - Math.round(part.durationMs * 1000 / 60_000), 0);
    assert.equal(splitLedger.amountMilli, expectedMilli);
    const duplicateSegments = await consume();
    const duplicateEvents = await sendEvents();
    assert.deepEqual((({ accepted, duplicates, skipped }) => ({ accepted, duplicates, skipped }))(duplicateSegments.json()),
      { accepted: 0, duplicates: parts.length, skipped: 0 });
    assert.deepEqual(duplicateEvents.json(), { accepted: 0, duplicates: events.length, skipped: 0 });
    assert.deepEqual(server.db.prepare('SELECT SUM(tryon_ms) AS ms,SUM(tryon_count) AS count FROM stat_daily').get(), afterStats);
    results.push({ name: `拟议分段协议验证${durationMs}ms`, passed: true, splitLedger,
      statisticsDelta: { durationMs: afterStats.ms - beforeStats.ms, tryonCount: afterStats.count - beforeStats.count },
      scope: '仅人工构造分段请求验证现有API；不代表设备已实现拆段修正' });
    console.log(`PASS 拟议分段协议: ${durationMs}ms，${parts.length}段，统计次数仅增加1次，重复补报不增加统计或扣费`);
  }
} finally {
  await server.close();
}
const logs = path.join(root, 'logs');
fs.mkdirSync(logs, { recursive: true });
const reportPath = path.join(logs, `billing-audit-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
fs.writeFileSync(reportPath, JSON.stringify({ checkedAt: new Date().toISOString(),
  scope: '隔离浏览器加载本地真实计时模块，替换单调时钟并拦截全部接口；另用内存数据库验证现有分段API；无摄像头、真实付款或上游会话',
  passed: results.every(result => result.passed), results }, null, 2) + '\n');
console.log(`Report: ${reportPath}`);
if (results.some(result => !result.passed)) process.exitCode = 1;
