import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { consumerUiFixture, openInvitedCharacter } from './consumer-ui-fixture.mjs';
import { sdk } from './tryon-display-fixture.mjs';
import { serveBuild } from './ui-built-assets.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const playbackOnly = process.env.RECORDING_PLAYBACK_ONLY === '1';
assert.equal(new URL(base).hostname, '127.0.0.1');
const out = path.join(root, 'discuss/shanshang-device-experience-refresh/screens');
fs.mkdirSync(out, { recursive: true });
const fixture = await consumerUiFixture(root, { CONSUMER_TEST_DEVICE_IDS: '1', WECHAT_PAY_ENABLED: '0',
  PUBLIC_BASE_URL: new URL(base).origin });
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
let previousTick = Date.now();
const clock = setInterval(() => {
  const now = Date.now();
  fixture.advance(now - previousTick);
  previousTick = now;
}, 20);
try {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const seconds = viewport.width === 1440 ? 20 : 8;
    const context = await browser.newContext({ viewport, permissions: ['camera'] });
    await context.addInitScript(({ device, seconds }) => {
      HTMLElement.prototype.requestFullscreen = async () => { throw new DOMException('Fullscreen denied by kiosk policy', 'NotAllowedError'); };
      localStorage.setItem('shanshang.device', JSON.stringify(device));
      localStorage.setItem(`shanshang.character-seconds.v1.${device.code}`, String(seconds));
      window.sdkAudit = { mode: 'early', connections: 0, disconnects: 0, sets: [], frames: [], options: [], resources: [], inputs: [] };
      window.failCamera = true;
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async constraints => {
        if (window.failCamera) throw new DOMException('Timeout starting video source', 'AbortError');
        return capture(constraints);
      };
      const Recorder = window.MediaRecorder;
      window.recorders = [];
      window.encodedCallbacks = [];
      window.MediaRecorder = class extends Recorder {
        constructor(...args) { super(...args); window.recorders.push(this); }
        start(...args) {
          if (window.failRecorderStart) throw new DOMException('测试编码器无法启动', 'NotSupportedError');
          return super.start(...args);
        }
        addEventListener(name, listener, options) {
          if (name !== 'dataavailable') return super.addEventListener(name, listener, options);
          super.addEventListener(name, event => {
            const deliver = () => listener.call(this, event);
            if (window.holdEncodedData) window.encodedCallbacks.push(deliver);
            else deliver();
          }, options);
        }
      };
    }, { device: fixture.device, seconds });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let uploads = 0;
    const uploadFailures = [
      { status: 503, code: 'RECORDING_UNAVAILABLE', message: '测试上传暂时失败' },
      { status: 422, code: 'RECORDING_DURATION', message: `未收到完整${seconds}秒录像，不能生成领取码` },
    ];
    const diagnostics = [];
    const ends = [];
    const recordingResponses = [];
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(base).origin) return route.abort();
      if (/\/@xmaxai_web-sdk\.js$|\/assets\/xmax-sdk-[^/]+\.js$/.test(url.pathname))
        return route.fulfill({ contentType: 'text/javascript', body: sdk });
      const endpoint = url.pathname.split('/api/')[1];
      if (!endpoint) return process.env.DEVICE_UI_DIST ? serveBuild(route, root, 'device') : route.continue();
      if (endpoint === 'device/tryon/error') diagnostics.push(route.request().postDataJSON());
      if (/\/consumer-test-access\/\d+\/end$/.test(endpoint)) ends.push(route.request().postDataJSON());
      if (endpoint.endsWith('/recording')) {
        uploads++;
        if (uploadFailures.length) {
          const failure = uploadFailures.shift();
          return route.fulfill({ status: failure.status, json: { error: { code: failure.code, message: failure.message } } });
        }
      }
      const response = await route.fetch({
        url: `${fixture.address}/api/${endpoint}${url.search}`, timeout: 120000 });
      if (endpoint.endsWith('/recording')) {
        const code = response.ok() ? null : (await response.json()).error?.code;
        recordingResponses.push({ status: response.status(), code });
        if (response.status() === 422 || response.status() === 201) {
          const form = await new Response(route.request().postDataBuffer(), {
            headers: { 'content-type': route.request().headers()['content-type'] },
          }).formData();
          const video = form.get('video'), dir = path.join(root, 'logs/experience-import-recording');
          fs.mkdirSync(dir, { recursive: true });
          const filename = path.join(dir, `capture-${viewport.width}.video`);
          fs.writeFileSync(filename, Buffer.from(await video.arrayBuffer()));
          const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_packets',
            '-show_entries', 'packet=pts_time,duration_time', '-of', 'json', filename], { encoding: 'utf8' }));
          const first = Math.min(...info.packets.map(p => Number(p.pts_time)));
          const last = Math.max(...info.packets.map(p => Number(p.pts_time) + Number(p.duration_time || 0)));
          console.log('隔离录像包时长', { status: response.status(), code,
            packets: info.packets.length, first, last, span: last - first });
        }
      }
      return route.fulfill({ response });
    });
    await page.goto(`${base}?home=demo`);
    const background = await page.evaluate(() => {
      const root = document.createElement('div'), result = document.createElement('section');
      root.className = 'character-view'; result.className = 'character-recording-result';
      root.append(result); document.body.append(root);
      const value = { color: getComputedStyle(result).backgroundColor, pattern: getComputedStyle(result).backgroundImage };
      root.remove(); return value;
    });
    assert.notEqual(background.color, 'rgb(245, 246, 248)', '录像结果去掉大面积白底');
    assert.notEqual(background.pattern, 'none', '静态轻量背景纹理');
    await page.locator('[data-entry-key="ads"] img').evaluate(image => image.decode());
    for (const [key, minWidth] of [['ads', 1200], ['drama', 2200]]) {
      const image = page.locator(`[data-entry-key="${key}"] img`);
      assert.ok(await image.evaluate((el, width) => el.naturalWidth >= width, minWidth));
      assert.equal(await image.evaluate(el => getComputedStyle(el).objectFit), 'contain');
    }
    await page.screenshot({ path: path.join(out, `recording-home-${viewport.width}.png`), fullPage: true });
    await openInvitedCharacter(page, fixture.inviteCode);
    const before = fixture.h.db.prepare('SELECT COUNT(*) FROM consumer_test_access').pluck().get();
    await page.locator('.consumer-item').first().click();
    await page.getByText(/角色生成未完成：摄像头启动超时/).waitFor();
    await page.getByRole('button', { name: '返回角色列表', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.sdkAudit.connections), 0);
    assert.equal(fixture.h.db.prepare('SELECT COUNT(*) FROM consumer_test_access').pluck().get(), before);
    assert.equal(uploads, 0);
    assert.equal(diagnostics.at(-1).errorCode, 'CAMERA_START_TIMEOUT');
    assert.equal(diagnostics.at(-1).failureStage, 'camera_capture');
    await page.screenshot({ path: path.join(out, `camera-role-timeout-${viewport.width}.png`) });
    await page.getByRole('button', { name: '返回角色列表', exact: true }).click();
    await page.evaluate(() => { window.failCamera = false; });
    await page.evaluate(() => { window.failRecorderStart = true; });
    await page.locator('.consumer-item').first().click();
    await page.getByRole('button', { name: '返回角色列表', exact: true }).waitFor();
    await page.evaluate(() => Promise.resolve());
    assert.deepEqual(errors, [], '编码器同步启动失败不能产生未处理Promise拒绝');
    assert.equal(uploads, 0);
    await page.getByRole('button', { name: '返回角色列表', exact: true }).click();
    await page.evaluate(() => { window.failRecorderStart = false; });
    for (const stage of playbackOnly ? [] : ['recording_ended', 'sdk', 'recording', 'page_visibility', 'recording_stop']) {
      console.log('验证录像中断阶段', stage, viewport);
      await page.locator('.consumer-item').first().click();
      await page.locator('progress[aria-label="录制进度"]:visible').waitFor();
      await page.evaluate(stage => {
        if (stage === 'sdk') window.sdkAudit.lost({
          code: 'RTC_CONNECTION_LOST', details: { reason_code: 'rtc_async_error', rtc_error_code: '1006' },
        });
        if (stage === 'recording') window.recorders.at(-1).dispatchEvent(new Event('error'));
        if (stage === 'recording_ended') window.recorders.at(-1).stream.getTracks().forEach(track => track.stop());
        if (stage === 'recording_stop') {
          const recorder = window.recorders.at(-1), stop = recorder.stop.bind(recorder);
          recorder.stop = () => { recorder.dispatchEvent(new Event('error')); stop(); };
        }
        if (stage === 'page_visibility') {
          Object.defineProperty(document, 'hidden', { configurable: true, value: true });
          document.dispatchEvent(new Event('visibilitychange'));
          delete document.hidden;
        }
      }, stage);
      await page.getByRole('button', { name: '返回角色列表', exact: true })
        .waitFor({ timeout: stage === 'recording_ended' ? 3000 : 45000 });
      const failure = diagnostics.at(-1);
      assert.equal(failure.failureStage, stage.startsWith('recording') ? 'recording' : stage, `中途失败必须记录阶段 ${stage}`);
      if (stage === 'recording_ended') assert.equal(failure.errorCode, 'RECORDING_INTERRUPTED');
      if (stage === 'sdk') {
        assert.equal(failure.errorCode, 'RTC_CONNECTION_LOST');
        assert.equal(failure.rtcErrorCode, '1006');
      }
      assert.equal(uploads, 0, '中途失败不得上传短片');
      assert.equal(await page.locator('.character-recording-qr').count(), 0);
      assert.equal(ends.at(-1).reason, 'system_error', '编码失败仍须请求结束会话，不能跳过结束请求');
      if (stage !== 'recording_stop')
        assert.equal(fixture.h.db.prepare('SELECT state FROM consumer_test_access ORDER BY id DESC LIMIT 1').pluck().get(), 'failed');
      await page.getByRole('button', { name: '返回角色列表', exact: true }).click();
    }
    await page.evaluate(playbackOnly => { window.sdkAudit.disconnects = 0; window.holdEncodedData = !playbackOnly; }, playbackOnly);
    await page.locator('.consumer-item').first().click();
    await page.locator('.character-output.is-ready video').waitFor();
    if (!playbackOnly) {
      await page.waitForFunction(() => window.encodedCallbacks.length > 0);
      assert.equal(fixture.h.db.prepare('SELECT state FROM consumer_test_access ORDER BY id DESC LIMIT 1').pluck().get(), 'connecting',
        '编码数据尚未交付时不得提前启动服务端20秒计时');
      assert.equal(await page.locator('progress[aria-label="录制进度"]:visible').count(), 0);
      await page.evaluate(() => { window.holdEncodedData = false; window.encodedCallbacks.splice(0).forEach(deliver => deliver()); });
    }
    assert.equal(await page.locator('.character-recording-qr').count(), 0, '录像中不得提前提供领取码');
    await page.locator('progress[aria-label="录制进度"]:visible').waitFor();
    assert.equal(await page.locator('progress[aria-label="录制进度"]').getAttribute('max'), String(seconds));
    assert.equal(fixture.h.db.prepare('SELECT duration_seconds FROM consumer_test_access ORDER BY id DESC LIMIT 1').pluck().get(), seconds);
    page.once('dialog', async dialog => {
      assert.match(dialog.message(), new RegExp(`正在录制${seconds}秒`));
      await dialog.dismiss();
    });
    await page.getByRole('button', { name: '返回首页', exact: true }).click();
    assert.equal(await page.locator('.character-output.is-ready').count(), 1, '取消离开应继续录制');
    await page.screenshot({ path: path.join(out, `recording-progress-${viewport.width}.png`) });
    await page.getByRole('button', { name: '重试上传', exact: true }).waitFor({ timeout: 45000 }).catch(async error => {
      console.error('录像未进入上传状态', { viewport, uploads,
        status: await page.locator('[role="status"]').allTextContents(),
        access: fixture.h.db.prepare('SELECT * FROM consumer_test_access ORDER BY id DESC LIMIT 1').get(),
        audit: await page.evaluate(() => ({ disconnects: window.sdkAudit.disconnects, resultListener: window.sdkAudit.resultListener })) });
      await page.screenshot({ path: path.join(out, `recording-failure-${viewport.width}.png`) });
      throw error;
    });
    assert.equal(await page.locator('.character-recording-qr').count(), 0);
    assert.equal(uploads, 1);
    assert.equal(await page.evaluate(() => window.sdkAudit.disconnects), 1);
    assert.equal(diagnostics.at(-1).failureStage, 'recording_upload');
    assert.equal(diagnostics.at(-1).httpStatus, '503');
    assert.equal(diagnostics.at(-1).businessCode, 'RECORDING_UNAVAILABLE');
    page.once('dialog', async dialog => {
      assert.match(dialog.message(), /尚未上传完成/);
      await dialog.dismiss();
    });
    await page.getByRole('button', { name: '返回角色列表', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '重试上传', exact: true }).isVisible(), true);
    await page.getByRole('button', { name: '重试上传', exact: true }).click();
    await page.getByText(new RegExp(`视频未上传：未收到完整${seconds}秒录像`)).waitFor();
    assert.equal(await page.locator('.character-recording-qr').count(), 0);
    assert.equal(diagnostics.at(-1).httpStatus, '422');
    assert.equal(diagnostics.at(-1).businessCode, 'RECORDING_DURATION');
    assert.equal(diagnostics.at(-1).failureStage, 'recording_upload');
    const uploaded = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/recording'),
      { timeout: 120000 });
    await page.getByRole('button', { name: '重试上传', exact: true }).click();
    const uploadedResponse = await uploaded;
    assert.equal(uploadedResponse.status(), 201, await uploadedResponse.text());
    await page.locator('.character-recording-qr').waitFor({ timeout: 120000 }).catch(async error => {
      console.error('录像领取失败', { viewport, uploads, recordingResponses, diagnostics,
        status: await page.locator('[role="status"]').allTextContents() });
      await page.screenshot({ path: path.join(out, `recording-failure-${viewport.width}.png`) });
      throw error;
    });
    const preview = page.locator('.character-recording-preview');
    const playback = page.getByRole('button', { name: '播放视频', exact: true });
    await playback.waitFor({ timeout: 3000 });
    const bounds = await playback.boundingBox();
    assert.ok(bounds.y < viewport.height * .35 && bounds.height >= 44, '播放控件应上置且便于触屏');
    assert.equal(await preview.evaluate(v => v.controls), false, '设备结果页不保留屏幕底部的原生控制条');
    assert.equal(await preview.evaluate(v => getComputedStyle(v).backgroundColor), 'rgba(0, 0, 0, 0)', '比例留白不能使用黑色容器');
    assert.equal(await preview.evaluate(v => getComputedStyle(v).objectFit), 'contain', '不得裁剪或拉伸人物冒充去黑边');
    await playback.click();
    await page.getByRole('button', { name: '暂停视频', exact: true }).waitFor();
    await page.getByRole('button', { name: '暂停视频', exact: true }).click();
    const seek = page.getByRole('slider', { name: '视频播放进度' });
    await seek.evaluate(el => { el.value = '5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.ok(Math.abs(await preview.evaluate(v => v.currentTime) - 5) < .2);
    await page.getByRole('button', { name: '重新播放', exact: true }).click();
    const normalScale = await preview.evaluate(v => {
      const r = v.getBoundingClientRect(); return Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
    });
    await page.getByRole('button', { name: '放大视频', exact: true }).click({ timeout: 3000 });
    await page.locator('.character-recording-media.is-expanded').waitFor({ timeout: 3000 });
    const expandedScale = await preview.evaluate(v => {
      const r = v.getBoundingClientRect(); return Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
    });
    assert.ok(expandedScale > normalScale, '放大按钮必须真的增大原比例视频显示，不只是换按钮图标');
    assert.equal(await page.evaluate(() => document.fullscreenElement), null, '不依赖广告机拒绝的原生全屏权限');
    await page.getByRole('button', { name: '还原视频', exact: true }).click();
    assert.equal(await page.locator('.character-recording-media.is-expanded').count(), 0);
    const surface = await page.locator('.character-recording-result').evaluate(el => ({
      background: getComputedStyle(el).backgroundColor, pattern: getComputedStyle(el).backgroundImage,
      color: getComputedStyle(el).color, animation: getComputedStyle(el).animationName,
    }));
    assert.notEqual(surface.background, 'rgb(245, 246, 248)', '结果页不再大面积白底');
    assert.notEqual(surface.pattern, 'none', '提供轻量静态背景纹理');
    assert.equal(surface.animation, 'none', '不增加背景动画负担');
    await preview.evaluate(video => video.play());
    assert.equal(await preview.evaluate(video => video.duration), seconds);
    const pixel = await preview.evaluate(video => {
      const canvas = document.createElement('canvas'); canvas.width = 480; canvas.height = 640;
      const ctx = canvas.getContext('2d'); ctx.drawImage(video, 0, 0, 480, 640);
      return [...ctx.getImageData(200, 100, 1, 1).data];
    });
    assert.ok(pixel.slice(0, 3).every(v => v > 230), `必须录RESULT白底，而非原始CAMERA灰底: ${pixel}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.screenshot({ path: path.join(out, `recording-result-${viewport.width}.png`) });
    if (viewport.width === 1440) for (const size of [{ width: 1080, height: 1920 }, { width: 768, height: 1024 }, { width: 320, height: 740 }]) {
      await page.setViewportSize(size);
      const controls = await page.locator('.character-playback-controls').boundingBox();
      const hud = await page.locator('.character-hud').boundingBox();
      assert.ok(controls.y < size.height * .35 && controls.y >= hud.y + hud.height, '上置控制条不与返回区重叠');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await page.screenshot({ path: path.join(out, `recording-result-${size.width}.png`) });
      if (size.width === 1080) {
        await page.getByRole('button', { name: '放大视频', exact: true }).click();
        await page.screenshot({ path: path.join(out, 'recording-expanded-1080.png') });
        await page.getByRole('button', { name: '还原视频', exact: true }).click();
      }
    }
    await page.setViewportSize(viewport);
    const stored = fixture.h.db.prepare('SELECT * FROM character_recording ORDER BY id DESC LIMIT 1').get();
    assert.ok(stored.byte_size > 1000);
    assert.equal(uploads, 3);
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const phone = await mobile.newPage();
    await phone.route('**/api/**', async route => {
      const url = new URL(route.request().url()), endpoint = url.pathname.split('/api/')[1];
      return route.fulfill({ response: await route.fetch({ url: `${fixture.address}/api/${endpoint}${url.search}` }) });
    });
    await phone.goto(`${base}api/consumer/recordings/${stored.token}`);
    await phone.getByRole('link', { name: '保存视频', exact: true }).waitFor();
    await phone.locator('video').evaluate(video => video.play());
    assert.equal(await phone.locator('video').evaluate(video => video.duration), seconds);
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await phone.screenshot({ path: path.join(out, 'recording-phone.png') });
    await mobile.close();
    assert.deepEqual(errors, []);
    await page.getByRole('button', { name: '返回角色列表', exact: true }).click();
    await page.locator('.consumer-grid').waitFor();
    assert.equal(await page.locator('.character-recording-preview').count(), 0);
    await context.close();
    console.log(`PASS ${viewport.width}: ${playbackOnly ? '录像播放专项，未运行全部中断反例' : '摄像头/SDK/编码器/切后台阶段诊断'}、503及422业务码、真实${seconds}秒MediaRecorder、远端RESULT轨道、失败无二维码、重试真实转MP4、领取及离页释放；云SDK为隔离夹具`);
  }
} finally {
  clearInterval(clock);
  await browser.close();
  await fixture.close();
}
