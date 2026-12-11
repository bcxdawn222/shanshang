import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { consumerUiFixture, openInvitedCharacter } from './consumer-ui-fixture.mjs';
import { openDeviceSettings, sdk } from './tryon-display-fixture.mjs';
import { serveBuild } from './ui-built-assets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
assert.equal(new URL(base).hostname, '127.0.0.1');
const fixture = await consumerUiFixture(root, { CONSUMER_TEST_DEVICE_IDS: '1', WECHAT_PAY_ENABLED: '0' });
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const out = path.join(root, 'discuss/device-data-sync-20261110/screens'); fs.mkdirSync(out, { recursive: true });
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['camera'] });
  await context.addInitScript(device => {
    localStorage.setItem('shanshang.device', JSON.stringify(device));
    window.sdkAudit = { mode: 'early', connections: 0, disconnects: 0, sets: [], frames: [], options: [], resources: [], inputs: [] };
  }, fixture.device);
  const page = await context.newPage(), errors = [], diagnostics = [], calls = new Map();
  let playlist = { version: 'sync-1', items: [] }, failAd = false, networkDown = false;
  page.on('pageerror', e => errors.push(e.message));
  await page.clock.install();
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(base).origin) return route.abort();
    if (/\/@xmaxai_web-sdk\.js$|\/assets\/xmax-sdk-[^/]+\.js$/.test(url.pathname))
      return route.fulfill({ contentType: 'text/javascript', body: sdk });
    if (/\/(?:agora-rtc-sdk-ng|trtc-sdk-v5)\.js$|\/assets\/(?:AgoraRTC_N-production|trtc)-[^/]+\.js$/.test(url.pathname))
      return route.fulfill({ contentType: 'text/javascript', body: 'export default {};' });
    const endpoint = url.pathname.split('/api/')[1];
    if (!endpoint) return process.env.DEVICE_UI_DIST ? serveBuild(route, root, 'device') : route.continue();
    if (networkDown) return route.abort();
    calls.set(endpoint, (calls.get(endpoint) || 0) + 1);
    if (endpoint === 'device/playlist') return route.fulfill({ json: playlist });
    if (endpoint === 'media/sync-ad.jpg') return route.fulfill(failAd ? { status: 500, body: '' }
      : { path: path.join(root, 'apps/device/src/assets/home-photos/banquet.jpg') });
    if (endpoint === 'device/tryon/error') diagnostics.push(route.request().postDataJSON());
    return route.fulfill({ response: await route.fetch({ url: `${fixture.address}/api/${endpoint}${url.search}` }) });
  });
  await page.goto(`${base}?home=demo`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: '流行女装', exact: true }).click();
  await page.locator('.garment-card').first().waitFor();
  fixture.h.db.prepare('UPDATE garment SET title=? WHERE id=?').run('自动同步新裙', fixture.garmentId);
  await page.clock.runFor(31_000);
  assert.equal(await page.getByText('自动同步新裙', { exact: true }).count(), 0, '本地相机工作区内延后下发');
  const updated = page.waitForResponse(r => r.url().endsWith('/api/device/garments'));
  await page.getByRole('button', { name: '返回首页', exact: true }).click();
  await updated; await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: '流行女装', exact: true }).click();
  await page.getByText('自动同步新裙', { exact: true }).waitFor();
  const before = calls.get('device/garments');
  fixture.h.db.prepare('UPDATE garment SET title=? WHERE id=?').run('空闲后更新', fixture.garmentId);
  await page.clock.runFor(31_000);
  assert.equal(calls.get('device/garments'), before, '试穿期间不下发新资料');
  assert.equal(await page.getByText('自动同步新裙', { exact: true }).count(), 1);
  const resumed = page.waitForResponse(r => r.url().endsWith('/api/device/garments'));
  await page.getByRole('button', { name: '返回首页', exact: true }).click();
  await resumed; await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: '流行女装', exact: true }).click();
  await page.getByText('空闲后更新', { exact: true }).waitFor();
  networkDown = true; await context.setOffline(true);
  await page.locator('.garment-card').first().click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('shanshang.diagnostics.v1') || '[]').length > 0);
  await page.getByRole('button', { name: '返回', exact: true }).first().click();
  await page.locator('.garment-card').first().waitFor();
  await page.evaluate(id => localStorage.setItem('shanshang.segments.v1', JSON.stringify([
    { sessionId: 'SYNCSESSION123456', seq: 0, garmentId: id, durationMs: 1000 },
  ])), fixture.garmentId);
  await context.setOffline(false);
  await page.reload();
  networkDown = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.clock.runFor(16_000);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('shanshang.diagnostics.v1') || '[]').length === 0
    && JSON.parse(localStorage.getItem('shanshang.segments.v1') || '[]').length === 0);
  assert.ok(diagnostics.length > 0);
  assert.ok(diagnostics.every(d => Number.isSafeInteger(d.occurredAt) && !('message' in d) && !('token' in d)));
  assert.equal(fixture.h.db.prepare('SELECT COUNT(*) FROM point_ledger WHERE session_id=?').pluck().get('SYNCSESSION123456'), 1);
  const replay = await fixture.call('POST', 'tryon/segments', { sessionId: 'SYNCSESSION123456',
    segments: [{ seq: 0, garmentId: fixture.garmentId, durationMs: 1000 }] });
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(fixture.h.db.prepare('SELECT COUNT(*) FROM point_ledger WHERE session_id=?').pluck().get('SYNCSESSION123456'), 1);
  await page.goto(`${base}?home=demo`); await page.waitForLoadState('networkidle');
  await openInvitedCharacter(page, fixture.inviteCode);
  await page.locator('.consumer-item').first().waitFor();
  fixture.h.db.prepare('UPDATE character_asset SET title=? WHERE id=?').run('自动同步新角色', fixture.ids.character);
  fixture.h.db.prepare("UPDATE setting SET value=? WHERE key='platform_name'").run('同步测试平台');
  await page.clock.runFor(31_000);
  await page.getByText('自动同步新角色', { exact: true }).waitFor();
  await page.waitForFunction(() => document.title === '同步测试平台');
  await page.goto(`${base}?home=demo`); await page.waitForLoadState('networkidle');
  failAd = true; playlist = { version: 'sync-2', items: [{ assetId: 1, type: 'image', url: 'media/sync-ad.jpg', seconds: 5 }] };
  await page.evaluate(() => window.dispatchEvent(new Event('shanshang:sync-request')));
  await page.waitForResponse(r => r.url().endsWith('/media/sync-ad.jpg'));
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('shanshang.playlist.v1')).version), 'sync-1',
    '广告下载失败不能提交新版本');
  failAd = false;
  await page.evaluate(() => window.dispatchEvent(new Event('shanshang:sync-request')));
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('shanshang.playlist.v1')).version === 'sync-2');
  await openDeviceSettings(page);
  await page.getByText(/资料同步完成/).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
  await page.screenshot({ path: path.join(out, 'sync-status-390.png') });
  assert.equal(await page.evaluate(() => window.sdkAudit.connections), 0, '离线失败和同步均不创建生成连接');
  assert.deepEqual(errors, []);
  await context.close();
  console.log('PASS 自动资料更新、忙时延后、恢复联网诊断/计费补传与去重、广告失败保留旧版、同步状态；无真实支付/生成');
} finally { await browser.close(); await fixture.close(); }
