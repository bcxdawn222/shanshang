import assert from 'node:assert/strict';
import path from 'node:path';
import { setupPayment } from '../apps/server/test/rechargeHarness.ts';

/** 浏览器走真实Fastify处理与本地模拟微信，不创建真实支付单，不改预览数据库。 */
export async function paymentFlow(browser, base, screenshots) {
  const s = await setupPayment();
  s.advance(Date.now() - Date.UTC(2026, 9, 30, 8));
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addCookies([{ name: 'sl_sid', value: s.merchant.cookie.slice('sl_sid='.length), url: base }]);
  await context.route('**/api/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const response = await s.h.app.inject({
      method: req.method(), url: url.pathname + url.search,
      headers: req.headers(), payload: req.postDataBuffer() ?? undefined,
    });
    const headers = {};
    for (const [key, value] of Object.entries(response.headers)) {
      if (typeof value === 'string' && !['content-length','transfer-encoding','connection'].includes(key)) headers[key] = value;
    }
    await route.fulfill({ status: response.statusCode, headers, body: response.rawPayload });
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  try {
    await page.goto(`${base}/#/merchant/points`);
    await page.getByRole('button', { name: /1小时算力.*39.00/ }).click();
    const dialog = page.getByRole('dialog', { name: '微信扫码充值' });
    await dialog.getByAltText('微信支付二维码').waitFor();
    assert.equal(await dialog.getByAltText('微信支付二维码').evaluate(img => img.naturalWidth), 240);
    await page.screenshot({ path: path.join(screenshots, 'merchant-payment-qr.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(screenshots, 'merchant-payment-qr-mobile.png'), fullPage: true });
    const order = s.h.db.prepare('SELECT order_no FROM recharge_order').get();
    assert.ok(order);
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    s.state.query = 'SUCCESS'; s.advance(6000);
    await s.h.app.pollRecharges();
    assert.equal(s.balance(), 60000);
    await page.reload();
    await page.locator('.orders .el-tag').filter({ hasText: '已到账' }).waitFor();
    await page.getByRole('heading', { name: '充值订单', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(screenshots, 'merchant-payment-paid-mobile.png'), fullPage: true });
    await page.getByRole('button', { name: '查看', exact: true }).click();
    await page.getByText('积分已到账', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(screenshots, 'merchant-payment-paid-dialog.png'), fullPage: true });
    await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1440, height: 1000 });
    // 压力数据只进入本次内存测试数据库。
    await s.inject('PUT', '/api/admin/points/config', s.admin, { rechargePackages: [{
      ...s.enabledPackage, name: '园区联合体与标准PRO团购算力预充值套餐（长名称显示验证）',
    }] });
    for (let i = 0; i < 22; i++) {
      const o = await s.create();
      assert.equal((await s.notify(s.notification(o.orderNo))).statusCode, 204);
    }
    await page.reload();
    await page.getByRole('heading', { name: '充值订单', exact: true }).scrollIntoViewIfNeeded();
    await page.locator('.orders').getByText('共 23 条', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(screenshots, 'merchant-orders-many.png'), fullPage: true });
    assert.equal(await page.locator('.orders .el-table__body tbody tr').count(), 20);
    await page.locator('.orders .btn-next').click();
    await page.waitForFunction(() => document.querySelectorAll('.orders .el-table__body tbody tr').length === 3);
    await page.screenshot({ path: path.join(screenshots, 'merchant-orders-page-two.png'), fullPage: true });
    assert.deepEqual(pageErrors, []);
    console.log('Browser payment flow: mock WeChat + real Fastify + SQLite ledger, QR/closed-window/paid/pagination passed');
  } finally {
    await context.close();
    await s.close();
  }
}
