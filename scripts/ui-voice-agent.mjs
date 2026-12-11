import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeApp } from '../apps/server/test/helpers.js';
import { sha256 } from '../apps/server/src/lib/tokens.js';
import { encodeWav } from '../apps/server/src/agent/wav.ts';
import { openDeviceSettings, sdk } from './tryon-display-fixture.mjs';

const isolatedSdk = [
  ['XmaxRealtimeVideoView', 'RtVideoView'], ['XmaxConfiguration', 'RtConfiguration'],
  ['XmaxEnvironment', 'RtEnvironment'], ['XmaxLoggerOption', 'RtLoggerOption'], ['XmaxClient', 'RtClient'],
].reduce((code, [from, to]) => code.replaceAll(from, to), sdk);
const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'spec/changes/voice-agent-pilot/screens');
const logs = path.join(root, 'logs');
await mkdir(output, { recursive: true }); await mkdir(logs, { recursive: true });
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const { createServer } = await import(pathToFileURL(path.join(root, 'apps/device/node_modules/vite/dist/node/index.js')).href);
const vite = await createServer({ root: path.join(root, 'apps/device'),
  configFile: path.join(root, 'apps/device/vite.config.js'), server: { host: '127.0.0.1', port: 0, strictPort: true } });
await vite.listen();
const base = vite.resolvedUrls.local[0];
const pcm = Buffer.alloc(32000);
for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 16000 * Math.PI * 440) * 6000), i * 2);
const wavPath = path.join(logs, 'voice-ui-input.wav');
await writeFile(wavPath, encodeWav(pcm));
const browser = await chromium.launch({ headless: true, args: [
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  `--use-file-for-fake-audio-capture=${wavPath}`, '--autoplay-policy=no-user-gesture-required',
] });
const pictures = await readFile(path.join(root, 'apps/device/src/assets/home-photos/female.jpg'));
const results = [];

async function fixture(viewport) {
  const h = await makeApp({ env: { VOICE_AGENT_DEVICE_IDS: '1', VOICE_AGENT_DEV_TEXT: '1' } });
  h.db.prepare("INSERT INTO account(id,role,username,password_hash,status,created_at,updated_at) VALUES(100,'merchant','voice-ui','x','approved',?,?)").run(h.now(), h.now());
  h.db.prepare("INSERT INTO merchant(account_id,brand_name,shop_location,balance_milli) VALUES(100,'测试门店','二楼201',1000000)").run();
  const token = 'voice-ui-device-token';
  h.db.prepare("INSERT INTO device(id,code,secret_hash,status,created_at,merchant_id) VALUES(1,'VOICEUI1',?,'bound',?,100)").run(sha256(token), h.now());
  for (let i = 1; i <= 18; i++) h.db.prepare(`INSERT INTO garment
    (id,merchant_id,title,gender,set_type,category_id,color_id,image_key,xmax_url,status,available_at,created_at,updated_at)
    VALUES(?,100,?,?,'suit',1,19,'voice-ui.jpg','https://example.invalid/voice-ui.jpg','ready',?,?,?)`)
    .run(i, `搭配 ${i}`, i <= 12 ? 'female' : 'male', h.now(), h.now(), h.now());
  const context = await browser.newContext({ viewport, permissions: ['camera', 'microphone'] });
  await context.addInitScript(({ token, image }) => {
    localStorage.setItem('shanshang.device', JSON.stringify({ code: 'VOICEUI1', token }));
    window.sdkAudit = { mode: 'early', landscape: false, connections: 0, disconnects: 0,
      sets: [], frames: [], options: [], resources: [], inputs: [] };
    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (constraints.video === false) return capture(constraints);
      const canvas = document.createElement('canvas'), photo = new Image();
      photo.src = image; await photo.decode();
      canvas.width = 720; canvas.height = 1280;
      const ctx = canvas.getContext('2d');
      const draw = () => { ctx.fillStyle = '#ecefed'; ctx.fillRect(0, 0, 720, 1280); ctx.drawImage(photo, 0, 100, 720, 1080); };
      draw();
      const stream = canvas.captureStream(24), timer = setInterval(draw, 40);
      stream.getVideoTracks()[0].addEventListener('ended', () => clearInterval(timer));
      return stream;
    };
  }, { token, image: `data:image/jpeg;base64,${pictures.toString('base64')}` });
  const page = await context.newPage();
  const errors = [], turns = [], acks = [];
  let allowed = false, snapshotUploads = 0;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== new URL(base).origin) return route.abort();
    if (/\/@xmaxai_web-sdk\.js$/.test(url.pathname)) return route.fulfill({ contentType: 'text/javascript', body: isolatedSdk });
    if (/\/(?:agora-rtc-sdk-ng|trtc-sdk-v5)\.js$/.test(url.pathname)) return route.fulfill({ contentType: 'text/javascript', body: 'export default {};' });
    const endpoint = url.pathname.split('/api/')[1];
    if (!endpoint) return route.continue();
    if (endpoint.startsWith('media/')) return route.fulfill({ contentType: 'image/jpeg', body: pictures });
    if (endpoint === 'device/rt-token') return route.fulfill({ json: { token: 'isolated-key' } });
    if (endpoint.includes('/prepare-ref')) return route.fulfill({ json: { renderRef: '' } });
    if (endpoint === 'device/snapshots') snapshotUploads++;
    if (endpoint === 'device/agent/turns') { h.advance(11000); turns.push(req.postDataBuffer()); }
    if (endpoint.endsWith('/ack')) acks.push(req.postDataJSON());
    const response = await h.app.inject({ method: req.method(), url: '/api/' + endpoint,
      headers: req.headers(), payload: req.postDataBuffer() ?? undefined });
    let body = response.rawPayload;
    if (endpoint === 'device/config' && !allowed) body = Buffer.from(JSON.stringify({
      ...response.json(), voiceAgent: { enabled: false, devTextInput: false, maxAudioSeconds: 15, maxTextLength: 200 },
    }));
    await route.fulfill({ status: response.statusCode, contentType: String(response.headers['content-type'] || 'application/json'), body });
  });
  await page.goto(new URL('?home=demo', base).href);
  await page.locator('.demo-home').waitFor();
  return { h, page, context, errors, acks, turns, enable() { allowed = true; },
    uploads: () => snapshotUploads, async close() { await context.close(); await h.close(); } };
}
async function screenshot(page, name, width) {
  await page.screenshot({ path: path.join(output, `${name}-${width}.png`), animations: 'disabled' });
}
async function idle(page) {
  await page.locator('.voice-agent[data-state="idle"]').waitFor({ timeout: 12000 });
}
async function say(f, text) {
  const previous = f.acks.length;
  await idle(f.page);
  await f.page.getByRole('textbox', { name: '语音测试文字' }).fill(text);
  await f.page.getByRole('button', { name: '发送语音测试文字' }).click();
  await f.page.waitForFunction(() => document.querySelector('.voice-agent')?.dataset.state !== 'idle');
  if (!text.includes('试穿')) {
    await idle(f.page);
    assert.ok(f.acks.length > previous, `${text} 必须有执行回报`);
  }
}
async function noOverlap(page) {
  const overlap = await page.evaluate(() => {
    const voice = document.querySelector('.voice-agent').getBoundingClientRect();
    return ['.tryon-rail', '.badge-qr'].some(selector => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      return voice.left < rect.right && voice.right > rect.left && voice.top < rect.bottom && voice.bottom > rect.top;
    });
  });
  assert.equal(overlap, false, '语音区域不遮挡试穿rail与拍留念');
}

try {
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }]) {
    const f = await fixture(viewport), p = f.page;
    try {
      await openDeviceSettings(p);
      const settings = p.getByRole('dialog', { name: '设备设置', exact: true });
      assert.equal(await settings.getByRole('switch').count(), 0);
      await screenshot(p, 'switch-hidden', viewport.width);
      await settings.getByRole('button', { name: '关闭', exact: true }).click();
      f.enable(); await p.evaluate(() => window.dispatchEvent(new Event('shanshang:sync-request')));
      await p.waitForFunction(() => JSON.parse(localStorage.getItem('shanshang.config.v1')).voiceAgent.enabled);
      await openDeviceSettings(p);
      const toggle = settings.getByRole('switch', { name: '语音助手（实验）' });
      assert.equal(await toggle.isChecked(), false); await screenshot(p, 'switch-visible', viewport.width);
      await toggle.check(); await settings.getByRole('button', { name: '关闭', exact: true }).click();
      await idle(p); await screenshot(p, 'widget', viewport.width);
      await say(f, '推荐女装'); assert.equal(await p.locator('.garment-card').count(), 6);
      assert.equal(f.acks.at(-1).status, 'completed');
      const firstBatch = await p.locator('.garment-card').evaluateAll(nodes => nodes.map(node => node.dataset.impressionGarment));
      await say(f, '换一批'); assert.equal(await p.locator('.garment-card').count(), 6);
      const secondBatch = await p.locator('.garment-card').evaluateAll(nodes => nodes.map(node => node.dataset.impressionGarment));
      assert.equal(firstBatch.some(id => secondBatch.includes(id)), false);
      await p.locator('.garment-add').nth(0).click();
      await p.locator('.garment-add').nth(1).click();
      await p.locator('.garment-add').nth(2).click();
      await say(f, `试穿 ${secondBatch[0]}`);
      await p.locator('.voice-confirm:not([hidden])').waitFor();
      assert.equal(await p.locator('.tryon').count(), 0);
      await screenshot(p, 'confirmation', viewport.width);
      await p.getByRole('button', { name: '开始试穿', exact: true }).click();
      await p.locator('.remote-ready').waitFor(); await idle(p);
      assert.equal(await p.locator('.tryon-thumb').count(), 3);
      await say(f, '下一件'); assert.equal(f.acks.at(-1).status, 'completed');
      await screenshot(p, 'tryon-switch', viewport.width); await noOverlap(p);
      await say(f, '下一件'); assert.equal(f.acks.at(-1).reason, 'THROTTLED');
      await p.waitForTimeout(5100);
      const mic = p.getByRole('button', { name: '语音助手', exact: true });
      await mic.hover(); await p.mouse.down();
      await p.locator('.voice-agent[data-state="recording"]').waitFor();
      await screenshot(p, 'recording', viewport.width);
      await p.waitForTimeout(600); await p.mouse.up(); await idle(p);
      assert.ok(f.turns.some(body => body.includes(Buffer.from('name="audio"')) && body.includes(Buffer.from('RIFF'))), '预录WAV经麦克风上传');
      await p.getByRole('button', { name: '结束试穿', exact: true }).click();
      await p.waitForFunction(() => !document.querySelector('.badge-qr').disabled);
      await say(f, '拍照'); await p.getByRole('dialog', { name: '扫码将保存您的试穿照片' }).waitFor();
      assert.equal(f.uploads(), 0); await screenshot(p, 'snapshot-confirm', viewport.width);
      await p.getByRole('dialog', { name: '扫码将保存您的试穿照片' }).getByRole('button', { name: '取消', exact: true }).click();
      await p.getByRole('button', { name: '移出第 1 件服饰' }).click();
      assert.equal(await p.locator('.tryon-thumb').count(), 2);
      await p.getByRole('button', { name: '清空列表', exact: true }).click();
      assert.equal(await p.locator('.tryon-thumb').count(), 0);
      await screenshot(p, 'wardrobe-cleared', viewport.width);
      assert.deepEqual(f.errors, []);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      results.push(`- ${viewport.width}×${viewport.height}：开关隐藏/显示、悬浮球、录音、推荐换批、确认进试穿、节流、快照仅确认、移出/清空全部通过。`);
      console.log(`PASS ${viewport.width}x${viewport.height}: ${f.turns.length} turns; no snapshot upload; no page errors`);
    } finally { await f.close(); }
  }
  await writeFile(path.join(root, 'spec/changes/voice-agent-pilot/screens.md'),
    `# 语音智能体界面验收\n\n运行命令：\`python scripts/manage.py voice-ui-check\`。\n\n内存数据库、mock Provider、开发态文字和预录 WAV；不调用付费服务。试穿视频由隔离 SDK 模拟，不能证明真实云端换衣效果。\n\n${results.join('\n')}\n\n截图目录：\`${output}\`。\n`, 'utf8');
} finally { await browser.close(); await vite.close(); await rm(wavPath, { force: true }); }
