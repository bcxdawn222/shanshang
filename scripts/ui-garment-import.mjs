import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ADMIN, makeApp, loginAdmin, registerMerchant, approve } from '../apps/server/test/helpers.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const { createServer } = await import(pathToFileURL(path.join(root, 'apps/admin/node_modules/vite/dist/node/index.js')));
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH));
const output = path.join(root, 'logs', `garment-import-ui-${Date.now()}`);
const fixtures = path.join(output, 'fixtures');
const displayDir = path.join(fixtures, '展示图');
const referenceDir = path.join(fixtures, '试穿图');
fs.mkdirSync(displayDir, { recursive: true });
fs.mkdirSync(referenceDir, { recursive: true });
const sample = fs.readFileSync(path.join(root, 'apps/server/seed-assets/garments/g1.jpg'));
for (const number of ['001', '002']) {
  fs.writeFileSync(path.join(displayDir, `${number}.jpg`), Buffer.concat([sample, Buffer.from(`display-${number}`)]));
  fs.writeFileSync(path.join(referenceDir, `${number}.JPG`), Buffer.concat([sample, Buffer.from(`reference-${number}`)]));
}
fs.writeFileSync(path.join(displayDir, '003.jpg'), sample);
const fixture = await makeApp({ fetchImpl: async (url, init) => {
  if (String(url).endsWith('/cos/sts')) return new Response(JSON.stringify({ code: 0, data: {
    credentials: { accessKeyId: 'test', secretAccessKey: 'test', sessionToken: 'test' },
    bucket: 'test', region: 'test', prefix: 'garments/',
  } }), { status: 200 });
  if (init?.method === 'PUT') return new Response('', { status: 200 });
  throw new Error(`未配置的测试上游请求：${url}`);
} });
let vite, browser;
try {
  const admin = await loginAdmin(fixture.app);
  const merchant = await registerMerchant(fixture.app);
  await approve(fixture.app, admin, merchant.id);
  const apiBase = await fixture.app.listen({ host: '127.0.0.1', port: 0 });
  vite = await createServer({ root: path.join(root, 'apps/admin'),
    server: { host: '127.0.0.1', port: 0, proxy: { '/api': apiBase, '/s/': apiBase } } });
  await vite.listen();
  const base = vite.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'warning' && message.text().includes('Invalid prop')) errors.push(message.text()); });
  await page.goto(`${base}#/merchant/login`);
  await page.getByLabel('用户名', { exact: true }).fill(merchant.username);
  await page.getByLabel('密码', { exact: true }).fill(merchant.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForURL(url => url.hash === '#/merchant/home');
  await page.goto(`${base}#/merchant/garments`);
  await page.locator('.catalog-drop').first().click();
  const dialog = page.getByRole('dialog', { name: '上传服饰', exact: true });
  assert.equal(await dialog.getByRole('radio', { name: '展示图＋试穿图', exact: true }).isChecked(), true);
  assert.equal(await dialog.getByRole('radio', { name: '单张上传', exact: true }).count(), 0);
  assert.equal(await dialog.getByRole('radio', { name: '多张上传', exact: true }).count(), 0);
  assert.equal(await dialog.getByRole('radio', { name: '文件夹上传', exact: true }).count(), 0);
  assert.equal(await dialog.getByRole('spinbutton', { name: '套装零售价（元）', exact: true }).count(), 1);
  await dialog.getByRole('spinbutton', { name: '套装零售价（元）', exact: true }).fill('299.99');
  await dialog.getByRole('spinbutton', { name: '上装零售价（元）', exact: true }).fill('199');
  await dialog.getByRole('spinbutton', { name: '下装零售价（元）', exact: true }).fill('100.99');
  assert.equal(await dialog.getByRole('combobox', { name: '主色', exact: true }).count(), 0);
  for (const gender of ['女', '童', '男']) {
    const radio = dialog.getByRole('radio', { name: gender, exact: true });
    assert.equal(await radio.isEnabled(), true, '分类只能提供默认性别，不能禁用整批属性');
    await dialog.locator('.el-radio').filter({ hasText: new RegExp(`^${gender}$`) }).click();
    assert.equal(await radio.isChecked(), true);
  }
  await dialog.locator('.el-radio-button').filter({ hasText: '双图文件夹' }).click();
  await dialog.getByLabel('展示图文件夹', { exact: true }).setInputFiles(displayDir);
  await dialog.getByLabel('试穿图文件夹', { exact: true }).setInputFiles(referenceDir);
  await dialog.getByText('展示图文件 3 个，试穿图文件 2 个；已配对 3 款。', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '移除此图片', exact: true }).nth(2).click();
  assert.equal(await dialog.locator('.upload-queue tbody tr').count(), 2);
  for (const label of ['类型', '品类']) {
    const item = dialog.locator('.el-form-item').filter({ has: page.locator('.el-form-item__label', { hasText: label }) });
    assert.ok(!(await item.getAttribute('class')).includes('is-required'));
  }
  await page.screenshot({ path: path.join(output, 'folders-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.screenshot({ path: path.join(output, 'folders-mobile.png'), fullPage: true });
  let failOnce = true;
  await page.route('**/api/merchant/garments', route => {
    if (route.request().method() === 'POST' && failOnce) {
      failOnce = false;
      return route.fulfill({ status: 503, contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'UNAVAILABLE', message: '测试单次上传失败' } }) });
    }
    return route.continue();
  });
  await dialog.getByRole('button', { name: '上传 2 张', exact: true }).click();
  await dialog.getByText('已选择 2 张 · 成功 1 · 失败 1 · 待上传 0', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '重试失败项（1）', exact: true }).click();
  await dialog.getByText('已选择 2 张 · 成功 2 · 失败 0 · 待上传 0', { exact: true }).waitFor();
  const rows = fixture.db.prepare('SELECT * FROM garment ORDER BY title').all();
  assert.deepEqual(rows.map(row => row.title), ['001', '002']);
  for (const row of rows) {
    assert.equal(row.set_type, null);
    assert.equal(row.category_id, null);
    assert.equal(row.color_id, null);
    assert.equal(row.suit_price_fen, 29999);
    assert.equal(row.top_price_fen, 19900);
    assert.equal(row.bottom_price_fen, 10099);
    assert.deepEqual(await fixture.storage.read(row.image_key), fs.readFileSync(path.join(displayDir, `${row.title}.jpg`)));
    assert.deepEqual(await fixture.storage.read(row.tryon_reference_key), fs.readFileSync(path.join(referenceDir, `${row.title}.JPG`)));
  }
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  await page.getByRole('button', { name: '图片查看', exact: true }).click();
  const gallery = page.getByRole('dialog', { name: '男装 · 图片查看', exact: true });
  await gallery.locator('.el-checkbox').first().click();
  assert.equal(await gallery.getByRole('checkbox').first().isChecked(), true);
  await gallery.getByRole('button', { name: '申请提前通过（1）', exact: true }).waitFor();
  await gallery.locator('.el-checkbox').first().click();
  assert.equal(await gallery.getByRole('checkbox').first().isChecked(), false);
  assert.equal(await gallery.getByRole('button', { name: '申请提前通过（0）', exact: true }).isDisabled(), true);
  await gallery.getByRole('button', { name: '全选待申请', exact: true }).click();
  await gallery.getByRole('button', { name: '申请提前通过（2）', exact: true }).click();
  await page.getByRole('button', { name: '确定', exact: true }).click();
  await gallery.getByText('已申请 2 件，等待管理员审核', { exact: true }).waitFor();
  await page.locator('.el-message-box__wrapper').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !document.querySelector('.el-message'));
  assert.equal(fixture.db.prepare("SELECT COUNT(*) FROM garment WHERE status='ready'").pluck().get(), 0);
  assert.equal(fixture.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action='garment.advance_review.request'").pluck().get(), 2);
  assert.equal(await gallery.getByText('已申请，等待管理员审核', { exact: true }).count(), 2);
  assert.equal(await gallery.getByRole('checkbox').count(), 2, '已申请图片仍可勾选批量删除');
  await page.screenshot({ path: path.join(output, 'request-mobile.png'), fullPage: true });
  await gallery.getByRole('button', { name: '识别图文件夹上传', exact: true }).click();
  const referenceDialog = page.getByRole('dialog', { name: '批量上传识别图', exact: true });
  await referenceDialog.getByLabel('识别图文件夹', { exact: true }).setInputFiles(referenceDir);
  let failReferenceOnce = true;
  await page.route('**/api/merchant/garments/*/tryon-reference', route => {
    if (route.request().method() === 'PUT' && failReferenceOnce) {
      failReferenceOnce = false;
      return route.fulfill({ status: 503, contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'UNAVAILABLE', message: '测试识别图失败' } }) });
    }
    return route.continue();
  });
  await referenceDialog.getByRole('button', { name: '上传 2 张识别图', exact: true }).click();
  await referenceDialog.getByText('已匹配 2 款；成功 1 张，失败 1 张', { exact: true }).waitFor();
  await referenceDialog.getByRole('button', { name: '重试失败项', exact: true }).click();
  await referenceDialog.getByText('已匹配 2 款；成功 2 张，失败 0 张', { exact: true }).waitFor();
  for (const row of rows) {
    const stored = fixture.db.prepare('SELECT * FROM garment WHERE id=?').get(row.id);
    assert.equal(stored.image_key, row.image_key, '补识别图不改设备展示图');
    assert.deepEqual(await fixture.storage.read(stored.tryon_reference_key),
      fs.readFileSync(path.join(referenceDir, `${row.title}.JPG`)));
  }
  await page.screenshot({ path: path.join(output, 'reference-folder-mobile.png'), fullPage: true });
  const unrequested = await context.request.post(`${base}api/merchant/garments`, { multipart: {
    title: '未申请', gender: 'male', image: { name: 'unrequested.jpg', mimeType: 'image/jpeg', buffer: sample },
  } });
  assert.equal(unrequested.status(), 201);
  const adminContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  const adminPage = await adminContext.newPage();
  adminPage.on('pageerror', error => errors.push(error.message));
  await adminPage.goto(`${base}#/admin/login`);
  await adminPage.getByLabel('管理员账号', { exact: true }).waitFor().catch(async error => {
    console.error({ url: adminPage.url(), text: await adminPage.locator('body').innerText(), errors });
    await adminPage.screenshot({ path: path.join(output, 'admin-login-failed.png'), fullPage: true });
    throw error;
  });
  await adminPage.getByLabel('管理员账号', { exact: true }).fill(ADMIN.username);
  await adminPage.getByLabel('登录口令', { exact: true }).fill(ADMIN.password);
  await adminPage.getByRole('button', { name: '登录', exact: true }).click();
  await adminPage.waitForURL(url => url.hash !== '#/admin/login');
  await adminPage.goto(`${base}#/admin/garments`);
  await adminPage.getByRole('cell', { name: '未申请', exact: true }).first().waitFor();
  await Promise.all([
    adminPage.waitForResponse(response => response.url().includes('advanceRequested=true') && response.status() === 200),
    adminPage.locator('.el-radio-button').filter({ hasText: '提前通过申请' }).click(),
  ]);
  await adminPage.getByRole('cell', { name: '未申请', exact: true }).first().waitFor({ state: 'hidden' });
  await adminPage.getByText('已申请', { exact: true }).first().waitFor();
  assert.equal(await adminPage.getByRole('radio', { name: '提前通过申请', exact: true }).isChecked(), true);
  assert.equal(await adminPage.locator('tbody tr').count(), 2);
  assert.equal(await adminPage.getByAltText('识别图').count(), 2);
  await adminPage.waitForFunction(() => ![...document.querySelectorAll('.el-table .el-loading-mask')]
    .some(element => element.getBoundingClientRect().height && getComputedStyle(element).visibility !== 'hidden'));
  await adminPage.screenshot({ path: path.join(output, 'admin-requests-desktop.png'), fullPage: true, animations: 'disabled' });
  await adminPage.locator('thead .el-checkbox').click();
  await adminPage.setViewportSize({ width: 390, height: 844 });
  assert.ok(await adminPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await adminPage.screenshot({ path: path.join(output, 'admin-requests-mobile.png'), fullPage: true });
  await adminPage.getByRole('button', { name: '批量通过', exact: true }).click();
  await adminPage.getByRole('button', { name: '确定', exact: true }).click();
  await adminPage.getByText('通过成功 2 条，跳过 0 条', { exact: true }).waitFor();
  assert.equal(fixture.db.prepare("SELECT COUNT(*) FROM garment WHERE status='ready'").pluck().get(), 2);
  assert.equal(fixture.db.prepare("SELECT status FROM garment WHERE title='未申请'").pluck().get(), 'reviewing');
  assert.equal(fixture.db.prepare("SELECT COUNT(*) FROM garment WHERE advance_review_requested_at IS NOT NULL").pluck().get(), 0);
  await page.reload();
  await page.getByRole('button', { name: '图片查看', exact: true }).click();
  await page.getByText('审核通过', { exact: true }).first().waitFor();
  await gallery.locator('.el-select').click();
  await page.getByRole('option', { name: '审核通过', exact: true }).click();
  await gallery.getByRole('button', { name: '全选图片', exact: true }).click();
  assert.equal(await gallery.getByRole('button', { name: '批量删除（2）', exact: true }).isEnabled(), true);
  await gallery.getByRole('button', { name: '清空选择', exact: true }).click();
  assert.equal(await gallery.getByRole('checkbox', { checked: true }).count(), 0);
  const replacedTitle = await gallery.locator('.gallery-item h3').first().innerText();
  await gallery.getByRole('button', { name: '补全双图', exact: true }).first().click();
  const images = page.getByRole('dialog', { name: '补全展示图＋试穿图', exact: true });
  await images.getByLabel('补全展示图', { exact: true }).setInputFiles(path.join(displayDir, '003.jpg'));
  await images.getByRole('button', { name: '保存图片', exact: true }).click();
  await images.waitFor({ state: 'hidden' });
  const replaced = fixture.db.prepare('SELECT * FROM garment WHERE title=?').get(replacedTitle);
  assert.deepEqual(await fixture.storage.read(replaced.image_key), sample);
  assert.deepEqual(await fixture.storage.read(replaced.tryon_reference_key),
    fs.readFileSync(path.join(referenceDir, `${replacedTitle}.JPG`)));
  await gallery.getByRole('button', { name: '全选图片', exact: true }).click();
  await gallery.getByRole('button', { name: '批量删除（2）', exact: true }).click();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal(fixture.db.prepare('SELECT COUNT(*) FROM garment WHERE deleted_at IS NULL').pluck().get(), 3);
  await gallery.getByRole('button', { name: '批量删除（2）', exact: true }).click();
  await page.getByRole('button', { name: '确定', exact: true }).click();
  await gallery.getByText('已删除 2 件', { exact: true }).waitFor();
  assert.equal(fixture.db.prepare('SELECT COUNT(*) FROM garment WHERE deleted_at IS NULL').pluck().get(), 1);
  await page.reload();
  for (const [label, value, side] of [['女', 'female', '选择服饰图片'], ['童', 'kid', '选择纯衣物试穿图']]) {
    await page.locator('.catalog-drop').first().click();
    await dialog.getByLabel(side, { exact: true }).setInputFiles(path.join(displayDir, '003.jpg'));
    await dialog.locator('.el-radio').filter({ hasText: new RegExp(`^${label}$`) }).click();
    await dialog.getByRole('textbox', { name: '服饰名称', exact: true }).fill(`单图${label}`);
    await dialog.getByRole('button', { name: '上传', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    const single = fixture.db.prepare('SELECT * FROM garment WHERE title=?').get(`单图${label}`);
    assert.equal(single.gender, value);
    assert.equal(single.collection_key, value, '选中性别应决定分类');
    assert.equal(single.tryon_reference_key, null, '单图共用');
  }
  await adminPage.setViewportSize({ width: 1440, height: 1000 });
  await adminPage.goto(`${base}#/admin/merchants?status=approved`);
  await adminPage.getByRole('button', { name: '格位设置', exact: true }).click();
  const slotsDialog = adminPage.getByRole('dialog', { name: '展示格位设置', exact: true });
  await slotsDialog.getByRole('spinbutton').fill('35');
  await slotsDialog.getByRole('button', { name: '保存', exact: true }).click();
  await slotsDialog.waitFor({ state: 'hidden' });
  assert.equal(fixture.db.prepare('SELECT slot_quota FROM merchant WHERE account_id=?').pluck().get(merchant.id), 35);
  await adminPage.getByRole('button', { name: '格位设置', exact: true }).click();
  await slotsDialog.locator('.el-switch').click();
  await slotsDialog.getByRole('button', { name: '保存', exact: true }).click();
  await slotsDialog.waitFor({ state: 'hidden' });
  assert.equal(fixture.db.prepare('SELECT slot_quota FROM merchant WHERE account_id=?').pluck().get(merchant.id), 0);
  const warehouse = await context.request.post(`${base}api/merchant/garments`, { multipart: {
    title: '仓库单图', gender: 'male', placement: 'warehouse',
    image: { name: 'warehouse.jpg', mimeType: 'image/jpeg', buffer: sample },
  } });
  assert.equal(warehouse.status(), 201);
  await page.goto(`${base}#/merchant/home`);
  await page.locator('.account-facts').waitFor();
  assert.match(await page.locator('.account-facts > div').filter({ hasText: '服饰格位' }).innerText(),
    /3\s*\/\s*不限/, '仓库图片不计入展示格位');
  await adminPage.goto(`${base}#/admin/garments`);
  await adminPage.getByRole('radio', { name: '全部', exact: true }).locator('..').click();
  await adminPage.getByRole('cell', { name: '单图童', exact: true }).first().waitFor();
  await adminPage.locator('thead .el-checkbox').click();
  await adminPage.getByRole('button', { name: '批量删除', exact: true }).click();
  await adminPage.getByRole('button', { name: '确定', exact: true }).click();
  await adminPage.getByText('删除成功 4 条，跳过 0 条', { exact: true }).waitFor();
  assert.equal(fixture.db.prepare('SELECT COUNT(*) FROM garment WHERE deleted_at IS NULL').pluck().get(), 0);
  await page.screenshot({ path: path.join(output, 'management-mobile.png'), fullPage: true });
  assert.deepEqual(errors, []);
  await page.screenshot({ path: path.join(output, 'batch-mobile.png'), fullPage: true });
  console.log(`PASS 双文件夹配对、识别图独立文件夹补传与失败重试、商户申请不直接通过、管理员双图核对及批量审核、商户回读；截图：${output}`);
} finally {
  await browser?.close();
  await vite?.close();
  await fixture.close();
  fs.rmSync(fixtures, { recursive: true, force: true });
}
