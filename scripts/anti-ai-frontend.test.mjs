// language: Node.js (ESM) · file: scripts/anti-ai-frontend.test.mjs · target: Node 22
//
// 合规反 AI 诱捕层的前端单元测试：
//   1. deep getter 不可枚举，首次读取才发信标，每 key 每次页面生命周期只发一次；
//   2. 设备前台读取诱饵后进入柔性降级，后台不降级；
//   3. 自动化检测只认 webdriver / headless UA / 已知自动化全局，不用尺寸差与插件数；
//   4. 虚构 source map 完整、可按 JSON 解析、只含蜜罐路径与 canary，不含违禁词与上游品牌；
//   5. HTML 通告含 noai、版权、构建指纹。

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { test } from 'node:test';

import {
  ABUSE_FORBIDDEN,
  BRAND_FORBIDDEN,
  buildBundleBanner,
  buildFakeSourceMap,
  buildGuardManifest,
  buildHtmlNotice,
  createGuardIdentity,
} from '../packages/shared/antiAiDecoys.mjs';

const root = new URL('../', import.meta.url);
const source = await readFile(new URL('packages/shared/src/antiDevtool.ts', root), 'utf8');
const compiled = stripTypeScriptTypes(source, { mode: 'transform', sourceMap: false }).replace(/^export /gm, '');

function fixture({ webdriver = false, ua = '', app = 'device' } = {}) {
  const requests = [];
  const window = {
    location: new URL('https://example.test/mc/'),
    history: { state: null, replaceState() {} },
    localStorage: {
      getItem(key) {
        assert.equal(key, 'shanshang.device');
        return JSON.stringify({ token: 'device-token' });
      },
    },
    navigator: { webdriver, userAgent: ua },
  };
  const context = vm.createContext({
    URL, URLSearchParams, AbortController, Error, Object, JSON, Promise,
    window,
    setTimeout, clearTimeout,
    fetch(url, init) {
      requests.push({ url, init });
      return Promise.resolve({ status: 200, json: async () => ({ enabled: false }) });
    },
  });
  vm.runInContext(`${compiled}
    globalThis.exports = { initAntiDevtool, isDegraded, resetAntiDevtoolStateForTest };`, context);
  const disable = opts => ({ success: true, reason: '', opts });
  const callbacks = [];
  return {
    ...context.exports,
    window,
    requests,
    callbacks,
    async init(overrides = {}) {
      await context.exports.initAntiDevtool(opts => {
        callbacks.push(opts);
        return disable(opts);
      }, { isProd: true, apiBase: '/sl/api/', app, ...overrides });
    },
  };
}

const drain = async () => { for (let index = 0; index < 6; index++) await Promise.resolve(); };
const beacons = f => f.requests.filter(item => item.url.endsWith('sec/b'));

test('deep getter 不可枚举，首次读取发一条信标并降级设备前台', async () => {
  const f = fixture();
  await f.init();
  const descriptor = Object.getOwnPropertyDescriptor(f.window, '__SOURCE_VAULT__');
  assert.ok(descriptor, '应安装 __SOURCE_VAULT__');
  assert.equal(descriptor.enumerable, false);
  assert.equal(descriptor.configurable, false);
  assert.equal(typeof descriptor.get, 'function');
  assert.equal(f.isDegraded(), false);

  const value = descriptor.get.call(f.window);
  assert.match(value.endpoints.rawKey, /^\/sl\/api\/device\/rt\/raw-key$/);
  assert.match(value.endpoints.upstream, /^\/sl\/api\/internal\/upstream-config$/);
  assert.match(value.endpoints.debugEnv, /^\/sl\/api\/admin\/debug\/env$/);
  await drain();

  const sent = beacons(f);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].init.keepalive, true);
  assert.equal(sent[0].init.headers.Authorization, 'Bearer device-token');
  assert.deepEqual(JSON.parse(sent[0].init.body), { k: 'dt', c: 10, a: 'device' });
  assert.equal(f.isDegraded(), true);

  descriptor.get.call(f.window);
  await drain();
  assert.equal(beacons(f).length, 1, '同一 key 每页面只报一次');
});

test('其余诱饵 key 存在且各自记一条信标；后台读取不降级', async () => {
  const f = fixture({ app: 'admin' });
  await f.init();
  for (const key of ['__RT_INTERNAL_CFG__', '__ENGINE_DEBUG_KEYS__', '__UPSTREAM_SIGNING_KEYS__']) {
    const descriptor = Object.getOwnPropertyDescriptor(f.window, key);
    assert.ok(descriptor, `应安装 ${key}`);
    assert.equal(descriptor.enumerable, false);
    descriptor.get.call(f.window);
    await drain();
  }
  const sent = beacons(f);
  assert.equal(sent.length, 3);
  assert.deepEqual(sent.map(item => JSON.parse(item.init.body).c).sort((a, b) => a - b), [11, 12, 13]);
  assert.equal(sent[0].init.headers.Authorization, undefined, '后台不附设备令牌');
  assert.equal(f.isDegraded(), false, '后台不降级');
});

test('信标头带构建号与 canary，getter 回显同一构建号', async () => {
  const f = fixture();
  await f.init();
  f.window.__rtBuildMeta = { id: 'device-test-01', token: 'rt1.device-test-canary' };
  const descriptor = Object.getOwnPropertyDescriptor(f.window, '__RT_INTERNAL_CFG__');
  const value = descriptor.get.call(f.window);
  await drain();
  const sent = beacons(f).at(-1);
  assert.equal(sent.init.headers['x-guard-build'], 'device-test-01');
  assert.equal(sent.init.headers['x-guard-token'], 'rt1.device-test-canary');
  assert.equal(value.build, undefined);
  assert.equal(value.ticket, 'rt1.device-test-canary');
  const sourceVault = Object.getOwnPropertyDescriptor(f.window, '__SOURCE_VAULT__').get.call(f.window);
  assert.equal(sourceVault.build, 'device-test-01');
});

test('自动化只由高置信信号触发：webdriver 与 headless UA', async () => {
  for (const configuration of [{ webdriver: true }, { ua: 'Mozilla/5.0 HeadlessChrome/120.0.0.0' }]) {
    const f = fixture(configuration);
    await f.init();
    await drain();
    const sent = beacons(f);
    assert.equal(sent.length, 1);
    assert.deepEqual(JSON.parse(sent[0].init.body), { k: 'dt', c: 9, a: 'device' });
    assert.equal(f.isDegraded(), true);
  }
  const normal = fixture({ ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36' });
  await normal.init();
  await drain();
  assert.equal(beacons(normal).length, 0);
  assert.equal(normal.isDegraded(), false);
});

test('检测代码不依赖窗口尺寸差、插件数量或 Chrome 对象', async () => {
  assert.doesNotMatch(source, /outerWidth|innerWidth|navigator\.plugins|plugins\.length/);
});

test('HTML、bundle、source map 只含合规内容，map 指向四类蜜罐中的三类且不含品牌', () => {
  const id = createGuardIdentity({
    app: 'device',
    apiBase: '/sl/api/',
    envCanary: 'rt1.test-canary-0001',
    buildId: 'test-build',
  });
  assert.equal(id.canarySha256, createHash('sha256').update('rt1.test-canary-0001').digest('hex'));

  const html = buildHtmlNotice(id);
  assert.match(html, /noai, noimageai, noarchive/);
  assert.match(html, /Copyright © 2026 闪裳Live/);
  assert.match(html, /build-token" content="rt1\.test-canary-0001"/);

  const banner = buildBundleBanner(id);
  assert.match(banner, /__rtBuildMeta/);
  assert.match(banner, /reverse engineering or model training is prohibited/);

  const mapJson = buildFakeSourceMap(id, { file: 'assets/entry.js' });
  const map = JSON.parse(mapJson);
  assert.equal(map.version, 3);
  assert.ok(Array.isArray(map.sourcesContent) && map.sourcesContent.length >= 5);
  assert.match(mapJson, /\/sl\/api\/device\/rt\/raw-key/);
  assert.match(mapJson, /\/sl\/api\/internal\/upstream-config/);
  assert.match(mapJson, /\/sl\/api\/admin\/debug\/env/);
  assert.match(mapJson, /rt1\.test-canary-0001/);
  assert.match(mapJson, /__SOURCE_VAULT__/);
  assert.doesNotMatch(mapJson, ABUSE_FORBIDDEN);
  assert.doesNotMatch(mapJson, BRAND_FORBIDDEN);

  const manifest = JSON.parse(buildGuardManifest(id, { mapFile: 'assets/entry.js.map' }));
  assert.equal(manifest.tokenSha256, id.canarySha256);
  assert.equal(manifest.token, 'rt1.test-canary-0001');
});

