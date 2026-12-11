import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeApp } from '../apps/server/test/helpers.js';
import { serveBuild } from './ui-built-assets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'logs/ad-upload-20261206');
fs.mkdirSync(output, { recursive: true });
const files = fs.mkdtempSync(path.join(output, 'ui-files-'));
const video = path.join(files, 'large.mp4');
const image = path.join(files, 'oversized.png');
fs.writeFileSync(video, Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom')]));
fs.truncateSync(video, 211 * 1024 * 1024);
fs.writeFileSync(image, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
fs.truncateSync(image, 10 * 1024 * 1024 + 1);
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true });
const h = await makeApp();
const address = await h.app.listen({ host: '127.0.0.1', port: 0 });
const base = 'http://127.0.0.1:15173';
const errors = [];
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.route(`${base}/**`, async route => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/sl/api/')) {
      await route.fulfill({ response: await route.fetch({ url: `${address}${url.pathname.replace(/^\/sl/, '')}${url.search}` }) });
    } else {
      await serveBuild(route, root, 'admin');
    }
  });
  await page.goto(`${base}/sl/admin/#/admin/login`);
  await page.getByLabel('管理员账号', { exact: true }).fill('root');
  await page.getByLabel('登录口令', { exact: true }).fill('admin-pass-1234');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForURL('**/#/admin/merchants');
  for (const route of ['ads', 'character-ads']) {
    await page.goto(`${base}/sl/admin/#/admin/${route}`);
    await page.getByText(/不限制文件大小/).waitFor();
    await page.getByRole('button', { name: '上传素材', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const input = dialog.locator('input[type="file"]');
    await input.setInputFiles(video);
    await dialog.getByText('视频 · 211.0 MB', { exact: true }).waitFor();
    assert.equal(await input.evaluate(el => el.files.length), 1);
    assert.equal(await page.getByText('视频不能超过 200MB', { exact: true }).count(), 0);
    await page.screenshot({ path: path.join(output, `${route}-211mb-selected.png`), fullPage: true, animations: 'disabled' });
    await input.setInputFiles(image);
    await page.getByText('图片不能超过 10MB', { exact: true }).last().waitFor();
    assert.equal(await input.evaluate(el => el.files.length), 0);
    console.log(`PASS ${route}: 211MiB 视频可选择，10MiB+1 图片被拒绝，构建页面无200MB提示`);
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
  }
  assert.deepEqual(errors, []);
  await context.close();
} finally {
  await browser.close();
  await h.close();
  fs.rmSync(files, { recursive: true, force: true });
}
