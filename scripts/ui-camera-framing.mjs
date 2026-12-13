import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDeviceSettings, openFixture, sizes } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const output = path.join(root, 'logs', 'camera-framing');
fs.mkdirSync(output, { recursive: true });
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of [sizes[0], sizes[3]]) {
    const f = await openFixture(browser, root, base, viewport, { home: true, hardware: 'record' });
    const p = f.page;
    try {
      await p.evaluate(() => localStorage.setItem('shanshang.tryon-framing.v1', '70'));
      await p.clock.runFor(2000);
      await p.waitForLoadState('networkidle');
      assert.equal(f.audit.sdkLoads, 1, 'SDK代码须在首页预载，不能等打开相机再解析');
      assert.deepEqual(f.audit.rtcLoads, ['agora']);
      assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1, '首页已提前采集相机');
      await p.getByRole('button', { name: '流行男装', exact: true }).click();
      await p.locator('.garment-try').first().click();
      await p.waitForFunction(() => window.sdkAudit.connections === 1);
      assert.equal(await p.evaluate(() => window.hardwareChanges), 0, '进入时不重设对焦/变焦');
      assert.equal(await p.evaluate(() => window.headAudit.messages.length), 0, '不做人像计算');
      for (const selector of ['.tryon-stage > .tryon-local', '.tryon-stage > .tryon-remote']) {
        const bounds = await p.locator(selector).boundingBox();
        assert.deepEqual(bounds, { x: 0, y: 0, width: viewport.width, height: viewport.height },
          '旧70%设置也不能缩小视频或露出白边');
      }
      await p.screenshot({ path: path.join(output, `full-frame-${viewport.width}.png`) });
      await p.getByRole('button', { name: '返回', exact: true }).click();
      await p.getByRole('button', { name: '返回首页', exact: true }).click();
      await openDeviceSettings(p);
      const settings = p.getByRole('dialog', { name: '设备设置', exact: true });
      await settings.getByRole('button', { name: '取景设置', exact: true }).click();
      const panel = p.getByRole('dialog', { name: '取景设置', exact: true });
      const zoom = panel.getByRole('slider', { name: '摄像头变焦' });
      await zoom.waitFor();
      assert.equal(await zoom.getAttribute('min'), '1');
      assert.equal(await zoom.getAttribute('max'), '4');
      assert.equal(await p.evaluate(() => window.hardwareChanges), 0, '检测能力不自动更改硬件');
      await zoom.fill('3');
      await panel.getByRole('checkbox', { name: '自动对焦' }).check();
      await panel.getByRole('button', { name: '保存', exact: true }).click();
      await p.waitForFunction(() => window.hardwareChanges === 1);
      assert.deepEqual(await p.evaluate(() => window.cameraControls), [{
        advanced: [{ zoom: 3, focusMode: 'continuous' }],
      }]);
      await panel.getByText('已保存', { exact: true }).waitFor();
      await p.screenshot({ path: path.join(output, `settings-${viewport.width}.png`) });
      await panel.getByRole('button', { name: '关闭', exact: true }).click();
      await settings.getByRole('button', { name: '关闭', exact: true }).click();
      await p.getByRole('button', { name: '流行男装', exact: true }).click();
      await p.waitForFunction(() => window.cameraAudit.requests.length >= 3);
      assert.equal(await p.evaluate(() => window.hardwareChanges), 1, '再次进入不调用applyConstraints');
      assert.deepEqual(await p.evaluate(() => window.cameraAudit.requests.at(-1).video.advanced),
        [{ zoom: 3, focusMode: 'continuous' }], '已保存硬件设置在首次采集约束中传入');
      assert.deepEqual(f.audit.errors, []);
      assert.deepEqual(f.audit.unexpected, []);
      console.log(`PASS ${viewport.width}: 首页面预载、进入无重配/人像计算、原大小无白边、手动硬件变焦并保存`);
    } finally { await f.context.close(); }
  }
  const f = await openFixture(browser, root, base, sizes[3], { home: true });
  try {
    const p = f.page;
    await openDeviceSettings(p);
    await p.getByRole('button', { name: '取景设置', exact: true }).click();
    await p.getByText('此摄像头未提供变焦或对焦调节', { exact: true }).waitFor();
    assert.equal(await p.getByRole('slider', { name: '人物显示比例' }).count(), 0);
    assert.equal(await p.getByRole('button', { name: '保存', exact: true }).isDisabled(), true);
    console.log('PASS 不支持硬件调节时明确显示，不使用画面缩小代替');
  } finally { await f.context.close(); }
  for (const hardware of ['ptz', 'manual', 'reject', 'ignore', 'pending']) {
    const f = await openFixture(browser, root, base, sizes[3], { home: true, hardware });
    const p = f.page;
    try {
      await openDeviceSettings(p);
      await p.getByRole('button', { name: '取景设置', exact: true }).click();
      const panel = p.getByRole('dialog', { name: '取景设置', exact: true });
      await panel.getByRole('slider', { name: '摄像头变焦' }).fill('3');
      await p.evaluate(() => { window.framingStreams = [...window.cameraAudit.streams]; });
      if (hardware === 'manual') {
        await panel.getByRole('checkbox', { name: '自动对焦' }).uncheck();
        await panel.getByRole('slider', { name: '对焦距离' }).fill('6');
      }
      await panel.getByRole('button', { name: '保存', exact: true }).click();
      if (hardware === 'manual' || hardware === 'ptz') {
        await panel.getByText('已保存', { exact: true }).waitFor();
        assert.deepEqual(await p.evaluate(() => JSON.parse(localStorage.getItem('shanshang.camera-preferences.v1'))),
          hardware === 'manual' ? { zoom: 3, focusMode: 'manual', focusDistance: 6 }
            : { zoom: 3, focusMode: 'manual' });
      } else if (hardware === 'reject' || hardware === 'ignore') {
        await panel.getByText(hardware === 'reject' ? 'Device rejected settings'
          : '摄像头未接受此设置，请重新调整', { exact: true }).waitFor();
        assert.equal(await p.evaluate(() => localStorage.getItem('shanshang.camera-preferences.v1')), null);
      } else {
        await p.waitForFunction(() => typeof window.releaseHardware === 'function');
        await panel.getByRole('button', { name: '关闭', exact: true }).click();
        await p.evaluate(() => window.releaseHardware());
        assert.equal(await p.evaluate(() => localStorage.getItem('shanshang.camera-preferences.v1')), null,
          '关闭后迟到的硬件设置结果不能写入配置');
      }
      if (hardware !== 'pending') await panel.getByRole('button', { name: '关闭', exact: true }).click();
      assert.ok(await p.evaluate(() => window.framingStreams.every(stream =>
        stream.getTracks().every(track => track.readyState === 'ended'))), '设置关闭后释放设置专用相机');
      await p.waitForFunction(() => document.querySelector('.camera-warmup video')?.readyState >= 2);
      assert.deepEqual(f.audit.errors, []);
      console.log(`PASS 硬件设置 ${hardware}: 结果核验和相机释放`);
    } finally { await f.context.close(); }
  }
  const denied = await openFixture(browser, root, base, sizes[3], { home: true, hardware: 'ptz-denied' });
  try {
    const p = denied.page;
    await p.evaluate(() => localStorage.setItem('shanshang.camera-preferences.v1', '{"zoom":3}'));
    await p.getByRole('button', { name: '流行男装', exact: true }).click();
    await p.locator('.garment-try').first().click();
    await p.waitForFunction(() => window.sdkAudit.connections === 1);
    assert.equal(await p.locator('.tryon-local video').evaluate(video => video.readyState >= 2), true);
    assert.equal(await p.evaluate(() => window.hardwareChanges), 0);
    assert.deepEqual(denied.audit.errors, []);
    console.log('PASS 旧客户端拒绝变焦权限时仍可进入普通镜像，不中断相机');
  } finally { await denied.context.close(); }
} finally { await browser.close(); }
