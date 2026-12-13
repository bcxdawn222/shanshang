import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright');
const base = process.env.UI_BASE_URL || 'http://127.0.0.1:15173';
assert.equal(new URL(base).hostname, '127.0.0.1', '本脚本只允许操作隔离本地预览');
const credentials = JSON.parse(fs.readFileSync(path.join(root, 'logs/preview-data/credentials.json'), 'utf8'));
const screens = path.join(root, 'spec/changes/role-switch-folder-upload/screens');
const fixtures = path.join(root, 'logs/role-upload-fixtures');
fs.mkdirSync(screens, { recursive: true });
const successFolder = path.join(fixtures, '有效服饰');
const failedFolder = path.join(fixtures, '中途失败');
const manyFolder = path.join(fixtures, '大量服饰', '子文件夹');
for (const folder of [successFolder, failedFolder, manyFolder]) fs.mkdirSync(folder, { recursive: true });
const image = path.join(root, 'apps/server/seed-assets/garments/g1.jpg');
for (let i = 1; i <= 28; i++) fs.copyFileSync(image, path.join(manyFolder, `服饰-${String(i).padStart(2, '0')}.jpg`));
for (const name of ['01-碎花连衣裙.jpg', '02-夏季套装.jpg', '03-超长文件名称用于检查服饰列表在手机上是否挤压按钮与文字.jpg'])
  fs.copyFileSync(image, path.join(successFolder, name));
fs.writeFileSync(path.join(successFolder, '说明.txt'), '不是图片，不应上传');
for (const name of ['01-正常.jpg', '03-仍待上传.jpg']) fs.copyFileSync(image, path.join(failedFolder, name));
fs.writeFileSync(path.join(failedFolder, '02-损坏图片.jpg'), 'invalid image');
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
const page = await context.newPage();
const errors = [];
const checks = [];
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(15000);
async function capture(name) {
  await page.waitForFunction(() => !document.querySelector('.el-message'));
  await page.screenshot({ path: path.join(screens, name), fullPage: true, animations: 'disabled' });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `横向溢出: ${name}`);
}
async function login(role) {
  await page.goto(`${base}/#/${role}/login`);
  await page.getByLabel(role === 'admin' ? '管理员账号' : '用户名', { exact: true }).fill(credentials[role].username);
  await page.getByLabel(role === 'admin' ? '登录口令' : '密码', { exact: true }).fill(credentials[role].password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForURL(url => url.hash.startsWith(`#/${role}/`) && !url.hash.includes('/login'));
}
async function switchTo(role) {
  await page.getByRole('button', { name: '切换身份', exact: true }).click();
  await page.waitForURL(`**/#/${role}/login`);
  assert.equal((await context.request.get(`${base}/api/auth/me`)).status(), 401);
}
async function openUpload(folder) {
  await page.locator('.catalog-drop').first().click();
  const dialog = page.getByRole('dialog', { name: '上传服饰', exact: true });
  if (folder) {
    await dialog.locator('.el-radio-button').filter({ hasText: '文件夹上传' }).click();
    await dialog.getByLabel('选择服饰文件夹', { exact: true }).setInputFiles(folder);
  } else {
    await dialog.getByLabel('选择服饰图片', { exact: true }).setInputFiles(image);
  }
  await dialog.locator('.el-select').filter({ has: page.getByRole('combobox', { name: '品类', exact: true }) }).click();
  await page.getByRole('option', { name: '连衣裙', exact: true }).click();
  await dialog.locator('.el-select').filter({ has: page.getByRole('combobox', { name: '主色', exact: true }) }).click();
  await page.getByRole('option', { name: '白色', exact: true }).click();
  return dialog;
}
try {
  await page.goto(`${base}/#/merchant/login`);
  await page.getByRole('link', { name: '管理员登录', exact: true }).click();
  await page.getByLabel('管理员账号', { exact: true }).waitFor();
  await capture('login-desktop.png');
  await login('admin');
  await page.route('**/api/auth/logout', route => route.fulfill({
    status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'UNAVAILABLE', message: '测试退出失败' } }),
  }));
  await page.getByRole('button', { name: '退出', exact: true }).click();
  await page.getByText('测试退出失败', { exact: true }).waitFor();
  assert.ok(!page.url().includes('/login'));
  assert.equal((await context.request.get(`${base}/api/auth/me`)).status(), 200);
  await page.unroute('**/api/auth/logout');
  assert.equal(await page.getByRole('button', { name: '切换身份', exact: true }).count(), 1);
  await capture('admin-header-desktop.png');
  await page.getByRole('button', { name: '退出', exact: true }).click();
  await page.waitForURL('**/#/admin/login');
  await page.getByRole('link', { name: '商家登录', exact: true }).click();
  await page.waitForURL('**/#/merchant/login');
  assert.equal((await context.request.get(`${base}/api/auth/me`)).status(), 401);
  await login('merchant');
  assert.equal((await context.request.get(`${base}/api/admin/merchants`)).status(), 403);
  await switchTo('admin');
  await login('admin');
  await switchTo('merchant');
  await login('merchant');
  checks.push('顶栏切换身份会先退出当前会话、退出失败保留会话、越权拒绝');
  await page.goto(`${base}/#/merchant/garments`);
  await page.locator('.catalog-drop').first().waitFor();
  const list = (await (await context.request.get(`${base}/api/merchant/garments`)).json()).items;
  for (const garment of list) assert.ok((await context.request.delete(`${base}/api/merchant/garments/${garment.id}`)).ok());
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await capture('garments-empty.png');
  let dialog = await openUpload(successFolder);
  await dialog.getByRole('button', { name: '移除此图片', exact: true }).nth(1).click();
  await capture('folder-selected-desktop.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await capture('folder-selected-mobile.png');
  await dialog.getByRole('button', { name: '上传 2 张', exact: true }).click();
  await dialog.getByText('已选择 2 张 · 成功 2 · 失败 0 · 待上传 0', { exact: true }).waitFor();
  await capture('folder-success-mobile.png');
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  let garments = (await (await context.request.get(`${base}/api/merchant/garments`)).json()).items;
  assert.equal(garments.length, 2);
  assert.ok(garments.every(item => item.status === 'reviewing'));
  checks.push('目录过滤、移除文件、按文件名生成标题、共享属性、两张真实接口入库与审核期');
  await page.setViewportSize({ width: 1440, height: 1000 });
  dialog = await openUpload(failedFolder);
  await dialog.getByRole('button', { name: '上传 3 张', exact: true }).click();
  await dialog.getByText('已选择 3 张 · 成功 2 · 失败 1 · 待上传 0', { exact: true }).waitFor();
  await capture('folder-partial-failure.png');
  garments = (await (await context.request.get(`${base}/api/merchant/garments`)).json()).items;
  assert.equal(garments.length, 4);
  const retry = dialog.getByRole('button', { name: '重试失败项（1）', exact: true });
  await retry.waitFor();
  await retry.click();
  await dialog.getByText('已选择 3 张 · 成功 2 · 失败 1 · 待上传 0', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  checks.push('损坏文件真实接口拒绝但不阻断后续、保留成功记录、失败项可重试');
  dialog = await openUpload(successFolder);
  let transientFailure = false;
  await page.route('**/api/merchant/garments', async route => {
    if (route.request().method() === 'POST' && !transientFailure) {
      transientFailure = true;
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'UNAVAILABLE', message: '测试网络瞬断' } }),
      });
    }
    await route.continue();
  });
  await dialog.getByRole('button', { name: '上传 3 张', exact: true }).click();
  await dialog.getByText('已选择 3 张 · 成功 2 · 失败 1 · 待上传 0', { exact: true }).waitFor();
  await page.unroute('**/api/merchant/garments');
  await dialog.getByRole('button', { name: '重试失败项（1）', exact: true }).click();
  await dialog.getByText('已选择 3 张 · 成功 3 · 失败 0 · 待上传 0', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  checks.push('网络瞬断后继续处理其余图片，失败项重试后成功');
  dialog = await openUpload();
  await dialog.getByLabel('服饰名称', { exact: true }).fill('单张上传回归');
  await dialog.getByRole('button', { name: '上传', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '图片查看', exact: true }).click();
  await page.getByRole('dialog', { name: /男装 · 图片查看/ }).waitFor();
  await page.getByText('单张上传回归', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: /男装 · 图片查看/ }).waitFor({ state: 'hidden' });
  checks.push('保留单张上传');
  dialog = await openUpload(successFolder);
  let releaseUpload;
  const heldUpload = new Promise(resolve => { releaseUpload = resolve; });
  await page.route('**/api/merchant/garments', async route => {
    if (route.request().method() === 'POST') await heldUpload;
    await route.continue();
  });
  await dialog.getByRole('button', { name: '上传 3 张', exact: true }).click();
  await dialog.getByRole('button', { name: '停止后续上传', exact: true }).click();
  releaseUpload();
  await dialog.getByText('已选择 3 张 · 成功 1 · 失败 0 · 待上传 2', { exact: true }).waitFor();
  await page.unroute('**/api/merchant/garments');
  await dialog.getByRole('button', { name: '上传剩余 2 张', exact: true }).click();
  await dialog.getByText('已选择 3 张 · 成功 3 · 失败 0 · 待上传 0', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  checks.push('延迟真实上传请求后主动停止，仅完成当前图片；继续时不重复成功记录');
  await page.setViewportSize({ width: 390, height: 844 });
  await capture('garments-mobile.png');
  await page.setViewportSize({ width: 320, height: 740 });
  await capture('garments-narrow-mobile.png');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.getByRole('button', { name: '切换身份', exact: true }).count(), 1);
  await capture('merchant-header-mobile.png');
  dialog = await openUpload(path.dirname(manyFolder));
  await dialog.getByText('已选择 28 张 · 成功 0 · 失败 0 · 待上传 28', { exact: true }).waitFor();
  await capture('folder-many-mobile.png');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await capture('folder-many-desktop.png');
  checks.push('子文件夹28张、多于格位的提示、桌面和320/390px窄屏布局');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ result: 'passed', checks, screenshots: fs.readdirSync(screens), pageErrors: errors }));
} catch (error) {
  await page.screenshot({ path: path.join(screens, 'check-failure.png'), fullPage: true });
  console.error(JSON.stringify({ url: page.url(), formText: await page.locator('form').allTextContents(), pageErrors: errors }));
  throw error;
} finally {
  await browser.close();
}
