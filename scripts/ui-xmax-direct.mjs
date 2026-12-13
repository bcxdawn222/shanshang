import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openFixture, sizes } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
assert.equal(new URL(base).hostname, '127.0.0.1', '仅允许本地隔离验证');
const output = path.join(root, 'discuss/shanshang-device-experience-refresh/screens');
fs.mkdirSync(output, { recursive: true });
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const browser = await chromium.launch({ headless: true, args: [
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
] });
const observations = [];
async function enter(page) {
  if (await page.locator('.demo-home').count()) {
    await page.getByRole('button', { name: '流行男装', exact: true }).click();
    await page.locator('.garment-card').first().waitFor();
    for (let i = 0; i < 3; i++) await page.locator('.garment-add').nth(i).click();
  }
  await page.locator('.garment-card').first().click();
  await page.waitForFunction(() => window.sdkAudit.connections > 0);
}
async function leaveToHome(page) {
  await page.locator('.tryon-back').click();
  await page.getByRole('button', { name: '返回首页', exact: true }).click();
}
async function clean(f) {
  assert.deepEqual(f.audit.unexpected, []);
  assert.deepEqual(f.audit.errors, []);
  await f.context.close();
}
try {
  if (!process.env.DEVICE_SDK_ONLY) {
    const startup = await openFixture(browser, root, base, sizes[3], { mode: 'camera-pending' });
    try {
      const p = startup.page;
      let keyRequests = 0;
      p.on('request', request => {
        if (new URL(request.url()).pathname.endsWith('/device/xmax-key')) keyRequests++;
      });
      await p.locator('.garment-preview').first().click();
      await p.waitForFunction(() => Boolean(window.resolveCamera));
      assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1);
      assert.equal(keyRequests, 0, '等待相机时不申请临时密钥');
      assert.equal(await p.evaluate(() => window.sdkAudit.connections), 0);
      await p.evaluate(() => window.resolveCamera());
      await p.waitForFunction(() => window.sdkAudit.connections > 0);
      assert.equal(keyRequests, 1);
    } finally { await clean(startup); }
    console.log('PASS 相机首帧后才申请临时密钥');
    for (const failKey of [true, false]) {
      const f = await openFixture(browser, root, base, sizes[3], { mode: 'camera-pending' });
      try {
        const p = f.page;
        let releaseKey;
        let recordKeyRequest;
        const keyRequested = new Promise(resolve => { recordKeyRequest = resolve; });
        await p.route('**/api/device/xmax-key', async route => {
          const pending = failKey ? null : new Promise(resolve => { releaseKey = resolve; });
          recordKeyRequest();
          if (pending) await pending;
          await route.fulfill(failKey
            ? { status: 503, json: { error: { code: 'NOT_CONFIGURED', message: '隔离测试：未配置' } } }
            : { json: { temporaryApiKey: 'isolated-test-key' } });
        });
        await p.locator('.garment-preview').first().click();
        await p.waitForFunction(() => Boolean(window.resolveCamera));
        await p.evaluate(() => window.resolveCamera());
        await keyRequested;
        if (failKey) await p.getByRole('button', { name: '重新试穿', exact: true }).waitFor();
        else assert.ok(releaseKey, '密钥请求已挂起');
        await p.evaluate(() => { window.previousCameraResolver = window.resolveCamera; });
        await p.locator('.tryon-back').click();
        await p.getByRole('button', { name: '返回首页', exact: true }).click();
        await p.evaluate(() => {
          window.previousCameraResolver();
          window.resolveCamera();
        });
        if (!failKey) releaseKey();
        await p.waitForFunction(() => document.querySelector('.camera-warmup video')?.readyState >= 2);
        assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1,
          '返回首页继续复用同一条相机流，不重新占用摄像头');
        assert.equal(await p.evaluate(() => window.sdkAudit.connections), 0, '离页后密钥与相机迟到不启动生成');
        await p.evaluate(() => window.dispatchEvent(new Event('pagehide')));
        await p.waitForFunction(() => window.cameraAudit.streams.every(stream => stream.getTracks().every(track => track.readyState === 'ended')));
      } finally { await clean(f); }
    }
    console.log('PASS 密钥失败或迟到不启动生成；首页复用相机，隐藏页面释放');
    const preload = await openFixture(browser, root, base, sizes[3]);
    try {
      await preload.page.waitForLoadState('networkidle');
      assert.equal(preload.audit.sdkLoads, 1, '选衣阶段预载SDK代码，避免首开摄像头同时解析大型RTC模块');
      assert.deepEqual([...preload.audit.rtcLoads], ['agora'], 'x2.1只预载实际使用的Agora，不让无用TRTC抢占启动线程');
      assert.equal(await preload.page.evaluate(() => window.sdkAudit.connections), 0, '预载不创建生成连接');
      assert.equal(await preload.page.evaluate(() => window.cameraAudit.requests.length), 1, '新流程在目录阶段仅启动一个本地相机');
    } finally { await clean(preload); }
    console.log('PASS 选衣先打开本地相机再预载SDK，不申请密钥、不建立生成连接');
    const seamless = await openFixture(browser, root, base, sizes[3], { diagnostics: true });
    try {
      const p = seamless.page;
      let keyRequests = 0;
      p.on('request', request => {
        if (new URL(request.url()).pathname.endsWith('/device/xmax-key')) keyRequests++;
      });
      await enter(p);
      await p.evaluate(() => window.sdkAudit.frames[0]());
      await p.locator('.remote-ready').waitFor();
      const diagnostics = await p.evaluate(() => window.shanshangDiagnostics());
      assert.equal(diagnostics.uplink.sample.captureFrameRate, 24);
      assert.equal(diagnostics.uplink.sample.bitrateKbps, 6000);
      assert.equal(diagnostics.network.sample.uplink, 'Good');
      assert.equal(diagnostics.downlink.sample.decodeFrameRate, 24);
      assert.equal(diagnostics.downlink.sample.endToEndDelayMs, 80);
      assert.equal(diagnostics.render.sample.frameRate, 24);
      assert.equal('userID' in diagnostics.downlink.sample, false);
      await p.evaluate(() => window.sdkAudit.emitDiagnostics({
        uplink: { captureFrameRate: 7, encodeFrameRate: 6, sendFrameRate: 5, bitrateKbps: 400 },
        network: { uplink: 'Poor', downlink: 'Bad' },
        downlink: { userID: 'not-exported', decodeFrameRate: 4, renderFrameRate: 3, endToEndDelayMs: 200 },
        render: { frameRate: 2, originalFrameRate: 1 },
      }));
      const impaired = await p.evaluate(() => window.shanshangDiagnostics());
      assert.equal(impaired.uplink.sample.captureFrameRate, 7);
      assert.equal(impaired.uplink.sample.sendFrameRate, 5);
      assert.equal(impaired.network.sample.uplink, 'Poor');
      assert.equal(impaired.downlink.sample.decodeFrameRate, 4);
      assert.equal(impaired.render.sample.frameRate, 2);
      await p.evaluate(() => window.sdkAudit.emitDiagnostics({
        uplink: { captureFrameRate: Number.NaN }, network: undefined, downlink: undefined, render: undefined,
      }));
      const absent = await p.evaluate(() => window.shanshangDiagnostics());
      assert.equal(absent.uplink.sample.captureFrameRate, undefined);
      assert.equal(absent.network.sample, null);
      assert.equal(absent.downlink.sample, null);
      assert.equal(absent.render.sample, null);
      await p.evaluate(() => {
        window.sdkAudit.pauseSet = true;
        window.retainedRemote = document.querySelector('.tryon-remote video');
      });
      const oldPixels = await p.locator('.tryon-remote video').evaluate(video => {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d'); ctx.drawImage(video, 0, 0);
        return [...ctx.getImageData(0, 0, canvas.width, canvas.height).data].reduce((sum, x) => sum + (x & 0xfe), 0);
      });
      await p.locator('.tryon-thumb').nth(1).click();
      await p.waitForFunction(() => Boolean(window.sdkAudit.resolveSet));
      assert.equal(await p.locator('.remote-ready').count(), 1, '换衣等待时必须继续播放远端画面');
      assert.equal(await p.locator('.badge-qr').isDisabled(), true, '更新未完成时不保存旧衣服为新衣服');
      assert.equal(await p.evaluate(() => window.sdkAudit.options[1].restart), false, '只更新条件，不重启生成任务');
      await p.evaluate(() => { window.sdkAudit.pauseSet = false; window.sdkAudit.resolveSet(); });
      await p.locator('.remote-ready').waitFor();
      await p.clock.runFor(16_000);
      assert.equal(await p.evaluate(() => window.sdkAudit.disconnects), 0, '条件更新无首次就绪事件时不误超时');
      assert.equal(await p.evaluate(() => document.querySelector('.tryon-remote video') === window.retainedRemote), true);
      assert.equal(await p.evaluate(() => window.sdkAudit.connections), 1);
      assert.equal(seamless.audit.keys, 1, '选衣准备和连续换衣只申请一次临时密钥');
      const nextPixels = await p.locator('.tryon-remote video').evaluate(video => {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d'); ctx.drawImage(video, 0, 0);
        return [...ctx.getImageData(0, 0, canvas.width, canvas.height).data].reduce((sum, x) => sum + (x & 0xfe), 0);
      });
      assert.ok(Math.abs(nextPixels - oldPixels) <= 4096, `反例：更新返回、后续帧正常，但输出内容完全未变 (${oldPixels} vs ${nextPixels})`);
      await p.locator('.tryon-back').click();
      await p.waitForFunction(() => window.sdkAudit.diagnosticListenersCleared === true);
      assert.equal(await p.evaluate(() => window.sdkAudit.explicitDiagnosticCleanup), true);
      await p.evaluate(() => window.sdkAudit.lateTiming({ totalMs: 999 }));
      assert.equal(await p.evaluate(() => typeof window.shanshangDiagnostics), 'undefined');
      observations.push({ scenario: 'seamless-update-without-new-state', passed: true,
        sdkReturned: true, subsequentFrame: true, clothingContentVerified: false,
        unchangedOutputCounterexample: true });
      console.log('PASS 更新条件无重新Generating事件，换衣保留同一视频且无15秒误超时');
    } finally { await clean(seamless); }
    const custom = await openFixture(browser, root, base, sizes[3], {
      streamSettings: { width: 1080, height: 1920, maxKbps: 6000 },
    });
    try {
      await enter(custom.page);
      assert.equal(await custom.page.evaluate(() => typeof window.shanshangDiagnostics), 'undefined');
      assert.equal(await custom.page.evaluate(() => Object.values(window.sdkAudit.diagnosticListeners ?? {}).every(Boolean)), true);
      assert.equal(await custom.page.evaluate(() => window.sdkAudit.stream.maximumBitrate), 6000);
      await leaveToHome(custom.page);
      console.log('PASS 设备自定义码率传入SDK，不被默认高清上限覆盖');
    } finally { await clean(custom); }
  }
  if (!process.env.DEVICE_SDK_ONLY) {
    const f = await openFixture(browser, root, base, sizes[3], { mode: 'empty-output' });
    try {
      const p = f.page;
      await enter(p);
      await p.evaluate(() => window.sdkAudit.frames[0]());
      await p.clock.runFor(5000);
      assert.equal(await p.locator('.remote-ready').count(), 0, '状态就绪但没有视频帧时继续显示原始摄像头');
      assert.equal(await p.locator('.badge-qr').isDisabled(), true, '无画面不计时、不允许截图');
      await leaveToHome(p);
      await p.clock.runFor(11000);
    } finally { await clean(f); }
    console.log('PASS 空远端容器不切换、不计时；返回取消等帧');

    const delayed = await openFixture(browser, root, base, sizes[3]);
    try {
      const p = delayed.page;
      await enter(p);
      await p.evaluate(() => { window.sdkAudit.pauseClose = true; });
      await p.locator('.tryon-back').click();
      await p.waitForFunction(() => Boolean(window.sdkAudit.resolveClose));
      await p.locator('.garment-card').first().waitFor();
      await p.locator('.garment-card').first().click();
      await p.clock.runFor(500);
      assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1, '旧SDK释放完成前不重新打开摄像头');
      await p.evaluate(() => { window.sdkAudit.pauseClose = false; window.sdkAudit.resolveClose(); });
      await p.waitForFunction(() => window.sdkAudit.connections === 2);
      await leaveToHome(p);
    } finally { await clean(delayed); }
    console.log('PASS 快速退出再进入等待SDK释放，避免摄像头重复占用');
    for (const initiallyTuned of [false, true]) {
      const f = await openFixture(browser, root, base, sizes[3], { hardware: initiallyTuned ? 'tuned' : 'pending' });
      try {
        const p = f.page;
        await p.locator('.garment-card').first().click();
        await p.clock.runFor(300);
        await p.waitForFunction(() => window.sdkAudit.connections === 1, undefined, { timeout: 3000 });
        assert.equal(await p.locator('.tryon-local video').evaluate(v => v.readyState >= 2), true,
          '可选硬件对焦仍未返回时，原始首帧和SDK启动不能被阻塞');
        assert.equal(await p.evaluate(() => window.hardwareChanges), 0,
          '进入时不再改动硬件对焦和变焦');
        await leaveToHome(p);
        await p.evaluate(() => window.releaseHardware?.());
        await p.evaluate(() => window.dispatchEvent(new Event('pagehide')));
        assert.equal(await p.evaluate(() => window.cameraAudit.streams.every(s => s.getTracks().every(t => t.readyState === 'ended'))), true);
      } finally { await clean(f); }
    }
    console.log('PASS 进入相机不改动硬件设置，退出释放采集流');
    const camera = await openFixture(browser, root, base, sizes[3], { hardware: 'record' });
    try {
      const p = camera.page;
      await enter(p);
      assert.deepEqual(await p.evaluate(() => window.cameraControls), [],
        '支持硬件调节也不在进入时自动重设');
      assert.equal(await p.locator('.tryon-camera-starting').isVisible(), false);
      await leaveToHome(p);
    } finally { await clean(camera); }
    console.log('PASS 硬件对焦/变焦');
  }
  if (!process.env.DEVICE_SDK_ONLY) {
    const f = await openFixture(browser, root, base, sizes[3], { mode: 'manual' });
    try {
      const p = f.page;
      await enter(p);
      const checkConditions = async count => {
        const sent = await p.evaluate(() => window.sdkAudit.options.map(option => ({
          prompt: option.context.prompt, reference: option.context.referencePath,
          faceRestoration: option.faceRestoration, restart: option.restart,
        })));
        assert.equal(sent.length, count);
        for (const condition of sent) {
          assert.match(condition.prompt, /^将参考图的上衣穿到视频人物身上/);
          assert.match(condition.prompt, /保持人物身份、脸部轮廓、表情、发型、体型/);
          assert.match(condition.prompt, /不美颜、不瘦身/);
          assert.equal(condition.faceRestoration, true, '首次、切衣及重连都启用SDK原脸恢复');
        }
        assert.equal(sent[0].restart, false);
        return sent;
      };
      await checkConditions(1);
      assert.equal(await p.evaluate(() => window.sdkAudit.stream.maximumBitrate), 3000,
        '将减负后的默认码率上限传入SDK');
      await p.evaluate(() => window.sdkAudit.frames[0]());
      await p.locator('.remote-ready').waitFor();
      assert.deepEqual(await p.evaluate(() => window.sdkAudit.quality ?? []), [],
        '默认不强推最高档，保留网络自适应');
      await p.locator('.tryon-thumb').nth(1).click();
      await p.waitForFunction(() => window.sdkAudit.options.length === 2
        && Boolean(document.querySelector('.remote-ready')));
      const switched = await checkConditions(2);
      assert.equal(await p.evaluate(() => (window.sdkAudit.quality ?? []).length), 0, '切衣不强推高清档');
      assert.notEqual(switched[0].reference, switched[1].reference, '切衣使用所选服装的参考图');
      assert.equal(switched[1].restart, false);
      await p.evaluate(() => window.sdkAudit.lost());
      await p.clock.fastForward(3000);
      await p.waitForFunction(() => window.sdkAudit.options.length === 3);
      const reconnected = await checkConditions(3);
      assert.equal(reconnected[2].reference, switched[1].reference, '重连保留当前所选服装');
      assert.equal(reconnected[2].restart, false);
      await leaveToHome(p);
      await p.waitForFunction(() => window.sdkAudit.inputs.every(s =>
        s.getTracks().every(track => track.readyState === 'ended')));
      observations.push({ scenario: 'clothing-only-conditions', passed: true });
      console.log('PASS 普通试衣首次、切衣及重连：仅参考图衣服指令、所选图片与原始人脸恢复参数');
    } finally { await clean(f); }
  }
  if (!process.env.DEVICE_SDK_ONLY) for (const scenario of [
    'no-ready', 'pending-switch', 'pending-exit', 'upstream-failure', 'switch-failure', 'switch-timeout',
  ]) {
    const f = await openFixture(browser, root, base, sizes[3], {
      mode: scenario === 'pending-exit' ? 'pending' : 'manual', headMode: 'error',
    });
    try {
      const p = f.page;
      await enter(p);
      assert.equal(await p.evaluate(() => window.headAudit.messages.length), 0,
        '无本地头部识别和双分割 Worker');
      assert.equal(await p.locator('canvas.tryon-protected').count(), 0);
      if (scenario === 'no-ready') {
        await p.clock.runFor(15100);
        await p.waitForFunction(() => window.sdkAudit.disconnects === 1);
        assert.equal(await p.locator('.badge-qr').isDisabled(), true);
        assert.equal(await p.evaluate(() => window.cameraAudit.streams[0].getTracks()[0].readyState), 'live');
      } else if (scenario === 'pending-exit') {
        await p.waitForFunction(() => Boolean(window.sdkAudit.resolve));
        await leaveToHome(p);
        await p.evaluate(() => window.sdkAudit.resolve());
      } else {
        await p.evaluate(() => window.sdkAudit.frames[0]());
        await p.locator('.remote-ready').waitFor();
        if (scenario === 'switch-failure' || scenario === 'switch-timeout') {
          await p.evaluate(timeout => {
            window.sdkAudit.failSet = !timeout;
            window.sdkAudit.pauseSet = timeout;
          }, scenario === 'switch-timeout');
          await p.locator('.tryon-thumb').nth(1).click();
          if (scenario === 'switch-timeout') {
            await p.waitForFunction(() => Boolean(window.sdkAudit.resolveSet));
            await p.clock.runFor(15_100);
            await p.evaluate(() => window.sdkAudit.resolveSet());
          }
          await p.waitForFunction(() => window.sdkAudit.disconnects === 1);
          assert.equal(await p.locator('.remote-ready').count(), 0);
          assert.equal(await p.locator('.badge-qr').isDisabled(), true);
          assert.equal(await p.evaluate(() => JSON.parse(localStorage.getItem('shanshang.events.v1') || '[]')
            .filter(e => e.type === 'tryon_start' && e.garmentId === 2).length), 0,
          '切衣失败或超时不计新服装时段');
          await leaveToHome(p);
        } else if (scenario === 'pending-switch') {
          await p.evaluate(() => { window.sdkAudit.pauseSet = true; });
          await p.locator('.tryon-thumb').nth(1).click();
          await p.waitForFunction(() => Boolean(window.sdkAudit.resolveSet));
          assert.equal(await p.locator('.badge-qr').isDisabled(), true);
          assert.equal(await p.locator('.remote-ready').count(), 1);
          await leaveToHome(p);
          await p.evaluate(() => window.sdkAudit.resolveSet());
        } else {
          await p.evaluate(() => window.sdkAudit.lost());
          await p.waitForFunction(() => window.sdkAudit.disconnects === 1);
          assert.equal(await p.locator('.remote-ready').count(), 0);
          await leaveToHome(p);
          await p.clock.runFor(11000);
          assert.equal(await p.evaluate(() => window.sdkAudit.connections), 1, '返回后取消自动重连');
        }
      }
      if (scenario === 'no-ready') await leaveToHome(p);
      await p.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      await p.waitForFunction(() => window.cameraAudit.streams.every(s => s.getTracks().every(t => t.readyState === 'ended'))
        && window.sdkAudit.inputs.every(s => s.getTracks().every(t => t.readyState === 'ended')));
      await p.evaluate(() => window.sdkAudit.frames[0]());
      assert.equal(await p.locator('.tryon').count(), 0);
      assert.equal(await p.evaluate(() => window.sdkAudit.connections), 1);
      assert.ok(await p.evaluate(() => window.sdkAudit.disconnects >= 1));
      observations.push({ scenario, passed: true });
      console.log(`PASS ${scenario}: 未显示不计费、迟到结果隔离、返回释放及无分割`);
    } finally { await clean(f); }
  }
  if (!process.env.DEVICE_UI_DIST) {
    const context = await browser.newContext({ permissions: ['camera'] });
    const p = await context.newPage();
    const external = [], errors = [];
    p.on('pageerror', error => errors.push(error.message));
    await p.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(base).origin || url.pathname.includes('/api/')) {
        external.push(url.origin + url.pathname); return route.abort();
      }
      if (url.pathname === '/__sdk_media__') return route.fulfill({
        contentType: 'text/html', body: '<!doctype html><html><body style="margin:0;background:white"></body></html>',
      });
      return route.continue();
    });
    await p.goto(new URL('/__sdk_media__', base).href);
    await p.evaluate(async () => { const { preloadXmaxSdk } = await import('/src/views/xmaxSession.ts'); await preloadXmaxSdk(); });
    await p.waitForLoadState('networkidle');
    const metadata = JSON.parse(fs.readFileSync(path.join(root, 'apps/device/node_modules/.vite/deps/_metadata.json'), 'utf8'));
    const actual = await p.evaluate(async sdkPath => {
      const sdk = await import(sdkPath);
      const { createXmaxSession } = await import('/src/views/xmaxSession.ts');
      const source = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 960 }, height: { ideal: 1280 }, frameRate: { ideal: 24 } }, audio: false,
      });
      const original = source.getVideoTracks()[0], setting = original.getSettings();
      const preview = document.createElement('video');
      preview.muted = true; preview.srcObject = source; document.body.append(preview); await preview.play();
      const constraintCalls = [];
      const nativeConstraints = MediaStreamTrack.prototype.applyConstraints;
      MediaStreamTrack.prototype.applyConstraints = function (value) {
        constraintCalls.push({ nativeCamera: this.getSettings().deviceId === setting.deviceId, value });
        return nativeConstraints.call(this, value);
      };
      let sdkClone, local, preparations = 0, starts = 0;
      const nativeClone = original.clone.bind(original);
      original.clone = () => {
        const clone = nativeClone(), nestedClone = clone.clone.bind(clone);
        clone.clone = () => { sdkClone = nestedClone(); return sdkClone; };
        return clone;
      };
      let canvasCaptures = 0;
      const nativeCapture = HTMLCanvasElement.prototype.captureStream;
      HTMLCanvasElement.prototype.captureStream = function (...args) {
        canvasCaptures++; return nativeCapture.apply(this, args);
      };
      // 只替换付费生成边界；共享适配、SDK 媒体轨道与 DOM 渲染均使用真实代码。
      const createManager = sdk.XmaxClient.prototype.createRealtimeManager;
      sdk.XmaxClient.prototype.createRealtimeManager = function (...args) {
        const manager = createManager.apply(this, args);
        const createExternal = manager.createExternalVideoStream.bind(manager);
        manager.createExternalVideoStream = async options => {
          preparations++;
          return createExternal(options);
        };
        manager.startGeneration = async options => {
          starts++;
          local = options.localStream;
          return { videoTrack: local.videoTrack };
        };
        return manager;
      };
      const panel = document.createElement('div');
      panel.style.cssText = 'width:480px;height:640px;position:relative;opacity:0';
      document.body.append(panel);
      const session = await createXmaxSession({
        apiKey: 'isolated-unused-key', model: sdk.RealtimeModel.x2_1, input: source, preview,
        format: { width: setting.width, height: setting.height, fps: setting.frameRate, maxKbps: 4000 },
        container: panel, contentMode: 'fill', faceRestoration: false, onReady() {}, onLost(error) { throw error; },
      });
      await session.prepare();
      await session.prepare();
      if (starts !== 0 || preparations !== 1) throw new Error('提前准备不得生成或重复初始化');
      const clickAt = performance.now();
      await session.start({ prompt: '本地布局验证', refImageUrl: 'https://example.invalid/unused.jpg' });
      const startMs = performance.now() - clickAt;
      const { default: agora } = await import('/node_modules/.vite/deps/agora-rtc-sdk-ng.js');
      const encodingTrack = agora.createCustomVideoTrack({ mediaStreamTrack: local.videoTrack.mediaStreamTrack.clone() });
      await encodingTrack.setEncoderConfiguration({ width: 360, height: 640, frameRate: 15 });
      encodingTrack.close();
      sdkClone = local.videoTrack.mediaStreamTrack;
      const video = panel.querySelector('video');
      await video.play();
      if (getComputedStyle(video).objectFit !== 'cover') throw new Error('真实SDK必须等比铺满，不额外缩小远端画面');
      let count = 0, first = 0, last = 0;
      const measure = () => video.requestVideoFrameCallback((now) => {
        if (!first) first = now;
        last = now; count++;
        if (count < 60) measure();
      });
      measure();
      await new Promise(resolve => setTimeout(resolve, 2800));
      const result = { frames: count, fps: (count - 1) * 1000 / (last - first),
        width: video.videoWidth, height: video.videoHeight,
        constraintCalls, canvasCaptures,
        transparent: getComputedStyle(panel).opacity === '0',
        originalBefore: original.readyState, preparations, starts, startMs };
      const bounds = () => {
        const r = panel.firstElementChild.getBoundingClientRect();
        return { width: r.width, height: r.height, panelWidth: panel.clientWidth, panelHeight: panel.clientHeight };
      };
      result.initialBounds = bounds();
      panel.style.opacity = '1';
      panel.style.width = '320px'; panel.style.height = '480px';
      result.resizedBounds = bounds();
      await session.start({ prompt: '切衣布局验证', refImageUrl: 'https://example.invalid/second.jpg' });
      result.switchedBounds = bounds();
      await new Promise(resolve => video.requestVideoFrameCallback(() =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))));
      window.cleanupSdkMedia = async () => {
        await session.disconnect();
        const states = { originalAfter: original.readyState, sdkCloneAfter: sdkClone.readyState };
        source.getTracks().forEach(track => track.stop());
        return { ...states, released: source.getTracks().every(track => track.readyState === 'ended') };
      };
      return result;
    }, `/node_modules/.vite/deps/@xmaxai_web-sdk.js?v=${metadata.browserHash}`);
    const png = await p.screenshot({ path: path.join(output, 'real-sdk-local-visible.png') });
    const pixels = await p.evaluate(async b64 => {
      const image = new Image(); image.src = `data:image/png;base64,${b64}`; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
      const data = ctx.getImageData(0, 0, 320, 480).data;
      let visible = 0;
      for (let i = 0; i < data.length; i += 4) {
        const channels = [data[i], data[i + 1], data[i + 2]];
        if (Math.max(...channels) - Math.min(...channels) > 40) visible++;
      }
      return visible / (320 * 480);
    }, png.toString('base64'));
    const media = { ...actual, ...await p.evaluate(() => window.cleanupSdkMedia()) };
    for (const bounds of [media.initialBounds, media.resizedBounds, media.switchedBounds]) {
      assert.equal(bounds.width, bounds.panelWidth, '真实SDK生成画面必须铺满容器宽度');
      assert.equal(bounds.height, bounds.panelHeight, '真实SDK生成画面不能因根元素高度为0被裁剪');
    }
    assert.ok(pixels > .1, `真实SDK可见画面不能是白屏或黑屏: ${pixels}`);
    assert.ok(media.frames >= 30 && media.fps >= 15, `真实SDK本地视频帧率: ${JSON.stringify(media)}`);
    assert.ok(media.width > 0 && media.height > 0);
    assert.equal(media.transparent, true, '透明准备视图仍持续提交视频帧，避免首帧互相等待');
    assert.equal(media.constraintCalls.filter(call => call.nativeCamera).length, 0, 'SDK编码配置不得再次设置原始摄像头同源轨道');
    assert.equal(media.canvasCaptures, 1, '只保留一条独立SDK输入，不重复打开真实摄像头');
    assert.equal(media.preparations, 1, '真实SDK提前准备的流在开始时被复用');
    assert.equal(media.starts, 1);
    assert.equal(media.sdkCloneAfter, 'ended');
    assert.equal(media.originalAfter, 'live', '关闭SDK不关闭页面原始预览');
    assert.equal(media.released, true);
    console.log('隔离真实SDK外部请求:', external);
    assert.ok(external.every(url => url === 'https://web-log-report.rtc.volcvideo.com/video/v1/webrtc_log/'
      || /^https:\/\/web-\d+\.statscollector\.sd-rtn\.com\/events\/messages$/.test(url)),
      '只允许被拦截的厂商RTC日志尝试，不允许会话、上传或生成请求');
    assert.deepEqual(errors, []);
    observations.push({ scenario: 'real-sdk-media-without-generation', passed: true, actual: media, visiblePixels: pixels,
      blockedRtcLogRequests: external.length });
    console.log('PASS 真实SDK本地媒体和共享适配可见布局，无连接或付费调用:', JSON.stringify({ ...media, visiblePixels: pixels }));
    await context.close();
  }
  fs.writeFileSync(path.join(root, `logs/xmax-direct-${process.env.DEVICE_UI_DIST ? 'build' : 'source'}-check.json`),
    JSON.stringify(observations, null, 2));
} finally { await browser.close(); }
