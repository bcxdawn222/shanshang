import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const moduleUrl = new URL('../apps/device/src/tryonErrors.js', import.meta.url);
const api = await import(moduleUrl.href).catch(() => null);

test('额度耗尽和密钥过期显示明确原因，不自动重建付费会话', () => {
  assert.ok(api, '应提供试穿断开错误解析');
  const quota = api.disconnectError('session_inactive', { server_close_reason: 'quota_exhausted' });
  assert.match(quota.message, /算力额度/);
  assert.doesNotMatch(quota.message, /xmax/i);
  assert.equal(quota.retryable, false);
  const expired = api.disconnectError('session_inactive', { server_close_reason: 'token_expired' });
  assert.match(expired.message, /密钥.*过期/);
  assert.equal(expired.retryable, false);
});

test('SDK明确错误优先于通用断开，网络和输出超时可以有限重试', () => {
  assert.ok(api);
  const actual = new Error('试穿服务拒绝请求');
  assert.equal(api.disconnectError('error', {}, actual), actual);
  assert.match(api.disconnectError('overloaded', { reason_code: 'remote_first_frame_timeout' }).message, /未返回画面/);
  assert.match(api.disconnectError('heartbeat_error', {}).message, /心跳/);
});

test('诊断只传固定代码字段，不上传密钥、网址和摄像头内容', () => {
  assert.ok(api);
  const error = { code: 'WEB_RTC_ERROR', message: 'tk-secret', details: {
    reason_code: 'rtc_async_error', rtc_error_code: 1001, failure_stage: 'rtc',
    token: 'tk-secret', url: 'https://secret.example', server_close_reason: 'uk-secret',
  } };
  assert.deepEqual(api.tryonDiagnostic(error, 'error'), {
    reason: 'error', errorCode: 'WEB_RTC_ERROR', reasonCode: 'rtc_async_error',
    rtcErrorCode: '1001', failureStage: 'rtc',
  });
});

test('segments 队列收到 403 BILLING_MISMATCH 时丢弃滞留旧批并告警，不无限重试触发风控', async () => {
  const store = new Map();
  const warnings = [];
  let calls = 0;
  const ctx = vm.createContext({
    Map, Set, Array, JSON, Promise, Object, Error, Math, Number, String,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    },
    console: { warn: (...args) => warnings.push(args.join(' ')) },
    performance: { now: () => 0 },
    crypto: { getRandomValues: (arr) => arr },
  });
  const apiMod = new vm.SyntheticModule(['request'], function init() {
    this.setExport('request', async () => {
      calls += 1;
      return { status: 403, data: { error: { code: 'BILLING_MISMATCH', message: '试穿计费须对应有效渲染会话' } } };
    });
  }, { context: ctx });
  const src = fs.readFileSync(new URL('../apps/device/src/segments.js', import.meta.url), 'utf8');
  const segMod = new vm.SourceTextModule(src, { context: ctx, identifier: 'segments.js' });
  await segMod.link((spec) => {
    if (spec === './api.js') return apiMod;
    throw new Error(`Unexpected import: ${spec}`);
  });
  await segMod.evaluate();
  store.set('shanshang.segments.v1', JSON.stringify([{ sessionId: 'stale-offline-01', seq: 0, garmentId: 1, durationMs: 30_000 }]));
  await segMod.namespace.flushSegments();
  assert.equal(calls, 1);
  assert.deepEqual(JSON.parse(store.get('shanshang.segments.v1') || '[]'), []);
  assert.ok(warnings.some((w) => w.includes('BILLING_MISMATCH')));
});
