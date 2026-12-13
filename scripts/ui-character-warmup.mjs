import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { consumerUiFixture } from './consumer-ui-fixture.mjs';
import { sdk } from './tryon-display-fixture.mjs';
import { serveBuild } from './ui-built-assets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
assert.equal(new URL(base).hostname, '127.0.0.1');
const out = path.join(root, 'logs/character-warmup');
fs.mkdirSync(out, { recursive: true });
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true, args: [
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
] });
try {
  for (const paid of [false, true]) {
    const fixture = await consumerUiFixture(root, paid ? {} : { CONSUMER_TEST_DEVICE_IDS: '1' });
    try {
      for (const viewport of [{ width: 1080, height: 1920 }, { width: 390, height: 844 }]) {
        const context = await browser.newContext({ viewport, permissions: ['camera'] });
        try {
          await context.addInitScript(device => {
            localStorage.setItem('shanshang.device', JSON.stringify(device));
            window.sdkAudit = { mode: 'early', connections: 0, disconnects: 0,
              sets: [], frames: [], options: [], resources: [], inputs: [] };
            window.cameraRequests = 0;
            const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            navigator.mediaDevices.getUserMedia = constraints => {
              window.cameraRequests++;
              return capture(constraints);
            };
          }, fixture.device);
          const page = await context.newPage(), errors = [];
          page.setDefaultTimeout(10000);
          page.on('pageerror', error => errors.push(error.message));
          await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(base).origin) {
              errors.push(`unexpected origin: ${url.origin}`);
              return route.abort();
            }
            if (/\/@xmaxai_web-sdk\.js$|\/assets\/xmax-sdk-[^/]+\.js$/.test(url.pathname))
              return route.fulfill({ contentType: 'text/javascript', body: sdk });
            const endpoint = url.pathname.split('/api/')[1];
            if (!endpoint) return process.env.DEVICE_UI_DIST ? serveBuild(route, root, 'device') : route.continue();
            return route.fulfill({ response: await route.fetch({
              url: `${fixture.address}/api/${endpoint}${url.search}`,
            }) });
          });
          await page.goto(`${base}?home=demo`);
          await page.waitForFunction(() => document.querySelector('.camera-warmup video')?.readyState >= 2);
          const beforeInvite = await page.evaluate(() => {
            window.homeCamera = document.querySelector('.camera-warmup video').srcObject;
            return window.cameraRequests;
          });
          await page.getByRole('button', { name: '角色体验', exact: true }).click();
          await page.getByLabel('邀请码', { exact: true }).waitFor();
          await page.waitForFunction(() => window.homeCamera.getVideoTracks()[0].readyState === 'ended');
          assert.equal(await page.evaluate(() => window.cameraRequests), beforeInvite, '邀请码页不启动新相机');
          await page.getByLabel('邀请码', { exact: true }).fill(fixture.inviteCode);
          await page.getByRole('button', { name: '验证邀请码', exact: true }).click();
          await page.locator('.consumer-item').first().waitFor();
          await page.waitForFunction(() => document.querySelector('.camera-warmup video')?.readyState >= 2);
          await page.evaluate(() => {
            window.originalPreview = document.querySelector('.camera-warmup video');
            window.originalCamera = window.originalPreview.srcObject;
          });
          assert.equal(await page.evaluate(() => window.sdkAudit.inputs.length), 0, '浏览角色不启动RTC或生成');
          const roleCameraRequests = beforeInvite + 1;
          assert.equal(await page.evaluate(() => window.cameraRequests), roleCameraRequests);
          await page.locator('.consumer-item').first().click();
          if (paid) {
            await page.locator('.consumer-qr:not([hidden])').waitFor();
            assert.equal(await page.evaluate(() =>
              document.querySelector('.camera-warmup video') === window.originalPreview),
            true, '等待付款期间继续保持原相机');
            const order = fixture.h.db.prepare("SELECT order_no FROM consumer_order WHERE kind='character' ORDER BY rowid DESC LIMIT 1").pluck().get();
            assert.equal((await fixture.notify(fixture.notification(order))).statusCode, 204);
            await page.getByRole('button', { name: '核验原订单', exact: true }).click();
            await page.getByRole('button', { name: '开始体验', exact: true }).click();
          }
          await page.locator('.character-output.is-ready video').waitFor();
          assert.equal(await page.evaluate(() =>
            document.querySelector('.character-camera video') === window.originalPreview), true);
          assert.equal(await page.evaluate(() =>
            document.querySelector('.character-camera video').srcObject === window.originalCamera), true);
          assert.equal(await page.evaluate(() => window.cameraRequests), roleCameraRequests, '开始角色体验不得重复请求摄像头');
          assert.equal(await page.evaluate(() => window.originalCamera.getVideoTracks()[0].readyState), 'live');
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
          await page.screenshot({ path: path.join(out, `${paid ? 'paid' : 'free'}-${viewport.width}.png`) });
          page.once('dialog', dialog => dialog.accept());
          await page.getByRole('button', { name: '‹ 返回', exact: true }).click();
          if (paid) await page.getByRole('button', { name: '‹ 返回', exact: true }).click();
          await page.locator('.consumer-grid').waitFor();
          assert.equal(await page.evaluate(() => window.originalCamera.getVideoTracks()[0].readyState), 'live');
          await page.getByRole('button', { name: '返回首页', exact: true }).click();
          assert.equal(await page.evaluate(() => window.cameraRequests), roleCameraRequests, '返回首页沿用同一条相机流');
          await page.getByRole('button', { name: '星座轮盘', exact: true }).click();
          await page.waitForFunction(() => window.originalCamera.getTracks().every(track => track.readyState === 'ended'));
          assert.deepEqual(errors, []);
          console.log(`PASS ${paid ? '付费' : '免费'} ${viewport.width}: 首页、角色目录、付款、体验和返回共用相机；离开释放`);
        } finally { await context.close(); }
      }
    } finally { await fixture.close(); }
  }
} finally { await browser.close(); }
