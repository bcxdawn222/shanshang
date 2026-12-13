import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';

const serverUrl = new URL('../src/server.js', import.meta.url).href;

test('生产配置拒绝模拟支付，本地仍可启用', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production', PAYMENT_MOCK_ENABLED: '1' }), /PAYMENT_MOCK_ENABLED/);
  assert.equal(loadConfig({ NODE_ENV: 'production' }).paymentMockEnabled, false);
  assert.equal(loadConfig({ NODE_ENV: 'development', PAYMENT_MOCK_ENABLED: '1' }).paymentMockEnabled, true);
});

for (const [origin, trigger] of [
  ['uncaughtException', 'throw new Error("test exception token=fixture-token")'],
  ['unhandledRejection', 'Promise.reject(new Error("test rejection token=fixture-token"))'],
]) {
  test(`服务记录 ${origin} 后仍由 Node 退出`, t => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'shanshang-startup-'));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const log = path.join(temp, 'logs', 'server.jsonl');
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval',
      `await import(${JSON.stringify(serverUrl)}); setImmediate(function crashFixture() { ${trigger}; });`], {
      env: { SystemRoot: process.env.SystemRoot, DATA_DIR: temp, DB_FILE: ':memory:', PORT: '0', NODE_ENV: 'production',
        ...(origin === 'unhandledRejection' ? { TRUST_PROXY: '1', COOKIE_SECURE: '1' } : {}) },
      encoding: 'utf8', timeout: 10000,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /test (exception|rejection)/);
    const records = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const fatal = records.find(record => record.level === 60 && record.origin === origin);
    assert.ok(fatal, 'Missing fatal log');
    assert.match(fatal.stack ?? '', /test (exception|rejection) \[redacted\][\s\S]*at (?:Immediate\.)?crashFixture/);
    assert.doesNotMatch(JSON.stringify(fatal), /fixture-token/);
    for (const name of ['TRUST_PROXY', 'COOKIE_SECURE']) {
      assert.equal(records.some(record => record.level === 40 && record.msg.includes(name)), origin === 'uncaughtException', name);
    }
  });
}
