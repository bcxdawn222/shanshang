import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { test } from 'node:test';
import { stripTypeScriptTypes } from 'node:module';
import { rtStealthPlugin } from '../packages/shared/viteRtStealth.mjs';

const root = new URL('../', import.meta.url);
const source = await readFile(new URL('packages/shared/src/antiDevtool.ts', root), 'utf8');
const compiled = stripTypeScriptTypes(source, { mode: 'transform', sourceMap: false }).replace(/^export /gm, '');
function fixture({ href = 'https://example.test/mc/', response, token = 'device-token', storageError = false } = {}) {
  const requests = [], timers = new Map(), removedTimers = [], replacements = [], callbacks = [];
  const context = vm.createContext({
    URL, URLSearchParams, AbortController, Error,
    window: {
      location: new URL(href),
      history: { state: { keep: 1 }, replaceState(state, _title, url) {
        replacements.push({ state, url }); context.window.location = new URL(url);
      } },
      localStorage: { getItem(key) {
        assert.equal(key, 'shanshang.device');
        if (storageError) throw new Error('blocked');
        return JSON.stringify({ token });
      } },
    },
    setTimeout(callback, delay) { const id = timers.size + removedTimers.length + 1; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); removedTimers.push(id); },
    fetch(url, init) {
      requests.push({ url, init });
      return response ? response(url, init) : Promise.resolve({ status: 200, json: async () => ({ enabled: false }) });
    },
  });
  vm.runInContext(`${compiled}
    globalThis.exports = { initAntiDevtool, isDegraded, resetAntiDevtoolStateForTest };`, context);
  const disable = opts => { callbacks.push(opts); return { success: true, reason: '' }; };
  return { ...context.exports, disable, requests, timers, replacements, callbacks };
}
const opts = app => ({ isProd: true, apiBase: '/sl/api/', app });
const drain = async () => { for (let index = 0; index < 5; index++) await Promise.resolve(); };

test('设备只发一次信标，内存降级，不带本地放行配置；重置后恢复', async () => {
  const f = fixture();
  let notified = 0;
  await f.initAntiDevtool(f.disable, { ...opts('device'), onDetected: () => { notified++; } });
  assert.equal(f.isDegraded(), false);
  assert.equal(f.callbacks.length, 1);
  assert.equal('md5' in f.callbacks[0], false);
  assert.equal('tkName' in f.callbacks[0], false);
  f.callbacks[0].ondevtoolopen(3);
  f.callbacks[0].ondevtoolopen(5);
  const beacons = f.requests.filter(item => item.url.endsWith('sec/b'));
  assert.equal(beacons.length, 1);
  assert.equal(beacons[0].init.keepalive, true);
  assert.equal(beacons[0].init.headers.Authorization, 'Bearer device-token');
  assert.deepEqual(JSON.parse(beacons[0].init.body), { k: 'dt', c: 3, a: 'device' });
  assert.equal(f.isDegraded(), true);
  assert.equal(notified, 1);
  await f.initAntiDevtool(f.disable, opts('device'));
  assert.equal(f.callbacks.length, 1);
  f.resetAntiDevtoolStateForTest();
  assert.equal(f.isDegraded(), false);
});
test('后台仅发信标，不降级，不附设备令牌', async () => {
  const f = fixture();
  await f.initAntiDevtool(f.disable, opts('admin'));
  f.callbacks[0].ondevtoolopen();
  assert.equal(f.isDegraded(), false);
  assert.equal(f.requests.at(-1).init.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(f.requests.at(-1).init.body), { k: 'dt', a: 'admin' });
});
test('存储禁用或令牌为空时仍匿名发出信标，发送失败不影响状态', async () => {
  for (const configuration of [{ storageError: true }, { token: '' }]) {
    const f = fixture({ ...configuration, response: url => url.endsWith('sec/b')
      ? Promise.reject(new Error('offline')) : Promise.resolve({ status: 200, json: async () => ({ enabled: false }) }) });
    await f.initAntiDevtool(f.disable, opts('device'));
    f.callbacks[0].ondevtoolopen(0);
    assert.equal(f.requests.at(-1).init.headers.Authorization, undefined);
    assert.equal(f.isDegraded(), true);
    await drain();
  }
});
test('search 和 hash 参数在发请求前立即去除，保留其他参数和 history state', async () => {
  const f = fixture({ href: 'https://example.test/mc/?a=1&sl_dbg=temporary#/home?sl_dbg=other&view=2' });
  const pending = f.initAntiDevtool(f.disable, opts('device'));
  assert.equal(f.replacements.length, 1);
  assert.equal(f.replacements[0].url, 'https://example.test/mc/?a=1#/home?view=2');
  assert.deepEqual(f.replacements[0].state, { keep: 1 });
  assert.equal(f.requests[0].url, '/sl/api/debug-bypass');
  assert.equal(f.requests[0].init.credentials, 'include');
  assert.equal(f.requests[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(f.requests[0].init.body), { code: 'temporary' });
  await pending;
  assert.equal(f.requests[1].url, '/sl/api/debug-bypass/status');
  assert.equal(f.requests[1].init.credentials, 'include');
});
test('仅 hash 参数也会移除；口令提交失败仍查询服务端状态', async () => {
  const f = fixture({ href: 'https://example.test/mc/#/home?sl_dbg=temporary',
    response: url => url.endsWith('status')
      ? Promise.resolve({ status: 200, json: async () => ({ enabled: true }) })
      : Promise.reject(new Error('offline')) });
  await f.initAntiDevtool(f.disable, opts('device'));
  assert.equal(f.replacements[0].url, 'https://example.test/mc/#/home');
  assert.equal(f.callbacks.length, 0);
  assert.equal(f.requests.length, 2);
});
test('只有 200 且 enabled 严格为 true 才放行', async () => {
  for (const [status, enabled, expected] of [[200, true, 0], [200, 'true', 1], [403, true, 1], [200, false, 1]]) {
    const f = fixture({ response: () => Promise.resolve({ status, json: async () => ({ enabled }) }) });
    await f.initAntiDevtool(f.disable, opts('device'));
    assert.equal(f.callbacks.length, expected);
    assert.equal(f.timers.size, 0);
  }
});
test('1500ms 状态超时（含响应体卡住）中止请求并初始化检测', async () => {
  for (const response of [() => new Promise(() => {}), () => Promise.resolve({ status: 200, json: () => new Promise(() => {}) })]) {
    const f = fixture({ response });
    const pending = f.initAntiDevtool(f.disable, opts('device'));
    await drain();
    const timer = [...f.timers.values()][0];
    assert.equal(timer.delay, 1500);
    timer.callback();
    await pending;
    assert.equal(f.requests[0].init.signal.aborted, true);
    assert.equal(f.callbacks.length, 1);
  }
});
test('状态网络失败或非法响应时初始化；开发环境不发送请求', async () => {
  for (const response of [() => Promise.reject(new Error('offline')),
    () => Promise.resolve({ status: 200, json: async () => { throw new Error('invalid'); } })]) {
    const f = fixture({ response });
    await f.initAntiDevtool(f.disable, opts('device'));
    assert.equal(f.callbacks.length, 1);
  }
  const f = fixture();
  await f.initAntiDevtool(f.disable, { ...opts('device'), isProd: false });
  assert.equal(f.requests.length, 0);
  assert.equal(f.callbacks.length, 0);
});
test('SDK 真实补丁输出有 Bearer 与统一存储键，且不留品牌信息', async () => {
  const directory = new URL('apps/device/node_modules/@xmaxai/web-sdk/dist/', root);
  const { readdir } = await import('node:fs/promises');
  const filename = (await readdir(directory)).find(name => /^chunk-.*\.js$/.test(name));
  assert.ok(filename);
  const code = await readFile(new URL(filename, directory), 'utf8');
  const plugin = rtStealthPlugin();
  plugin.configResolved({ env: { VITE_RT_CANARY: '' } });
  const result = plugin.transform(code, `/node_modules/@xmaxai/web-sdk/dist/${filename}`);
  assert.ok(result);
  assert.match(result.code, /Authorization/);
  assert.match(result.code, /shanshang\.device/);
  assert.match(result.code, /\.\.\.__rtDeviceAuth\(\)/);
  assert.match(result.code, /isSameOriginHttp/);
  assert.match(result.code, /url\.origin === location\.origin/);
  assert.doesNotMatch(result.code, /xmax|22duck/i);
  const validateSnippet = result.code.match(/validateConfiguration\(\)\s*\{[\s\S]*?\n  \}/)?.[0];
  assert.ok(validateSnippet, '应包含改写后的 validateConfiguration');
  const runValidate = (baseURL, origin) => {
    const ctx = vm.createContext({ URL, location: { origin }, RtError: class RtError extends Error { constructor(code, msg) { super(msg); this.code = code; } } });
    vm.runInContext(`const inst = { apiKey: 'k', baseURL: ${JSON.stringify(baseURL)}, timeoutMs: 5000, ${validateSnippet} }; inst.validateConfiguration();`, ctx);
  };
  runValidate('http://47.100.226.164/sl/api/device/rt', 'http://47.100.226.164');
  runValidate('https://ntylxxgc.top/sl/api/device/rt', 'https://ntylxxgc.top');
  assert.throws(() => runValidate('http://evil.example/sl/api/device/rt', 'http://47.100.226.164'), /API service configuration is invalid/);
  const api = await readFile(new URL('apps/device/src/api.js', root), 'utf8');
  assert.match(api, /export const STORAGE_KEY = 'shanshang\.device'/);
  plugin.configResolved({ env: { VITE_RT_CANARY: 'rt1.integration-canary' } });
  const bait = plugin.transform(code, `/node_modules/@xmaxai/web-sdk/dist/${filename}`);
  assert.match(bait.code, /globalThis\.__rtCfg/);
  assert.match(bait.code, /__rtFallbackToken: "rt1\.integration-canary"/);
  assert.match(bait.code, /\/device\/rt\/raw-key/);
  assert.doesNotMatch(bait.code, /xmax|22duck|myqcloud\.com\/open\/resource/i);
  assert.throws(() => plugin.transform('', `/node_modules/@xmaxai/web-sdk/dist/${filename}`), /API_BASE_URLS block/);
});

test('所有安全中心入口校验拒绝错误类型，而不把错误数据变为空列表', async () => {
  const text = await readFile(new URL('apps/admin/src/views/admin/security/types.ts', root), 'utf8');
  const types = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(text,
    { mode: 'transform', sourceMap: false })).toString('base64')}`);
  assert.deepEqual(types.parseDevices({ items: [], total: 0 }), { items: [], total: 0 });
  assert.throws(() => types.parseDevices({ items: [], total: '0' }), /格式/);
  assert.throws(() => types.parseEvents({ items: [null], total: 1 }), /格式/);
  assert.throws(() => types.parseOverview({ mode: 'unexpected' }), /格式/);
  assert.throws(() => types.parseEpochResponse({ rtEpoch: -1 }), /格式/);
  assert.throws(() => types.parseRevokeResponse({ ok: 'true' }), /格式/);
  assert.throws(() => types.parseDeleteResponse({}), /格式/);
  assert.deepEqual(types.parseEpochResponse({ rtEpoch: 2 }), { rtEpoch: 2 });
  assert.deepEqual(types.parseRevokeResponse({ ok: true }), { ok: true });
});

test('安全中心全部 Vue 与 TypeScript 文件通过严格类型检查', async () => {
  const logs = fileURLToPath(new URL('logs/', root));
  await mkdir(logs, { recursive: true });
  const directory = await mkdtemp(path.join(logs, 'security-frontend-typecheck-'));
  const configFile = path.join(directory, 'tsconfig.json');
  try {
    await writeFile(configFile, JSON.stringify({
      extends: fileURLToPath(new URL('apps/admin/tsconfig.json', root)),
      include: [fileURLToPath(new URL('apps/admin/src/views/admin/Security.vue', root))],
    }));
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL('apps/admin/node_modules/vue-tsc/bin/vue-tsc.js', root)), '--noEmit', '--project', configFile,
    ], { cwd: fileURLToPath(root), encoding: 'utf8', timeout: 60_000 });
    const output = `${result.stdout || ''}${result.stderr || ''}${result.error?.message || ''}`;
    await writeFile(path.join(logs, 'security-frontend-typecheck.log'), `Exit: ${result.status}\n${output}`);
    assert.equal(result.status, 0, output);
  } finally {
    assert.equal(path.resolve(path.dirname(directory)), path.resolve(logs));
    await rm(directory, { recursive: true, force: true });
  }
});
