import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openFixture } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const screenDir = path.join(root, 'spec/changes/security-billing-architecture-hardening/screens');
fs.mkdirSync(screenDir, { recursive: true });

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const browser = await chromium.launch({ headless: true });

try {
  for (const viewport of [{ width: 1080, height: 1920 }, { width: 390, height: 844 }]) {
    const f = await openFixture(browser, root, base, viewport, { home: true, maintenancePin: '886629' });
    const { page, context, audit } = f;
    try {
      // 1. 公开首页严禁直接暴露设置、关机、重启、Wi-Fi 等运维控件
      assert.deepEqual(await page.locator('.demo-home-tools > button').allTextContents(), ['精选试穿']);
      for (const hidden of ['设备设置', '设置', '关闭设备', '重启设备', 'Wi-Fi 网络']) {
        assert.equal(await page.getByRole('button', { name: hidden, exact: true }).count(), 0,
          `公开首页不得暴露「${hidden}」`);
      }
      if (viewport.width === 1080) {
        await page.screenshot({ path: path.join(screenDir, 'home-public-1080.png') });
      }

      // 2. 连点 4 次不弹出 PIN 门禁；第 5 次弹出 6 位维护 PIN 弹窗
      const trigger = page.locator('[data-maintenance-trigger="true"]');
      const pinDialog = page.getByRole('dialog', { name: '设备维护验证', exact: true });
      const settingsDialog = page.getByRole('dialog', { name: '设备设置', exact: true });
      for (let i = 0; i < 4; i += 1) await trigger.click();
      assert.equal(await pinDialog.isVisible(), false, '4 次点击不得触发运维 PIN 弹窗');
      await trigger.click();
      await pinDialog.waitFor();
      assert.equal(await settingsDialog.isVisible(), false, '未校验 PIN 前不得打开设备设置');

      // 3. 输入错误 PIN 必须拒绝并显示错误提示
      const pinInput = pinDialog.getByLabel('维护 PIN 码', { exact: true });
      const submit = pinDialog.getByRole('button', { name: '确认进入', exact: true });
      await pinInput.fill('000000');
      await submit.click();
      await pinDialog.getByRole('alert').getByText('维护 PIN 码不正确').waitFor();
      assert.equal(await settingsDialog.isVisible(), false, '错误 PIN 不得解锁设置面板');
      if (viewport.width === 1080) {
        await page.screenshot({ path: path.join(screenDir, 'pin-gate-error-1080.png') });
      }

      // 4. 输入正确 PIN 解锁设备设置（内含 Wi-Fi / 关机 / 重启等高危项）
      await pinInput.fill('886629');
      await submit.click();
      await settingsDialog.waitFor();
      assert.equal(await pinDialog.isVisible(), false);
      assert.equal(await settingsDialog.getByRole('button', { name: 'Wi-Fi 网络', exact: true }).count(), 1);
      assert.equal(await settingsDialog.getByRole('button', { name: '关闭设备', exact: true }).count(), 1);
      assert.equal(await settingsDialog.getByRole('button', { name: '重启设备', exact: true }).count(), 1);
      if (viewport.width === 1080) {
        await page.screenshot({ path: path.join(screenDir, 'settings-unlocked-1080.png') });
      }

      // 5. 关闭设置面板后，10 分钟免密窗口内再次 5 连点直接进入设置无需重输 PIN
      await settingsDialog.getByRole('button', { name: '关闭', exact: true }).click();
      assert.equal(await settingsDialog.isVisible(), false);
      await page.clock.runFor(60_000);
      for (let i = 0; i < 5; i += 1) await trigger.click();
      await settingsDialog.waitFor();
      assert.equal(await pinDialog.isVisible(), false, '10 分钟维护窗口内再次进入不得重复弹窗要 PIN');

      assert.deepEqual(audit.errors, []);
      assert.deepEqual(audit.unexpected, []);
      console.log(`PASS ${viewport.width}: 公屏隐藏运维控件、5连点PIN门禁、错PIN拒收、正PIN解锁与10分钟免密窗口全部通过`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
