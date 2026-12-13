import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const logs = path.join(root, 'logs');
const reports = fs.readdirSync(logs).filter(name => /^demo-tryon-audit-[\d-]+\.json$/.test(name)).sort();
assert.ok(reports.length, '先运行线上 demo 核查');
const reportPath = path.join(logs, reports.at(-1));
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
assert.equal(report.merchant.username, 'demo');
assert.ok(report.merchant.balance >= report.hideThreshold);
assert.ok(report.devices.length > 0 && report.items.length > 0);
assert.ok(report.items.every(item => item.merchantId === report.merchant.id));
const base = 'http://47.100.226.164';
const sdkMock = `
export const models={realtime:name=>({name})};
export function createXmaxClient(){
  return {realtime:{connectCamera:async options=>{
    window.auditSdkConnections=(window.auditSdkConnections||0)+1;
    const session={set:async()=>{},disconnect:async()=>{}};
    setTimeout(()=>{
      options.onStateChange?.('disconnected');
      options.onDisconnect('session_inactive',{server_close_reason:'quota_exhausted',failure_stage:'heartbeat'});
    },100);
    return session;
  }}};
}
export const t={models,createXmaxClient};`;
const screens = path.join(logs, `demo-display-${Date.now()}`);
fs.mkdirSync(screens);
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright');
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const errors = [];
let keyRequests = 0;
const stopMessage = '核查已到达真实试穿入口，未启动付费会话';
try {
  for (const viewport of [{ width: 1080, height: 1920 }, { width: 1440, height: 900 }]) {
    let scenario = 'stop';
    const diagnostics = [];
    const context = await browser.newContext({ viewport });
    await context.addInitScript(code => {
      localStorage.setItem('shanshang.device', JSON.stringify({ code, token: 'isolated-browser-audit' }));
    }, report.devices[0].code);
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== base) { await route.abort(); return; }
      if (scenario === 'quota' && /\/mc\/assets\/dist-[^/]+\.js$/.test(url.pathname)) {
        await route.fulfill({ contentType: 'text/javascript', body: sdkMock }); return;
      }
      const endpoint = url.pathname.split('/sl/api/')[1];
      if (!endpoint || endpoint.startsWith('media/')) { await route.continue(); return; }
      let data;
      switch (endpoint) {
        case 'device/status':
          data = { code: report.devices[0].code, status: 'bound', merchantId: report.merchant.id }; break;
        case 'device/config': data = { platformName: '闪裳Live', idleMinutes: 60 }; break;
        case 'device/garments': data = { items: report.items }; break;
        case 'device/fun/config': data = {}; break;
        case 'device/playlist': data = { items: [], version: 'audit' }; break;
        case 'device/heartbeat':
        case 'device/events':
        case 'device/tryon/segments': data = { ok: true }; break;
        case 'device/tryon/error':
          diagnostics.push(route.request().postDataJSON()); data = { ok: true }; break;
        case 'device/xmax-key':
          keyRequests++;
          if (scenario === 'quota') { await route.fulfill({ json: { temporaryApiKey: 'isolated-sdk-test' } }); return; }
          await route.fulfill({ status: 503, json: { error: { message: stopMessage } } });
          return;
        default: throw Error(`Unexpected API: ${endpoint}`);
      }
      await route.fulfill({ json: data });
    });
    await page.goto(`${base}/mc/?home=demo`);
    await page.getByRole('button', { name: '精选试穿', exact: true }).click();
    await page.locator('.garment-card').first().waitFor();
    assert.equal(await page.locator('.garment-card').count(), report.items.length);
    for (const image of await page.locator('.garment-card img').all()) {
      await image.scrollIntoViewIfNeeded();
      await image.evaluate(async element => { await element.decode(); });
    }
    assert.ok(await page.locator('.garment-card img').evaluateAll(images =>
      images.every(image => image.complete && image.naturalWidth > 0)));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: path.join(screens, `demo-garments-${viewport.width}.png`), fullPage: true });
    await page.locator('.garment-card').first().click();
    await page.getByText(stopMessage, { exact: true }).waitFor();
    assert.equal(await page.locator('.tryon-thumb').count(), report.items.length);
    const thumbnail = await page.locator('.tryon-thumb.active img').getAttribute('src');
    assert.ok(thumbnail.endsWith(report.items[0].imagePath));
    await page.screenshot({ path: path.join(screens, `tryon-entry-${viewport.width}.png`), fullPage: true });
    scenario = 'quota';
    await page.reload();
    await page.getByRole('button', { name: '精选试穿', exact: true }).click();
    await page.locator('.garment-card').first().click();
    await page.getByText('Xmax 算力额度已耗尽，请管理员核对上游余额及临时密钥额度', { exact: true }).waitFor();
    await page.waitForFunction(() => window.auditSdkConnections === 1);
    assert.ok(diagnostics.some(item => item.serverCloseReason === 'quota_exhausted'));
    await page.screenshot({ path: path.join(screens, `disconnect-reason-${viewport.width}.png`), fullPage: true });
    await context.close();
    console.log(`PASS ${viewport.width}x${viewport.height}: 线上页面展示${report.items.length}件demo服装，原图加载、选择服装和试穿入口通过`);
  }
  assert.equal(keyRequests, 4);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ reportPath, screens, keyRequests, realXmaxSessions: 0,
    limitation: '服装列表使用线上数据库隔离副本的接口结果；页面与图片直接读取新服务器，付费密钥请求已拦截。' }));
} finally {
  await browser.close();
}
