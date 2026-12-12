import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initAntiDevtool, resetAntiDevtoolStateForTest } from '../src/antiDevtool.ts';

const base = 'https://example.test/mc/';
for (const [suffix, cleaned] of [
  ['#sl_dbg=test-code', ''],
  ['?sl_dbg=test-code&lang=en', '?lang=en'],
  ['#/devices?lang=en&sl_dbg=test-code', '#/devices?lang=en'],
]) {
  test(`调试码取出后清理地址（${suffix}）`, async t => {
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      calls.push([url, init.method, init.body]);
      return Response.json({ enabled: true });
    });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {
      location: { href: base + suffix },
      history: { state: null, replaceState: t.mock.fn() },
    } });
    t.after(() => { delete globalThis.window; resetAntiDevtoolStateForTest(); });
    await initAntiDevtool(() => assert.fail('已获放行'), { isProd: true, apiBase: '/api/', app: 'admin' });
    assert.deepEqual(calls, [
      ['/api/debug-bypass', 'POST', JSON.stringify({ code: 'test-code' })],
      ['/api/debug-bypass/status', undefined, undefined],
    ]);
    assert.deepEqual(window.history.replaceState.mock.calls.map(call => call.arguments), [[null, '', base + cleaned]]);
  });
}
