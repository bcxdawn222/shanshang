import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import { businessObfuscator } from '../packages/shared/viteObfuscator.mjs';
import { checkAllTextChunks } from './ai-guard-assets-check.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = name => readFile(path.join(root, 'apps/device/src', name), 'utf8');
const drain = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); };
class Element extends EventTarget {
  constructor(tag = 'div') { super(); this.tagName = tag; this.children = []; this.dataset = {}; this.attrs = {}; this.hidden = false; this.isConnected = true; this.textContent = ''; this.style = {}; }
  setAttribute(key, value) { this.attrs[key] = value; }
  append(...items) { this.children.push(...items.flat().filter(x => x != null)); }
  replaceChildren(...items) { this.children = []; this.append(...items); }
  remove() { this.isConnected = false; }
  focus() {}
  querySelector() { return null; }
}
const h = (tag, attrs = {}, ...children) => {
  const el = new Element(tag); Object.assign(el, attrs); el.append(...children); return el;
};
const button = (content, tap) => { const el = h('button', {}, content); el.tap = tap; return el; };
function environment() {
  const window = new EventTarget(), document = new EventTarget(), timers = new Map();
  document.body = new Element('body'); document.visibilityState = 'visible'; document.querySelector = () => null;
  document.createElement = tag => new Element(tag);
  const store = new Map();
  let serial = 0;
  return { window, document, timers, localStorage: { getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) },
    setTimeout(callback, delay) { const id = ++serial; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval(callback, delay) { const id = ++serial; timers.set(id, { callback, delay, interval: true }); return id; },
    clearInterval(id) { timers.delete(id); } };
}
async function modules(stubs = {}, globals = {}) {
  const env = { ...environment(), Blob, FormData, Response, TextDecoder, TextEncoder, URL, URLSearchParams,
    AbortController, Event, EventTarget, DOMException, Float32Array, DataView, Uint8Array,
    console, ...globals };
  const context = vm.createContext(env), cache = new Map();
  async function load(filename) {
    if (cache.has(filename)) return cache.get(filename);
    let text = await source(filename);
    if (filename.endsWith('.ts')) text = stripTypeScriptTypes(text, { mode: 'transform', sourceMap: false });
    const module = new vm.SourceTextModule(text, { context, identifier: filename,
      initializeImportMeta(meta) { meta.env = { BASE_URL: '/', VITE_DEVICE_API_BASE: '/api/', VITE_PRODUCT_EDITION: 'collaboration' }; },
      importModuleDynamically: async spec => {
        const imported = await resolve(spec, filename);
        if (imported.status === 'unlinked') await imported.link(linker);
        if (imported.status === 'linked') await imported.evaluate();
        return imported;
      } });
    cache.set(filename, module);
    await module.link((spec, parent) => resolve(spec, parent.identifier));
    return module;
  }
  async function resolve(spec, parent) {
    if (Object.hasOwn(stubs, spec) || spec.endsWith('.css')) {
      const value = stubs[spec] ?? {};
      const key = `stub:${spec}`;
      if (!cache.has(key)) cache.set(key, new vm.SyntheticModule(Object.keys(value), function () {
        for (const [name, item] of Object.entries(value)) this.setExport(name, item);
      }, { context, identifier: key }));
      return cache.get(key);
    }
    return load(path.posix.normalize(path.posix.join(path.posix.dirname(parent), spec)));
  }
  const linker = (spec, parent) => resolve(spec, parent.identifier);
  return { env, async get(filename) { const m = await load(filename); await m.evaluate(); return m.namespace; } };
}
function modals() {
  const opened = [];
  return { opened, glassModal(options) {
    const el = h('dialog', {}, options.children);
    let visible = false;
    const value = { el, options, open() { visible = true; opened.push(value); }, close() { visible = false; }, isOpen: () => visible };
    return value;
  } };
}
const turnId = `at_${'t'.repeat(22)}`, commandId = `ac_${'c'.repeat(22)}`;
const command = (tool, args, generation = 0) => ({ turnId, commandId, tool, args, generation });
const page = { page: 'home', visibleGarmentIds: [1, 2], occasionKeys: [], feelingKeys: [] };

test('WAV 标准头逐字节、PCM 饱和、16k/48k 重采样与15秒边界', async () => {
  const f = await modules(), audio = await f.get('voice/voiceSession.ts');
  const bytes = Buffer.from(await audio.encodeWav(new Float32Array([-2, -1, -.5, 0, .5, 1, 2])).arrayBuffer());
  assert.equal(bytes.subarray(0, 44).toString('hex'),
    '524946463200000057415645666d74201000000001000100803e0000007d000002001000646174610e000000');
  assert.deepEqual([...Array(7)].map((_, i) => bytes.readInt16LE(44 + i * 2)), [-32768, -32768, -16384, 0, 16384, 32767, 32767]);
  for (const rate of [16000, 44100, 48000]) {
    const samples = new Float32Array(rate * 15);
    const wav = Buffer.from(await audio.encodeWav(samples, rate).arrayBuffer());
    assert.equal(wav.length, 480044); assert.equal(wav.readUInt32LE(4), wav.length - 8);
    assert.equal(wav.readUInt32LE(40), 480000);
  }
  assert.deepEqual([...audio.resampleMono(new Float32Array([0, 1, 2, 3, 4, 5]), 48000)], [0, 3]);
});

test('独立音轨、采样率回退、短录音丢弃、15s自动停、半双工和释放', async () => {
  const env = environment(), tracks = [], recordings = [], states = [], requests = [];
  let nativeRate = false, processor, played;
  class Context {
    constructor(options) { if (options) throw new Error('sample rate unsupported'); nativeRate = true; this.sampleRate = 48000; this.destination = {}; }
    resume() { return Promise.resolve(); } close() { return Promise.resolve(); }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createScriptProcessor() { processor = { connect() {}, disconnect() {}, onaudioprocess: null }; return processor; }
    createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
  }
  class Audio {
    constructor() { played = this; }
    play() { return Promise.resolve(); } pause() {}
  }
  const f = await modules({}, { ...env, AudioContext: Context, Audio, navigator: { mediaDevices: {
    async getUserMedia(value) { requests.push(value); const track = { stopped: 0, stop() { this.stopped++; } }; tracks.push(track); return { getTracks: () => [track] }; },
  } } });
  const { VoiceSession } = await f.get('voice/voiceSession.ts');
  const session = new VoiceSession({ onState: state => states.push(state), onAudio: blob => recordings.push(blob) });
  await session.start(); assert.equal(nativeRate, true); assert.equal(requests[0].video, false);
  processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(100) } });
  assert.equal(session.stop(), null);
  await session.start();
  for (let i = 0; i < 180; i++) processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(4096) } });
  assert.equal(recordings[0].size, 480044);
  const speech = session.play(new Blob(['audio']));
  assert.equal(await session.start(), false);
  played.onended(); await drain();
  assert.equal(await session.start(), false); assert.equal(states.at(-1), 'cooling');
  const tail = [...env.timers.values()].find(timer => timer.delay === 300); tail.callback(); await speech;
  assert.equal(session.busy, false);
  const idle = [...env.timers.values()].find(timer => timer.delay === 30000); idle.callback();
  assert.equal(tracks[0].stopped, 1);
  await session.start(); env.document.visibilityState = 'hidden'; env.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(tracks[1].stopped, 1); session.destroy(); assert.equal(env.timers.size, 0);
});

test('SSE跨块UTF-8、CRLF、心跳、结束顺序与重复拒绝', async () => {
  const f = await modules(), api = await f.get('voice/agentApi.ts');
  const raw = `: ping\r\n\r\nevent: transcript\r\ndata: ${JSON.stringify({ turnId, text: '女装' })}\r\n\r\n`
    + `event: text\ndata: ${JSON.stringify({ turnId, delta: '你好' })}\n\n`
    + `event: done\ndata: ${JSON.stringify({ turnId, status: 'completed', budget: 'ok', speech: false, replay: false })}\n\n`;
  const bytes = new TextEncoder().encode(raw), received = [];
  const stream = new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); } });
  await api.readAgentEvents(stream, event => received.push(event));
  assert.deepEqual(received.map(event => event.type), ['transcript', 'text', 'done']);
  assert.equal(received[0].text, '女装');
  await assert.rejects(api.readAgentEvents(new Response(raw + raw).body, () => {}), /结束后/);
  await assert.rejects(api.readAgentEvents(new Response(': ping\n\n').body, () => {}), /完整结束/);
});

test('Bearer准备层保持原请求语义，403通知与503统一提示，204无播报', async () => {
  const env = environment(), calls = []; let response = new Response(null, { status: 204 }), denied = 0;
  env.window.addEventListener('shanshang:device-access-denied', () => denied++);
  const fetch = async (url, init) => { calls.push({ url, init }); return response; };
  const f = await modules({}, { ...env, fetch }), core = await f.get('api.js');
  core.setToken('device-token');
  response = new Response('{}');
  await core.request('a', { method: 'POST', token: null });
  assert.deepEqual(Object.keys(calls.at(-1).init.headers), []);
  assert.equal(calls.at(-1).init.body, undefined);
  const form = new FormData(); await core.request('a', { method: 'POST', form });
  assert.equal(calls.at(-1).init.body, form); assert.equal(calls.at(-1).init.headers['Content-Type'], undefined);
  assert.equal(calls.at(-1).init.headers.Authorization, 'Bearer device-token');
  assert.ok([...env.timers.values()].every(timer => timer.delay === 20000));
  const api = (await f.get('voice/agentApi.ts')).createAgentApi(fetch);
  response = new Response(JSON.stringify({ error: { code: 'DEVICE_NOT_BOUND' } }), { status: 403 });
  await assert.rejects(api.speech(turnId), error => error.code === 'DEVICE_NOT_BOUND'); assert.equal(denied, 1);
  response = new Response(JSON.stringify({ success: false, code: 503 }), { status: 503 });
  await assert.rejects(api.speech(turnId), error => error.code === 'ENGINE_BUSY' && /暂时不可用/.test(error.message));
  response = new Response(null, { status: 204 }); assert.equal(await api.speech(turnId), null);
  assert.equal(calls.at(-1).init.body, undefined); assert.equal(calls.at(-1).init.headers['Content-Type'], undefined);
});

test('配置关闭缺省与上限、开关默认关闭且保存后通知', async () => {
  const f = await modules({ '../../../packages/shared/src/consumer.ts': {
    DEFAULT_CHARACTER_SECONDS: 20, MAX_CHARACTER_SECONDS: 60, isCharacterSeconds: () => true,
  } });
  const config = await f.get('config.js'), controls = await f.get('voice/controls.ts');
  assert.equal(config.setDeviceConfig({ voiceAgent: { enabled: 'true', devTextInput: true } }).voiceAgent.enabled, false);
  const value = config.setDeviceConfig({ voiceAgent: { enabled: true, maxAudioSeconds: 99, maxTextLength: 9, devTextInput: true } }).voiceAgent;
  assert.equal(value.maxAudioSeconds, 15); assert.equal(value.maxTextLength, 9); assert.equal(value.devTextInput, true);
  assert.equal(controls.voicePreferenceEnabled(), false);
  let changes = 0; f.env.window.addEventListener('shanshang:voice-preference', () => changes++);
  controls.saveVoicePreference(true); assert.equal(controls.voicePreferenceEnabled(), true); assert.equal(changes, 1);
});

async function toolFixture() {
  const modal = modals(), calls = { recommended: [], entered: [] };
  const f = await modules({
    '../garments.js': { loadGarments: async () => [{ id: 1, title: '衣服' }, { id: 2, title: '另一件' }] },
    '../fun.js': { loadFunConfig: async () => ({ recommendOptions: { occasions: [], feelings: [] } }) },
    '../dom.js': { h, button }, '../glass.js': { glassModal: modal.glassModal },
    '../views/recommend.js': { recommendControlled: async (...args) => { calls.recommended.push(args); return true; } },
    '../views/browse.js': { enterHomeTryon: (...args) => calls.entered.push(args) },
  });
  const tools = await f.get('voice/agentTools.ts'), controls = await f.get('voice/controls.ts');
  let now = 0, context = page;
  return { ...f, ...modal, calls, controls, tools, create() { return tools.createAgentTools({
    nav: {}, context: async () => context, now: () => now,
  }); }, context: value => { context = value; }, time: value => { now = value; } };
}

test('V-03 25/32字符键、非法参数、过期代次与V-05推荐直接completed', async () => {
  const f = await toolFixture(), tools = f.create(), acks = [];
  const report = async ack => acks.push(ack);
  for (const length of [25, 32]) {
    const key = 'a'.repeat(length);
    assert.ok(f.tools.parseTool(command('recommend_garments', { gender: 'female', refresh: false, occasion: key }),
      { ...page, occasionKeys: [key] }));
  }
  assert.equal(f.tools.parseTool(command('recommend_garments', { gender: 'female', refresh: false, extra: 1 }), page), null);
  await tools.execute(command('recommend_garments', { gender: 'female', refresh: false }), report);
  assert.deepEqual(acks.map(ack => ack.status), ['completed']);
  f.controls.advanceGeneration(); await tools.execute(command('try_on_garment', { garmentId: 1 }), report);
  assert.equal(acks.at(-1).reason, 'STALE_GENERATION');
  tools.destroy();
});

test('V-01首页确认前不进入、取消/超时关闭、确认完整交接；4.9s节流与preview快照', async () => {
  const f = await toolFixture(), tools = f.create(), acks = [], report = async ack => acks.push(ack);
  const pending = tools.execute(command('try_on_garment', { garmentId: 1 }), report); await drain();
  assert.equal(acks[0].status, 'confirmed_pending'); assert.equal(f.calls.entered.length, 0);
  f.opened.at(-1).options.children.children[1].tap(); await pending;
  assert.equal(f.calls.entered.length, 1); assert.equal(acks.at(-1).status, 'completed');
  const expired = tools.execute(command('try_on_garment', { garmentId: 1 }), report); await drain();
  [...f.env.timers.values()].find(timer => timer.delay === 15000).callback(); await expired;
  assert.equal(acks.at(-1).reason, 'CONFIRM_TIMEOUT');
  const cancelled = tools.execute(command('try_on_garment', { garmentId: 1 }), report); await drain();
  tools.cancel(); await cancelled; assert.equal(acks.at(-1).reason, 'USER_CANCELLED');
  let selected = 0, snapshots = 0;
  f.controls.registerTryonControl({
    context: () => ({ currentGarmentId: 1, visibleGarmentIds: [1, 2], canSnapshot: true, isBusy: false }),
    select: () => { selected++; return { status: 'accepted', completed: Promise.resolve('completed') }; },
    openSnapshot: () => { snapshots++; return true; },
  });
  f.context({ ...page, page: 'tryon', tryon: { currentGarmentId: 1, canSnapshot: true } });
  await tools.execute(command('tryon_step', { direction: 'next' }), report);
  f.time(4900); await tools.execute(command('tryon_step', { direction: 'next' }), report);
  assert.equal(acks.at(-1).reason, 'THROTTLED'); assert.equal(selected, 1);
  f.time(5000); await tools.execute(command('tryon_step', { direction: 'next' }), report); assert.equal(selected, 2);
  await tools.execute(command('take_snapshot', {}), report);
  assert.equal(snapshots, 1); assert.equal(acks.at(-1).status, 'confirmed_pending');
  tools.destroy();
});

test('browse受控入口传完整warmup/wardrobe/sequence，移出和清空可执行', async () => {
  let args, pushed; const wardrobe = { ids: new Set([2]), add(id) { this.ids.add(id); }, has(id) { return this.ids.has(id); },
    remove(id) { this.ids.delete(id); }, clear() { this.ids.clear(); } }, prepared = {};
  const f = await modules({
    '../api.js': { mediaUrl: x => x }, '../dom.js': { h, button }, '../events.js': { createBrandDwell() {}, trackEvent() {} },
    '../impressions.ts': { markGarment: x => x, trackGarmentClick() {} }, '../garments.js': { isBanquet() {}, loadGarments() {} },
    './layout.js': { failure() {}, loading() {}, pageShell() {} }, './tryon.js': { tryonEntry(...value) { args = value; return {}; } },
    './xmaxSession.ts': { preloadXmaxSdk() {} }, 'lucide': { ChevronDown: {}, createElement() {} },
    './cameraWarmup.ts': { createCameraWarmup() {} }, './tryonWardrobe.ts': { createTryonWardrobe() {} },
    './flashList.js': { createFlashList() {} },
  });
  const { enterGarmentTryon } = await f.get('views/browse.js');
  enterGarmentTryon({ push: entry => { pushed = entry; } }, [{ id: 1 }, { id: 2 }], 1,
    { sourceKey: 'ai', wardrobe, warmup: { take: () => prepared }, sequence: true });
  assert.ok(pushed); assert.equal(args[3], prepared); assert.equal(args[4], wardrobe); assert.equal(args[5], true);
  assert.deepEqual(args[0].map(g => g.id), [1, 2]);
  args[4].remove(1); args[4].clear(); assert.equal(wardrobe.ids.size, 0);
});

test('推荐省略场合/感觉生成6件，换一批保持会话去重与ai_recommend', async () => {
  const garments = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, gender: 'female', merchantId: 1 }));
  const events = [], entries = [], batches = [];
  const shared = await import('../packages/shared/src/index.js');
  const f = await modules({
    '@shanshang/shared': shared, '../dom.js': { button, h, toast() {} },
    '../events.js': { trackEvent: (...args) => events.push(args) },
    '../fun.js': { todayStr: () => '2026-11-28', loadFunConfig: async () => ({ recommendOptions: { occasions: [], feelings: [] } }) },
    '../garments.js': { loadGarments: async () => garments }, '../session.js': { getDeviceSessionId: () => 'one' },
    './browse.js': { garmentGrid: items => { batches.push(items); return h('div'); } },
    './funKit.js': { GENDER_OPTIONS: [], SHORT_TEXT: '', genderLabel: () => '女装', isShort: () => false, pickGrid() {}, runAsync() {} },
    './layout.js': { pageShell: () => h('div') },
  });
  const recommend = await f.get('views/recommend.js'), controls = await f.get('voice/controls.ts');
  const nav = { push(entry) { entries.push(entry); entry.render(h('main'), nav); } };
  await recommend.recommendControlled(nav, { gender: 'female', refresh: false });
  assert.equal(batches[0].length, 6);
  await recommend.recommendControlled(nav, { gender: 'female', refresh: true });
  assert.equal(entries.length, 1); assert.equal(batches[1].length, 6);
  assert.equal(batches[0].some(item => batches[1].includes(item)), false);
  assert.equal(events.filter(event => event[0] === 'ai_recommend').length, 2);
  assert.equal(controls.getRecommendControl().context().gender, 'female');
});

test('真实快照流preview有结果即可开确认层，未人工确认时零上传', async () => {
  const modal = modals(), calls = [];
  const video = { videoWidth: 640, videoHeight: 480, readyState: 3 };
  class Video { static [Symbol.hasInstance](value) { return value === video; } }
  const f = await modules({
    '../api.js': { errorMessage() {}, request: (...args) => calls.push(args) },
    '../dom.js': { h, button, toast() {} }, '../tap.js': { bindTap() {} },
    '../events.js': { trackEvent() {} }, '../glass.js': { glassModal: modal.glassModal },
  }, { HTMLVideoElement: Video });
  f.env.document.createElement = tag => tag === 'canvas'
    ? { getContext: () => ({ drawImage() {}, getImageData() { return {}; } }) } : h(tag);
  const { createSnapshotFlow } = await f.get('views/snapshot.js');
  const flow = createSnapshotFlow({ querySelector: name => name === 'video' ? video : null });
  assert.equal(flow.canSnapshot(), false); flow.complete({ id: 1 });
  assert.equal(flow.canSnapshot(), true); assert.equal(flow.isBusy(), false);
  assert.equal(flow.openConfirmation(), true); assert.equal(flow.isBusy(), true);
  assert.equal(flow.openConfirmation(), false); assert.equal(calls.length, 0);
  flow.dispose(); assert.equal(flow.canSnapshot(), false);
});

test('main生命周期覆盖开关、配置预算、跨日恢复、隐藏、解绑、身份变更和goIdle', async () => {
  const env = environment(), counters = { created: 0, updated: 0, destroyed: 0, idle: 0, generations: 0, aborts: 0 };
  let active = false, mode = 'bound', merchant = 1, config = { voiceAgent: { enabled: true, devTextInput: true } };
  let day = '2026-11-28';
  let currentConfig = config, idleCallback, syncOptions, lastWidgetOptions;
  const identity = { code: 'VOICE001', token: 'token' };
  env.localStorage.setItem('shanshang.voice-agent-enabled.v1', '1');
  env.document.getElementById = () => h('div');
  env.document.body.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  env.window.navigator = { onLine: true };
  const f = await modules({
    'disable-devtool': { default() {} },
    '../../../packages/shared/src/antiDevtool.ts': { initAntiDevtool() {} },
    './api.js': { API_BASE: '/api/', assertIdentityStorage() {}, clearIdentity() {}, errorMessage() {}, loadIdentity: () => identity,
      loadNativeIdentity: async () => null, logoSrc: () => '', saveIdentity() {}, setToken() {},
      request: async path => ({ status: 200, data: path === 'device/config' ? config :
        path === 'device/status' || path === 'device/heartbeat' ? { status: mode, merchantId: merchant, code: identity.code } : {} }) },
    './dom.js': { h, button }, './garments.js': { invalidateGarments() {}, loadGarments: async () => [] },
    './consumerApi.ts': { invalidateCatalog() {}, loadCatalog: async () => ({}) },
    './config.js': { setDeviceConfig: value => { currentConfig = value; return value; }, getDeviceConfig: () => currentConfig },
    './idle.js': { startIdleWatch: cb => { idleCallback = cb; return { reset() {} }; } },
    './playlist.js': { getPlaylist: () => ({ version: '1' }), refreshPlaylist: async () => {} },
    './deviceSync.ts': { createDeviceSync(options) { syncOptions = options;
      env.window.addEventListener('shanshang:navigation', () => { if (options.busy()) counters.aborts++; });
      return { cancel() {}, trigger: () => options.pull(new AbortController().signal) }; } },
    './diagnosticQueue.ts': { flushDiagnostics() {} }, './router.js': { createRouter: () => ({ clear() {}, reset() {}, push() { counters.idle++; } }) },
    './segments.js': { flushSegments() {} }, './events.js': { flushEvents() {} },
    './views/home.js': { homeEntry: {} }, './views/player.js': { isPlayerActive: () => false, playerEntry: {} },
    './views/tryon.js': { isTryonActive: () => false }, './views/consumerCatalog.ts': { isConsumerActive: () => false },
    './views/character.ts': { isCharacterActive: () => false }, './devicePerformance.ts': { collectDeviceRuntime: () => ({}) },
    './voice/VoiceAgentWidget.ts': { isVoiceActive: () => active, advanceGeneration: () => counters.generations++,
      createVoiceAgentWidget(options) { lastWidgetOptions = options; counters.created++;
        return { update() { counters.updated++; }, destroy() { counters.destroyed++; active = false; } }; } },
  }, { ...env, location: { origin: 'http://example.test' }, performance: { now: () => 0 },
    Intl: { DateTimeFormat: class { format() { return day; } } } });
  await f.get('main.js'); await drain(); assert.equal(counters.created, 1);
  active = true; env.window.dispatchEvent(new Event('shanshang:voice-activity'));
  assert.equal(syncOptions.busy(), true); assert.equal(counters.aborts, 1);
  idleCallback(); assert.equal(counters.idle, 0); active = false; idleCallback(); assert.equal(counters.idle, 1);
  const sync = async () => { await syncOptions.pull(new AbortController().signal); await drain(); };
  config = { voiceAgent: { enabled: false } }; await sync(); assert.equal(counters.destroyed, 1);
  config = { voiceAgent: { enabled: true } }; await sync(); assert.equal(counters.created, 2);
  env.localStorage.setItem('shanshang.voice-agent-enabled.v1', '0');
  env.window.dispatchEvent(new Event('shanshang:voice-preference')); await drain(); assert.equal(counters.destroyed, 2);
  env.localStorage.setItem('shanshang.voice-agent-enabled.v1', '1');
  env.window.dispatchEvent(new Event('shanshang:voice-preference')); await drain(); assert.equal(counters.created, 3);
  env.document.visibilityState = 'hidden'; env.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(counters.destroyed, 3);
  env.document.visibilityState = 'visible'; env.document.dispatchEvent(new Event('visibilitychange')); await drain();
  assert.equal(counters.created, 4);
  lastWidgetOptions.onExhausted(); assert.equal(counters.destroyed, 4); await sync(); assert.equal(counters.created, 4);
  day = '2026-11-29'; await sync(); assert.equal(counters.created, 5);
  merchant = 2;
  const heartbeat = [...env.timers.values()].find(timer => timer.interval && timer.delay === 10000);
  await heartbeat.callback(); await drain();
  assert.equal(counters.destroyed, 5); assert.equal(counters.created, 6);
  env.window.dispatchEvent(new Event('pagehide')); assert.equal(counters.destroyed, 6);
  mode = 'disabled';
  await heartbeat.callback(); await drain();
  assert.equal(syncOptions.enabled(), false);
});

test('真实同步控制器收到语音忙通知立即中止下载，恢复空闲后补同步', async () => {
  const env = environment();
  env.window.navigator = { onLine: true };
  env.window.setInterval = env.setInterval; env.window.clearInterval = env.clearInterval;
  const f = await modules({}, env), controls = await f.get('voice/controls.ts');
  const { createDeviceSync } = await f.get('deviceSync.ts');
  let signal, complete, pulls = 0;
  const sync = createDeviceSync({ enabled: () => true, busy: controls.isVoiceActive,
    push: async () => {}, pull: async value => {
      pulls++; signal = value; if (pulls === 1) await new Promise(resolve => { complete = resolve; });
    },
  }, env.window);
  env.window.addEventListener('shanshang:voice-activity', () => env.window.dispatchEvent(new Event('shanshang:navigation')));
  const pending = sync.trigger(); await drain();
  assert.equal(signal.aborted, false);
  controls.setVoiceActive(true); assert.equal(signal.aborted, true); complete(); await pending;
  assert.equal(sync.status().state, 'deferred');
  controls.setVoiceActive(false); await drain();
  assert.equal(pulls, 2); assert.equal(sync.status().state, 'idle'); sync.dispose();
});

test('悬浮球活跃每4秒重置待机，销毁清空定时器和自持会话', async () => {
  let options, instance, resets = 0, destroyed = 0, toolDestroyed = 0;
  class Session {
    busy = false;
    recording = false;
    constructor(value) { options = value; instance = this; }
    cancel() { this.busy = false; options.onState('idle'); }
    destroy() { destroyed++; }
  }
  const f = await modules({
    'lucide': { Mic: {}, Square: {}, Send: {}, createElement: () => h('svg') },
    '../dom.js': { h, button }, '../idle.js': { resetIdle: () => resets++ },
    '../randomId.ts': { randomUuid: () => 'test-turn' },
    './agentApi.ts': { AgentApiError: Error, createAgentApi: () => ({}) },
    './agentTools.ts': { currentPageContext: async () => page, createAgentTools: () => ({
      cancel() {}, destroy() { toolDestroyed++; },
    }) }, './voiceSession.ts': { VoiceSession: Session },
  }, { location: { search: '?home=demo' } });
  const controls = await f.get('voice/controls.ts');
  const { createVoiceAgentWidget } = await f.get('voice/VoiceAgentWidget.ts');
  const widget = createVoiceAgentWidget({ nav: {}, config: { maxAudioSeconds: 15, maxTextLength: 200, devTextInput: true }, onExhausted() {} });
  instance.busy = true; instance.recording = true; options.onState('recording');
  assert.equal(controls.isVoiceActive(), true);
  const interval = [...f.env.timers.values()].find(timer => timer.interval);
  assert.equal(interval.delay, 4000); const before = resets; interval.callback(); assert.equal(resets, before + 1);
  widget.destroy(); assert.equal(destroyed, 1); assert.equal(toolDestroyed, 1);
  assert.equal(controls.isVoiceActive(), false); assert.equal(f.env.timers.size, 0);
});

test('V-02真实懒加载chunk混淆前和全部文本扫描均阻止供应商泄露', async () => {
  const plugin = businessObfuscator({ appRoot: path.join(root, 'apps/device') });
  const previous = process.env.DISABLE_OBFUSCATION; process.env.DISABLE_OBFUSCATION = '1';
  const logs = path.join(root, 'logs'); await mkdir(logs, { recursive: true });
  const dir = await mkdtemp(path.join(logs, 'voice-negative-'));
  try {
    for (const name of ['dashscope', 'bailian', 'aliyuncs', 'cosyvoice', 'paraformer', 'qwen-turbo', 'openai_compat']) {
      assert.throws(() => plugin.generateBundle.handler({}, { 'assets/m-lazy.js': {
        type: 'chunk', code: `export const provider = "${name}";`, moduleIds: ['/src/voice/example.ts'],
      } }), /stealth-gate/);
      await writeFile(path.join(dir, 'm-lazy.js'), `export const provider="${name}";`);
      await assert.rejects(checkAllTextChunks(dir), /供应商/);
    }
    assert.throws(() => plugin.generateBundle.handler({}, { 'assets/m-lazy.js': {
      type: 'chunk', code: 'export const text = "virus";', moduleIds: ['/src/example.ts'],
    } }), /stealth-gate/);
    await writeFile(path.join(dir, 'm-lazy.js'), 'export const confirmation="开始试穿";');
    assert.equal(await checkAllTextChunks(dir), 1);
  } finally {
    if (previous === undefined) delete process.env.DISABLE_OBFUSCATION; else process.env.DISABLE_OBFUSCATION = previous;
    assert.equal(path.dirname(dir), logs); await rm(dir, { recursive: true, force: true });
  }
});

test('V-06买断版使用全新隔离目录构建后无语音模块及懒加载入口', { timeout: 240000 }, async () => {
  const logs = path.join(root, 'logs'); await mkdir(logs, { recursive: true });
  const dir = await mkdtemp(path.join(logs, 'voice-buyout-'));
  try {
    const result = spawnSync('python', ['scripts/manage.py', 'build', 'device'], { cwd: root,
      env: { ...process.env, PRODUCT_EDITION: 'buyout', FRONTEND_OUT_DIR: dir, DISABLE_OBFUSCATION: '1' }, encoding: 'utf8', timeout: 220000 });
    await writeFile(path.join(logs, 'voice-buyout-build.log'), `${result.stdout || ''}\n${result.stderr || ''}`);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    let count = 0;
    async function scan(directory) {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) await scan(file);
        else if (/\.(?:js|css|html|map)$/.test(entry.name)) {
          const text = await readFile(file, 'utf8'); count++;
          assert.doesNotMatch(text, /VoiceAgentWidget|voiceSession|voice-agent-enabled|device\/agent\/turns|voice-mic|语音助手（实验）/);
        }
      }
    }
    await scan(dir); assert.ok(count > 5);
    await checkAllTextChunks(dir);
  } finally { assert.equal(path.dirname(dir), logs); await rm(dir, { recursive: true, force: true }); }
});
