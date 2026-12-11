import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { consumerUiFixture, openInvitedCharacter } from './consumer-ui-fixture.mjs';
import { sdk } from './tryon-display-fixture.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const deviceBase = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const adminBase = process.env.UI_BASE_URL || 'http://127.0.0.1:15273/';
const screens = process.env.CONSUMER_SCREENS_DIR || path.join(root, 'discuss/fit-commerce-characters/screens');
fs.mkdirSync(screens, { recursive: true });
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const fixture = await consumerUiFixture(root);
const browser = await chromium.launch({ headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const errors = [], results = [];
let emptyCatalog = false, failedCatalog = false;
async function intercept(page) {
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (![new URL(deviceBase).origin, new URL(adminBase).origin].includes(url.origin)) {
      errors.push(`意外外部请求：${url.origin}`); return route.abort();
    }
    if (/\/@xmaxai_web-sdk\.js$|\/assets\/xmax-sdk-[^/]+\.js$/.test(url.pathname))
      return route.fulfill({ contentType: 'text/javascript', body: sdk });
    const endpoint = url.pathname.split('/api/')[1];
    if (!endpoint) return route.continue();
    if (endpoint === 'device/consumer-catalog') {
      if (failedCatalog) return route.fulfill({ status: 503, json: { error: { message: '服务暂不可用，请重试' } } });
      if (emptyCatalog) return route.fulfill({ json: { online: [], characters: [], onlineEnabled: true, characterEnabled: true, paymentAvailable: true,
        accessMode: {online:'paid',character:'paid'} } });
    }
    const response = await route.fetch({ url: `${fixture.address}/api/${endpoint}${url.search}` });
    return route.fulfill({ response });
  });
}
async function shot(page, name) {
  await page.screenshot({ path: path.join(screens, `${name}.png`), fullPage: true, animations: 'disabled' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${name} 横向溢出`);
  results.push(name);
}
async function home(page) {
  await page.getByRole('button', { name: '返回首页', exact: true }).click();
  await page.getByRole('heading', { name: '随心穿搭', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '体型尺码', exact: true }).count(), 0);
}
async function fixedBack(page) {
  const back = page.getByRole('button', { name: '‹ 返回', exact: true });
  const rect = await back.boundingBox();
  assert.ok(rect && rect.y >= 0 && rect.y + rect.height < page.viewportSize().height);
  assert.equal(await back.evaluate(el => {
    const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }), true);
}
try {
  const context = await browser.newContext({ viewport: { width: 1080, height: 1920 }, permissions: ['camera'] });
  await context.addInitScript(({ device, simulateCamera }) => {
    localStorage.setItem('shanshang.device', JSON.stringify(device));
    window.sdkAudit = { mode: 'early', landscape: false, connections: 0, disconnects: 0, sets: [], frames: [], options: [], resources: [], inputs: [] };
    // 公网HTTP的真实摄像头接口不可用；仅在隔离界面检查中注入测试流，不据此验收权限。
    if (simulateCamera) Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => {
      const canvas = document.createElement('canvas'); canvas.width = 480; canvas.height = 640;
      const ctx = canvas.getContext('2d');
      const draw = () => { ctx.fillStyle = '#e9ebef'; ctx.fillRect(0, 0, 480, 640); ctx.fillStyle = '#555c68'; ctx.fillRect(160, 180, 160, 280); };
      draw(); setInterval(draw, 80);
      return canvas.captureStream(24);
    } } });
  }, { device: fixture.device, simulateCamera: new URL(deviceBase).hostname !== '127.0.0.1' });
  const page = await context.newPage(); page.setDefaultTimeout(12000);
  await page.clock.install({ time: new Date('2026-10-30T08:00:00Z') });
  await intercept(page);
  await page.goto(`${deviceBase}?home=demo`);
  await page.getByRole('heading', { name: '随心穿搭', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '体型尺码', exact: true }).count(), 0);
  await page.getByRole('button', { name: '体型尺码 · Coming Soon', exact: true }).click();
  await page.locator('#toast').getByText('体型尺码暂未开放 · Coming Soon').waitFor();
  assert.equal(await page.locator('.sizing-layout').count(), 0);
  await shot(page, 'device-home');
  await page.getByRole('button', { name: '线上款式', exact: true }).click();
  await page.locator('.consumer-item').first().waitFor();
  await shot(page, 'online-catalog');
  await page.locator('.consumer-item').first().click();
  await page.locator('.consumer-qr:not([hidden])').waitFor();
  await shot(page, 'online-payment');
  const order = fixture.h.db.prepare("SELECT order_no FROM consumer_order WHERE kind='online' ORDER BY created_at DESC").pluck().get();
  assert.equal((await fixture.notify(fixture.notification(order))).statusCode, 204);
  await page.clock.runFor(5500);
  await page.getByText('付款成功，请用手机再扫此码领取购买链接', { exact: true }).waitFor();
  await shot(page, 'online-pickup');
  await page.getByRole('button', { name: '核验原订单', exact: true }).click();
  assert.equal(fixture.h.db.prepare('SELECT count(*) FROM consumer_order').pluck().get(), 1);
  const token = fixture.h.db.prepare('SELECT pickup_token FROM consumer_order WHERE order_no=?').pluck().get(order);
  const landing = await fixture.h.app.inject({ method: 'GET', url: `/api/consumer/pickup/${token}` });
  const phone = await context.newPage();
  await phone.route('**/*', route => route.fulfill({ contentType: 'text/html', body: landing.body }));
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.goto(`${deviceBase}pickup-preview`);
  await shot(phone, 'phone-pickup');
  await phone.close();
  await page.getByRole('button', { name: '取消并核验退款', exact: true }).click();
  await page.getByText('已申请原路退款，正在核验到账', { exact: true }).waitFor();
  fixture.state.refund = 'SUCCESS'; await fixture.h.app.pollRecharges();
  await page.clock.runFor(5500);
  await home(page);
  await openInvitedCharacter(page, 'fixture-wrong-code');
  await page.getByRole('status').getByText('邀请码不正确').waitFor();
  assert.equal(await page.locator('.consumer-item').count(), 0);
  await page.getByLabel('邀请码', { exact: true }).fill(fixture.inviteCode);
  await page.getByRole('button', { name: '验证邀请码', exact: true }).click();
  await page.getByRole('tab', { name: '科幻风', exact: true }).click();
  await shot(page, 'character-catalog');
  await page.locator('.consumer-item').first().click();
  await page.locator('.consumer-qr:not([hidden])').waitFor();
  const roleOrder = fixture.h.db.prepare("SELECT order_no FROM consumer_order WHERE kind='character'").pluck().get();
  await fixture.notify(fixture.notification(roleOrder));
  await page.clock.runFor(5500);
  await page.getByRole('button', { name: '开始体验', exact: true }).click();
  await page.locator('.character-output.is-ready video').waitFor();
  assert.equal(await page.evaluate(() => window.sdkAudit.options.at(-1).faceRestoration), false);
  assert.equal(await page.evaluate(() => window.sdkAudit.beauty.every(value => value === undefined)), true);
  assert.equal(await page.evaluate(() => window.sdkAudit.connections), 1);
  await shot(page, 'character-active');
  for (let i = 0; i < 4; i++) { fixture.advance(5000); await page.clock.runFor(5000); }
  await page.getByText('录像完成', { exact: true }).waitFor();
  await page.getByRole('button', { name: '重试上传', exact: true }).waitFor();
  assert.equal(await page.locator('.character-recording-qr').count(), 0,
    '快进时钟的短片不能当作真实20秒录像');
  assert.equal(await page.evaluate(() => window.sdkAudit.disconnects), 1);
  assert.equal(await page.locator('.character-camera video').evaluate(v => v.srcObject.getVideoTracks()[0].readyState), 'live');
  await shot(page, 'character-ended');
  page.once('dialog', dialog => dialog.accept());
  await home(page);
  emptyCatalog = true;
  await page.getByRole('button', { name: '线上款式', exact: true }).click();
  await page.getByText('暂未上架内容', { exact: true }).waitFor();
  await shot(page, 'catalog-empty');
  await home(page); emptyCatalog = false; failedCatalog = true;
  await page.getByRole('button', { name: '线上款式', exact: true }).click();
  await page.getByText('服务暂不可用，请重试', { exact: true }).waitFor();
  await shot(page, 'catalog-error');
  await home(page); failedCatalog = false;
  fixture.h.db.prepare('UPDATE online_style SET title=?').run('长名称压力测试'.repeat(9));
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.getByRole('button', { name: '线上款式', exact: true }).click();
    await page.locator('.consumer-item').first().waitFor();
    await fixedBack(page); await shot(page, `catalog-long-${viewport.width}`);
    await home(page);
  }
  await context.close();
  const adminContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await adminContext.addCookies([{ name: 'sl_sid', value: fixture.admin.split('=')[1], url: adminBase }]);
  const admin = await adminContext.newPage(); admin.setDefaultTimeout(12000); await intercept(admin);
  for (const [route, selector, name] of [
    ['consumer-content', '.content-thumb', 'admin-content'], ['consumer-orders', '.consumer-totals', 'admin-orders'],
    ['size-charts', '.size-link', 'admin-sizes'],
  ]) {
    await admin.goto(`${adminBase}#/admin/${route}`);
    await admin.locator(selector).first().waitFor();
    await admin.waitForFunction(() => !document.querySelector('.el-loading-mask'));
    await shot(admin, name);
    if (route === 'consumer-content') {
      await admin.getByRole('button', { name: '新增内容', exact: true }).click();
      await admin.getByRole('dialog').waitFor(); await shot(admin, 'admin-content-editor');
      await admin.getByRole('button', { name: '取消', exact: true }).click();
    }
    if (route === 'size-charts') {
      await admin.getByRole('button', { name: '编辑', exact: true }).first().click();
      await admin.getByRole('dialog').waitFor(); await shot(admin, 'admin-size-editor');
      await admin.getByRole('button', { name: '取消', exact: true }).click();
    }
    if (route === 'consumer-content' || route === 'consumer-orders') {
      for (const width of [390, 320]) {
        await admin.setViewportSize({ width, height: 844 });
        await admin.waitForLoadState('networkidle');
        await admin.locator('.nav-toggle').waitFor({ state: 'visible' });
        const topTargets = await admin.locator('.nav-toggle, .switch-role, .logout').evaluateAll(elements =>
          elements.map(element => {
            const rect = element.getBoundingClientRect();
            return { width: rect.width, height: rect.height };
          }));
        assert.ok(topTargets.length >= 3, `${name}-${width} 缺少移动端顶栏操作`);
        for (const target of topTargets)
          assert.ok(target.width >= 44 && target.height >= 44, `${name}-${width} 顶栏操作小于 44px`);
        if (route === 'consumer-content') {
          await admin.locator('.content-card').first().waitFor();
          const cardButtons = await admin.locator('.content-card-actions button').evaluateAll(elements =>
            elements.map(element => element.getBoundingClientRect().height));
          assert.ok(cardButtons.length > 0 && cardButtons.every(height => height >= 44), `${name}-${width} 卡片按钮过小`);
        } else {
          await admin.locator('.order-card').first().waitFor();
          const dateBox = await admin.locator('.consumer-filters .el-date-editor').evaluate(element => {
            const rect = element.getBoundingClientRect();
            return { left: rect.left, right: rect.right, width: rect.width, viewport: innerWidth };
          });
          assert.ok(dateBox.right <= dateBox.viewport + 2,
            `${name}-${width} 日期筛选超出视口：${JSON.stringify(dateBox)}`);
          await admin.getByRole('tab', { name: '按日结算', exact: true }).click();
          await admin.locator('.settlement-card').first().waitFor();
          await shot(admin, `${name}-settlement-${width}`);
          await admin.getByRole('tab', { name: '顾客订单', exact: true }).click();
        }
        await shot(admin, `${name}-${width}`);
      }
      await admin.setViewportSize({ width: 1440, height: 1000 });
    }
  }
  await adminContext.close();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: results, screenshots: screens, scope: '体型识别入口已暂停；真实前后端与本地数据库；支付渠道、摄像头画面和Xmax SDK为隔离模拟，不代表真实收款或角色效果；公网HTTP的真实摄像头接口不可用，仍待HTTPS或设备客户端验收' }, null, 2));
} catch (error) {
  console.error('检查失败：', error);
  for (const context of browser.contexts()) for (const page of context.pages()) {
    console.error(JSON.stringify({ url: page.url(), status: await page.locator('.consumer-status').allTextContents().catch(() => []),
      capabilities: await page.evaluate(() => ({ secureContext: isSecureContext,
        camera: typeof navigator.mediaDevices?.getUserMedia, randomUUID: typeof crypto.randomUUID })).catch(() => null) }));
    await page.screenshot({ path: path.join(screens, 'check-failure.png'), fullPage: true }).catch(e=>console.error('截图失败：',e.message));
  }
  throw error;
} finally { await browser.close(); await fixture.close(); }
