import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright');
const base = process.env.ONLINE_BASE_URL || 'https://ntylxxgc.top/sl/';
const screens = path.resolve(root, process.env.ONLINE_SCREENS || 'spec/changes/role-switch-folder-upload/screens');
fs.mkdirSync(screens, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const digest = buffer => createHash('sha256').update(buffer).digest('hex');
try {
  await page.goto(`${base}admin/#/merchant/login`);
  await page.getByLabel('用户名', { exact: true }).waitFor();
  await page.getByRole('link', { name: '管理员登录', exact: true }).click();
  await page.getByLabel('管理员账号', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('管理员账号', { exact: true }).getAttribute('aria-invalid'), null);
  await page.screenshot({ path: path.join(screens, 'online-admin-login.png'), fullPage: true, animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('link', { name: '商家登录', exact: true }).click();
  await page.getByLabel('用户名', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(screens, 'online-merchant-login-mobile.png'), fullPage: true, animations: 'disabled' });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const assets = fs.readdirSync(path.join(root, 'apps/admin/dist/assets'));
  for (const name of assets.filter(name => /\.(js|css)$/.test(name))) {
    const response = await page.request.get(`${base}admin/assets/${name}`);
    assert.equal(response.status(), 200, name);
    assert.equal(digest(await response.body()), digest(fs.readFileSync(path.join(root, 'apps/admin/dist/assets', name))), name);
  }
  const health = await page.request.get(`${base}api/health`);
  assert.equal(health.status(), 200);
  assert.equal((await health.json()).ok, true);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ result: 'passed', base, checks: ['线上双角色登录入口', '手机布局',
    '商家改版与登录相关构建资源SHA256一致', '线上API健康'], pageErrors: errors,
    limitation: '没有登录生产账号或上传生产服饰；完整流程使用隔离本地服务验证' }));
} finally {
  await browser.close();
}
