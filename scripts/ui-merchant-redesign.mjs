import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { prepareMerchantUiFixtures } from './merchant-ui-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright');
const base = process.env.UI_BASE_URL || 'http://127.0.0.1:15173';
assert.equal(new URL(base).hostname, '127.0.0.1', '本脚本只允许操作隔离本地预览');
const credentialsPath = path.join(root, 'logs/preview-data/credentials.json');
const credentials = JSON.parse(fs.readFileSync(credentialsPath, 'utf8'));
const output = path.resolve(root, process.env.MERCHANT_UI_SCREENS || 'discuss/merchant-ui/screens');
fs.mkdirSync(output, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => {
  if (message.type() === 'error' && !message.text().startsWith('Failed to load resource:'))
    errors.push(message.text());
});
page.setDefaultTimeout(15000);
let fixtures;
let originalProfile;

async function capture(name) {
  await page.waitForFunction(() => [...document.querySelectorAll('.el-loading-mask')].every(element =>
    getComputedStyle(element).display === 'none' || getComputedStyle(element).visibility === 'hidden'));
  await page.waitForFunction(() => !document.querySelector('.el-message'));
  await page.screenshot({ path: path.join(output, name), fullPage: true, animations: 'disabled' });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `页面出现横向溢出：${name}`);
}

async function checkGlassTheme(primary) {
  const visual = await page.evaluate(() => {
    const html = getComputedStyle(document.documentElement);
    const aside = getComputedStyle(document.querySelector('.aside'));
    const menu = getComputedStyle(document.querySelector('.aside .el-menu-item.is-active'));
    const panel = document.querySelector('.overview-panel, .el-card');
    const panelStyle = panel ? getComputedStyle(panel) : null;
    return {
      primary: html.getPropertyValue('--el-color-primary').trim(),
      background: getComputedStyle(document.body).backgroundImage,
      blur: aside.backdropFilter,
      menuRadius: menu.borderRadius,
      panelRadius: panelStyle?.borderRadius,
      panelBlur: panelStyle?.backdropFilter,
    };
  });
  assert.equal(visual.primary, primary, '商家主题应继承原有苹果蓝');
  assert.notEqual(visual.background, 'none', '保留原有页面背景');
  assert.match(visual.blur, /blur\(/, '侧栏恢复毛玻璃');
  assert.equal(visual.menuRadius, '10px', '恢复圆角导航');
  if (visual.panelRadius) {
    assert.equal(visual.panelRadius, '20px', '恢复原有卡片圆角');
    assert.match(visual.panelBlur, /blur\(/, '卡片恢复毛玻璃');
  }
}

try {
  await page.goto(`${base}/#/merchant/login`);
  await page.getByLabel('用户名', { exact: true }).fill(credentials.merchant.username);
  await page.getByLabel('密码', { exact: true }).fill(credentials.merchant.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForURL('**/#/merchant/home');
  await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
  await page.locator('.overview-grid').waitFor();
  assert.equal(await page.getByRole('button', { name: '切换后台身份', exact: true }).count(), 0);
  assert.equal(await page.locator('.aside .el-menu > .el-menu-item').count(), 5);
  await checkGlassTheme('#0a84ff');
  await capture('overview-desktop.png');

  fixtures = prepareMerchantUiFixtures(root);
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.locator('.popular-list li').nth(2).waitFor();
  await capture('overview-populated-desktop.png');
  assert.equal(await page.locator('.overview-charts svg').count(), 2);
  assert.equal(await page.locator('.overview-charts svg .bar').count(), 7);

  await page.goto(`${base}/#/merchant/garments`);
  await page.locator('.catalog-workspace').waitFor();
  await page.waitForFunction(() => !document.querySelector('.catalog-content .el-loading-mask'));
  await page.locator('.catalog-nav').getByRole('button', { name: /女装/ }).click();
  assert.equal(await page.locator('.catalog-head h2').textContent(), '女装');
  await page.locator('.catalog-nav').getByRole('button', { name: /童装/ }).click();
  assert.equal(await page.locator('.catalog-head h2').textContent(), '童装');
  await page.locator('.catalog-nav').getByRole('button', { name: /男装/ }).click();
  assert.equal(await page.locator('.catalog-head h2').textContent(), '男装');
  assert.equal(await page.locator('.catalog-nav button[aria-pressed="true"]').count(), 1);
  await capture('garments-desktop.png');

  await page.goto(`${base}/#/merchant/stats`);
  await page.getByRole('button', { name: '导出 Excel' }).waitFor();
  await page.locator('.category-metrics').waitFor();
  await page.locator('.report-charts .chart-wrap').nth(1).waitFor();
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 Excel' }).click();
  const download = await downloadEvent;
  assert.equal(await download.failure(), null);
  assert.ok(download.suggestedFilename().endsWith('.xls'));
  const categories = page.locator('.category-metrics button');
  const target = categories.nth(1);
  await target.focus();
  await page.keyboard.press('Enter');
  assert.equal(await target.getAttribute('aria-pressed'), 'true');
  await page.getByRole('heading', { name: /明细$/ }).waitFor();
  await capture('stats-desktop.png');

  await page.goto(`${base}/#/merchant/redeem`);
  await page.getByLabel('核销短码', { exact: true }).waitFor();
  await page.getByLabel('核销短码', { exact: true }).fill(fixtures.code);
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await page.getByRole('button', { name: '确认核销', exact: true }).waitFor();
  await page.getByRole('button', { name: '确认核销', exact: true }).click();
  await page.getByRole('button', { name: '已核销', exact: true }).waitFor();
  await page.getByText(fixtures.code, { exact: true }).last().waitFor();
  await capture('redeem-desktop.png');

  await page.goto(`${base}/#/merchant/settings`);
  await page.getByRole('heading', { name: '账号与积分' }).waitFor();
  for (const label of ['修改昵称与店铺资料', '修改密码', '积分充值与流水', '留言反馈', '打赏作者', '帮助 / 联系我们'])
    await page.getByRole('button', { name: new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).waitFor();
  await capture('settings-desktop.png');

  await page.locator('.settings-theme .el-switch').click();
  assert.ok(await page.locator('html.merchant-console:not(.dark)').count());
  await capture('settings-light-desktop.png');
  for (const route of ['home', 'garments', 'stats']) {
    await page.goto(`${base}/#/merchant/${route}`);
    await page.locator('.main').waitFor();
    await page.waitForLoadState('networkidle');
    await checkGlassTheme('#0071e3');
    await capture(`${route}-light-desktop.png`);
  }
  await page.goto(`${base}/#/merchant/settings`);
  await page.locator('.settings-theme').waitFor();
  await page.locator('.settings-theme .el-switch').click();

  const profileResponse = await context.request.get(`${base}/api/merchant/profile`);
  originalProfile = (await profileResponse.json()).account;
  await page.getByRole('button', { name: '修改昵称与店铺资料' }).click();
  await page.getByLabel('昵称', { exact: true }).fill('商家资料验收昵称');
  await page.getByLabel('店铺位置', { exact: true }).fill('3F-A12 本地验收店铺');
  await page.getByRole('button', { name: '保存资料' }).click();
  await page.getByText('已保存', { exact: true }).waitFor();
  const savedProfile = (await (await context.request.get(`${base}/api/merchant/profile`)).json()).account;
  assert.equal(savedProfile.nickname, '商家资料验收昵称');
  assert.equal(savedProfile.merchant.shopLocation, '3F-A12 本地验收店铺');
  await capture('profile-desktop.png');
  assert.ok((await context.request.put(`${base}/api/merchant/profile`, { data: {
    nickname: originalProfile.nickname, shopLocation: originalProfile.merchant.shopLocation,
  } })).ok());
  originalProfile = undefined;
  for (const route of ['points', 'password', 'feedback', 'tip', 'contact']) {
    await page.goto(`${base}/#/merchant/${route}`);
    await page.getByRole('button', { name: '返回设置', exact: true }).waitFor();
    await page.getByRole('button', { name: '返回设置', exact: true }).click();
    await page.waitForURL('**/#/merchant/settings');
  }

  for (const width of [390, 320, 768, 1024]) {
    await page.setViewportSize({ width, height: 844 });
    for (const route of ['home', 'garments', 'stats', 'redeem', 'settings']) {
      await page.goto(`${base}/#/merchant/${route}`);
      await page.waitForLoadState('networkidle');
      if (width <= 768) {
        const topTargets = await page.locator('.nav-toggle, .switch-role, .logout').evaluateAll(elements =>
          elements.map(element => {
            const rect = element.getBoundingClientRect();
            return { width: rect.width, height: rect.height };
          }));
        assert.ok(topTargets.length >= 3, `${width}px 缺少移动端顶栏操作`);
        for (const target of topTargets)
          assert.ok(target.width >= 44 && target.height >= 44, `${width}px 顶栏操作小于 44px`);
        if (route === 'home') {
          const overviewTargets = await page.locator('.subscription-action, .panel-action, .todo-action')
            .evaluateAll(elements => elements.map(element => {
              const rect = element.getBoundingClientRect();
              return { width: rect.width, height: rect.height };
            }));
          assert.ok(overviewTargets.length >= 3, `${width}px 概览快捷操作缺失`);
          for (const target of overviewTargets)
            assert.ok(target.width >= 44 && target.height >= 44, `${width}px 概览快捷操作小于 44px`);
        }
      }
      await capture(`${route}-${width}.png`);
    }
    if (width <= 768) {
      await page.getByRole('button', { name: '打开菜单', exact: true }).click();
      await page.locator('#mobile-nav .el-menu-item').last().waitFor();
      assert.equal(await page.locator('#mobile-nav .el-menu-item').count(), 5);
      await capture(`menu-${width}.png`);
      await page.locator('#mobile-nav .el-menu-item').filter({ hasText: '账号概览' }).click();
      await page.waitForURL('**/#/merchant/home');
    }
  }

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route('**/api/merchant/stats?**', route => route.fulfill({
    status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'UNAVAILABLE', message: '统计暂不可用（验收注入）' } }),
  }));
  await page.goto(`${base}/#/merchant/settings`);
  await page.getByRole('heading', { name: '账号与积分' }).waitFor();
  await page.goto(`${base}/#/merchant/home`);
  await page.getByText('统计暂不可用（验收注入）', { exact: true }).waitFor();
  await capture('overview-error.png');
  await page.unroute('**/api/merchant/stats?**');

  await page.getByRole('button', { name: '退出', exact: true }).click();
  await page.waitForURL('**/#/merchant/login');
  assert.equal((await context.request.get(`${base}/api/auth/me`)).status(), 401);
  await page.getByRole('link', { name: '管理员登录', exact: true }).click();
  await page.waitForURL('**/#/admin/login');
  await page.getByLabel('管理员账号', { exact: true }).fill(credentials.admin.username);
  await page.getByLabel('登录口令', { exact: true }).fill(credentials.admin.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForURL('**/#/admin/**');
  await page.goto(`${base}/#/admin/stats`);
  await page.locator('.trend-charts').waitFor();
  assert.equal(await page.locator('.daily-tryon').count(), 0);
  assert.equal(await page.locator('html.merchant-console').count(), 0);
  await capture('admin-stats-unchanged.png');

  assert.deepEqual(errors, [], `页面异常：${errors.join('; ')}`);
  console.log(JSON.stringify({
    result: 'passed',
    screens: output,
    checks: ['五项商家导航及手机抽屉', '七日真实API统计、热门前三和图表', '性别分类筛选',
      '统计键盘切换、Excel导出', '真实快照查询与核销', '资料保存与设置子入口',
      '原有深浅毛玻璃主题、苹果蓝及圆角', '320/390/768/1024/1440px横向溢出', '错误状态（503注入）',
      '顶栏无身份下拉框、退出后登录管理员及统计布局', '浏览器页面异常'],
    pageErrors: errors,
  }));
} finally {
  if (originalProfile) {
    assert.ok((await context.request.put(`${base}/api/merchant/profile`, { data: {
      nickname: originalProfile.nickname, shopLocation: originalProfile.merchant.shopLocation,
    } })).ok(), '恢复预览商家资料失败');
  }
  fixtures?.cleanup();
  await browser.close();
}
