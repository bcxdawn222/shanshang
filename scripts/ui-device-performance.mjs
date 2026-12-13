import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { consumerUiFixture } from './consumer-ui-fixture.mjs';
import { openFixture, sizes } from './tryon-display-fixture.mjs';
import { serveBuild } from './ui-built-assets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const adminBase = process.env.UI_BASE_URL || 'http://127.0.0.1:15173/';
const buyout = process.env.DEVICE_UI_EDITION === 'buyout';
const output = path.join(root, buyout ? 'discuss/edition-recording-20261109/screens'
  : 'discuss/shanshang-device-experience-refresh/screens');
fs.mkdirSync(output, { recursive: true });
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true });
const fixture = await consumerUiFixture(root);
const errors = [];
try {
  const normal = await openFixture(browser, root, base, sizes[0]);
  let healthy, impaired;
  try {
    const page = normal.page;
    await page.locator('.garment-card').first().click();
    await page.waitForFunction(() => window.sdkAudit.connections > 0);
    await page.evaluate(() => window.sdkAudit.frames.at(-1)());
    await page.waitForFunction(() => !document.querySelector('.badge-qr').disabled);
    async function heartbeat() {
      const response = page.waitForResponse(r => r.url().includes('/api/device/heartbeat'));
      await page.clock.runFor(10_001); await response;
      return normal.audit.heartbeats.at(-1).runtime;
    }
    healthy = await heartbeat();
    assert.equal(healthy.state, 'running');
    assert.equal(healthy.captureFps, 24);
    assert.equal(healthy.renderFps, 24);
    assert.equal('userID' in healthy, false);
    await page.evaluate(() => window.sdkAudit.emitDiagnostics({
      uplink: { captureFrameRate: 7, encodeFrameRate: 6, sendFrameRate: 4, bitrateKbps: 900, packetLossPercent: 8 },
      downlink: { decodeFrameRate: 5, packetLossPercent: 4 }, render: { frameRate: 3 },
    }));
    impaired = await heartbeat();
    assert.equal(impaired.renderFps, 3);
    assert.equal(impaired.packetLossPercent, 8);
    await page.evaluate(() => window.sdkAudit.emitDiagnostics({ render: { frameRate: 24 } }));
    const missing = await heartbeat();
    assert.equal(missing.captureFps, null, '其他阶段过期不能被新显示样本续期');
    assert.equal(missing.renderFps, 24);
    await page.getByRole('button', { name: '返回', exact: true }).click();
    const idle = await heartbeat();
    assert.equal(idle.state, 'idle');
    assert.equal(idle.renderFps, null);
    assert.deepEqual(normal.audit.errors, []);
  } finally { await normal.context.close(); }
  console.log('PASS 真实设备采集器与心跳：正常/异常/单阶段过期/退出待机、未上传人像或userID；SDK视频源为模拟');
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const posted = await fixture.call('POST', 'heartbeat', { runtime: impaired });
    assert.equal(posted.statusCode, 200, posted.body);
    const context = await browser.newContext({ viewport, reducedMotion: 'reduce', acceptDownloads: true });
    await context.addCookies([{ name: 'sl_sid', value: fixture.admin.split('=')[1], url: adminBase }]);
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.install();
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(adminBase).origin) return route.abort();
      const endpoint = url.pathname.split('/api/')[1];
      if (!endpoint) return process.env.DEVICE_UI_DIST
        ? serveBuild(route, root, 'admin') : route.continue();
      return route.fulfill({ response: await route.fetch({ url: `${fixture.address}/api/${endpoint}${url.search}` }) });
    });
    await page.goto(`${adminBase}#/admin/devices`);
    const target = page.locator(viewport.width > 768 ? '.devices-table' : '.device-cards');
    await target.waitFor();
    assert.equal(await page.locator('.aside .role').textContent(), buyout ? '总后台 · 买断款' : '总后台');
    if (buyout) {
      if (viewport.width < 768) {
        await page.getByRole('button', { name: '打开菜单', exact: true }).click();
        await page.clock.runFor(500);
        await page.locator('#mobile-nav .role').waitFor();
        assert.equal(await page.locator('#mobile-nav .role').textContent(), '总后台 · 买断款');
        await page.screenshot({ path: path.join(output, `buyout-admin-${viewport.width}.png`), animations: 'disabled' });
        const placement = await page.locator('#mobile-nav .role').evaluate(el => {
          const r = el.getBoundingClientRect();
          const drawer = el.closest('.el-drawer');
          return { left: r.left, right: r.right, viewport: innerWidth,
            drawerTransform: getComputedStyle(drawer).transform, drawerClass: drawer.className };
        });
        assert.ok(placement.left >= 0 && placement.right <= placement.viewport,
          `买断版本标识须已进入移动视口：${JSON.stringify(placement)}`);
      }
      if (viewport.width >= 768)
        await page.screenshot({ path: path.join(output, `buyout-admin-${viewport.width}.png`), animations: 'disabled' });
      if (viewport.width < 768) {
        await page.keyboard.press('Escape');
        await page.locator('#mobile-nav').waitFor({ state: 'hidden' });
      }
    }
    await target.getByRole('button', { name: '性能', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '设备性能', exact: true });
    await dialog.getByText('疑似异常', { exact: true }).waitFor();
    await dialog.getByRole('heading', { name: '最近一次异常' }).waitFor();
    assert.equal(await dialog.locator('.performance-metrics dd').first().innerText(), '7 fps');
    await page.screenshot({ path: path.join(output, `device-monitor-warning-${viewport.width}.png`), animations: 'disabled' });
    assert.equal((await fixture.call('POST', 'heartbeat', { runtime: healthy })).statusCode, 200);
    await page.clock.runFor(10_001);
    await dialog.getByText('采样平稳', { exact: true }).waitFor();
    assert.equal(await dialog.locator('.performance-metrics dd').first().innerText(), '24 fps');
    const downloadEvent = page.waitForEvent('download');
    await dialog.getByRole('button', { name: '导出数值诊断', exact: true }).click();
    const download = await downloadEvent;
    const saved = path.join(root, 'logs', `device-performance-export-${viewport.width}.json`);
    await download.saveAs(saved);
    const exported = JSON.parse(fs.readFileSync(saved, 'utf8'));
    assert.equal(exported.lastIssue.sample.renderFps, 3);
    assert.doesNotMatch(JSON.stringify(exported), /userID|temporaryApiKey|data:image|secret_hash/);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.getByText('每10秒刷新', { exact: true }).click();
    assert.equal(await page.getByRole('checkbox', { name: '每10秒刷新' }).isChecked(), false);
    fixture.advance(46_000);
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await target.getByText('数据已过期', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    fixture.h.db.prepare('DELETE FROM device_performance').run();
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await target.getByText('暂无数据', { exact: true }).waitFor();
    await target.getByRole('button', { name: '性能', exact: true }).click();
    await dialog.getByText('暂无设备性能数据', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(output, `device-monitor-empty-${viewport.width}.png`), animations: 'disabled' });
    await context.close();
    console.log(`PASS ${viewport.width}: 后台真实接口/隔离库、阶段数据、自动刷新、暂停、过期、最近异常保留、导出和空态`);
  }
  assert.deepEqual(errors, []);
} finally { await browser.close(); await fixture.close(); }
