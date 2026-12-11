import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
assert.equal(new URL(base).hostname, '127.0.0.1');
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage(), diagnostics = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(base).origin) {
      errors.push(`unexpected origin: ${url.origin}`);
      return route.abort();
    }
    if (url.pathname === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' });
    if (url.pathname.endsWith('/api/device/tryon/error')) {
      diagnostics.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    }
    return route.continue();
  });
  await page.goto(base);
  await page.evaluate(async () => {
    localStorage.setItem('shanshang.device', JSON.stringify({ code: 'SOURCE_TEST', token: 'isolated-test' }));
    const { createCharacterRecording } = await import('/src/views/characterRecording.ts');
    const canvas = document.createElement('canvas');
    canvas.width = 480; canvas.height = 640;
    const ctx = canvas.getContext('2d');
    const draw = () => {
      ctx.fillStyle = '#fafafa'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#070707'; ctx.fillRect(Math.floor(performance.now() / 30) % canvas.width, 20, 30, 30);
    };
    draw();
    const stream = canvas.captureStream(24);
    const recording = createCharacterRecording(document.body, { id: () => 1, free: true, seconds: () => 20 },
      error => { throw error; });
    recording.setSource(stream.getVideoTracks()[0]);
    window.recordingTest = { canvas, stream, recording, timer: setInterval(draw, 40) };
  });
  const initial = page.waitForResponse(response => response.url().endsWith('/device/tryon/error')
    && response.request().postDataJSON().errorCode === 'RECORDING_SOURCE_FORMAT', { timeout: 5000 });
  await Promise.all([initial, page.evaluate(() => window.recordingTest.recording.start())]);
  assert.equal(diagnostics.find(row => row.errorCode === 'RECORDING_SOURCE_FORMAT').reasonCode,
    'WEBM_VP8_480x640', '支持VP8时优先使用及时输出分块的编码器');
  const resized = page.waitForResponse(response => response.url().endsWith('/device/tryon/error')
    && response.request().postDataJSON().errorCode === 'RECORDING_SOURCE_CHANGED', { timeout: 10000 });
  await page.evaluate(() => {
    window.recordingTest.canvas.width = 240;
    window.recordingTest.canvas.height = 320;
  });
  await resized.catch(async error => {
    console.error('录像尺寸变化未上报', diagnostics, await page.evaluate(() => ({
      canvas: [window.recordingTest.canvas.width, window.recordingTest.canvas.height],
      source: window.recordingTest.stream.getVideoTracks()[0].getSettings(),
      state: window.recordingTest.stream.getVideoTracks()[0].readyState,
    })));
    throw error;
  });
  assert.match(diagnostics.find(row => row.errorCode === 'RECORDING_SOURCE_CHANGED').reasonCode,
    /^(MP4|WEBM_VP8|WEBM)_240x320$/);
  await page.evaluate(async () => {
    const t = window.recordingTest;
    await t.recording.stop();
    t.recording.dispose();
  });
  const count = diagnostics.length;
  await page.waitForTimeout(1200);
  assert.equal(diagnostics.length, count, '停止录制后不继续采样或上报');
  const fallback = page.waitForResponse(response => response.url().endsWith('/device/tryon/error')
    && response.request().postDataJSON().errorCode === 'RECORDING_SOURCE_FORMAT', { timeout: 5000 });
  await Promise.all([fallback, page.evaluate(async () => {
    const { createCharacterRecording } = await import('/src/views/characterRecording.ts');
    const supported = MediaRecorder.isTypeSupported;
    try {
      MediaRecorder.isTypeSupported = type => !type.startsWith('video/webm') && supported.call(MediaRecorder, type);
      window.recordingTest.recording = createCharacterRecording(document.body, { id: () => 1, free: true, seconds: () => 20 },
        error => { throw error; });
    } finally { MediaRecorder.isTypeSupported = supported; }
    const t = window.recordingTest;
    t.recording.setSource(t.stream.getVideoTracks()[0]);
    await t.recording.start();
  })]);
  assert.match(diagnostics.filter(row => row.errorCode === 'RECORDING_SOURCE_FORMAT').at(-1).reasonCode,
    /^MP4_\d+x\d+$/, '不支持WebM时仍可使用真实MP4编码器');
  await page.evaluate(async () => {
    const t = window.recordingTest;
    await t.recording.stop();
    t.recording.dispose();
    clearInterval(t.timer);
    t.stream.getTracks().forEach(track => track.stop());
  });
  assert.deepEqual(errors, []);
  console.log('PASS 真实MediaRecorder：VP8优先、MP4备用；编码格式、源分辨率变化可追踪；停止后释放采样；不调用生产服务');
} finally { await browser.close(); }
