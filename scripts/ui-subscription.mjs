import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { subscriptionFixture } from './subscription-ui-fixture.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.UI_BASE_URL || 'http://127.0.0.1:15173/';
const remote = new URL(base).hostname !== '127.0.0.1';
const screens = path.join(root, 'discuss/merchant-subscription-value/screens', remote ? 'online' : 'local');
fs.mkdirSync(screens, { recursive: true });
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright');
const fixture = await subscriptionFixture();
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const results = [], errors = [];
let failList = false, failSave = false, failExport = false;
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
await context.addInitScript(() => {
  if (localStorage.getItem('sl_merchant_theme') === null) localStorage.setItem('sl_merchant_theme', 'dark');
});
const page = await context.newPage();
page.setDefaultTimeout(12000);
page.on('pageerror', error => errors.push(error.message));
await page.clock.install({ time: fixture.now });
await page.route('**/*', async route => {
  const url = new URL(route.request().url());
  if (url.origin !== new URL(base).origin) { errors.push(`意外外部请求 ${url.origin}`); return route.abort(); }
  const endpoint = url.pathname.split('/api/')[1];
  if (!endpoint) return route.continue();
  const fail = (failList && endpoint === 'merchant/subscriptions' && route.request().method() === 'GET') ||
    (failSave && endpoint.startsWith('merchant/subscriptions') && ['POST', 'PUT'].includes(route.request().method())) ||
    (failExport && endpoint.endsWith('/effect/export'));
  if (fail) return route.fulfill({ status: 503, json: { error: { code: 'TEST_UNAVAILABLE', message: '测试服务暂不可用，请重试' } } });
  const response = await route.fetch({ url: `${fixture.address}/api/${endpoint}${url.search}` });
  return route.fulfill({ response });
});
const target = hash => new URL(`#${hash}`, base).href;
async function shot(name) {
  await page.clock.runFor(4000);
  await page.locator('.subscription-panel').waitFor();
  await page.waitForFunction(() => !document.querySelector('.subscription-panel .el-loading-mask'));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name} 页面不得横向溢出`);
  if (name.includes('light')) assert.equal(await page.locator('html').evaluate(el => el.classList.contains('dark')), false);
  await page.screenshot({ path: path.join(screens, `${name}.png`), fullPage: true, animations: 'disabled' });
  results.push(name);
}
async function fill(amount, start) {
  await page.getByLabel('订阅总额（元）', { exact: true }).fill(amount);
  const date = page.locator('.subscription-dialog input').last();
  await date.fill(start); await date.press('Enter');
}
try {
  await page.goto(target('/merchant/login'));
  await page.getByLabel('用户名', { exact: true }).fill(fixture.shop.username);
  await page.getByLabel('密码', { exact: true }).fill(fixture.shop.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForURL('**/#/merchant/home');
  await page.getByRole('button', { name: '录入与查看', exact: true }).click();
  await page.getByText('尚未录入订阅费用', { exact: true }).waitFor();
  await shot('empty-desktop');
  await page.getByRole('button', { name: '录入订阅', exact: true }).first().click();
  assert.equal(await page.getByLabel('订阅总额（元）', { exact: true }).inputValue(), '');
  await fill('2899', '2026-11-05');
  await page.getByText(/92 天 · 月均 ¥966.33 · 日均约 ¥31.51/).waitFor();
  await shot('form-desktop');
  failSave = true;
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('.subscription-dialog [role="alert"]').waitFor();
  await shot('save-error');
  failSave = false;
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('.subscription-dialog').waitFor({ state: 'hidden' });
  await page.locator('.subscription-values').waitFor();
  assert.equal(fixture.h.db.prepare('SELECT amount_fen FROM merchant_subscription').pluck().get(), 289900);
  await page.locator('.cycle-heading').getByRole('button', { name: '更正', exact: true }).click();
  await fill('2899', '2026-10-30');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('.subscription-dialog').waitFor({ state: 'hidden' });
  fixture.seed();
  await page.locator('.subscription-actions').getByRole('button', { name: '刷新', exact: true }).click();
  await page.locator('.effect-charts svg').nth(1).waitFor();
  assert.equal(await page.locator('.effect-charts .avg, .effect-charts .swatch-avg').count(), 0);
  await page.getByText('未采集', { exact: true }).first().waitFor();
  await shot('effect-dark-desktop');
  await page.locator('.effect-charts').scrollIntoViewIfNeeded();
  await shot('trends-dark-desktop');
  await page.locator('.daily-effect').scrollIntoViewIfNeeded();
  await shot('daily-dark-desktop');
  await page.locator('.subscription-toolbar').scrollIntoViewIfNeeded();
  assert.equal(await page.getByRole('tab', { name: '分类统计', exact: true }).count(), 1);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '导出 Excel', exact: true }).click()]);
  const file = await download.path();
  assert.ok(fs.readFileSync(file, 'utf8').includes('完整日汇总'));
  failExport = true;
  await page.getByRole('button', { name: '导出 Excel', exact: true }).click();
  await page.getByText('测试服务暂不可用，请重试', { exact: true }).waitFor();
  failExport = false;
  await page.getByRole('tab', { name: '分类统计', exact: true }).click();
  await page.locator('.category-metrics').waitFor();
  await page.getByRole('tab', { name: '订阅效果', exact: true }).click();
  await page.locator('.subscription-values').waitFor();
  const consumed = fixture.h.db.prepare('SELECT amount_fen FROM merchant_subscription').pluck().get();
  fixture.h.advance(86400000);
  await page.clock.runFor(86400000);
  await page.waitForFunction(() => document.querySelector('.summary-note')?.textContent.includes('已过 7 个完整日'));
  assert.equal(fixture.h.db.prepare('SELECT amount_fen FROM merchant_subscription').pluck().get(), consumed);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await shot(`effect-dark-${width}`);
    await page.locator('.cycle-heading').getByRole('button', { name: '更正', exact: true }).click();
    await shot(`form-dark-${width}`);
    await page.getByRole('button', { name: '取消', exact: true }).click();
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator('.user .el-switch').click();
  await page.waitForFunction(() => !document.documentElement.classList.contains('dark'));
  await page.reload();
  await page.locator('.subscription-values').waitFor();
  await shot('effect-light-desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('effect-light-390');
  await page.locator('.effect-charts').scrollIntoViewIfNeeded();
  await shot('trends-light-390');
  await page.locator('.daily-effect').scrollIntoViewIfNeeded();
  await shot('daily-light-390');
  await page.locator('.subscription-toolbar').scrollIntoViewIfNeeded();
  const res = await context.request.post(`${fixture.address}/api/merchant/subscriptions`, {
    data: { amountFen: 100000000, cycleMonths: 12, startDay: '2027-01-30' },
  });
  assert.equal(res.status(), 201, await res.text());
  await page.locator('.subscription-actions').getByRole('button', { name: '刷新', exact: true }).click();
  await page.locator('.subscription-history').getByRole('button', { name: '查看', exact: true }).first().click();
  await page.getByText('¥1000000.00', { exact: true }).first().waitFor();
  await page.setViewportSize({ width: 320, height: 844 });
  await shot('maximum-light-320');
  failList = true;
  await page.locator('.subscription-actions').getByRole('button', { name: '刷新', exact: true }).click();
  await page.locator('.subscription-panel .load-error').waitFor();
  await shot('load-error-320');
  failList = false;
  await page.locator('.subscription-panel .load-error').getByRole('button').click();
  await page.locator('.subscription-values').waitFor();
  assert.deepEqual(errors, []);
  assert.equal(fixture.h.calls.length, 0);
  fs.writeFileSync(path.join(screens, 'results.json'), JSON.stringify({ base, isolatedApi: true, results, errors }, null, 2));
  console.log(`PASS ${results.length}个截图状态：真实隔离接口、录入更正、导出、失败重试、跨午夜、黑白与320/390窄屏。未操作生产订阅。`);
} finally { await browser.close(); await fixture.h.close(); }
