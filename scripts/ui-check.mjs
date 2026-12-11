import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { paymentFlow } from './ui-payment-flow.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright');
const credentials = JSON.parse(fs.readFileSync(path.join(root, 'logs/preview-data/credentials.json'), 'utf8'));
const base = process.env.UI_BASE_URL || 'http://127.0.0.1:15173';
const screenshots = path.join(root, 'discuss/auto-recharge/screens');
fs.mkdirSync(screenshots, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const errors = [];
async function pageFor(role) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource:')) errors.push(m.text());
  });
  page.on('response', r => {
    if (r.status() >= 400 && !(r.status() === 401 && new URL(r.url()).pathname === '/api/auth/me'))
      errors.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  await page.goto(`${base}/#/${role}/login`);
  const inputs = page.locator('.el-form input');
  await inputs.nth(0).fill(credentials[role].username);
  await inputs.nth(1).fill(credentials[role].password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForURL(`**/#/${role}/**`);
  await page.goto(`${base}/#/${role}/points`);
  await page.getByText(role === 'admin' ? '商家余额' : '累计试穿时长', { exact: true }).waitFor();
  return { page, context };
}
async function screenshot(page, name) {
  await page.screenshot({ path: path.join(screenshots, name), fullPage: true });
  const dimensions = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
  assert.ok(dimensions.scroll <= dimensions.width + 1, `页面整体横向溢出: ${name}: ${JSON.stringify(dimensions)}`);
}
try {
  const { page: admin, context: adminContext } = await pageFor('admin');
  await admin.getByRole('tab', { name: '充值与商业套餐', exact: true }).click();
  await admin.getByText('微信支付尚未接入', { exact: true }).waitFor();
  await screenshot(admin, 'admin-orders-empty.png');
  await admin.getByRole('tab', { name: '算力充值套餐', exact: true }).click();
  const packageSwitch = admin.getByRole('switch', { name: '启用算力套餐', exact: true });
  if (!(await packageSwitch.isChecked())) await packageSwitch.locator('..').click();
  await admin.getByRole('button', { name: '保存算力套餐', exact: true }).click();
  await admin.getByText('算力充值套餐已保存', { exact: true }).waitFor();
  await screenshot(admin, 'admin-compute-packages.png');
  await admin.getByRole('tab', { name: '商业套餐与商家', exact: true }).click();
  await screenshot(admin, 'admin-park-plans.png');
  await admin.getByRole('button', { name: '编辑', exact: true }).first().click();
  const planSwitch = admin.getByRole('dialog').getByRole('switch', { name: '允许指定套餐' });
  if (!(await planSwitch.isChecked())) await planSwitch.locator('..').click();
  await admin.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click();
  await admin.getByText('商业套餐已保存', { exact: true }).waitFor();
  await admin.getByRole('dialog').waitFor({ state: 'hidden' });
  await admin.getByRole('combobox', { name: '选择商家', exact: true }).click();
  await admin.getByRole('option', { name: '预览商家（preview_shop）', exact: true }).click();
  await admin.getByRole('button', { name: '保存指定', exact: true }).waitFor({ state: 'visible' });
  await admin.getByRole('combobox', { name: '指定商业套餐', exact: true }).click();
  await admin.getByRole('option', { name: /园区 ·/ }).first().click();
  await admin.getByRole('button', { name: '保存指定', exact: true }).click();
  await admin.getByText('商家商业套餐已保存', { exact: true }).waitFor();
  await admin.locator('.el-radio-button:visible').filter({ hasText: '标准 / PRO / 团购版' }).click();
  await admin.getByText('66小时/年；另写返36小时', { exact: true }).waitFor();
  await screenshot(admin, 'admin-standard-plans.png');
  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.locator('.el-message').first().waitFor({ state: 'hidden' });
  await screenshot(admin, 'admin-mobile.png');

  const { page: merchant, context: merchantContext } = await pageFor('merchant');
  await merchant.getByText('在线支付尚未接入，请联系平台管理员', { exact: true }).waitFor();
  assert.ok(await merchant.getByRole('button', { name: /1小时算力.*39.00/ }).isDisabled());
  await merchant.getByRole('heading', { name: /已指定商业套餐/ }).waitFor();
  await screenshot(merchant, 'merchant-desktop.png');
  await merchant.setViewportSize({ width: 390, height: 844 });
  await screenshot(merchant, 'merchant-mobile.png');
  await merchant.getByRole('heading', { name: '充值订单', exact: true }).scrollIntoViewIfNeeded();
  await screenshot(merchant, 'merchant-mobile-orders.png');
  await merchantContext.close();
  await adminContext.close();
  await paymentFlow(browser, base, screenshots);
  assert.deepEqual(errors, [], '浏览器出现未处理错误');
  console.log(JSON.stringify({ result: 'passed', screenshots: fs.readdirSync(screenshots), consoleErrors: errors.length }));
} finally {
  await browser.close();
}
