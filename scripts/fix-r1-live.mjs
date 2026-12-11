import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeApp, loginAdmin, registerMerchant, approve } from '../apps/server/test/helpers.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const screens = path.resolve(root, '../spec/changes/overseas-admin-points-addon/screens');
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const h = await makeApp({ logger: { level: 'info', file: path.join(root, 'logs/fix-r1-live-final-server.jsonl') } });
h.advance(Date.now() - h.now());
const adminCookie = await loginAdmin(h.app);
const merchant = await registerMerchant(h.app, { brandName: 'Atelier Demo' });
await approve(h.app, adminCookie, merchant.id);
h.db.prepare("UPDATE merchant SET ui_mode='overseas', balance_milli=1000000 WHERE account_id=?").run(merchant.id);
const image = fs.readFileSync(path.resolve(root, '../衣物/衣物/ef0fa272d8672a28a1fe389e904f75bd.jpg'));
const imageKey = await h.storage.put('garments', image, 'jpg');
const insert = h.db.prepare(`INSERT INTO garment(merchant_id,title,gender,image_key,status,available_at,created_at,updated_at,confirm_mode,train_mode)
  VALUES(?,?,?,?,'reviewing',?,?,?,'auto','standard')`);
function seed(count, long = false) {
  for (let i = 0; i < count; i++) insert.run(merchant.id,
    long ? `Autumn collection ${i + 1} - Tailored linen jacket with oversized lapels and a long descriptive catalogue name` : `Linen jacket ${i + 1}`,
    ['male', 'female', 'kid'][i % 3], imageKey, h.now() + 3600000, h.now(), h.now());
}
seed(3);
const api = await h.app.listen({ host: '127.0.0.1', port: 0 });
const dist = path.join(root, 'apps/admin/dist');
const staticServer = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname.startsWith('/sl/api/')) {
    const upstream = http.request(new URL(url.pathname.slice(3) + url.search, api),
      { method: request.method, headers: request.headers }, received => {
        response.writeHead(received.statusCode, received.headers); received.pipe(response);
      });
    upstream.on('error', error => { response.writeHead(502); response.end(error.message); });
    request.pipe(upstream); return;
  }
  const relative = url.pathname.replace(/^\/sl\/admin\/?/, '') || 'index.html';
  const file = path.resolve(dist, relative);
  if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    response.writeHead(404); response.end('Not found'); return;
  }
  const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }[path.extname(file)] || 'application/octet-stream';
  response.writeHead(200, { 'content-type': type }); fs.createReadStream(file).pipe(response);
});
await new Promise(resolve => staticServer.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${staticServer.address().port}`;
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1600, height: 1100 } });
await context.addCookies([{ name: 'sl_sid', value: merchant.cookie.slice('sl_sid='.length), url: base }]);
await context.addInitScript(() => localStorage.setItem('shanshang.admin-locale.v1', 'en'));
context.setDefaultTimeout(20000);
const page = await context.newPage();
const errors = [], captures = [];
page.on('pageerror', error => errors.push(error.message));
async function capture(file) {
  await page.locator('.el-loading-mask:visible').waitFor({ state: 'hidden' });
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'page must not overflow horizontally');
  const text = await page.locator('body').innerText();
  assert.equal(/[\u4e00-\u9fff]/.test(text), false, `Unexpected Chinese copy: ${text}`);
  await page.screenshot({ path: path.join(screens, file), fullPage: true, animations: 'disabled' });
  captures.push(file);
}
try {
  await page.goto(`${base}/sl/admin/#/merchant/overseas/upload`);
  for (const title of ["Men's Wear", "Women's Wear", "Kids' Wear"]) await page.getByRole('heading', { name: title, exact: true }).waitFor();
  await page.locator('.el-table__body tbody tr').nth(2).waitFor();
  assert.equal(await page.locator('.el-menu-item').count(), 3);
  await page.locator('.garment img').first().evaluate(img => img.decode());
  await capture('05-overseas-upload-en.png');
  await page.getByRole('button', { name: 'Fast-Track (3–5 min)', exact: true }).first().click();
  await page.getByRole('dialog').getByText('Available after the vendor confirms pricing and payment setup.', { exact: true }).waitFor();
  await capture('06-boost-unconfigured-en.png');
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  h.db.prepare('DELETE FROM garment WHERE merchant_id=?').run(merchant.id);
  seed(24, true);
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.locator('.garment').filter({ hasText: 'Autumn collection' }).first().waitFor();
  assert.ok(await page.locator('.el-table__body tbody tr').count() >= 20);
  await page.setViewportSize({ width: 1600, height: 1800 });
  await capture('14-overseas-upload-pressure-en.png');
  await page.setViewportSize({ width: 1600, height: 1100 });
  h.db.prepare('DELETE FROM garment WHERE merchant_id=?').run(merchant.id);
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.getByText('No submissions yet. Choose a folder above to begin.', { exact: true }).waitFor();
  await capture('15-overseas-upload-empty-en.png');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, api: 'real HTTP Fastify with isolated in-memory SQLite', captures, pageErrors: errors }));
} finally {
  await browser.close();
  staticServer.closeAllConnections();
  await new Promise(resolve => staticServer.close(resolve));
  await h.close();
  console.log('Browser, HTTP servers, isolated database and temporary media directory closed.');
}
