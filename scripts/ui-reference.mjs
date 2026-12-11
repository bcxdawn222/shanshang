import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const base = process.env.UI_BASE_URL || 'http://127.0.0.1:15173';
assert.equal(new URL(base).hostname, '127.0.0.1', '本脚本只操作隔离本地预览');
const output = path.resolve(process.env.REFERENCE_SCREENS || path.join(root, 'discuss/reference-ui/screens'));
fs.mkdirSync(output, { recursive: true });
const credentials = JSON.parse(fs.readFileSync(path.join(root, 'logs/preview-data/credentials.json'), 'utf8'));
const image = fs.readFileSync(path.join(root, 'apps/server/seed-assets/garments/g1.jpg'));
const username = `ui${Date.now()}`;
const password = `local-only-${Date.now()}`;
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const admin = await browser.newContext();
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
const page = await context.newPage();
page.setDefaultTimeout(15000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const screens = [];
async function request(ctx, method, url, data) {
  const response = await ctx.request.fetch(`${base}/api/${url}`, { method, data });
  assert.ok(response.ok(), `${method} ${url}: ${await response.text()}`);
  return response.json();
}
async function capture(name) {
  await page.waitForFunction(() => [...document.querySelectorAll('.el-loading-mask')]
    .every(el => getComputedStyle(el).display === 'none' || getComputedStyle(el).visibility === 'hidden'));
  await page.waitForFunction(() => !document.querySelector('.el-message'));
  assert.equal(await page.getByRole('button', { name: '切换后台身份', exact: true }).count(), 0);
  if (await page.locator('.category-metrics').count()) {
    const layout = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.category-metrics button')].map(element => {
        const box = element.getBoundingClientRect();
        const childrenFit = [...element.querySelectorAll('span, small, strong')].every(child => {
          const rect = child.getBoundingClientRect();
          return rect.left >= box.left && rect.right <= box.right && rect.top >= box.top && rect.bottom <= box.bottom;
        });
        return { width: box.width, height: box.height, top: box.top, bottom: box.bottom, childrenFit };
      });
      const detail = document.querySelector('.report-detail').getBoundingClientRect();
      const charts = document.querySelector('.report-charts').getBoundingClientRect();
      return { cards, width: innerWidth, detailTop: detail.top, detailBottom: detail.bottom, chartsTop: charts.top };
    });
    assert.equal(layout.cards.length, 6);
    assert.ok(layout.cards.every(card => Math.abs(card.width - card.height) <= 1 && card.childrenFit), `统计方块及文字尺寸：${name}`);
    assert.equal(new Set(layout.cards.map(card => Math.round(card.top))).size, layout.width > 768 ? 2 : 3);
    assert.ok(layout.detailTop >= Math.max(...layout.cards.map(card => card.bottom)) + 24, `明细应在分类方块下方：${name}`);
    assert.ok(layout.chartsTop >= layout.detailBottom + 24, `趋势图应在明细下方：${name}`);
  }
  await page.screenshot({ path: path.join(output, `${name}.png`), fullPage: true, animations: 'disabled' });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `横向溢出：${name}`);
  screens.push(name);
}
async function uploadViaApi(title, gender, placement = 'display') {
  const response = await context.request.post(`${base}/api/merchant/garments`, { multipart: {
    title, gender, collectionKey: gender, setType: 'single', categoryId: String(dict.category[0].id),
    colorId: String(dict.color[0].id), placement, image: { name: `${title}.jpg`, mimeType: 'image/jpeg', buffer: image },
  } });
  assert.equal(response.status(), 201, await response.text());
  const result = await response.json();
  await request(admin, 'POST', `admin/garments/${result.garment.id}/approve`, {});
  return result.garment;
}
async function select(selector, option) {
  await page.locator('.el-select').filter({ has: page.getByRole('combobox', { name: selector, exact: true }) }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}
let dict;
try {
  await request(admin, 'POST', 'auth/admin/login', credentials.admin);
  const registered = await request(context, 'POST', 'auth/merchant/register',
    { username, password, brandName: '参考稿功能验收商家', contact: '13800000000' });
  await request(admin, 'POST', `admin/merchants/${registered.account.id}/approve`, {});
  await request(admin, 'POST', `admin/merchants/${registered.account.id}/points`, { type: 'add', amount: 100, note: '隔离预览测试积分' });
  dict = await request(context, 'GET', 'dicts');
  const male = await uploadViaApi('男装·长款通勤外套', 'male');
  const female = await uploadViaApi('女装·秋季都市通勤长款连衣裙用于检查名称显示', 'female');
  await uploadViaApi('童装·连帽外套', 'kid');
  const ware = await uploadViaApi('女装·仓库待上新款式', 'female', 'warehouse');
  const device = await request(context, 'POST', 'device/register', {});
  await request(admin, 'POST', 'admin/devices/bind', { code: device.code, name: '隔离UI设备' });
  await page.goto(`${base}/#/merchant/garments`);
  await page.locator('.catalog-nav button').last().waitFor();
  await page.getByRole('button', { name: '图片查看', exact: true }).waitFor();
  assert.equal(await page.locator('.catalog-nav button').count(), 6);
  const positions = await page.locator('.catalog-nav button').evaluateAll(nodes => nodes.map(el => {
    const r = el.getBoundingClientRect(); return { x: r.x, y: r.y };
  }));
  assert.ok(positions.every((pos, i) => pos.x === positions[0].x && (i === 0 || pos.y > positions[i - 1].y)));
  assert.equal(await page.locator('.catalog-content img').count(), 0, '初始服饰工作区不铺图片卡片');
  await capture('garments-desktop');
  await page.getByRole('button', { name: '图片查看', exact: true }).click();
  await page.getByRole('dialog', { name: '男装 · 图片查看', exact: true }).waitFor();
  assert.deepEqual(await page.locator('.gallery-info h3').allTextContents(), [male.title]);
  await capture('male-gallery');
  await page.locator('.el-dialog__headerbtn:visible').click();
  await page.locator('.catalog-nav button').filter({ hasText: '女装' }).click();
  await page.getByRole('button', { name: '图片查看', exact: true }).click();
  await page.getByRole('dialog', { name: '女装 · 图片查看', exact: true }).waitFor();
  assert.deepEqual(await page.locator('.gallery-info h3').allTextContents(), [female.title]);
  await capture('female-gallery');
  await page.locator('.el-dialog__headerbtn:visible').click();
  await page.getByRole('button', { name: '查看仓库', exact: true }).click();
  await page.getByRole('dialog', { name: '女装 · 服饰仓库', exact: true }).waitFor();
  assert.deepEqual(await page.locator('.gallery-info h3').allTextContents(), [ware.title]);
  await capture('warehouse');
  await page.locator('.el-dialog__headerbtn:visible').click();

  await page.locator('.catalog-drop').first().click();
  const dialog = page.getByRole('dialog', { name: '上传服饰', exact: true });
  await dialog.getByText('多张上传', { exact: true }).click();
  await dialog.getByLabel('选择服饰图片', { exact: true }).setInputFiles([
    { name: '多张女装A.jpg', mimeType: 'image/jpeg', buffer: image },
    { name: '多张女装B.jpg', mimeType: 'image/jpeg', buffer: image },
  ]);
  await select('品类', dict.category[0].name);
  await select('主色', dict.color[0].name);
  assert.ok(await dialog.getByRole('radio', { name: '女', exact: true }).isChecked());
  await capture('multiple-upload');
  await dialog.getByRole('button', { name: '上传 2 张', exact: true }).click();
  await dialog.getByText(/成功 2/).waitFor();
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  const afterUpload = await request(context, 'GET', 'merchant/garments');
  assert.equal(afterUpload.items.filter(item => item.title.startsWith('多张女装')).length, 2);

  const folder = path.join(root, 'logs/reference-ui-fixtures', username);
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(path.join(folder, '子文件夹'));
  fs.copyFileSync(path.join(root, 'apps/server/seed-assets/garments/g1.jpg'), path.join(folder, '文件夹款式A.jpg'));
  fs.copyFileSync(path.join(root, 'apps/server/seed-assets/garments/g1.jpg'), path.join(folder, '子文件夹', '文件夹款式B.jpg'));
  await page.locator('.catalog-drop').last().click();
  await dialog.getByText('文件夹上传', { exact: true }).click();
  await dialog.getByLabel('选择服饰文件夹', { exact: true }).setInputFiles(folder);
  await select('品类', dict.category[0].name);
  await select('主色', dict.color[0].name);
  await capture('folder-upload');
  await dialog.getByRole('button', { name: '上传 2 张', exact: true }).click();
  await dialog.getByText(/成功 2/).waitFor();
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  await select('上新款式', ware.title);
  const date = new Date(Date.now() + 86400000);
  const datetime = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} 12:00:00`;
  await page.getByRole('combobox', { name: '上新时间', exact: true }).fill(datetime);
  await page.getByRole('combobox', { name: '上新时间', exact: true }).press('Enter');
  await page.getByRole('button', { name: '新建定时任务', exact: true }).click();
  await page.getByText('待上新', { exact: true }).waitFor();
  await capture('schedule-saved');
  await page.reload();
  await page.locator('.catalog-nav button').filter({ hasText: '女装' }).click();
  await page.getByText('待上新', { exact: true }).waitFor();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByText('已取消', { exact: true }).waitFor();

  const dropped = await page.evaluateHandle(bytes => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], '拖拽女装.jpg', { type: 'image/jpeg' }));
    return data;
  }, Array.from(image));
  await page.locator('.catalog-drop').last().dispatchEvent('drop', { dataTransfer: dropped });
  await dialog.getByLabel('服饰名称', { exact: true }).waitFor();
  assert.equal(await dialog.getByLabel('服饰名称', { exact: true }).inputValue(), '拖拽女装');
  await select('品类', dict.category[0].name);
  await select('主色', dict.color[0].name);
  await capture('drag-upload');
  await dialog.getByRole('button', { name: '上传', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  const dragged = (await request(context, 'GET', 'merchant/garments')).items.find(item => item.title === '拖拽女装');
  assert.equal(dragged.placement, 'warehouse');
  assert.equal(dragged.collectionKey, 'female');
  await dropped.dispose();

  await page.getByRole('combobox', { name: '上新时间', exact: true }).fill(datetime);
  await page.getByRole('combobox', { name: '上新时间', exact: true }).press('Enter');
  await page.getByRole('button', { name: '上新文件选择', exact: true }).click();
  await dialog.getByLabel('选择服饰图片', { exact: true }).setInputFiles({
    name: '定时新文件.jpg', mimeType: 'image/jpeg', buffer: image,
  });
  await select('品类', dict.category[0].name);
  await select('主色', dict.color[0].name);
  await capture('scheduled-file-upload');
  await dialog.getByRole('button', { name: '上传', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  const scheduledFile = (await request(context, 'GET', 'merchant/garments')).items.find(item => item.title === '定时新文件');
  assert.equal(scheduledFile.placement, 'warehouse');
  assert.equal(scheduledFile.scheduleState, 'pending');
  assert.equal(scheduledFile.publishAt, new Date(datetime).getTime());
  await page.reload();
  await page.locator('.catalog-nav button').filter({ hasText: '女装' }).click();
  await page.getByText('定时新文件', { exact: true }).waitFor();

  const events = [male, female].flatMap((garment, i) => [
    { seq: i * 2, type: 'garment_click', garmentId: garment.id, sourceKey: 'hot', ts: Date.now() },
    { seq: i * 2 + 1, type: 'tryon_start', garmentId: garment.id, sourceKey: 'hot', ts: Date.now() },
  ]);
  const eventResponse = await context.request.post(`${base}/api/device/events`, {
    headers: { authorization: `Bearer ${device.token}` }, data: { sessionId: 'reference-ui-stats', events },
  });
  assert.equal((await eventResponse.json()).accepted, 4);
  await page.goto(`${base}/#/merchant/stats`);
  await page.getByRole('button', { name: /热门推荐/ }).click();
  await page.getByText('热门推荐明细', { exact: true }).waitFor();
  assert.equal(await page.locator('.report-detail .el-table__body-wrapper tbody tr').count(), 2);
  await capture('stats-populated');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 Excel', exact: true }).click();
  assert.equal(await (await download).failure(), null);
  await page.getByRole('button', { name: '详情', exact: true }).first().click();
  await page.getByRole('dialog', { name: '款式统计详情' }).waitFor();
  await capture('stats-detail');
  await page.locator('.el-dialog__headerbtn:visible').click();

  await page.goto(`${base}/#/merchant/redeem`);
  await page.getByLabel('优惠名称', { exact: true }).fill('参考稿验收·秋季上新券');
  await page.getByRole('button', { name: '保存优惠券', exact: true }).click();
  await page.getByText('参考稿验收·秋季上新券', { exact: true }).waitFor();
  await capture('coupon-created');
  const reservedResponse = await context.request.post(`${base}/api/device/snapshots`, {
    headers: { authorization: `Bearer ${device.token}` }, data: { garmentId: female.id },
  });
  assert.equal(reservedResponse.status(), 201, await reservedResponse.text());
  const snap = await reservedResponse.json();
  const up = await context.request.put(`${base}/api/device/snapshots/${snap.id}/image`, {
    headers: { authorization: `Bearer ${device.token}` },
    multipart: { image: { name: 'snapshot.jpg', mimeType: 'image/jpeg', buffer: image } },
  });
  assert.equal(up.status(), 200, await up.text());
  await page.getByLabel('核销短码', { exact: true }).fill(snap.code);
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await page.getByLabel('实际订单金额', { exact: true }).fill('99');
  await page.getByRole('button', { name: '确认核销', exact: true }).click();
  await page.getByText('订单金额未达到使用门槛', { exact: true }).waitFor();
  await page.getByLabel('实际订单金额', { exact: true }).fill('120');
  await capture('coupon-ready-to-redeem');
  await page.getByRole('button', { name: '确认核销', exact: true }).click();
  await page.getByRole('button', { name: '已核销', exact: true }).waitFor();
  await page.getByText('¥120.00 / ¥20.00', { exact: true }).waitFor();
  await capture('coupon-redeemed');
  for (const width of [390, 320, 768]) {
    await page.setViewportSize({ width, height: 844 });
    for (const route of ['garments', 'stats', 'redeem']) {
      await page.goto(`${base}/#/merchant/${route}`);
      await page.locator({ garments: '.catalog-head h2', stats: '.category-metrics',
        redeem: '.coupon-create' }[route]).waitFor();
      await page.waitForLoadState('networkidle');
      await capture(`${route}-${width}`);
      await page.locator({ garments: '.schedule-section', stats: '.report-charts',
        redeem: '.filters' }[route]).scrollIntoViewIfNeeded();
      await capture(`${route}-lower-${width}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${base}/#/merchant/settings`);
  await page.locator('.settings-theme .el-switch').click();
  await page.goto(`${base}/#/merchant/garments`);
  await page.locator('.catalog-nav button').last().waitFor();
  assert.equal(await page.locator('html.dark').count(), 0);
  await capture('garments-light');
  assert.equal(await page.getByRole('button', { name: '切换后台身份', exact: true }).count(), 0);
  await page.getByRole('button', { name: '退出', exact: true }).click();
  await page.waitForURL('**/#/merchant/login');
  await page.getByRole('link', { name: '管理员登录', exact: true }).click();
  await page.waitForURL('**/#/admin/login');
  assert.equal((await context.request.get(`${base}/api/auth/me`)).status(), 401);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ result: 'passed', username, fixtureOnly: true, screens, pageErrors: errors }));
} finally {
  await browser.close();
}
