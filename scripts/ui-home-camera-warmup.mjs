import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDeviceSettings, openFixture, sizes } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true, args: [
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
] });
try {
  for (const viewport of [sizes[0], sizes[3]]) {
    const f = await openFixture(browser, root, base, viewport, { home: true, nativeCamera: true });
    const p = f.page;
    try {
      await p.waitForFunction(() => window.cameraAudit.requests.length === 1);
      await p.waitForFunction(() => document.querySelector('.camera-warmup video')?.readyState >= 2);
      await p.evaluate(() => {
        window.originalPreview = document.querySelector('.camera-warmup video');
        window.originalCamera = window.originalPreview.srcObject;
      });
      assert.equal(f.audit.keys, 0, '首页只预热摄像头，不获取生成凭证');
      assert.equal(await p.evaluate(() => window.sdkAudit.inputs.length), 0);
      await p.getByRole('button', { name: '流行男装', exact: true }).click();
      await p.waitForFunction(() => window.sdkAudit.inputs.length === 1);
      assert.equal(await p.evaluate(() => document.querySelector('.camera-warmup video') === window.originalPreview), true);
      await p.locator('.garment-try').first().click();
      await p.locator('.camera-ready').waitFor();
      assert.equal(await p.evaluate(() => document.querySelector('.tryon-local video').srcObject === window.originalCamera), true);
      await p.waitForFunction(() => window.sdkAudit.connections === 1);
      await p.getByRole('button', { name: '返回', exact: true }).click();
      await p.getByRole('button', { name: '返回首页', exact: true }).click();
      assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1, '首页、选衣、试穿往返不重新采集');
      assert.equal(await p.evaluate(() => window.originalCamera.getTracks()[0].readyState), 'live');
      const before = await p.evaluate(() => window.originalPreview.getVideoPlaybackQuality().totalVideoFrames);
      await p.waitForFunction(before => window.originalPreview.getVideoPlaybackQuality().totalVideoFrames > before, before);
      await p.getByRole('button', { name: '星座轮盘', exact: true }).click();
      await p.waitForFunction(() => window.originalCamera.getTracks()[0].readyState === 'ended');
      assert.equal(f.audit.segments, 0, '未有稳定结果，不产生计费时段');
      assert.deepEqual(f.audit.errors, []);
      assert.deepEqual(f.audit.unexpected, []);
      console.log(`PASS ${viewport.width}: 首页真实模拟相机出帧、三页同流往返、其他页面释放`);
    } finally { await f.context.close(); }
  }
  for (const target of ['摄像头', '取景设置']) {
    const f = await openFixture(browser, root, base, sizes[3], { home: true, hardware: 'record' });
    try {
      await f.page.waitForFunction(() => window.cameraAudit.streams.length === 1);
      await openDeviceSettings(f.page);
      await f.page.getByRole('dialog', { name: '设备设置', exact: true }).getByRole('button', { name: target, exact: true }).click();
      await f.page.waitForFunction(() => window.cameraAudit.streams[0].getTracks()[0].readyState === 'ended');
      const dialog = f.page.getByRole('dialog', { name: target, exact: true });
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      await f.page.waitForFunction(() => document.querySelector('.camera-warmup video')?.readyState >= 2);
      assert.deepEqual(f.audit.errors, []);
      console.log(`PASS ${target}: 设置打开释放预热，关闭后恢复`);
    } finally { await f.context.close(); }
  }
  for (const mode of ['denied', 'capture-unavailable']) {
    const f = await openFixture(browser, root, base, sizes[3], { home: true, mode });
    try {
      await f.page.clock.runFor(1000);
      assert.equal(await f.page.evaluate(() => window.cameraAudit.requests.length),
        mode === 'denied' ? 1 : 2, '权限或采集失败不得无限重试');
      assert.equal(f.audit.keys, 0);
      assert.equal(await f.page.locator('.demo-cover-grid .demo-cover').count(), 6, '预热失败不阻塞首页操作');
      assert.deepEqual(f.audit.errors, []);
      console.log(`PASS ${mode}: 预热失败不阻塞首页、不启动生成或反复采集`);
    } finally { await f.context.close(); }
  }
  const f = await openFixture(browser, root, base, sizes[3], { home: true, mode: 'camera-pending' });
  try {
    await f.page.waitForFunction(() => window.cameraAudit.requests.length === 1);
    await f.page.getByRole('button', { name: '流行男装', exact: true }).click();
    await f.page.locator('.garment-try').first().click();
    await f.page.evaluate(() => window.resolveCamera());
    await f.page.waitForFunction(() => window.sdkAudit.connections === 1);
    assert.equal(await f.page.evaluate(() => window.cameraAudit.requests.length), 1, '快速切页共用尚未完成的采集');
    await f.page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await f.page.waitForFunction(() => window.cameraAudit.streams.every(s => s.getTracks().every(t => t.readyState === 'ended')));
    assert.deepEqual(f.audit.errors, []);
    console.log('PASS 快速点击不重复采集，进入后台释放相机');
  } finally { await f.context.close(); }
} finally { await browser.close(); }
