import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes, createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildApp } from '../apps/server/src/app.js';
import { loadConfig } from '../apps/server/src/config.js';
import { openDb } from '../apps/server/src/db.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const logs = path.join(root, 'logs');
const screens = path.join(root, 'spec/changes/security-monitor-hardening/screens');
fs.mkdirSync(logs, { recursive: true });
fs.mkdirSync(screens, { recursive: true });
const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
const logFile = path.join(logs, `security-ui-${stamp}.log`);
const log = text => fs.appendFileSync(logFile, `${text}\n`);
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH
  || path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs');
const { chromium } = await import(fs.existsSync(modulePath) ? pathToFileURL(modulePath).href : 'playwright');
const { createServer, createLogger } = await import(pathToFileURL(path.join(root, 'apps/admin/node_modules/vite/dist/node/index.js')).href);
const db = openDb(':memory:');
const mediaDir = fs.mkdtempSync(path.join(logs, 'security-ui-media-'));
const password = randomBytes(24).toString('hex');
const config = loadConfig({ DATA_DIR: mediaDir, ADMIN_USERNAME: 'security_ui_admin', ADMIN_PASSWORD: password,
  XMAX_API_KEY: 'fixture-only', XMAX_API_BASE: 'https://example.invalid/rt', SECURITY_RT_BEARER: 'warn' });
const now = Date.now();
let app, vite, browser;
const errors = [], captures = [];
async function inject(method, url, cookie, payload) {
  const response = await app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload ? { payload } : {}) });
  assert.ok(response.statusCode >= 200 && response.statusCode < 300, `${method} ${url}: ${response.statusCode} ${response.body}`);
  return response;
}
function sessionCookie(response) {
  const cookie = response.cookies.find(item => item.name === 'sl_sid');
  assert.ok(cookie?.value);
  return `sl_sid=${cookie.value}`;
}
async function contextFor(cookie) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addCookies([{ name: 'sl_sid', value: cookie.slice('sl_sid='.length), url: vite.resolvedUrls.local[0] }]);
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    const url = new URL(response.url());
    if (response.status() >= 400 && !(response.status() === 409 && url.pathname.includes('/security/ip-rules')))
      errors.push(`${response.status()} ${url.pathname}`);
  });
  return { context, page };
}
async function capture(page, name) {
  await ready(page);
  assert.equal(await page.getByText('返回的数据格式不正确，请刷新后重试', { exact: true }).count(), 0);
  const width = await page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth }));
  assert.ok(width.document <= width.viewport + 1, `${name}: 横向溢出 ${JSON.stringify(width)}`);
  const target = path.join(screens, `${name}.png`);
  await page.screenshot({ path: target, fullPage: true, animations: 'disabled' });
  captures.push(target);
}
async function ready(page) {
  await page.waitForFunction(() => [...document.querySelectorAll('.el-loading-mask')]
    .every(element => element.getClientRects().length === 0 || getComputedStyle(element).visibility === 'hidden'));
}
async function tab(page, label) {
  const control = page.getByRole('tab', { name: label, exact: true });
  await control.evaluate(element => element.scrollIntoView({ block: 'nearest', inline: 'center' }));
  const response = page.waitForResponse(value => value.url().includes('/api/admin/security/')
    && value.request().method() === 'GET' && value.status() === 200);
  await control.click();
  await response;
  await ready(page);
}
async function seed(adminCookie) {
  const merchant = await inject('POST', '/api/auth/merchant/register', '', {
    username: 'security_ui_shop', password, brandName: '安全中心测试门店', contact: '13800000000',
  });
  const merchantId = merchant.json().account.id;
  await inject('POST', `/api/admin/merchants/${merchantId}/approve`, adminCookie, {});
  const token = createHash('sha256').update(randomBytes(32)).digest('hex');
  const deviceId = Number(db.prepare(`INSERT INTO device
    (code,secret_hash,name,location,status,created_at,bound_at,last_seen_at,last_seen_ip,merchant_id)
    VALUES(?,?,?,?,'bound',?,?,?,?,?)`).run('SECU0001', token, '中庭展示机', '测试门店一层',
    now, now, now, '203.0.113.15', merchantId).lastInsertRowid);
  const insert = db.prepare(`INSERT INTO security_event
    (bucket_at,first_at,last_at,level,signal,score,ip,device_key,path_group,method,path,action,count,note)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (let index = 0; index < 30; index++) {
    const at = now - index * 30 * 60_000, level = ['D', 'S', 'A'][index % 3];
    insert.run(Math.floor(at / 60_000) * 60_000, at, at, level,
      level === 'D' ? 'hp.path' : level === 'S' ? 'scan.path' : 'beacon.devtool',
      level === 'D' ? 100 : level === 'S' ? 10 : 0, index % 2 ? '203.0.113.15' : '203.0.113.80',
      index % 2 ? deviceId : 0, 'E', 'GET', '/api/device/rt/raw-key', 'logged', index + 1, '浏览器检查示例');
  }
  db.prepare(`INSERT INTO rt_session_usage
    (device_id,session_id,scope,model,first_seen_at,last_heartbeat_at,heartbeats,closed_at)
    VALUES(?,?,'tryon','x2.1',?,?,9,?)`).run(deviceId, 'ui-session', now - 3600_000, now - 3000_000, now - 3000_000);
  db.prepare(`INSERT INTO point_ledger
    (merchant_id,type,amount_milli,balance_after_milli,device_id,session_id,seq,duration_ms,created_at)
    VALUES(?,'TRYON_CONSUME',-1000,0,?,'ui-session',0,120000,?)`).run(merchantId, deviceId, now - 3000_000);
  for (const rule of [
    { cidr: '203.0.113.80/32', kind: 'block', source: 'auto', expires_at: now + 3600_000, signal: 'hp.path' },
    { cidr: '198.51.100.42/32', kind: 'block', source: 'manual', expires_at: null, signal: null },
    { cidr: '192.0.2.10/32', kind: 'allow', source: 'manual', expires_at: null, signal: null },
  ]) app.security.rules.save({ ...rule, reason: '浏览器检查示例', strikes: 1, created_by: null });
  app.security.rules.refreshProtected();
  return { merchantCookie: sessionCookie(merchant), deviceId };
}
try {
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name='security_event'").get(), '缺少安全中心迁移，请先合入后端实现');
  app = await buildApp({ config, db, now: () => now,
    fetchImpl: async () => { throw new Error('浏览器检查不应访问上游服务'); },
    logger: { level: 'info', file: path.join(logs, `security-ui-server-${stamp}.jsonl`),
      redact: ['req.headers.authorization', 'req.headers.cookie'] } });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const login = await inject('POST', '/api/auth/admin/login', '', { username: config.adminUsername, password });
  const adminCookie = sessionCookie(login);
  const fixture = await seed(adminCookie);
  const viteLogger = createLogger('info');
  vite = await createServer({ root: path.join(root, 'apps/admin'), configFile: path.join(root, 'apps/admin/vite.config.js'),
    customLogger: { ...viteLogger, info: log, warn: log, error: log },
    server: { host: '127.0.0.1', port: 0, proxy: { '/api': address, '/s/': address } } });
  await vite.listen();
  browser = await chromium.launch({ headless: true });
  const { page, context } = await contextFor(adminCookie);
  await page.goto(`${vite.resolvedUrls.local[0]}#/admin/security`);
  await page.getByText('渲染服务已配置', { exact: true }).waitFor();
  const tabs = [['总览', 'overview'], ['事件流', 'events'], ['IP 封禁', 'blocks'],
    ['白名单', 'allow'], ['设备风险', 'devices'], ['蜜罐统计', 'honeypots']];
  for (const [width, suffix] of [[1440, 'desktop'], [390, 'mobile']]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    for (const [label, name] of tabs) {
      if (label !== '总览' || suffix === 'mobile') await tab(page, label);
      await capture(page, `${name}-${suffix}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await tab(page, '事件流');
  await page.getByPlaceholder('来源 IP', { exact: true }).fill('203.0.113.15');
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await page.getByRole('button', { name: '203.0.113.15', exact: true }).first().click();
  await page.getByRole('heading', { name: '最近事件', exact: true }).waitFor();
  await capture(page, 'ip-timeline-desktop');
  await page.locator('.el-drawer__close-btn:visible').click();
  await page.getByRole('button', { name: 'SECU0001', exact: true }).first().click();
  await page.getByRole('heading', { name: '近 7 日出口 IP', exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, 'device-timeline-mobile');
  await page.locator('.el-drawer__close-btn:visible').click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await tab(page, 'IP 封禁');
  await page.getByText('受保护 IP', { exact: true }).click();
  await page.getByText(/^中庭展示机 · SECU0001/).waitFor();
  await capture(page, 'protected-ips-desktop');
  await page.getByRole('button', { name: '新增封禁', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input').first().fill('203.0.113.15');
  await dialog.locator('textarea').fill('受保护出口检查');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('此 IP 有活跃门店设备或管理员正在使用，不能按 IP 封禁。', { exact: true }).waitFor();
  await capture(page, 'protected-ip-conflict');
  await page.getByText('封禁列表', { exact: true }).click();
  await page.getByRole('button', { name: '新增封禁', exact: true }).click();
  await dialog.locator('input').first().fill('198.51.100.99');
  await dialog.locator('textarea').fill('人工规则检查');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('规则已保存', { exact: true }).waitFor();
  const createdRow = page.locator('.security-wide-table .el-table__row').filter({ hasText: '198.51.100.99/32' });
  await createdRow.getByRole('button', { name: '延期 / 编辑', exact: true }).click();
  await dialog.locator('.el-input-number input').fill('120');
  await dialog.locator('textarea').fill('延期规则检查');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await ready(page);
  assert.equal(db.prepare("SELECT expires_at FROM ip_rule WHERE cidr='198.51.100.99/32'").get().expires_at, now + 120 * 60_000);
  await createdRow.getByRole('button', { name: '转永久', exact: true }).click();
  await page.getByRole('button', { name: '确认', exact: true }).click();
  await page.getByText('已转为永久规则', { exact: true }).waitFor();
  assert.equal(db.prepare("SELECT expires_at FROM ip_rule WHERE cidr='198.51.100.99/32'").get().expires_at, null);
  await createdRow.getByRole('button', { name: '删除', exact: true }).click();
  await page.getByRole('button', { name: '确认删除', exact: true }).click();
  await createdRow.waitFor({ state: 'hidden' });
  assert.equal(db.prepare("SELECT id FROM ip_rule WHERE cidr='198.51.100.99/32'").get(), undefined);
  await page.getByRole('button', { name: '清空自动封禁', exact: true }).click();
  await page.getByRole('button', { name: '确认清空', exact: true }).click();
  await page.getByText('已清空 1 条自动封禁', { exact: true }).waitFor();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM ip_rule WHERE source='manual'").get().n, 2);
  await tab(page, '设备风险');
  await page.getByRole('button', { name: '重置票据', exact: true }).first().click();
  await page.getByRole('button', { name: '确认重置', exact: true }).click();
  await page.getByText('票据已重置', { exact: true }).waitFor();
  assert.equal(db.prepare('SELECT rt_epoch FROM device WHERE id=?').get(fixture.deviceId).rt_epoch, 1);
  await page.getByRole('button', { name: '吊销令牌', exact: true }).first().click();
  await page.getByRole('button', { name: '确认吊销', exact: true }).click();
  await page.getByText('令牌已吊销，设备已停用', { exact: true }).waitFor();
  assert.equal(db.prepare('SELECT status FROM device WHERE id=?').get(fixture.deviceId).status, 'disabled');
  await tab(page, '总览');
  await page.getByText('自动防护', { exact: true }).click();
  await page.getByRole('button', { name: '确认切换', exact: true }).click();
  await page.getByText('防护模式已更新', { exact: true }).waitFor();
  assert.equal(app.security.currentMode(), 'enforce');
  await page.route('**/api/admin/security/overview', async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.modeSource = 'env';
    await route.fulfill({ response, json: body });
  });
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.getByText('防护模式由服务器配置锁定，需联系运维调整。', { exact: true }).waitFor();
  assert.equal(await page.getByRole('radio', { name: '观察', exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole('radio', { name: '自动防护', exact: true }).isDisabled(), true);
  await capture(page, 'mode-locked');
  await context.close();
  const merchant = await contextFor(fixture.merchantCookie);
  await merchant.page.goto(`${vite.resolvedUrls.local[0]}#/merchant/home`);
  await merchant.page.getByRole('menuitem', { name: '账号概览', exact: true }).waitFor();
  assert.equal(await merchant.page.getByRole('menuitem', { name: '安全中心', exact: true }).count(), 0);
  const forbidden = await app.inject({ method: 'GET', url: '/api/admin/security/overview', headers: { cookie: fixture.merchantCookie } });
  assert.equal(forbidden.statusCode, 403);
  await merchant.context.close();
  if (process.env.UI_RT_BUILD_DIR) {
    const assets = path.resolve(root, process.env.UI_RT_BUILD_DIR, 'assets');
    const filename = fs.readdirSync(assets).find(name => /^rt-core-.*\.js$/.test(name));
    assert.ok(filename, '没有找到生产版实时引擎资源');
    const context = await browser.newContext(), probe = await context.newPage();
    await probe.route('**/api/**', route => route.fulfill(
      route.request().url().endsWith('/debug-bypass/status') ? { json: { enabled: true } }
        : { status: 503, json: { error: { code: 'UNAVAILABLE', message: '连接暂时不可用' } } }));
    await probe.route('**/__rt_probe__/**', route => {
      const requestPath = new URL(route.request().url()).pathname;
      if (requestPath.endsWith('/__rt_probe__/')) return route.fulfill({ contentType: 'text/html',
        body: '<!doctype html><html lang="zh-CN"><title>本地构建检查</title><div id="brand"></div><section id="view"></section><div id="toast"></div></html>' });
      const asset = path.resolve(assets, path.basename(requestPath));
      assert.ok(asset.startsWith(assets + path.sep) && asset.endsWith('.js'));
      return route.fulfill({ path: asset, contentType: 'text/javascript' });
    });
    await probe.goto(`${vite.resolvedUrls.local[0]}__rt_probe__/`);
    const cfg = await probe.evaluate(async name => {
      await import(`/__rt_probe__/assets/${name}`);
      return globalThis.__rtCfg;
    }, filename);
    assert.equal(cfg?.__rtFallbackToken, process.env.UI_RT_EXPECT_CANARY);
    assert.equal(cfg?.__rtRawKeyPath, '/device/rt/raw-key');
    log('PASS 生产版诱饵常量已通过浏览器执行验证，未被摇树或混淆移除');
    await context.close();
  }
  assert.deepEqual(errors, [], '浏览器出现未处理错误');
  const report = ['# 安全中心浏览器检查', '', `- 检查时间：${new Date().toISOString()}`,
    '- 结果：通过，桌面 1440px 与手机 390px 的六个页签、时间线、受保护 IP 提示、规则增删改与转永久、清空自动封禁、票据重置、令牌吊销、模式切换及商家菜单隔离。',
    '- 环境锁定的界面校验使用本地响应夹具，其他管理操作均连接内存数据库服务端。',
    `- 日志：${logFile}`, '', ...captures.map(file => `![${path.basename(file)}](screens/${path.basename(file)})`), ''];
  fs.writeFileSync(path.join(screens, '../screens.md'), report.join('\n'));
  log(JSON.stringify({ result: 'passed', captures, errors }));
  console.log(JSON.stringify({ result: 'passed', screenshots: captures.length, logFile, screens }));
} catch (error) {
  log(error instanceof Error ? error.stack : String(error));
  throw error;
} finally {
  await browser?.close();
  await vite?.close();
  await app?.close();
  db.close();
  const resolved = path.resolve(mediaDir);
  assert.ok(resolved.startsWith(path.resolve(logs) + path.sep));
  fs.rmSync(resolved, { recursive: true, force: true });
}
