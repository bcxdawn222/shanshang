import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
try {
  const page = await browser.newPage({ permissions: ['camera'] });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(base).origin || url.pathname.includes('/api/')) return route.abort();
    if (url.pathname === '/__camera_probe__')
      return route.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' });
    return route.continue();
  });
  await page.goto(new URL('/__camera_probe__', base).href);
  await page.evaluate(async () => {
    await (await import('/src/views/xmaxSession.ts')).preloadXmaxSdk();
  });
  const result = await page.evaluate(async () => {
    const { default: agora } = await import('/node_modules/.vite/deps/agora-rtc-sdk-ng.js');
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 720 }, height: { ideal: 1280 }, frameRate: { ideal: 24 } }, audio: false,
    });
    const original = stream.getVideoTracks()[0], before = original.getSettings(), calls = [];
    const native = MediaStreamTrack.prototype.applyConstraints;
    MediaStreamTrack.prototype.applyConstraints = async function (constraints) {
      calls.push({ constraints, sameSource: this.getSettings().deviceId === before.deviceId });
      return native.call(this, constraints);
    };
    const video = document.createElement('video');
    video.muted = true; video.srcObject = stream; document.body.append(video); await video.play();
    const sender = agora.createCustomVideoTrack({ mediaStreamTrack: original.clone() });
    for (const [width, height] of [[720, 1280], [360, 640]]) {
      await sender.setEncoderConfiguration({ width, height, frameRate: 24, bitrateMin: 1000, bitrateMax: 3000 });
    }
    const after = original.getSettings();
    sender.close();
    stream.getTracks().forEach(track => track.stop());
    return { calls, before, after };
  });
  fs.writeFileSync(path.join(root, 'logs/camera-constraints-probe.json'), JSON.stringify(result, null, 2));
  assert.ok(result.calls.some(call => call.sameSource), '必须真实捕获SDK对相机同源轨道施加约束');
  console.log('已复现Agora外部相机轨道编码配置会调用原始相机同源轨道applyConstraints：', JSON.stringify(result));
} finally { await browser.close(); }
