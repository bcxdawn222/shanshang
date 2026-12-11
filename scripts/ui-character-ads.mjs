import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { consumerUiFixture, openInvitedCharacter } from './consumer-ui-fixture.mjs';
import { sdk } from './tryon-display-fixture.mjs';
import { serveBuild } from './ui-built-assets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const deviceBase = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
assert.equal(new URL(deviceBase).hostname, '127.0.0.1', '仅允许本地隔离验证');
const { createServer } = await import(pathToFileURL(path.join(root, 'apps/admin/node_modules/vite/dist/node/index.js')));
const output = path.join(root, 'logs/character-ads');
fs.mkdirSync(output, { recursive: true });
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-char-ads-ui-'));
const sampleImage = path.join(root, 'apps/device/src/assets/home-photos/male.jpg');
const sampleImage2 = path.join(root, 'apps/device/src/assets/home-photos/female.jpg');
const sampleVideo = path.join(tempDir, 'promo.mp4');
execFileSync('ffmpeg', [
  '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=12',
  '-t', '1.5', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', sampleVideo,
]);

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const browser = await chromium.launch({
  headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});

const fixture = await consumerUiFixture(root, { CONSUMER_TEST_DEVICE_IDS: '1' });
const adminVite = await createServer({
  root: path.join(root, 'apps/admin'),
  server: {
    host: '127.0.0.1',
    port: 0,
    proxy: {
      '/api': fixture.address,
      '/sl/api': { target: fixture.address, rewrite: p => p.replace(/^\/sl/, '') },
      '/s/': fixture.address,
    },
  },
});
await adminVite.listen();
const adminBase = adminVite.resolvedUrls.local[0].replace(/\/$/, '');
const adminPrefix = process.env.ADMIN_UI_DIST ? '/sl/admin' : '';
const errors = [];

function overlaps(a, b) {
  return !(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
}

try {
  // 1. 后台管理端：从线上款式与角色跳转、上传图片与视频、编辑、启停、单删、批量删除
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(`admin: ${error.message}`));
    page.on('response', async res => {
      if (res.status() >= 400 && res.url().includes('/api/') && !res.url().endsWith('/api/auth/me')) {
        console.error('ADMIN API ERROR', res.status(), res.url(), await res.text().catch(() => ''));
      }
    });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(adminBase).origin) {
        errors.push(`admin unexpected origin: ${url.origin}`);
        return route.abort();
      }
      if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/sl/api/') && process.env.ADMIN_UI_DIST) {
        return serveBuild(route, root, 'admin');
      }
      return route.continue();
    });

    await page.goto(`${adminBase}${adminPrefix}/#/admin/login`);
    await page.getByLabel('管理员账号', { exact: true }).fill('root');
    await page.getByLabel('登录口令', { exact: true }).fill('admin-pass-1234');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForURL('**/#/admin/merchants');

    // 从「线上款式与角色 -> 角色体验」快捷入口进入「角色广告浮窗」
    await page.goto(`${adminBase}${adminPrefix}/#/admin/consumer-content`);
    await page.getByText('角色体验', { exact: true }).click();
    await page.getByRole('button', { name: '广告浮窗管理', exact: true }).click();
    await page.waitForURL('**/#/admin/character-ads');

    const table = page.locator('.desktop-table');

    // 上传图片广告（停留 2 秒，排序 1）
    await page.getByRole('button', { name: '上传素材', exact: true }).click();
    let dialog = page.getByRole('dialog');
    await dialog.locator('input[type="file"]').setInputFiles(sampleImage);
    await dialog.getByLabel('名称', { exact: true }).fill('春季浮窗图');
    await dialog.getByLabel('停留时长', { exact: true }).fill('2');
    await dialog.getByLabel('排序', { exact: true }).fill('1');
    await dialog.getByRole('button', { name: '上传', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await table.getByText('春季浮窗图', { exact: true }).waitFor();

    // 上传视频广告（排序 2）
    await page.getByRole('button', { name: '上传素材', exact: true }).click();
    dialog = page.getByRole('dialog');
    await dialog.locator('input[type="file"]').setInputFiles(sampleVideo);
    await dialog.getByLabel('名称', { exact: true }).fill('角色宣传视频');
    await dialog.getByLabel('排序', { exact: true }).fill('2');
    await dialog.getByRole('button', { name: '上传', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await table.getByText('角色宣传视频', { exact: true }).waitFor();

    // 上传待单删素材与待批量删除素材
    for (const [name, sort] of [['待单删广告', '3'], ['批量删A', '4'], ['批量删B', '5']]) {
      await page.getByRole('button', { name: '上传素材', exact: true }).click();
      dialog = page.getByRole('dialog');
      await dialog.locator('input[type="file"]').setInputFiles(sampleImage2);
      await dialog.getByLabel('名称', { exact: true }).fill(name);
      await dialog.getByLabel('排序', { exact: true }).fill(sort);
      await dialog.getByRole('button', { name: '上传', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      await table.getByText(name, { exact: true }).waitFor();
    }
    assert.equal(fixture.h.db.prepare('SELECT COUNT(*) FROM character_floating_ad').pluck().get(), 5);

    // 编辑第一条名称
    const firstRow = table.locator('.el-table__row', { hasText: '春季浮窗图' });
    await firstRow.getByRole('button', { name: '编辑', exact: true }).click();
    dialog = page.getByRole('dialog');
    await dialog.getByLabel('名称', { exact: true }).fill('春季主推浮窗');
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await table.getByText('春季主推浮窗', { exact: true }).waitFor();

    // 切换启停开关并恢复
    const videoRow = table.locator('.el-table__row', { hasText: '角色宣传视频' });
    const toggle = videoRow.locator('.el-switch');
    await toggle.click();
    await page.waitForTimeout(300);
    assert.equal(
      fixture.h.db.prepare("SELECT enabled FROM character_floating_ad WHERE name='角色宣传视频'").pluck().get(),
      0,
    );
    await toggle.click();
    await page.waitForTimeout(300);
    assert.equal(
      fixture.h.db.prepare("SELECT enabled FROM character_floating_ad WHERE name='角色宣传视频'").pluck().get(),
      1,
    );

    // 单条删除
    const singleDelRow = table.locator('.el-table__row', { hasText: '待单删广告' });
    await singleDelRow.getByRole('button', { name: '删除', exact: true }).click();
    await page.locator('.el-message-box').getByRole('button', { name: '确定', exact: true }).click();
    await table.getByText('待单删广告', { exact: true }).waitFor({ state: 'detached' });
    assert.equal(fixture.h.db.prepare('SELECT COUNT(*) FROM character_floating_ad').pluck().get(), 4);

    // 批量删除
    await table.locator('.el-table__row', { hasText: '批量删A' }).locator('.el-checkbox').click();
    await table.locator('.el-table__row', { hasText: '批量删B' }).locator('.el-checkbox').click();
    await page.getByRole('button', { name: /批量删除/ }).click();
    await page.locator('.el-message-box').getByRole('button', { name: '确定', exact: true }).click();
    await table.getByText('批量删A', { exact: true }).waitFor({ state: 'detached' });
    await table.getByText('批量删B', { exact: true }).waitFor({ state: 'detached' });
    assert.equal(fixture.h.db.prepare('SELECT COUNT(*) FROM character_floating_ad').pluck().get(), 2);
    await page.locator('.el-overlay-message-box').waitFor({ state: 'hidden' }).catch(() => {});
    await page.waitForTimeout(200);

    await page.screenshot({ path: path.join(output, 'admin-desktop-1440.png'), fullPage: true });

    // 手机宽度检查
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.screenshot({ path: path.join(output, 'admin-mobile-390.png'), fullPage: true });
    await context.close();
    console.log('PASS 后台角色广告浮窗：快捷跳转、图片/视频上传、编辑、启停、单删、批量删除与窄屏');
  }

  // 2. 设备端：角色体验目录 + 实时角色页展示浮窗、轮播、拖动、收起展开、不遮挡HUD、录像结果隐藏
  for (const viewport of [{ width: 1080, height: 1920 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport, permissions: ['camera'] });
    await context.addInitScript(device => {
      localStorage.setItem('shanshang.device', JSON.stringify(device));
      window.sdkAudit = { mode: 'early', connections: 0, disconnects: 0,
        sets: [], frames: [], options: [], resources: [], inputs: [] };
    }, fixture.device);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(`device-${viewport.width}: ${error.message}`));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(deviceBase).origin) {
        errors.push(`device unexpected origin: ${url.origin}`);
        return route.abort();
      }
      if (/\/@xmaxai_web-sdk\.js$|\/assets\/xmax-sdk-[^/]+\.js$/.test(url.pathname))
        return route.fulfill({ contentType: 'text/javascript', body: sdk });
      const endpoint = url.pathname.split('/api/')[1];
      if (!endpoint) return process.env.DEVICE_UI_DIST ? serveBuild(route, root, 'device') : route.continue();
      return route.fulfill({ response: await route.fetch({ url: `${fixture.address}/api/${endpoint}${url.search}` }) });
    });

    await page.goto(`${deviceBase}?home=demo`);
    await openInvitedCharacter(page, fixture.inviteCode);
    await page.locator('.consumer-item').first().waitFor();

    const float = page.locator('.character-ad-float');
    await float.waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const img = document.querySelector('.character-ad-float img');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    });
    assert.equal(await float.locator('.character-ad-float-index').innerText(), '1 / 2');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.screenshot({ path: path.join(output, `catalog-${viewport.width}.png`) });

    // 拖动浮窗，确认位置变化且不超出屏幕
    const head = float.locator('.character-ad-float-head');
    const beforeBox = await float.boundingBox();
    const headBox = await head.boundingBox();
    await page.mouse.move(headBox.x + 24, headBox.y + headBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(headBox.x + 120, headBox.y - 120, { steps: 6 });
    await page.mouse.up();
    const afterBox = await float.boundingBox();
    assert.ok(Math.hypot(afterBox.x - beforeBox.x, afterBox.y - beforeBox.y) > 30, '浮窗应支持拖动');
    assert.ok(afterBox.x >= 0 && afterBox.y >= 0
      && afterBox.x + afterBox.width <= viewport.width + 1
      && afterBox.y + afterBox.height <= viewport.height + 1, '拖动后浮窗必须在屏内');

    // 收起与展开
    await float.getByRole('button', { name: '收起广告浮窗', exact: true }).click();
    await page.locator('.character-ad-float.is-collapsed').waitFor();
    await page.getByRole('button', { name: '展开广告浮窗', exact: true }).click();
    await page.locator('.character-ad-float:not(.is-collapsed)').waitFor();

    // 等待自动轮播到第 2 条视频广告
    await page.waitForFunction(() => document.querySelector('.character-ad-float-index')?.textContent === '2 / 2',
      undefined, { timeout: 6000 });
    await page.locator('.character-ad-float video').waitFor();

    // 进入实时角色体验页：浮窗显示、不遮挡 HUD、无横向溢出
    await page.locator('.consumer-item').first().click();
    await page.locator('.character-output.is-ready video').waitFor();
    const liveFloat = page.locator('.character-view .character-ad-float');
    await liveFloat.waitFor({ state: 'visible' });
    const hudBox = await page.locator('.character-hud').boundingBox();
    const liveFloatBox = await liveFloat.boundingBox();
    assert.equal(overlaps(hudBox, liveFloatBox), false, '广告浮窗不得遮挡角色体验操作栏');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.screenshot({ path: path.join(output, `live-${viewport.width}.png`) });

    page.once('dialog', d => d.accept());
    await page.getByRole('button', { name: '‹ 返回', exact: true }).click();
    await page.locator('.consumer-grid').waitFor();
    await page.getByRole('button', { name: '返回首页', exact: true }).click();
    await page.locator('.demo-home').waitFor();
    await context.close();
    console.log(`PASS 设备端 ${viewport.width}: 角色目录与实时体验浮窗显示、拖动、收起展开、自动轮播且不遮挡HUD`);
  }

  // 2.5 设备端：录像完成展示结果/二维码时自动隐藏浮窗，避免遮挡回放和扫码
  {
    const context = await browser.newContext({ viewport: { width: 1080, height: 1920 }, permissions: ['camera'] });
    await context.addInitScript(device => {
      localStorage.setItem('shanshang.device', JSON.stringify(device));
      localStorage.setItem(`shanshang.character-seconds.v1.${device.code}`, '2');
      window.sdkAudit = { mode: 'early', connections: 0, disconnects: 0,
        sets: [], frames: [], options: [], resources: [], inputs: [] };
    }, fixture.device);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(`recording-complete: ${error.message}`));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(deviceBase).origin) return route.abort();
      if (/\/@xmaxai_web-sdk\.js$|\/assets\/xmax-sdk-[^/]+\.js$/.test(url.pathname))
        return route.fulfill({ contentType: 'text/javascript', body: sdk });
      const endpoint = url.pathname.split('/api/')[1];
      if (!endpoint) return process.env.DEVICE_UI_DIST ? serveBuild(route, root, 'device') : route.continue();
      return route.fulfill({ response: await route.fetch({ url: `${fixture.address}/api/${endpoint}${url.search}` }) });
    });
    let lastTick = Date.now();
    const tickClock = setInterval(() => {
      const now = Date.now();
      fixture.advance(now - lastTick);
      lastTick = now;
    }, 50);
    try {
      await page.goto(`${deviceBase}?home=demo`);
      await openInvitedCharacter(page, fixture.inviteCode);
      await page.locator('.consumer-item').first().waitFor();
      await page.locator('.consumer-item').first().click();
      await page.locator('.character-view .character-ad-float').waitFor({ state: 'visible' });
      await page.locator('.character-recording-result:not([hidden])').waitFor({ timeout: 12000 });
      assert.equal(await page.locator('.character-view .character-ad-float:visible').count(), 0,
        '录像完成进入回放/二维码页时必须自动隐藏广告浮窗');
      console.log('PASS 录像完成进入回放/二维码页时自动隐藏广告浮窗');
    } finally {
      clearInterval(tickClock);
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await context.close();
    }
  }

  // 3. 设备端：无启用广告时不显示浮窗
  fixture.h.db.prepare('UPDATE character_floating_ad SET enabled = 0').run();
  {
    const context = await browser.newContext({ viewport: { width: 1080, height: 1920 }, permissions: ['camera'] });
    await context.addInitScript(device => {
      localStorage.setItem('shanshang.device', JSON.stringify(device));
    }, fixture.device);
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(`empty: ${error.message}`));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(deviceBase).origin) return route.abort();
      const endpoint = url.pathname.split('/api/')[1];
      if (!endpoint) return process.env.DEVICE_UI_DIST ? serveBuild(route, root, 'device') : route.continue();
      return route.fulfill({ response: await route.fetch({ url: `${fixture.address}/api/${endpoint}${url.search}` }) });
    });
    await page.goto(`${deviceBase}?home=demo`);
    await openInvitedCharacter(page, fixture.inviteCode);
    await page.locator('.consumer-item').first().waitFor();
    assert.equal(await page.locator('.character-ad-float:visible').count(), 0, '无启用广告时不得显示空浮窗');
    await context.close();
    console.log('PASS 无启用广告时不渲染空浮窗');
  }

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await adminVite.close();
  await fixture.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
}
