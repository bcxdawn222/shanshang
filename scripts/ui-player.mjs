import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const screens = process.env.DEVICE_UI_SCREEN_DIR || path.join(root, 'discuss/shanshang-device-experience-refresh/screens');
fs.mkdirSync(screens, { recursive: true });
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const videoFile = process.env.DEVICE_UI_AD_VIDEO;
assert.ok(videoFile, '请通过 DEVICE_UI_AD_VIDEO 指定用于验证的本地 MP4');
const videoBytes = fs.readFileSync(videoFile);
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const browser = await chromium.launch({ headless: true, channel: process.env.DEVICE_UI_BROWSER_CHANNEL || 'chromium' });
const playlist = [
  { assetId: 1, type: 'video', url: 'media/ads/ui-test.mp4' },
  { assetId: 2, type: 'image', url: 'media/ads/ui-test.png', seconds: 30 },
];

async function layout(page) {
  return page.evaluate(() => {
    const rect = (selector) => {
      const { x, y, width, height, bottom } = document.querySelector(selector).getBoundingClientRect();
      return { x, y, width, height, bottom };
    };
    const start = getComputedStyle(document.querySelector('.player-start'));
    return { header: rect('.player-header'), ads: rect('.player-ads'), logo: rect('.player-brand img'),
      start: rect('.player-start'), startOpacity: start.opacity, border: start.borderTopWidth,
      stageBackground: getComputedStyle(document.querySelector('.player')).backgroundColor,
      animation: getComputedStyle(document.querySelector('.player-header')).animationName };
  });
}

try {
  for (const [width, height] of [[1080, 1920], [320, 740]]) {
    for (const withAds of [false, true]) {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: true });
      try {
        await page.clock.install();
        await page.addInitScript(() => {
          localStorage.setItem('shanshang.device', JSON.stringify({ code: 'UIADS001', token: 'local-ui-test' }));
        });
        await page.route('**/api/device/**', (route) => {
          const endpoint = new URL(route.request().url()).pathname.split('/device/').at(-1);
          const data = {
            status: { code: 'UIADS001', status: 'bound' },
            config: { platformName: '闪裳Live', idleMinutes: 1 },
            playlist: { version: 'player-test', items: withAds ? playlist : [] },
            garments: { items: [] },
            'consumer-catalog': { online: [], characters: [], paymentAvailable: false, onlineEnabled: false,
              characterEnabled: false, accessMode: { online: 'disabled', character: 'disabled' } },
          };
          return route.fulfill({ json: data[endpoint] ?? { ok: true } });
        });
        await page.route('**/api/media/ads/ui-test.mp4', route => {
          const range = route.request().headers().range?.match(/^bytes=(\d+)-(\d*)$/);
          if (!range) return route.fulfill({ body: videoBytes, contentType: 'video/mp4',
            headers: { 'Accept-Ranges': 'bytes' } });
          const start = Number(range[1]), end = Math.min(
            range[2] ? Number(range[2]) : videoBytes.length - 1, videoBytes.length - 1);
          if (start > end) return route.fulfill({ status: 416,
            headers: { 'Content-Range': `bytes */${videoBytes.length}` } });
          return route.fulfill({ status: 206, contentType: 'video/mp4',
            body: videoBytes.subarray(start, end + 1),
            headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${videoBytes.length}` } });
        });
        await page.route('**/api/media/ads/ui-test.png', (route) =>
          route.fulfill({ path: path.join(root, 'apps/device/public/logo.png'), contentType: 'image/png' }));
        if (process.env.DEVICE_UI_DIST) {
          const dist = path.join(root, 'apps/device/dist');
          const prefix = new URL(base).pathname;
          await page.route(url => url.origin === new URL(base).origin && url.pathname.startsWith(prefix)
            && !url.pathname.includes('/api/'), route => {
            const file = path.resolve(dist, new URL(route.request().url()).pathname.slice(prefix.length) || 'index.html');
            if (!file.startsWith(dist + path.sep)) return route.abort();
            return route.fulfill({ path: file });
          });
        }
        await page.goto(new URL('?home=demo', base).href);
        await page.locator('.demo-home').waitFor();
        await page.waitForFunction(() => JSON.parse(localStorage.getItem('shanshang.config.v1'))?.idleMinutes === 1
          && JSON.parse(localStorage.getItem('shanshang.playlist.v1'))?.version === 'player-test');
        await page.locator('.demo-home').dispatchEvent('pointermove');
        await page.clock.fastForward(60_100);
        const start = page.getByRole('button', { name: '触摸屏幕，开始实时试穿', exact: true });
        await start.waitFor();
        assert.equal(await page.locator('.player-name').textContent(), '闪裳Live');
        assert.ok(await page.locator('.player-brand img').evaluate((img) => img.decode().then(() => img.naturalWidth)));
        if (withAds) {
          const video = page.locator('.player-slot.show video');
          await video.waitFor();
          await page.waitForFunction(() => document.querySelector('.player-slot.show video')?.currentTime > 0);
          const viewport = { x: 0, y: 0, width, height };
          assert.deepEqual(await video.boundingBox(), viewport, '视频区域须覆盖整个视口');
          assert.equal(await video.evaluate(el => getComputedStyle(el).objectFit), 'cover');
          const full = await layout(page);
          assert.equal(full.logo.width, 0, '播放时不显示品牌栏');
          assert.equal(full.startOpacity, '0');
          assert.equal(full.stageBackground, 'rgb(0, 0, 0)');
          await page.waitForFunction(() => getComputedStyle(document.querySelector('.player-slot.show')).opacity === '1');
          await page.screenshot({ path: path.join(screens, `standby-fullscreen-video-${width}.png`) });
          await video.evaluate((el) => { el.currentTime = el.duration - 0.15; });
          const image = page.locator('.player-slot.show img');
          await image.waitFor();
          assert.deepEqual(await image.boundingBox(), viewport);
          assert.equal(await image.evaluate(el => getComputedStyle(el).objectFit), 'cover');
          assert.deepEqual(await layout(page), full, '切换广告时不闪出顶部白栏');
          if (width === 320) {
            await start.press('Enter');
          } else {
            await page.touchscreen.tap(width / 2, height / 2);
          }
        } else {
          const empty = await layout(page);
          assert.ok(empty.header.y === 0 && empty.header.height <= 72);
          assert.deepEqual(empty.ads, { x: 0, y: empty.header.bottom, width,
            height: height - empty.header.bottom, bottom: height });
          assert.ok(empty.start.height >= 44 && empty.start.x + empty.start.width <= width);
          assert.ok(empty.logo.x + empty.logo.width < empty.start.x);
          assert.equal(empty.border, '1px');
          assert.equal(empty.animation, 'none');
          assert.equal(await page.locator('.player-media').count(), 0);
          await page.screenshot({ path: path.join(screens, `standby-empty-${width}.png`) });
          if (width === 320) await start.tap();
          else await start.press('Enter');
        }
        try {
          await page.locator('.demo-home').waitFor({ timeout: 3000 });
        } catch (error) {
          throw new Error(`触控退出后未回到首页：${await page.locator('#view').innerText()}`, { cause: error });
        }
        assert.equal(await page.locator('.player-media').count(), 0);
        console.log(`PASS ${width}x${height}: ${withAds ? '视频/图片全屏轮播、退出返回' : '空广告区、静态顶部栏、键盘进入'}`);
      } finally {
        await page.close();
      }
    }
  }
} finally {
  await browser.close();
}
