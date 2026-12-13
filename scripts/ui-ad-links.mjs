import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeApp } from '../apps/server/test/helpers.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const adminBase = 'http://127.0.0.1:15173';
const deviceBase = 'http://127.0.0.1:15190';
const output = path.join(root, 'logs/ad-links');
fs.mkdirSync(output, { recursive: true });
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true });
const h = await makeApp();
await h.app.listen({ host: '127.0.0.1', port: 0 });
const address = `http://127.0.0.1:${h.app.server.address().port}`;
const errors = [];
try {
  if (!process.env.AD_PLAYER_ONLY) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, adminBase);
      await route.fulfill({ response: await route.fetch({ url: `${address}${url.pathname}${url.search}` }) });
    });
    await page.goto(`${adminBase}/#/admin/login`);
    await page.getByLabel('管理员账号', { exact: true }).fill('root');
    await page.getByLabel('登录口令', { exact: true }).fill('admin-pass-1234');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForURL('**/#/admin/merchants');
    await page.goto(`${adminBase}/#/admin/ads`);
    await page.getByRole('button', { name: '添加视频链接', exact: true }).click({ timeout: 4000 });
    const dialog = page.getByRole('dialog');
    const urls = page.getByRole('textbox', { name: '视频链接', exact: true });
    await urls.fill('https://v.douyin.com/example/');
    await dialog.getByRole('button', { name: '添加并投放', exact: true }).click();
    await page.getByText(/抖音分享页面/).waitFor();
    assert.equal(h.db.prepare('SELECT COUNT(*) FROM ad_asset').pluck().get(), 0);
    await urls.fill('https://cdn.example.com/first.mp4\n\nhttps://cdn.example.com/second.webm');
    await dialog.getByRole('button', { name: '添加并投放', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByText('first.mp4', { exact: true }).waitFor();
    assert.equal(h.db.prepare('SELECT COUNT(*) FROM playlist_item').pluck().get(), 2);
    await page.screenshot({ path: path.join(output, 'admin-assets-1440.png'), fullPage: true });
    await page.getByRole('button', { name: '添加视频链接', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await urls.fill('https://cdn.example.com/third.mp4');
    await page.screenshot({ path: path.join(output, 'admin-dialog-390.png'), fullPage: true });
    assert.ok(await dialog.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await context.close();
    console.log('PASS 后台视频链接：多条输入、默认列表投放、分享页拒绝、手机弹窗');
  }
  if (process.env.AD_ADMIN_ONLY) {
    assert.deepEqual(errors, []);
  } else {
    const videoBytes = fs.readFileSync(path.join(output, 'sample.mp4'));
    for (const width of [1080, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      let corsFetches = 0;
      await page.clock.install();
      await page.addInitScript(() => {
        localStorage.setItem('shanshang.device', JSON.stringify({ code: 'ADLINKS1', token: 'local-test' }));
      });
      await page.route('**/api/device/**', route => {
        const key = new URL(route.request().url()).pathname.split('/device/').at(-1);
        const data = {
          status: { code: 'ADLINKS1', status: 'bound' }, config: { idleMinutes: 1, platformName: '闪裳Live' },
          garments: { items: [] },
          'consumer-catalog': { online: [], characters: [], paymentAvailable: false, onlineEnabled: false,
            characterEnabled: false, accessMode: { online: 'disabled', character: 'disabled' } },
          playlist: { version: 'external-links', items: ['first', 'broken', 'second'].map((name, i) => ({
            assetId: i + 1, type: 'video', url: `https://cdn.example.com/${name}.mp4`, seconds: 8,
          })) },
        };
        return route.fulfill({ json: data[key] ?? { ok: true } });
      });
      await page.route('https://cdn.example.com/**', route => {
        if (route.request().resourceType() !== 'media') {
          corsFetches++;
          return route.abort();
        }
        if (route.request().url().includes('broken')) return route.fulfill({ status: 404 });
        return route.fulfill({ body: videoBytes, contentType: 'video/mp4' });
      });
      await page.goto(`${deviceBase}/?home=demo`);
      await page.waitForFunction(() => JSON.parse(localStorage.getItem('shanshang.playlist.v1'))?.version === 'external-links',
        undefined, { timeout: 5000 });
      assert.equal(corsFetches, 0, '外链不强制CORS预缓存，否则会卡住整个列表');
      await page.locator('.demo-home').dispatchEvent('pointermove');
      await page.clock.fastForward(60100);
      await page.locator('.player-slot.show video[src$="first.mp4"]').waitFor();
      const first = page.locator('.player-slot.show video');
      await page.waitForFunction(() => document.querySelector('.player-slot.show video')?.readyState >= 2);
      await page.screenshot({ path: path.join(output, `device-video-${width}.png`) });
      await first.evaluate(video => video.dispatchEvent(new Event('ended')));
      await page.locator('.player-slot video[src$="broken.mp4"]').waitFor();
      await page.clock.runFor(1500);
      await page.locator('.player-slot.show video[src$="second.mp4"]').waitFor();
      await page.locator('.player-slot.show video').evaluate(video => video.dispatchEvent(new Event('ended')));
      await page.locator('.player-slot.show video[src$="first.mp4"]').waitFor();
      await page.getByRole('button', { name: '触摸屏幕，开始实时试穿', exact: true }).click();
      await page.locator('.demo-home').waitFor();
      await context.close();
      console.log(`PASS ${width}: 外链顺序轮播、坏链跳过、播完循环、退出释放`);
    }
    assert.deepEqual(errors, []);
  }
} finally {
  await browser.close();
  await h.close();
}
