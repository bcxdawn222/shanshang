import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openFixture, sizes } from './tryon-display-fixture.mjs';
import { DEFAULT_ZODIAC_WHEEL, ZODIACS } from '../packages/shared/src/index.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const buyout = process.env.DEVICE_UI_EDITION === 'buyout';
const output = path.join(root, 'discuss/home-covers-navigation/screens',
  buyout ? 'buyout-build' : new URL(base).hostname === '127.0.0.1' ? 'local-build' : 'online');
fs.mkdirSync(output, { recursive: true });
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const results = [];
const viewports = process.env.DESIGN_QA ? [...sizes, { width: 1152, height: 2048 }] : sizes;
async function navigationVisible(page) {
  const rect = await page.locator('.glass-navbar').boundingBox();
  assert.ok(rect.y >= 0 && rect.y + rect.height <= page.viewportSize().height,
    `返回栏不能滚出屏幕: ${JSON.stringify(rect)}`);
  for (const label of ['‹ 返回', '返回首页']) {
    const button = page.getByRole('button', { name: label, exact: true });
    assert.equal(await button.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), true, `${label} 没有被画布或推荐结果盖住`);
  }
}
async function select(page, name) {
  await page.getByRole('button', { name: '星座轮盘', exact: true }).click();
  await page.locator('.pick').filter({ has: page.getByText(name, { exact: true }) }).click();
  await page.locator('.pick').filter({ has: page.getByText('男士', { exact: true }) }).click();
  await page.locator('.wheel-canvas').waitFor();
  await page.clock.runFor(100);
  await page.waitForFunction(() => window.wheelLabels?.size >= 12);
}
async function spin(page, first = false) {
  await page.getByRole('button', { name: first ? '开启今日气运' : '再转一次', exact: true }).click();
  await page.clock.runFor(500);
  await navigationVisible(page);
  await page.clock.runFor(19_500);
  await page.locator('.wheel-result .garment-card').first().waitFor();
  await page.clock.runFor(500);
  await page.locator('.page-wheel > .page-body').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.clock.runFor(100);
  await navigationVisible(page);
  return page.locator('.wheel-daily-text').textContent();
}
try {
  for (const viewport of viewports) {
    const { page, context, audit } = await openFixture(browser, root, base, viewport, { home: true });
    await page.clock.setSystemTime(new Date('2026-11-05T12:00:00'));
    await page.route('**/api/device/fun/config', route => route.fulfill({ json: { zodiacWheel: DEFAULT_ZODIAC_WHEEL } }));
    await page.evaluate(() => {
      window.wheelLabels = new Set();
      const draw = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
        window.wheelLabels.add(String(text));
        return draw.call(this, text, ...args);
      };
    });
    await page.locator('.demo-picture img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
    await page.getByRole('heading', { name: buyout ? '随心穿搭 · 买断款' : '随心穿搭', exact: true }).waitFor();
    assert.deepEqual(await page.locator('.demo-home-tools > button').allTextContents(),
      ['精选试穿'], '首页工具栏左侧保留精选试穿');
    assert.deepEqual(await page.locator('.demo-home-tools-right > button').allTextContents(),
      buyout ? ['', 'EN'] : ['联系我们', '', 'EN'],
      '首页工具栏右侧三按钮并排：联系我们、纯齿轮设置图标、语言切换');
    assert.equal(await page.locator('.device-settings-open').getAttribute('aria-label'), '设置');
    assert.equal(await page.locator('.demo-contact-fab').count(), 0,
      '左下角旧版悬浮联系我们入口已取消');
    assert.equal(await page.locator('#lang-toggle').isVisible(), false,
      '首页隐藏右上角固定语言按钮，避免与工具栏语言按钮重复');
    const rightTops = await page.locator('.demo-home-tools-right > button').evaluateAll(nodes =>
      nodes.map(node => node.getBoundingClientRect().top));
    assert.ok(Math.max(...rightTops) - Math.min(...rightTops) < 2, '右侧按钮处于同一水平行并排');
    for (const hiddenControl of ['设备设置', '关闭设备', '重启设备', 'Wi-Fi 网络']) {
      assert.equal(await page.getByRole('button', { name: hiddenControl, exact: true }).count(), 0,
        `首页公屏不得直接暴露「${hiddenControl}」按钮`);
    }
    assert.equal(await page.locator('[data-entry-key]').count(), buyout ? 8 : 10);
    for (const name of ['角色体验', '线上款式'])
      assert.equal(await page.getByRole('button', { name, exact: true }).count(), buyout ? 0 : 1);
    assert.equal(await page.getByRole('button', { name: '体型尺码 · Coming Soon', exact: true }).count(), 1,
      '首页默认展示体型尺码入口，支持设置内一键关闭');
    assert.equal(await page.evaluate(() => performance.getEntriesByType('resource')
      .some(entry => /bodyPose|bodySizing|pose_landmarker/.test(entry.name))), false, '首页不加载量体算法');
    await page.screenshot({ path: path.join(output, `home-${viewport.width}.png`), fullPage: true });
    const covers = await page.locator('.demo-secondary-grid button').evaluateAll(buttons => buttons.map(button => {
      const image = button.querySelector('img'), r = image.parentElement.getBoundingClientRect();
      return { key: button.dataset.entryKey, src: image.src, width: image.naturalWidth, height: image.naturalHeight,
        ratio: r.width / r.height, fit: getComputedStyle(image).objectFit };
    }));
    assert.deepEqual(covers.map(c => c.key), buyout ? ['zodiac', 'sizing'] : ['zodiac', 'drama', 'ads', 'sizing']);
    for (const cover of covers) {
      assert.ok(Math.abs(cover.ratio - 16 / 9) < .02);
      assert.equal(cover.fit, 'contain');
      const dimensions = { zodiac: [1280, 720], drama: [2278, 1280], ads: [1280, 768], sizing: [2000, 1125] };
      assert.deepEqual([cover.width, cover.height], dimensions[cover.key], '保留用户提供的原图尺寸');
      if (viewport.width === 1080) {
        const bytes = await page.evaluate(async src => Array.from(new Uint8Array(await (await fetch(src)).arrayBuffer())), cover.src);
        const name = cover.key === 'zodiac' ? 'zodiac-wheel' : cover.key;
        const expected = fs.readFileSync(path.join(root, 'apps/device/src/assets/home-photos', `${name}.jpg`));
        const hash = bytes => createHash('sha256').update(bytes).digest('hex');
        assert.equal(hash(Buffer.from(bytes)), hash(expected), `${name} 为本次用户图片`);
      }
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await select(page, '金牛座');
    await page.screenshot({ path: path.join(output, `wheel-initial-${viewport.width}.png`) });
    if (process.env.DESIGN_QA && viewport.width === 1152) {
      fs.writeFileSync(path.join(output, 'wheel-regions.json'), JSON.stringify({
        canvas: await page.locator('.wheel-canvas').boundingBox(),
        button: await page.locator('.wheel-spin').boundingBox(),
      }, null, 2));
    }
    const labels = await page.evaluate(() => [...window.wheelLabels]);
    for (const z of ZODIACS) assert.ok(labels.includes(z.name.replace('座', '')), `${z.name} 已绘制`);
    for (const old of ['约会风', '休闲风', '见家长']) assert.equal(labels.includes(old), false);
    const today = await spin(page, true);
    assert.match(await page.locator('.wheel-result-title').textContent(), /金牛座/);
    await page.screenshot({ path: path.join(output, `wheel-result-${viewport.width}.png`) });
    assert.equal(await spin(page), today, '同一天反复进入和转动的建议保持一致');
    if (viewport.width === 1080) {
      await page.clock.setSystemTime(new Date('2026-11-06T12:00:00'));
      await page.clock.runFor(30_100);
      assert.equal(await page.locator('.wheel-result').textContent(), '');
      assert.match(await page.locator('.wheel-day').textContent(), /2026-11-06/);
      assert.notEqual(await spin(page, true), today, '跨日自动更新今日气运穿搭');
    }
    await page.getByRole('button', { name: '‹ 返回', exact: true }).click();
    await page.getByRole('heading', { name: '金牛座', exact: true }).waitFor();
    await page.getByRole('button', { name: '返回首页', exact: true }).click();
    await page.getByRole('button', { name: '流行男装', exact: true }).click();
    await page.locator('.garment-card').first().waitFor();
    await page.locator('.catalog-results').evaluate(el => { el.scrollTop = el.scrollHeight; });
    await navigationVisible(page);
    await page.getByRole('button', { name: '返回首页', exact: true }).click();
    if (viewport.width === 1080) {
      for (const zodiac of ZODIACS) {
        await select(page, zodiac.name);
        await navigationVisible(page);
        await page.getByRole('button', { name: '返回首页', exact: true }).click();
      }
    }
    assert.equal(await page.evaluate(() => window.sdkAudit.connections), 0);
    assert.deepEqual(audit.errors, []); assert.deepEqual(audit.unexpected, []);
    results.push({ viewport, passed: true });
    console.log(`PASS ${viewport.width}x${viewport.height}: ${buyout ? '买断款七入口及版本区分' : '共创款九入口与原图'}、十二星座、每日文案、连续转动与推荐滚动后返回可用；付费会话0`);
    await context.close();
  }
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(results, null, 2));
} finally { await browser.close(); }
