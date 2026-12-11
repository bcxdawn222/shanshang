import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';

const source = name => fs.readFileSync(new URL(`../apps/device/src/${name}`, import.meta.url), 'utf8');
const saved = { code: 'FIXED888', token: 'test-device-credential' };
const drain = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };

async function fixture({ existing = null, blocked = false, readOnly = false, rejected = false,
  loseWrites = false, failSave = false, confirm = false, native = null, nativeError = false } = {}) {
  const store = new Map(existing ? [['shanshang.device', JSON.stringify(existing)]] : []);
  let denyWrites = false;
  let authRejected = rejected;
  const localStorage = {
    getItem(key) { if (blocked) throw new Error('storage denied'); return store.get(key) ?? null; },
    setItem(key, value) {
      if (blocked || readOnly || denyWrites) throw new Error('storage denied');
      if (!loseWrites) store.set(key, value);
    },
    removeItem(key) { if (blocked) throw new Error('storage denied'); store.delete(key); },
  };
  const calls = { register: 0, status: 0, render: [], tokens: [], native: [] };
  let state = 'pending';
  const timers = [];
  const intervals = [];
  let timerId = 0;
  function node(tag, attrs = {}, ...children) {
    return { tag, attrs, children, append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; calls.render.push(items); } };
  }
  const nodes = { view: node('main'), brand: node('header') };
  const context = vm.createContext({
    localStorage, URL, AbortController, performance: { now: () => 0 },
    location: { origin: 'https://device.example.test', host: 'device.example.test' },
    window: { addEventListener() {}, confirm: () => confirm, ...(native || nativeError ? {
      MagicMirrorKiosk: { getShanshangIdentity: async previous => {
        calls.native.push(previous);
        if (nativeError) throw new Error('客户端身份文件暂时无法读取');
        return native;
      } },
    } : {}) },
    document: { getElementById: id => nodes[id], addEventListener() {}, visibilityState: 'visible',
      body: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } } },
    console: { warn() {} },
    setTimeout: (callback, delay) => {
      const id = ++timerId;
      timers.push({ id, callback, delay });
      return id;
    },
    clearTimeout: id => {
      const index = timers.findIndex(timer => timer.id === id);
      if (index >= 0) timers.splice(index, 1);
    },
    setInterval: (callback, delay) => {
      intervals.push({ callback, delay });
      return intervals.length;
    },
    fetch: async (url, init) => {
      const endpoint = String(url).split('/api/')[1];
      if (endpoint === 'device/register') {
        calls.register++;
        if (calls.register === 1 && failSave) denyWrites = true;
        const token = init.body ? JSON.parse(init.body).installationToken : saved.token;
        return { status: 201, json: async () => ({ ...saved, token }) };
      }
      if (endpoint === 'device/status') {
        calls.status++; calls.tokens.push(init.headers.Authorization);
        return { status: authRejected ? 401 : 200,
          json: async () => authRejected ? { error: { message: '设备凭证无效' } } :
            { code: saved.code, status: state } };
      }
      if (endpoint === 'device/heartbeat') {
        return { status: authRejected ? 401 : 200,
          json: async () => authRejected ? { error: { message: '设备凭证无效' } } :
            { ok: true, code: saved.code, status: state, background: 'white' } };
      }
      return { status: 200, json: async () => ({ items: [], background: 'black' }) };
    },
  });
  const api = new vm.SourceTextModule(source('api.js'), { context,
    initializeImportMeta(meta) { meta.env = { BASE_URL: '/mc/', VITE_DEVICE_API_BASE: '/api/' }; } });
  await api.link(() => { throw new Error('Unexpected import'); });
  await api.evaluate();
  const router = { clear() {}, reset() { calls.render.push('home'); } };
  const stubs = {
    'disable-devtool': { default: Object.assign(() => ({ success: true, reason: '' }), { md5: () => '' }) },
    '../../../packages/shared/src/antiDevtool.ts': { initAntiDevtool() {} },
    './dom.js': { h: node, button: (text, tap, cls) => ({ tag: 'button', text, tap, cls }) },
    './garments.js': { invalidateGarments() {}, loadGarments: async () => [] },
    './consumerApi.ts': { invalidateCatalog() {}, loadCatalog: async () => ({}) },
    './deviceSync.ts': { createDeviceSync: () => ({ trigger: async () => {}, cancel() {}, dispose() {} }) },
    './diagnosticQueue.ts': { flushDiagnostics: async () => {} },
    './config.js': {
      getDeviceConfig: () => ({}),
      setDeviceConfig: v => v,
      setDeviceDefaultLocale() {},
      setDeviceSizingEnabled() {},
    },
    './i18n.ts': {
      L: zh => zh,
      applyDeviceDefaultLocale() {},
      isEn: () => false,
      resetToDeviceDefaultLocale() {},
      toggleLocale() {},
    },
    './views/sizingSession.ts': { clearSizingSession() {} },
    './updateManager.ts': { startAutoUpdateWatch() {} },
    './idle.js': { startIdleWatch: () => ({ reset() {} }) },
    './playlist.js': { refreshPlaylist: async () => {}, getPlaylist: () => ({ version: '' }) },
    './router.js': { createRouter: () => router },
    './segments.js': { flushSegments: async () => {} },
    './events.js': { flushEvents: async () => {} },
    './views/home.js': { homeEntry: {} },
    './views/player.js': { playerEntry: {}, isPlayerActive: () => false },
    './views/tryon.js': { isTryonActive: () => false },
    './views/consumerCatalog.ts': { isConsumerActive: () => false },
    './views/character.ts': { isCharacterActive: () => false },
    './devicePerformance.ts': { collectDeviceRuntime: () => ({ state: 'idle' }) },
  };
  const main = new vm.SourceTextModule(source('main.js'), { context,
    initializeImportMeta(meta) { meta.env = { PROD: false, VITE_DEVTOOL_BYPASS_MD5: '' }; } });
  await main.link(async name => {
    if (name === './api.js') return api;
    const exports = name.endsWith('.css') ? {} : stubs[name];
    assert.ok(exports, `Unexpected import: ${name}`);
    const module = new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { context });
    await module.link(() => {}); return module;
  });
  await main.evaluate(); await drain();
  return { calls, store, api: api.namespace, nodes,
    state(value) { state = value; },
    authenticate() { authRejected = false; },
    allowWrites() { denyWrites = false; },
    async next() {
      const next = timers.shift();
      assert.ok(next, '应安排下次检查');
      await next.callback(); await drain();
    },
    async beat() {
      const hb = intervals[0];
      assert.ok(hb, '应启动 10 秒心跳');
      await hb.callback(); await drain();
    },
    text: () => JSON.stringify(nodes.view.children),
  };
}

test('已保存的设备刷新后保持原码，绑定和停用不会生成新设备', async () => {
  const f = await fixture({ existing: saved });
  assert.equal(f.calls.register, 0);
  assert.match(f.text(), /FIXED888/);
  f.state('bound'); await f.next();
  assert.ok(f.calls.render.includes('home'));
  f.state('disabled'); await f.next();
  assert.match(f.text(), /设备已停用/);
  assert.equal(f.calls.register, 0);
  assert.ok(f.calls.tokens.every(token => token === `Bearer ${saved.token}`));
});

test('页面运行时存储被清除，复用内存身份并恢复保存', async () => {
  const f = await fixture({ existing: saved });
  f.store.clear();
  await f.next();
  assert.equal(f.calls.register, 0, '不能产生另一台设备');
  assert.equal(JSON.parse(f.store.get('shanshang.device')).code, saved.code);
});

for (const options of [{ blocked: true }, { readOnly: true }, { loseWrites: true }]) {
  test(`存储不可持久化时先提示，不创建无凭证设备 ${JSON.stringify(options)}`, async () => {
    const f = await fixture(options);
    await f.next(); await f.next();
    assert.equal(f.calls.register, 0);
    assert.match(f.text(), /保存.*设备|设备.*保存/);
  });
}

test('401保留原码和凭证，多次重试也不自动登记新设备', async () => {
  const f = await fixture({ existing: saved, rejected: true });
  await f.next(); await f.next();
  assert.equal(f.calls.register, 0);
  assert.equal(f.api.loadIdentity().code, saved.code);
  assert.match(f.text(), /FIXED888/);
  assert.match(f.text(), /凭证/);
  f.authenticate(); f.state('bound'); await f.next();
  assert.ok(f.calls.render.includes('home'), '服务恢复后使用原身份进入首页');
  assert.equal(f.calls.register, 0);
});

test('首次注册成功但落盘失败，后续保存重试复用同一凭证', async () => {
  const f = await fixture({ failSave: true });
  await f.next(); await f.next();
  assert.equal(f.calls.register, 1, '失败期间不能重复注册');
  f.allowWrites(); await f.next();
  assert.equal(f.calls.register, 1);
  assert.equal(JSON.parse(f.store.get('shanshang.device')).code, saved.code);
  assert.match(f.text(), /FIXED888/);
});

for (const confirm of [false, true]) {
  test(`重新登记只有明确确认才执行：${confirm}`, async () => {
    const f = await fixture({ existing: saved, rejected: true, confirm });
    const reset = f.nodes.view.children[0].children.find(child => child?.text === '重新登记设备');
    assert.ok(reset);
    reset.tap();
    f.authenticate(); await f.next();
    assert.equal(f.calls.register, confirm ? 1 : 0);
    assert.equal(f.api.loadIdentity().code, saved.code);
  });
}

test('原网页身份交给外壳保存，本机存储清理后仍使用外壳身份', async () => {
  const native = { token: 'n'.repeat(43), shellCode: 'AABBCCDDEE' };
  const f = await fixture({ native, existing: saved });
  assert.equal(f.calls.native.length, 1);
  assert.equal(f.calls.native[0].token, saved.token);
  assert.equal(f.calls.register, 1);
  f.store.clear(); await f.next();
  assert.equal(f.calls.register, 1);
  assert.ok(f.calls.tokens.every(token => token === `Bearer ${native.token}`));
});

test('外壳持久身份不依赖浏览器存储；重开页面仍复用同一凭证', async () => {
  const native = { token: 'n'.repeat(43), shellCode: 'AABBCCDDEE' };
  for (let i = 0; i < 2; i++) {
    const f = await fixture({ native, blocked: true });
    f.state('bound'); await f.next();
    assert.equal(f.calls.register, 1);
    assert.ok(f.calls.render.includes('home'));
    assert.ok(f.calls.tokens.every(token => token === `Bearer ${native.token}`));
  }
});

test('客户端身份读取失败时提示，不静默切换为另一台网页设备', async () => {
  const f = await fixture({ nativeError: true });
  await f.next();
  assert.equal(f.calls.register, 0);
  assert.match(f.text(), /客户端身份/);
});

test('管理端开关停用设备后，10秒心跳立即锁定界面；重新开启后自动恢复', async () => {
  const f = await fixture({ existing: saved });
  f.state('bound'); await f.next();
  const homeCountBefore = f.calls.render.filter(x => x === 'home').length;
  assert.equal(homeCountBefore, 1);

  f.state('disabled'); await f.beat();
  assert.match(f.text(), /设备已停用/);

  f.state('bound'); await f.beat();
  assert.equal(f.calls.render.filter(x => x === 'home').length, 2);
});
