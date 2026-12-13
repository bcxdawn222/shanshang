import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDeviceSettings, openFixture, sizes } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'logs', 'flash-sequence');
fs.mkdirSync(output, { recursive: true });
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of [sizes[0], sizes[3]]) {
    const f = await openFixture(browser, root, process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/',
      viewport, { home: true, touch: true });
    try {
      const p = f.page;
      await openDeviceSettings(p, { touch: true });
      await p.getByRole('button', { name: '时长设置', exact: true }).tap();
      const dialog = p.getByRole('dialog', { name: '试穿时长', exact: true });
      const single = dialog.getByLabel('每次试穿（秒）', { exact: true });
      const flash = dialog.getByLabel('闪裳列表每件（秒）', { exact: true });
      assert.equal(await flash.count(), 1, '列表每件应能独立设置时长');
      await single.fill('11');
      await flash.fill('0');
      await dialog.getByRole('button', { name: '保存', exact: true }).tap();
      assert.equal(await dialog.isVisible(), true, '非法列表时长不应关闭设置');
      await flash.fill('4');
      await dialog.getByRole('button', { name: '保存', exact: true }).tap();
      await p.reload();
      await openDeviceSettings(p, { touch: true });
      await p.getByRole('button', { name: '时长设置', exact: true }).tap();
      assert.equal(await single.inputValue(), '11');
      assert.equal(await flash.inputValue(), '4', '刷新后两个时长独立保留');
      await dialog.getByRole('button', { name: '关闭', exact: true }).tap();
      await p.getByRole('dialog', { name: '设备设置', exact: true })
        .getByRole('button', { name: '关闭', exact: true }).tap();
      await p.getByRole('button', { name: '流行男装', exact: true }).tap();
      for (let i = 0; i < 3; i++) await p.locator('.garment-add').nth(i).tap();
      await p.locator('.flash-list-toggle').tap();
      await p.getByRole('button', { name: '开始试穿', exact: true }).tap();
      await p.waitForFunction(() => window.sdkAudit.connections === 1);
      const firstPrompt = await p.evaluate(() => window.sdkAudit.options[0].context.prompt);
      assert.match(firstPrompt, /背面.*合理补全/, '所有服饰都应约束背面补全');
      assert.match(firstPrompt, /颜色.*材质.*版型/, '前后保持同一件衣服');
      assert.match(firstPrompt, /不新增.*logo/, '不凭空添加标识');
      await p.clock.runFor(5000);
      assert.equal(await p.locator('.tryon-remaining').innerText(), '00:04',
        '生成等待不消耗每件体验时间');
      assert.equal(await p.evaluate(() => window.sdkAudit.options.length), 1);
      await p.evaluate(() => window.sdkAudit.frames.at(-1)());
      await p.locator('.remote-ready').waitFor();
      await p.evaluate(() => { window.sdkAudit.pauseSet = true; });
      await p.clock.runFor(4100);
      await p.waitForFunction(() => window.sdkAudit.sets.length === 1);
      assert.match(await p.evaluate(() => window.sdkAudit.sets[0]), /garment-2/);
      await p.clock.runFor(5000);
      assert.equal(await p.evaluate(() => window.sdkAudit.options.length), 2,
        '换衣未完成时不继续跳第三件');
      await p.evaluate(() => { window.sdkAudit.pauseSet = false; window.sdkAudit.resolveSet(); });
      await p.waitForFunction(() => document.querySelectorAll('.tryon-thumb')[1]?.classList.contains('active')
        && document.querySelector('.tryon-remaining')?.textContent === '00:04');
      await p.clock.runFor(4100);
      await p.waitForFunction(() => window.sdkAudit.sets.length === 2);
      await p.waitForFunction(() => document.querySelector('.tryon-remaining')?.textContent === '00:04');
      assert.match(await p.evaluate(() => window.sdkAudit.sets[1]), /garment-3/);
      assert.equal(await p.evaluate(() => window.sdkAudit.connections), 1, '连续换衣复用会话');
      assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1, '连续换衣不重复打开摄像头');
      await p.clock.runFor(4100);
      await p.waitForFunction(() => window.sdkAudit.disconnects === 1);
      assert.equal(await p.locator('.tryon-remaining').innerText(), '00:00');
      assert.equal(await p.locator('.tryon-thumb.active').count(), 0, '最后一件结束后停止，不无限循环');
      await p.clock.runFor(5000);
      assert.equal(await p.evaluate(() => window.sdkAudit.options.length), 3);
      await p.screenshot({ path: path.join(output, `completed-${viewport.width}.png`) });
      await p.locator('.tryon-back').tap();
      await p.locator('.garment-try').nth(17).scrollIntoViewIfNeeded();
      const scrollTop = await p.locator('.catalog-results').evaluate(element => element.scrollTop);
      const cardTop = (await p.locator('.garment-card').nth(17).boundingBox()).y;
      assert.ok(scrollTop > 0, '返回位置场景须先滚动到中间服饰');
      await p.locator('.garment-try').nth(17).tap();
      await p.waitForFunction(() => window.sdkAudit.connections === 2);
      await p.evaluate(() => window.sdkAudit.frames.at(-1)());
      await p.locator('.remote-ready').waitFor();
      assert.match(await p.locator('.tryon-remaining').innerText(), /^00:1[01]$/,
        '普通试穿仍用单独的11秒设置');
      await p.locator('.tryon-end').tap();
      await p.clock.runFor(12_000);
      assert.equal(await p.evaluate(() => window.sdkAudit.options.length), 4,
        '手动结束不触发自动下一件');
      await p.locator('.tryon-back').tap();
      await p.waitForFunction(() => document.querySelectorAll('.garment-card').length === 18);
      assert.equal(await p.locator('.catalog-results').evaluate(element => element.scrollTop), scrollTop,
        '返回后必须保留选衣位置');
      assert.ok(Math.abs((await p.locator('.garment-card').nth(17).boundingBox()).y - cardTop) <= 1,
        '所选服饰返回后仍在原来的屏幕位置');
      assert.deepEqual(f.audit.errors, []);
      assert.deepEqual(f.audit.unexpected, []);
      console.log(`PASS ${viewport.width}: 独立时长持久化、首帧后计时、顺序自动换衣、等待不跳件、末件停止、普通试穿隔离及返回位置`);
    } catch (error) {
      console.log(await f.page.evaluate(() => ({
        text: document.querySelector('.tryon')?.innerText, errors: window.sdkAudit.errors,
        options: window.sdkAudit.options.length, sets: window.sdkAudit.sets, disconnects: window.sdkAudit.disconnects,
      })), f.audit.errors);
      await f.page.screenshot({ path: path.join(output, `failed-${viewport.width}.png`) });
      throw error;
    } finally { await f.context.close(); }
  }
} finally { await browser.close(); }
