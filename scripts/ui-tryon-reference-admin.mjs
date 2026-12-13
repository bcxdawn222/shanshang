import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const credentials = JSON.parse(fs.readFileSync(path.join(root, 'logs/preview-data/credentials.json'), 'utf8'));
const output = path.join(root, 'discuss/shanshang-device-experience-refresh/screens');
fs.mkdirSync(output, { recursive: true });
const base = 'http://127.0.0.1:15173';
const image = fs.readFileSync(path.join(root, 'apps/server/seed-assets/garments/g1.jpg'));
const browser = await chromium.launch({ headless: true, channel: 'chromium' });

try {
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
    const page = await context.newPage();
    let reference = null;
    let fail = false;
    let itemCount = 1;
    const errors = [];
    const requests = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/merchant/garments**', async route => {
      const method = route.request().method();
      requests.push(`${method} ${route.request().url()}`);
      if (route.request().url().endsWith('/tryon-reference')) {
        if (fail) return route.fulfill({ status: 502, json: { error: { code: 'XMAX_UPLOAD_FAILED', message: '图片上传失败，请重试' } } });
        reference = method === 'PUT' ? 'media/garments/reference.jpg' : null;
        return route.fulfill({ json: { garment: {} } });
      }
      if (method === 'GET') return route.fulfill({ json: {
        items: Array.from({ length: itemCount }, (_, index) => ({ id: 987 + index,
          title: itemCount > 1 ? '超长服饰名称用于检查换行与参考图按钮布局'.repeat(6) : '测试服饰名称较长用于检查布局',
          imagePath: 'media/garments/test.jpg',
          tryonReferencePath: reference, gender: 'male', setType: 'single', category: '外套', color: '黑色',
          collectionKey: 'male', placement: 'display', status: 'ready', availableAt: 0, publishAt: null,
          scheduleState: 'none', reviewNote: '' })), slots: { used: itemCount, quota: 18 },
      } });
      throw new Error(`未预期的服饰请求: ${method} ${route.request().url()}`);
    });
    await page.route('**/api/media/garments/**', route => route.fulfill({ contentType: 'image/jpeg', body: image }));
    await page.goto(`${base}/#/merchant/login`);
    await page.getByLabel('用户名', { exact: true }).fill(credentials.merchant.username);
    await page.getByLabel('密码', { exact: true }).fill(credentials.merchant.password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForURL('**/#/merchant/home');
    await page.goto(`${base}/#/merchant/garments`);
    await page.getByRole('button', { name: '图片查看', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '男装 · 图片查看' });
    await dialog.getByText('使用展示图').waitFor();
    await dialog.getByRole('button', { name: '替换参考图' }).click();
    await dialog.getByLabel('选择试穿参考图').setInputFiles({ name: 'reference.jpg', mimeType: 'image/jpeg', buffer: image });
    try {
      await dialog.getByRole('button', { name: '恢复展示图' }).waitFor({ timeout: 8000 });
    } catch (error) {
      console.error('界面诊断', JSON.stringify({ requests, errors, text: await page.locator('body').innerText() }));
      throw error;
    }
    assert.equal(await dialog.locator('img[alt="当前试穿参考图"]').count(), 1);
    await page.screenshot({ path: path.join(output, `reference-admin-${viewport.width}.png`), animations: 'disabled' });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    fail = true;
    await dialog.getByRole('button', { name: '替换参考图' }).click();
    await dialog.getByLabel('选择试穿参考图').setInputFiles({ name: 'reference.jpg', mimeType: 'image/jpeg', buffer: image });
    await page.getByText('图片上传失败，请重试').waitFor();
    assert.equal(await dialog.getByRole('button', { name: '恢复展示图' }).count(), 1);
    fail = false;
    await dialog.getByRole('button', { name: '恢复展示图' }).click();
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await dialog.getByText('使用展示图').waitFor();
    itemCount = 18;
    await page.reload();
    await page.getByRole('button', { name: '图片查看', exact: true }).click();
    await dialog.locator('.gallery-item').nth(17).waitFor();
    assert.equal(await dialog.locator('.gallery-item').count(), 18);
    assert.equal(await dialog.locator('.gallery-item').evaluateAll(items =>
      items.every(item => item.scrollWidth <= item.clientWidth + 1)), true);
    await page.screenshot({ path: path.join(output, `reference-admin-stacked-${viewport.width}.png`), animations: 'disabled' });
    await dialog.getByLabel('搜索当前分类服饰').fill('不存在的服饰');
    await dialog.getByText('当前分类暂无服饰').waitFor();
    assert.equal(await dialog.locator('.gallery-item').count(), 0);
    await page.screenshot({ path: path.join(output, `reference-admin-empty-${viewport.width}.png`), animations: 'disabled' });
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`PASS ${viewport.width}: 参考图替换、失败保留、恢复、18条长名和空态布局`);
  }
} finally {
  await browser.close();
}
