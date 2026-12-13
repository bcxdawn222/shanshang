import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { consumerUiFixture, openInvitedCharacter } from './consumer-ui-fixture.mjs';
import { openFixture, sdk, sizes } from './tryon-display-fixture.mjs';
import { serveBuild } from './ui-built-assets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
assert.equal(new URL(base).hostname, '127.0.0.1');
const output = path.join(root, 'discuss/shanshang-device-experience-refresh/screens');
fs.mkdirSync(output, { recursive: true });
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const fixture = await consumerUiFixture(root, { CONSUMER_TEST_DEVICE_IDS: '1', WECHAT_PAY_ENABLED: '0' });
const browser = await chromium.launch({ headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const errors = [];
try {
  for (const viewport of sizes) {
    const context = await browser.newContext({ viewport, permissions: ['camera'] });
    await context.addInitScript(device => {
      localStorage.setItem('shanshang.device', JSON.stringify(device));
      window.sdkAudit = { mode: 'early', connections: 0, disconnects: 0, sets: [],
        frames: [], options: [], resources: [], inputs: [] };
    }, fixture.device);
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.install();
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(base).origin) return route.abort();
      if (/\/@xmaxai_web-sdk\.js$|\/assets\/xmax-sdk-[^/]+\.js$/.test(url.pathname))
        return route.fulfill({ contentType: 'text/javascript', body: sdk });
      const endpoint = url.pathname.split('/api/')[1];
      if (!endpoint) return process.env.DEVICE_UI_DIST
        ? serveBuild(route, root, 'device') : route.continue();
      const response = await route.fetch({ url: `${fixture.address}/api/${endpoint}${url.search}` });
      if (endpoint === 'device/consumer-catalog') {
        const catalog = await response.json(), original = catalog.characters[0];
        catalog.characters = [
          ...Array.from({ length: 32 }, (_, index) => ({ ...original,
            id: index ? 1000 + index : original.id, title: `角色${index + 1}长标题测试`.repeat(3) })),
          { ...original, id: 2000, category: 'funny', title: '不得显示的搞怪角色' },
        ];
        return route.fulfill({ json: catalog });
      }
      return route.fulfill({ response });
    });
    await page.goto(`${base}?home=demo`);
    await openInvitedCharacter(page, fixture.inviteCode);
    await page.locator('.consumer-item').first().waitFor();
    assert.equal(await page.getByRole('tab', { name: '搞怪风', exact: true }).count(), 0);
    assert.equal(await page.getByText('不得显示的搞怪角色', { exact: true }).count(), 0);
    assert.equal(await page.locator('.consumer-item').count(), 15);
    const layout = await page.locator('.consumer-grid').evaluate(grid => {
      const boxes = [...grid.querySelectorAll('.consumer-item')].map(item => item.getBoundingClientRect());
      return { columns: new Set(boxes.map(box => Math.round(box.x))).size,
        rows: new Set(boxes.map(box => Math.round(box.y))).size,
        overflow: grid.scrollHeight > grid.clientHeight + 1,
        overlap: boxes.some((a, i) => boxes.slice(i + 1).some(b =>
          a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1)),
        imageMin: Math.min(...[...grid.querySelectorAll('img')].map(image => image.getBoundingClientRect().height)),
      };
    });
    assert.equal(layout.columns, 3);
    assert.equal(layout.rows, 5);
    assert.equal(layout.overlap, false);
    assert.equal(layout.overflow, false);
    assert.ok(layout.imageMin > (viewport.height > 1500 ? 210 : 40), JSON.stringify(layout));
    await page.screenshot({ path: path.join(output, `video-role-grid-${viewport.width}.png`), animations: 'disabled' });
    await page.getByRole('button', { name: '下一页', exact: true }).click();
    assert.equal(await page.locator('.consumer-item').count(), 15);
    await page.getByRole('button', { name: '下一页', exact: true }).click();
    assert.equal(await page.locator('.consumer-item').count(), 2);
    assert.equal(await page.getByRole('button', { name: '下一页', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: '上一页', exact: true }).click();
    await page.getByRole('tab', { name: '科幻风', exact: true }).click();
    assert.equal(await page.locator('.consumer-item').count(), 15, '切分类回到第一页');
    await page.locator('.consumer-item').first().click();
    await page.locator('.character-output.is-ready video').waitFor();
    const stage = await page.locator('.character-stage').boundingBox();
    assert.deepEqual(stage, { x: 0, y: 0, width: viewport.width, height: viewport.height });
    assert.equal(await page.locator('.character-camera video').evaluate(video =>
      getComputedStyle(video).objectFit), 'cover');
    await page.screenshot({ path: path.join(output, `video-role-fullscreen-${viewport.width}.png`), animations: 'disabled' });
    await page.getByRole('button', { name: '结束体验', exact: true }).click();
    await page.locator('.consumer-grid').waitFor();
    await page.waitForFunction(() => window.sdkAudit.disconnects === 1);
    await page.locator('.consumer-item').first().click();
    await page.waitForFunction(() => window.sdkAudit.connections === 2);
    await page.evaluate(() => window.sdkAudit.lost());
    await page.getByText(/角色生成未完成.*network disconnected/).waitFor();
    assert.equal(await page.getByText('免费体验已结束', { exact: true }).count(), 0);
    await page.getByRole('button', { name: '返回角色列表', exact: true }).click();
    await page.locator('.consumer-grid').waitFor();
    await page.evaluate(() => { window.sdkAudit.mode = 'empty-output'; });
    await page.locator('.consumer-item').first().click();
    await page.waitForFunction(() => window.sdkAudit.connections === 3);
    const latest = fixture.h.db.prepare("SELECT * FROM consumer_test_access WHERE kind='character' ORDER BY id DESC LIMIT 1").get();
    assert.equal(latest.started_at, null, '无输出帧不启动20秒体验');
    await page.getByRole('button', { name: '结束体验', exact: true }).click();
    await page.locator('.consumer-grid').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await context.close();
    console.log(`PASS ${viewport.width}: 3×5分页无重叠、移除搞怪、角色全屏、结束返回、SDK错误不伪装结束、无首帧不计时`);
  }
  const normal = await openFixture(browser, root, base, sizes[0]);
  try {
    await normal.page.locator('.garment-card').first().click();
    await normal.page.waitForFunction(() => window.sdkAudit.connections > 0);
    await normal.page.evaluate(() => window.sdkAudit.frames.at(-1)());
    await normal.page.waitForFunction(() => !document.querySelector('.badge-qr').disabled);
    assert.deepEqual(await normal.page.locator('.tryon-local').boundingBox(),
      { x: 0, y: 0, width: 1080, height: 1920 });
    const stream = await normal.page.evaluate(() => window.sdkAudit.stream);
    assert.equal(stream.maximumBitrate, 6000);
    assert.ok(stream.width <= 720 && stream.height <= 1280 && stream.fps <= 24);
    assert.deepEqual(await normal.page.evaluate(() => window.sdkAudit.quality ?? []), []);
    await normal.page.screenshot({ path: path.join(output, 'video-tryon-no-border.png'), animations: 'disabled' });
    assert.deepEqual(normal.audit.errors, []);
  } finally { await normal.context.close(); }
  assert.deepEqual(errors, []);
  assert.equal(fixture.h.db.prepare('SELECT COUNT(*) FROM consumer_order').pluck().get(), 0);
} finally { await browser.close(); await fixture.close(); }
