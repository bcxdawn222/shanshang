import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const output = path.join(root, 'discuss/device-identity/screens');
fs.mkdirSync(output, { recursive: true });
const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname;
  const admin = pathname.startsWith('/sl/admin/');
  const base = admin ? '/sl/admin/' : '/mc/';
  const relative = decodeURIComponent(pathname.slice(base.length)) || 'index.html';
  const directory = path.join(root, `apps/${admin ? 'admin' : 'device'}/dist`);
  const filename = path.resolve(directory, relative);
  if (!pathname.startsWith(base) || !filename.startsWith(directory + path.sep) || !fs.existsSync(filename)) {
    response.writeHead(404).end(); return;
  }
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
    '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml' };
  response.writeHead(200, { 'Content-Type': mime[path.extname(filename)] || 'application/octet-stream' });
  fs.createReadStream(filename).pipe(response);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const errors = [];
const token = 'local-test-native-token-'.padEnd(43, 'x');
const image = path.join(root, 'apps/server/seed-assets/garments/g1.jpg');
try {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const devices = [{ id: 6, code: 'UITEST88', name: '固定广告机', status: 'bound',
      location: '隔离测试', boundAt: Date.now(), background: 'black', merchantId: null, shellCode: 'AABBCCDDEE' }];
    const saves = [];
    await page.route('**/sl/api/**', async route => {
      const endpoint = new URL(route.request().url()).pathname.split('/api/')[1];
      let data;
      if (endpoint === 'auth/me') data = { account: { id: 1, role: 'admin', username: 'ui_admin' } };
      else if (endpoint === 'settings/public') data = { platformName: '闪裳Live' };
      else if (endpoint === 'admin/merchants') data = { items: [{ id: 23, username: 'demo', brandName: '演示商户' }] };
      else if (endpoint === 'admin/devices') data = { items: devices };
      else if (endpoint === 'admin/devices/6' || endpoint === 'admin/devices/bind') {
        const body = route.request().postDataJSON();
        saves.push(body);
        Object.assign(devices[0], { merchantId: body.merchantId, merchantName: '演示商户', merchantAccount: 'demo' });
        data = { device: devices[0] };
      } else throw new Error(`Unexpected admin API: ${endpoint}`);
      await route.fulfill({ json: data });
    });
    await page.goto(`${base}/sl/admin/#/admin/devices`);
    await page.getByText('AABBCCDDEE', { exact: true }).waitFor();
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '编辑设备', exact: true });
    await dialog.getByRole('combobox', { name: '所属商户', exact: true }).click();
    await page.getByRole('option', { name: '演示商户（demo）', exact: true }).click();
    await dialog.getByRole('button', { name: '确定', exact: true }).click();
    await page.locator('td').getByText('演示商户（demo）', { exact: true }).waitFor();
    assert.equal(saves[0].merchantId, 23, '商户id来自真实商户列表，不硬编码为2');
    await page.getByRole('button', { name: '绑定设备', exact: true }).click();
    const bind = page.getByRole('dialog', { name: '绑定设备', exact: true });
    await bind.waitFor();
    await bind.locator('.el-select__selected-item').getByText('演示商户（demo）', { exact: true }).waitFor();
    const box = await bind.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 1, '绑定对话框在屏幕内');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: path.join(output, `admin-merchant-${viewport.width}.png`), fullPage: true });
    console.log(`PASS admin ${viewport.width}: 硬件标识、保存商户、绑定默认demo、对话框尺寸`);
    await context.close();
  }
  const context = await browser.newContext({ viewport: { width: 1080, height: 1920 } });
  await context.addInitScript(({ token }) => {
    window.MagicMirrorKiosk = { getShanshangIdentity: async () => ({ token, shellCode: 'AABBCCDDEE' }) };
  }, { token });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  let registrations = 0;
  await page.route('**/sl/api/**', async route => {
    const endpoint = new URL(route.request().url()).pathname.split('/api/')[1];
    let data;
    switch (endpoint) {
      case 'device/register':
        assert.deepEqual(route.request().postDataJSON(), { installationToken: token, shellCode: 'AABBCCDDEE' });
        registrations++;
        data = { code: 'UITEST88', token }; break;
      case 'device/status': data = { code: 'UITEST88', status: 'bound', merchantId: 23 }; break;
      case 'device/config': data = { platformName: '闪裳Live', idleMinutes: 60 }; break;
      case 'device/garments': data = { items: [{ id: 300, merchantId: 23, title: 'demo刚上传的新款',
        gender: 'female', setType: 'single', category: '外套', color: '白色', scenes: [],
        imagePath: 'media/garments/new.jpg', xmaxUrl: '' }] }; break;
      case 'device/fun/config': data = {}; break;
      case 'device/playlist': data = { items: [], version: 'test' }; break;
      case 'media/garments/new.jpg': await route.fulfill({ path: image }); return;
      case 'device/heartbeat':
      case 'device/events':
      case 'device/tryon/segments': data = { ok: true }; break;
      default: throw new Error(`Unexpected device API: ${endpoint}`);
    }
    if (endpoint !== 'device/register') assert.equal(route.request().headers().authorization, `Bearer ${token}`);
    await route.fulfill({ json: data });
  });
  for (let round = 0; round < 2; round++) {
    await page.goto(`${base}/mc/?home=demo`);
    await page.getByRole('button', { name: '精选试穿', exact: true }).click();
    await page.getByText('demo刚上传的新款', { exact: true }).waitFor();
    assert.equal(await page.locator('.garment-card').count(), 1);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('shanshang.device')).code), 'UITEST88');
    await page.screenshot({ path: path.join(output, `native-garments-${round}.png`), fullPage: true });
    await page.evaluate(() => localStorage.clear());
  }
  assert.equal(registrations, 2, '清网页数据重开仍用外壳同一token登记');
  assert.deepEqual(errors, []);
  console.log('PASS device: 外壳接口接入、清缓存同码、demo新衣不受旧固定标题限制；未请求Xmax');
  await context.close();
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
