import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openFixture, sizes } from './tryon-display-fixture.mjs';
import { checkCameraRecovery } from './tryon-camera-regression.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const output = path.join(root, 'discuss/tryon-reference-refresh/screens',
  new URL(base).hostname === '127.0.0.1' ? (process.env.DEVICE_UI_DIST ? 'local-build' : 'local') : 'online');
fs.mkdirSync(output, { recursive: true });
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const browser = await chromium.launch({ headless: true, channel: 'chromium',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const results = [];
async function whiteSurface(page, name) {
  const png = await page.screenshot({ path: path.join(output, `${name}.png`), animations: 'disabled' });
  const colors = await page.evaluate(() => ({
    surfaces: ['body', '#app', '#view'].map(selector =>
      getComputedStyle(document.querySelector(selector)).backgroundColor),
    foreground: getComputedStyle(document.body).color,
    scheme: getComputedStyle(document.body).colorScheme,
    black: document.body.classList.contains('theme-black'),
  }));
  assert.deepEqual(colors.surfaces, Array(3).fill('rgb(255, 255, 255)'), `${name} 全部页面基底为白色`);
  assert.equal(colors.foreground, 'rgb(29, 29, 31)');
  assert.equal(colors.scheme, 'light');
  assert.equal(colors.black, false, '后台旧黑色配置不再覆盖白底');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  const pixels = await page.evaluate(async b64 => {
    const image = new Image(); image.src = `data:image/png;base64,${b64}`; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
    return [[4, 4], [innerWidth - 4, innerHeight - 4]].map(([x, y]) =>
      [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3));
  }, png.toString('base64'));
  for (const pixel of pixels) assert.deepEqual(pixel, [255, 255, 255], `${name} 页面边缘白底像素`);
}
async function enter(page) {
  await page.locator('.garment-card').first().click();
  try {
    await page.waitForFunction(() => window.sdkAudit.frames.length === window.sdkAudit.connections
      && window.sdkAudit.connections > 0);
  } catch (error) {
    console.log('试穿连接诊断:', await page.evaluate(() => ({
      status: document.querySelector('.tryon-status')?.textContent,
      heads: window.headAudit, camera: window.cameraAudit.requests,
      video: document.querySelector('.tryon-local video')?.readyState,
    })));
    throw error;
  }
  await page.waitForFunction(() => document.querySelector('.tryon-local video')?.readyState >= 2);
}
async function frame(page) {
  await page.evaluate(() => window.sdkAudit.frames.at(-1)());
  await page.waitForFunction(() => !document.querySelector('.badge-qr').disabled);
}
function clean(audit) {
  assert.deepEqual(audit.errors, []);
  assert.deepEqual(audit.unexpected, []);
}
async function screenshot(page, name, raw = false) {
  const png = await page.screenshot({ path: path.join(output, `${name}.png`), animations: 'disabled' });
  const samples = await page.evaluate(async b64 => {
    const image = new Image(); image.src = `data:image/png;base64,${b64}`; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
    return [[innerWidth / 2, innerHeight * .1], [innerWidth / 2, innerHeight * .9], [innerWidth * .25, innerHeight * .3]]
      .map(([x, y]) => [...ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data].slice(0, 3));
  }, png.toString('base64'));
  for (const [index, color] of samples.entries()) {
    const original = raw;
    assert.ok(color.every(c => original ? c >= 110 && c <= 130 : c > 240),
      `${name}: ${raw ? '原始摄像头预览' : '直接显示完整远端视频'}，实际 ${color}`);
  }
}
try {
  if (process.env.DEVICE_CAMERA_ONLY) {
    await checkCameraRecovery(browser, root, base, output);
    process.exitCode = 0;
  } else {
  for (const viewport of sizes) {
    for (const theme of ['black', 'white']) {
      const { page, context, audit } = await openFixture(browser, root, base, viewport,
        { theme, home: true, liveAdmin: new URL(base).hostname !== '127.0.0.1' });
      await page.getByRole('heading', { name: '随心穿搭', exact: true }).waitFor();
      await page.locator('.demo-picture img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
      await whiteSurface(page, `home-${theme}-${viewport.width}`);
      await page.clock.runFor(31_000);
      await whiteSurface(page, `heartbeat-${theme}-${viewport.width}`);
      await page.getByRole('button', { name: '后台管理', exact: true }).click();
      await page.frameLocator('.device-admin-frame').getByRole('heading', { name: '商家登录', exact: true }).waitFor();
      assert.ok((await page.locator('.device-admin-frame').getAttribute('src')).endsWith('/sl/admin/#/merchant/login'));
      const backend = await page.locator('.device-admin-frame').boundingBox();
      assert.ok(backend.height >= viewport.height * .45, '后台使用剩余屏幕高度，避免默认150px截断表单');
      if (new URL(base).hostname !== '127.0.0.1') {
        await page.frameLocator('.device-admin-frame').getByRole('textbox', { name: '用户名', exact: true }).waitFor();
        await page.frameLocator('.device-admin-frame').getByRole('button', { name: '登录', exact: true }).waitFor();
      }
      await page.clock.fastForward(61 * 60_000);
      assert.equal(await page.locator('.device-admin-frame').count(), 1, '后台设置期间不因待机计时退出');
      await whiteSurface(page, `backend-${theme}-${viewport.width}`);
      await page.getByRole('button', { name: '返回首页', exact: true }).click();
      assert.equal(await page.locator('.device-admin-frame').count(), 0);
      await page.getByRole('heading', { name: '随心穿搭', exact: true }).waitFor();
      for (const name of ['运势穿搭', 'AI智趣推荐', '星座轮盘']) {
        await page.getByRole('button', { name, exact: true }).click();
        await page.getByRole('heading', { name, exact: true }).waitFor();
        await whiteSurface(page, `${name}-${theme}-${viewport.width}`);
        await page.getByRole('button', { name: '返回首页', exact: true }).click();
      }
      await page.getByRole('button', { name: '流行男装', exact: true }).click();
      await page.locator('.garment-card').first().waitFor();
      await whiteSurface(page, `library-${theme}-${viewport.width}`);
      assert.equal(await page.locator('.garment-grid').evaluate(el =>
        getComputedStyle(el).gridTemplateColumns.split(' ').length), viewport.width < 768 ? 2 : 3);
      await enter(page);
      assert.equal(await page.locator('.badge-qr').isDisabled(), true);
      await screenshot(page, `camera-${theme}-${viewport.width}`, true);
      await frame(page);
      const layout = await page.evaluate(() => {
        const rect = selector => {
          const r = document.querySelector(selector).getBoundingClientRect();
          return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        };
        return { stage: rect('.tryon-stage'), side: rect('.tryon-sidebar'), rail: rect('.tryon-rail'),
          controls: rect('.tryon-controls'), bar: rect('.tryon-bar'), end: rect('.tryon-end'),
          background: getComputedStyle(document.querySelector('.tryon')).backgroundColor,
          gray: getComputedStyle(document.querySelector('.tryon-sidebar')).backgroundColor,
          radius: parseFloat(getComputedStyle(document.querySelector('.tryon-sidebar')).borderRadius),
          fit: getComputedStyle(document.querySelector('.tryon-remote video')).objectFit,
          overflow: document.documentElement.scrollWidth > innerWidth };
      });
      assert.equal(layout.background, 'rgb(255, 255, 255)');
      assert.match(layout.gray, /224, 224, 228/);
      assert.ok(layout.radius >= 16);
      assert.equal(layout.stage.width, viewport.width);
      assert.equal(layout.stage.height, viewport.height);
      assert.ok(layout.side.right <= viewport.width - 10 && layout.side.y >= 10);
      assert.ok(layout.side.width < (viewport.width >= 768 ? 180 : 110));
      assert.ok(layout.rail.height >= 100);
      assert.ok(layout.controls.bottom <= layout.bar.y);
      assert.ok(layout.end.height >= 40 && layout.end.height <= 44);
      assert.equal(layout.fit, 'cover'); assert.equal(layout.overflow, false);
      const sdk = await page.evaluate(() => ({
        stream: window.sdkAudit.stream, prompt: window.sdkAudit.options[0].context.prompt,
        model: window.sdkAudit.models[0].model,
        faceRestoration: window.sdkAudit.options[0].faceRestoration,
        beautyDisabled: window.sdkAudit.beauty.every(value => value === undefined),
        workers: window.headAudit.messages.length,
      }));
      assert.equal(sdk.stream.maximumBitrate, 3000, '默认编码上限生效，保留网络自适应');
      assert.equal(sdk.stream.encoderPreference, 'maintainFramerate');
      assert.equal(sdk.model, 'x2.1'); assert.equal(sdk.faceRestoration, true);
      assert.equal(sdk.beautyDisabled, true); assert.equal(sdk.workers, 0);
      assert.match(sdk.prompt, /^将参考图的上衣穿到视频人物身上/);
      assert.match(sdk.prompt, /不美颜、不瘦身/);
      await screenshot(page, `result-${theme}-${viewport.width}`);
      await page.locator('.tryon-thumb').nth(1).click();
      assert.equal(await page.evaluate(() => window.sdkAudit.sets.length), 1);
      assert.equal(await page.evaluate(() => window.sdkAudit.connections), 1);
      await page.locator('.tryon-rail').evaluate(el => { el.scrollTop = el.scrollHeight; });
      assert.ok(await page.locator('.tryon-rail').evaluate(el => el.scrollTop > 0));
      await page.getByRole('button', { name: '结束试穿', exact: true }).click();
      await page.waitForFunction(() => window.sdkAudit.disconnects === 1);
      assert.equal(await page.locator('.remote-ready').count(), 0);
      assert.equal(await page.locator('.tryon').count(), 1);
      assert.equal(await page.locator('.badge-qr').isDisabled(), true);
      assert.equal(await page.evaluate(() => window.cameraAudit.streams[0].getVideoTracks()[0].readyState), 'live');
      await screenshot(page, `finished-${theme}-${viewport.width}`, true);
      await page.getByRole('button', { name: '返回', exact: true }).click();
      assert.equal(await page.evaluate(() => window.cameraAudit.streams[0].getVideoTracks()[0].readyState), 'ended');
      clean(audit); results.push({ viewport, theme, layout, sdk }); await context.close();
    }
    console.log(`PASS ${viewport.width}x${viewport.height}: 黑白主题、白底全屏像素、灰色右栏、紧凑控件、滚动换衣、结束恢复摄像头、退出释放`);
  }
  const timed = await openFixture(browser, root, base, sizes[0], { maximum: 30 });
  const p = timed.page;
  await p.evaluate(() => localStorage.setItem('shanshang.tryon-minutes.v1.DISPLAY1', '30'));
  await enter(p);
  assert.equal(await p.evaluate(() => JSON.parse(localStorage.getItem('shanshang.events.v1') || '[]')
    .filter(e => e.type === 'tryon_start').length), 0, '首帧前不开始平台服饰计时');
  await p.clock.fastForward(10_000);
  assert.equal(await p.locator('.tryon-remaining').textContent(), '01:00', '等首帧期间不计服饰时长');
  await frame(p);
  await p.clock.fastForward(10_000);
  await p.locator('.tryon-thumb').nth(1).click();
  assert.equal(await p.locator('.tryon-remaining').textContent(), '00:50');
  await p.getByRole('button', { name: '时长设置', exact: true }).click();
  assert.deepEqual(await p.getByLabel('本机试穿时长').locator('option').allTextContents(), ['1 分钟']);
  assert.doesNotMatch(await p.locator('.tryon-settings').textContent(), /跟随后台/);
  const modal = await p.locator('.tryon-settings .glass-modal-card').boundingBox();
  assert.ok(modal.width <= 360);
  await p.screenshot({ path: path.join(output, 'settings.png') });
  await p.getByRole('button', { name: '保存', exact: true }).click();
  assert.equal(await p.locator('.tryon-remaining').textContent(), '00:50');
  await p.clock.fastForward(50_000);
  await p.waitForFunction(() => window.sdkAudit.disconnects === 1);
  assert.equal(await p.locator('.remote-ready').count(), 0);
  const beforePreview = await p.evaluate(() => JSON.parse(localStorage.getItem('shanshang.events.v1') || '[]')
    .filter(e => e.type === 'tryon_start').length);
  await p.clock.fastForward(10_000);
  assert.equal(await p.evaluate(() => JSON.parse(localStorage.getItem('shanshang.events.v1') || '[]')
    .filter(e => e.type === 'tryon_start').length), beforePreview, '原始预览不另开平台试穿时段');
  await screenshot(p, 'timeout-camera', true);
  await p.locator('.tryon-thumb').nth(1).click();
  await p.waitForFunction(() => window.sdkAudit.connections === 2);
  await frame(p);
  assert.equal(await p.locator('.tryon-remaining').textContent(), '01:00');
  assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1, '重用原始摄像头');
  await p.clock.fastForward(20_000);
  await p.evaluate(() => window.sdkAudit.lost());
  await p.clock.fastForward(3_000);
  await p.waitForFunction(() => window.sdkAudit.connections === 3);
  await frame(p);
  assert.equal(await p.locator('.tryon-remaining').textContent(), '00:37', '重连不延长单轮');
  await p.clock.fastForward(37_000);
  await p.waitForFunction(() => window.sdkAudit.disconnects === 3);
  clean(timed.audit); await timed.context.close();
  console.log('PASS 旧30分钟设置无效、首帧起计、切衣不延长、最长一分钟、结束同件重启、重连不延长');

  for (const landscape of [false, true]) {
    const { page, context, audit } = await openFixture(browser, root, base, sizes[0], { landscape, mode: 'early' });
    await enter(page); await page.waitForFunction(() => !document.querySelector('.badge-qr').disabled);
    await screenshot(page, `ratio-${landscape ? 'landscape' : 'portrait'}`);
    await page.getByRole('button', { name: '扫码领优惠', exact: true }).click();
    await page.getByRole('button', { name: '确认', exact: true }).click();
    await page.getByRole('heading', { name: '微信扫码保存试穿照片', exact: true }).waitFor();
    const start = audit.upload.indexOf(Buffer.from([0xff, 0xd8, 0xff]));
    const end = audit.upload.lastIndexOf(Buffer.from([0xff, 0xd9])) + 2;
    assert.ok(start >= 0 && end > start);
    const jpeg = audit.upload.subarray(start, end);
    fs.writeFileSync(path.join(output, `snapshot-${landscape ? 'landscape' : 'portrait'}.jpg`), jpeg);
    const colors = await page.evaluate(async ({ b64, landscape }) => {
      const image = new Image(); image.src = `data:image/jpeg;base64,${b64}`; await image.decode();
      const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
      const ctx = c.getContext('2d'); ctx.drawImage(image, 0, 0);
      const w = image.width, h = landscape ? 360 : 640;
      return [[20, 20], [w - 20, 20], [20, h - 20], [w - 20, h - 20]]
        .map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3));
    }, { b64: jpeg.toString('base64'), landscape });
    assert.ok(colors[0][0] > 200 && colors[0][1] < 50, '截图直接取远端视频完整四角');
    assert.ok(colors[1][1] > 200 && colors[1][0] < 50);
    assert.ok(colors[2][2] > 200 && colors[2][0] < 50);
    assert.ok(colors[3][0] > 200 && colors[3][1] > 200);
    clean(audit); await context.close();
  }
  console.log('PASS 早到首帧、横竖源全屏像素、扫码保存完整输出四角');
  for (const mode of ['denied', 'pending', 'camera-pending']) {
    const { page, context, audit } = await openFixture(browser, root, base, sizes[3], { mode });
    await page.locator('.garment-card').first().click();
    if (mode === 'denied') {
      await page.locator('.tryon-status-text').getByText('摄像头已关闭或没有权限，请工作人员在“设置 → 摄像头”中开启。', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.sdkAudit.connections), 0);
    } else if (mode === 'pending') {
      await page.waitForFunction(() => Boolean(window.sdkAudit.resolve));
      await page.getByRole('button', { name: '结束试穿', exact: true }).click();
      await page.evaluate(() => { window.sdkAudit.resolve(); });
      await page.waitForFunction(() => window.sdkAudit.disconnects === 1);
      await page.evaluate(() => window.sdkAudit.frames[0]());
      assert.equal(await page.locator('.remote-ready').count(), 0);
      assert.equal(await page.locator('.badge-qr').isDisabled(), true);
      await page.getByRole('button', { name: '返回', exact: true }).click();
      assert.equal(await page.evaluate(() => window.cameraAudit.streams[0].getVideoTracks()[0].readyState), 'ended');
    } else {
      await page.waitForFunction(() => Boolean(window.resolveCamera));
      await page.getByRole('button', { name: '返回', exact: true }).click();
      await page.evaluate(() => window.resolveCamera());
      await page.waitForFunction(() => window.cameraAudit.streams[0].getVideoTracks()[0].readyState === 'ended');
      assert.equal(await page.evaluate(() => window.sdkAudit.connections), 0);
    }
    clean(audit); await context.close();
  }
  await checkCameraRecovery(browser, root, base, output);
  fs.writeFileSync(path.join(output, 'observations.json'), JSON.stringify(results, null, 2));
  console.log(`PASS 权限拒绝、待决连接结束、迟到首帧、待决摄像头退出释放；真实Xmax会话0；输出 ${output}`);
  }
} finally { await browser.close(); }
