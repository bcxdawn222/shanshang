import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDeviceSettings, openFixture } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const browser = await chromium.launch({ headless: true });
const output = path.join(root, 'logs', 'device-camera');
fs.mkdirSync(output, { recursive: true });

try {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const f = await openFixture(browser, root, base, viewport, { home: true });
    const { page, context } = f;
    try {
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.evaluate(() => {
        const devices = [{ name: '<b>USB 摄像头</b>', disabled: false }];
        window.cameraControlAudit = { calls: [], mode: 'normal', state: { enabled: false, userDenied: true, desktopDenied: false, systemDenied: false, devices } };
        window.MagicMirrorKiosk = {
          async getCameraStatus() {
            window.cameraControlAudit.calls.push('status');
            if (window.cameraControlAudit.mode === 'malformed') return { enabled: 'yes' };
            return window.cameraControlAudit.state;
          },
          async setCameraEnabled(enabled) {
            const audit = window.cameraControlAudit;
            audit.calls.push(enabled ? 'on' : 'off');
            if (audit.mode === 'uac-cancel') throw new Error('需要在 Windows 弹出的管理员确认中点“是”');
            audit.state = { ...audit.state, enabled, userDenied: !enabled };
            return audit.state;
          },
        };
      });
      const open = async () => {
        const settings = await openDeviceSettings(page);
        await settings.getByRole('button', { name: '摄像头', exact: true }).click();
      };
      await open();
      const dialog = page.getByRole('dialog', { name: '摄像头', exact: true });
      const current = dialog.locator('.device-camera-current');
      const enable = dialog.getByRole('button', { name: '开启摄像头', exact: true });
      const disable = dialog.getByRole('button', { name: '关闭摄像头', exact: true });
      await page.waitForFunction(() => document.querySelector('.device-camera-current')?.textContent?.startsWith('摄像头已关闭'));
      assert.match(await current.innerText(), /Windows 摄像头开关已关闭/);
      assert.equal(await dialog.locator('b').count(), 0, '设备名作为纯文本渲染');
      assert.equal(await disable.isVisible(), false, '已关闭时只显示开启');
      await page.screenshot({ path: path.join(output, `off-${viewport.width}.png`) });
      await enable.click();
      await page.waitForFunction(() => document.querySelector('.device-camera-current')?.textContent === '摄像头已开启');
      assert.equal(await enable.isVisible(), false, '已开启时只显示关闭');
      await page.screenshot({ path: path.join(output, `on-${viewport.width}.png`) });
      await disable.click();
      await page.waitForFunction(() => document.querySelector('.device-camera-current')?.textContent?.startsWith('摄像头已关闭'));
      await page.evaluate(() => { window.cameraControlAudit.mode = 'uac-cancel'; });
      await enable.click();
      await page.waitForFunction(() => /管理员确认/.test(document.querySelector('.device-camera-message')?.textContent || ''));
      assert.equal(await enable.isEnabled(), true, '授权取消后可再次开启');
      await page.evaluate(() => { window.cameraControlAudit.mode = 'malformed'; });
      await dialog.getByRole('button', { name: '重新检测', exact: true }).click();
      await page.waitForFunction(() => /状态无效/.test(document.querySelector('.device-camera-message')?.textContent || ''));
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      await page.evaluate(() => { delete window.MagicMirrorKiosk; });
      await open();
      await page.waitForFunction(() => /1\.0\.7/.test(document.querySelector('.device-camera-current')?.textContent || ''));
      assert.equal(await enable.isDisabled(), true);
      assert.deepEqual(await page.evaluate(() => window.cameraControlAudit.calls), ['status', 'on', 'off', 'on', 'status']);
      assert.deepEqual(errors, []);
      console.log(`PASS ${viewport.width}: 设置内摄像头入口、状态说明、开启/关闭、管理员确认取消、无效返回及旧客户端提示；本机接口模拟，未改动系统摄像头`);
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
