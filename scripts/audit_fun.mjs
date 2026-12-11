import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright');
const base = process.env.FUN_AUDIT_BASE || 'http://127.0.0.1:15190/';
const output = path.join(root, 'discuss/device-apple-ui/gameplay-screens',
  new URL(base).hostname === '127.0.0.1' ? 'local' : 'online');
fs.mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const errors = [];
const garments = Array.from({ length: 15 }, (_, i) => ({
  id: i + 1, merchantId: i % 3 + 1, title: `审查服饰${i + 1}·用于检查换季长款商品名称的显示`,
  brandName: `审查品牌${i % 3 + 1}`, gender: 'female', setType: 'suit',
  category: '连衣裙', color: ['粉色', '黑色', '白色'][i % 3],
  scenes: ['约会', '宴会'], imagePath: 'media/audit-garment.jpg', xmaxUrl: '',
}));
const stopped = '审查在真实试穿连接前停止';
let keyRequests = 0;
const tap = (page, name) => page.getByRole('button', { name, exact: true }).click();
const ids = (page) => page.locator('.garment-card').evaluateAll((cards) => cards.map((c) => c.textContent));

try {
  for (const width of [1080, 390]) {
    const context = await browser.newContext({ viewport: { width, height: width === 1080 ? 1920 : 844 } });
    await context.addInitScript(() => localStorage.setItem('shanshang.device',
      JSON.stringify({ code: 'AUDITONLY', token: 'isolated-audit' })));
    const page = await context.newPage();
    let hasGarments = true;
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/**', async (route) => {
      const endpoint = new URL(route.request().url()).pathname.split('/api/')[1];
      if (endpoint === 'media/audit-garment.jpg') {
        await route.fulfill({ path: path.join(root, 'apps/device/src/assets/demo-home/female.jpg') });
        return;
      }
      let data;
      switch (endpoint) {
        case 'device/status': data = { status: 'bound', background: 'black' }; break;
        case 'device/config': data = { platformName: '闪裳Live', background: 'black', idleMinutes: 60 }; break;
        case 'device/playlist': data = { items: [], version: 'audit' }; break;
        case 'device/garments': data = { items: hasGarments ? garments : [] }; break;
        case 'device/fun/config': data = { zodiacWheel: null, recommendOptions: null, fortuneLibrary: null }; break;
        case 'device/hot': data = { items: hasGarments ? garments.slice(0, 3) : [] }; break;
        case 'device/dramas': data = { items: [{ id: 1, title: '审查短剧', garmentIds: [1, 2, 3] }] }; break;
        case 'device/heartbeat':
        case 'device/events':
        case 'device/tryon/segments': data = { ok: true, background: 'black' }; break;
        case 'device/xmax-key':
          keyRequests += 1;
          await route.fulfill({ status: 503, json: { error: { message: stopped } } });
          return;
        default: throw new Error(`Unexpected audit API: ${endpoint}`);
      }
      await route.fulfill({ json: data });
    });
    await page.goto(base);
    await page.locator('.demo-cover').first().waitFor();
    assert.equal(await page.locator('.demo-cover').count(), 10);
    await page.goto(new URL('?home=demo', base).href);
    await page.locator('.demo-cover').first().waitFor();
    const links = await page.locator('.demo-label').allTextContents();
    assert.deepEqual(links, ['流行男装', '流行女装', '童装', '运势穿搭', '热门榜', 'AI智趣推荐',
      '星座轮盘', '宴会时装', '热播短剧同款', '广告短剧热门']);
    const checkTryon = async () => {
      const before = keyRequests;
      await page.locator('.garment-card').first().click();
      await page.getByText(stopped, { exact: true }).waitFor();
      assert.equal(keyRequests, before + 1);
      await tap(page, '结束试穿');
      await page.locator('.garment-card').first().waitFor();
    };
    await tap(page, '热门榜');
    await page.locator('.garment-card').first().waitFor();
    assert.equal(await page.locator('.garment-card').count(), 3);
    await page.screenshot({ path: path.join(output, `hot-${width}.png`), fullPage: true });
    await checkTryon();
    await tap(page, '返回首页');
    await tap(page, '星座轮盘');
    assert.equal(await page.locator('.pick').count(), 12);
    await page.locator('.pick').filter({ hasText: '白羊座' }).click();
    await page.locator('.pick').filter({ hasText: '女士' }).click();
    await page.locator('.wheel-canvas').waitFor();
    assert.ok(await page.locator('.wheel-canvas').evaluate(canvas => {
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      return data.some((value, index) => index % 4 === 3 && value > 0);
    }), '星座转盘画布已绘制');
    await page.screenshot({ path: path.join(output, `wheel-${width}.png`), fullPage: true });
    await tap(page, '转动轮盘');
    await page.locator('.wheel-result .garment-card').first().waitFor({ timeout: 20000 });
    assert.equal(await page.locator('.wheel-result .garment-card').count(), 6);
    await page.screenshot({ path: path.join(output, `zodiac-${width}.png`), fullPage: true });
    await checkTryon();
    await tap(page, '返回首页');
    const fortuneFlow = async (expectedCount = 3) => {
      await tap(page, '运势穿搭');
      await page.locator('.pick').filter({ hasText: /^4 月$/ }).click();
      await page.locator('.pick').filter({ hasText: /^1$/ }).click();
      await page.locator('.pick').filter({ hasText: '女士' }).click();
      await page.locator('.fortune-card').waitFor();
      assert.equal(await page.locator('.fortune-star-row').count(), 3);
      assert.equal(await page.locator('.garment-card').count(), expectedCount);
      return page.locator('.fortune-card').innerText();
    };
    const firstFortune = await fortuneFlow();
    await page.screenshot({ path: path.join(output, `fortune-${width}.png`), fullPage: true });
    await checkTryon();
    await tap(page, '返回首页');
    assert.equal(await fortuneFlow(), firstFortune);
    await tap(page, '返回首页');
    const elementsFlow = async (gender = '女士', expectedCount = 3) => {
      await tap(page, '运势穿搭');
      await page.getByRole('tab', { name: '五行穿搭', exact: true }).click();
      await page.getByRole('heading', { name: '五行穿搭', exact: true }).waitFor();
      await page.locator('.pick').filter({ hasText: '好心情' }).click();
      await page.locator('.pick').filter({ hasText: gender }).click();
      await page.locator('.element-result').waitFor();
      assert.equal(await page.locator('.element-color').count(), 2);
      assert.equal(await page.locator('.garment-card').count(), expectedCount);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      assert.ok(['0px', 'normal'].includes(await page.locator('.element-result').evaluate(el => getComputedStyle(el).letterSpacing)));
      return page.locator('.element-result').innerText();
    };
    const firstElements = await elementsFlow();
    await page.screenshot({ path: path.join(output, `elements-${width}.png`), fullPage: true });
    await checkTryon();
    await tap(page, '返回首页');
    assert.equal(await elementsFlow(), firstElements, '同一天、同心愿的配色应一致');
    await tap(page, '返回首页');
    await elementsFlow('童装', 0);
    await page.getByText('暂无可推荐的童装服饰', { exact: true }).waitFor();
    await tap(page, '返回首页');
    await tap(page, '运势穿搭');
    await page.getByRole('tab', { name: '五行穿搭', exact: true }).click();
    await page.getByRole('tab', { name: '星座运势', exact: true }).click();
    await page.getByRole('heading', { name: '运势穿搭', exact: true }).waitFor();
    assert.equal(await page.locator('.pick').count(), 12);
    await tap(page, '返回首页');
    await tap(page, 'AI智趣推荐');
    await page.locator('.pick').filter({ hasText: '女士' }).click();
    assert.equal(await page.locator('.pick').count(), 8);
    await page.locator('.pick').filter({ hasText: '约会局' }).click();
    assert.equal(await page.locator('.pick').count(), 5);
    await page.locator('.pick').filter({ hasText: '温柔' }).click();
    await page.locator('.garment-card').first().waitFor();
    const seen = await ids(page);
    await tap(page, '换一批');
    await page.locator('.garment-card').first().waitFor();
    const next = await ids(page);
    assert.equal(next.length, 6);
    assert.ok(next.every((item) => !seen.includes(item)));
    await page.screenshot({ path: path.join(output, `recommend-${width}.png`), fullPage: true });
    await checkTryon();
    await tap(page, '返回首页');
    await tap(page, '热播短剧同款');
    await page.locator('.drama-card').click();
    await page.locator('.garment-card').first().waitFor();
    assert.equal(await page.locator('.garment-card').count(), 3);
    hasGarments = false;
    await page.reload();
    await page.locator('.demo-cover').first().waitFor();
    await tap(page, '星座轮盘');
    await page.locator('.pick').filter({ hasText: '白羊座' }).click();
    await page.locator('.pick').filter({ hasText: '女士' }).click();
    await tap(page, '转动轮盘');
    await page.getByText('暂无可推荐的女士服饰', { exact: true }).waitFor({ timeout: 20000 });
    await tap(page, '返回首页');
    await fortuneFlow(0);
    await page.getByText('暂无可推荐的女士服饰', { exact: true }).waitFor();
    await tap(page, '返回首页');
    await elementsFlow('女士', 0);
    await page.getByText('暂无可推荐的女士服饰', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(output, `elements-empty-${width}.png`), fullPage: true });
    await tap(page, '返回首页');
    await tap(page, 'AI智趣推荐');
    await page.locator('.pick').filter({ hasText: '女士' }).click();
    await page.locator('.pick').filter({ hasText: '约会局' }).click();
    await page.locator('.pick').filter({ hasText: '温柔' }).click();
    await page.getByText('暂无可推荐的女士服饰', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(output, `recommend-empty-${width}.png`), fullPage: true });
    await tap(page, '返回首页');
    await tap(page, '热门榜');
    await page.getByText('暂无内容', { exact: true }).waitFor();
    await tap(page, '返回首页');
    await page.locator('.demo-cover').first().waitFor();
    assert.equal(await page.locator('.demo-cover').count(), 10);
    console.log(JSON.stringify({ width, result: 'passed', demoLinks: links, fixtureOnly: true }));
    await context.close();
  }
  assert.equal(keyRequests, 10);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ base, keyRequests, realXmaxConnections: 0, screenshots: output }));
} finally {
  await browser.close();
}
