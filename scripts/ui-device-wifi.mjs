import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDeviceSettings, openFixture } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const browser = await chromium.launch({ headless: true });
const output = path.join(root, 'logs', 'device-wifi');
fs.mkdirSync(output, { recursive: true });

try {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const f = await openFixture(browser, root, base, viewport, { home: true });
    const { page, context } = f;
    try {
      await context.route('**/sl/admin/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>隔离商家后台</h1>' }));
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.evaluate(() => {
        window.wifiAudit = { scans: 0, reads: 0, connects: [], syncs: 0, mode: 'normal', connected: '' };
        window.addEventListener('shanshang:sync-request', () => { window.wifiAudit.syncs++; });
        window.MagicMirrorKiosk = {
          async listWifiNetworks() {
            const audit = window.wifiAudit;
            audit.scans++;
            if (audit.mode === 'scan-error') throw new Error('测试扫描失败');
            if (audit.mode === 'malformed') return { networks: [{ ssid: 123 }] };
            if (audit.mode === 'empty') return { networks: [] };
            if (audit.mode === 'late') return new Promise(resolve => { audit.resolveScan = resolve; });
            return { networks: [
              { ssid: '商场中文 Wi-Fi', security: 'wpa2', encryption: 'AES' },
              { ssid: '开放网络', security: 'open', encryption: 'AES' },
              { ssid: '<img src=x onerror=alert(1)>特别长的无线网络名称123456789', security: 'wpa3', encryption: 'AES' },
              { ssid: '暂不支持网络', security: 'owe', encryption: 'AES' },
            ] };
          },
          async getNetworkStatus() {
            const audit = window.wifiAudit;
            audit.reads++;
            return { connections: audit.connected ? [{ type: 'wifi', name: audit.connected }]
              : [{ type: 'ethernet', name: '有线网络' }] };
          },
          async connectWifi(input) {
            const audit = window.wifiAudit;
            audit.connects.push({ ssid: input.ssid, passwordLength: input.password.length });
            if (audit.mode === 'connect-error') return { started: false, message: '测试连接失败' };
            return { started: true };
          },
        };
      });
      const toolbarTops = await page.locator('.demo-home-tools button').evaluateAll(nodes =>
        nodes.map(node => node.getBoundingClientRect().top));
      assert.ok(Math.max(...toolbarTops) - Math.min(...toolbarTops) < 2, '首页功能入口排列在同一行');
      await openDeviceSettings(page);
      const settings = page.getByRole('dialog', { name: '设备设置', exact: true });
      await settings.getByRole('button', { name: 'Wi-Fi 网络', exact: true }).waitFor();
      await page.screenshot({ path: path.join(output, `settings-${viewport.width}.png`) });
      await page.getByRole('button', { name: 'Wi-Fi 网络', exact: true }).click();
      assert.equal(await settings.isVisible(), false, '进入网络管理应关闭设置层');
      const dialog = page.getByRole('dialog', { name: 'Wi-Fi 网络', exact: true });
      const status = dialog.locator('.device-wifi-status');
      const scan = dialog.getByRole('button', { name: '重新搜索', exact: true });
      await dialog.getByRole('button', { name: /商场中文/ }).waitFor();
      assert.match(await dialog.locator('.device-wifi-current').innerText(), /有线网络/);
      assert.equal(await dialog.locator('img').count(), 0, 'SSID作为纯文本渲染');
      await dialog.getByRole('button', { name: /暂不支持网络/ }).click();
      assert.match(await status.innerText(), /暂不支持/);
      await dialog.getByRole('button', { name: /商场中文/ }).click();
      const password = dialog.getByLabel('Wi-Fi 密码', { exact: true });
      const connect = dialog.getByRole('button', { name: '连接', exact: true });
      await password.fill('short');
      await connect.click();
      assert.equal(await page.evaluate(() => window.wifiAudit.connects.length), 0);
      assert.match(await status.innerText(), /8 至 63/);
      await password.fill('fixture-password');
      await dialog.getByLabel('显示密码').check();
      assert.equal(await password.getAttribute('type'), 'text');
      await connect.click();
      await page.waitForFunction(() => window.wifiAudit.connects.length === 1);
      assert.equal(await password.inputValue(), '');
      assert.equal(await password.getAttribute('type'), 'password');
      assert.equal(await connect.isDisabled(), true);
      assert.equal(await scan.isDisabled(), true);
      assert.match(await status.innerText(), /正在连接/);
      await page.evaluate(() => { window.wifiAudit.connected = '商场中文 Wi-Fi'; });
      await page.clock.runFor(2200);
      await page.waitForFunction(() => document.querySelector('.device-wifi-status')?.textContent === '已连接“商场中文 Wi-Fi”');
      assert.equal(await connect.isEnabled(), true);
      assert.ok(await page.evaluate(() => window.wifiAudit.syncs > 0));
      await page.evaluate(() => { window.wifiAudit.connected = ''; window.wifiAudit.mode = 'normal'; });
      await scan.click();
      await dialog.getByRole('button', { name: /开放网络/ }).click();
      assert.equal(await password.isVisible(), false);
      await connect.click();
      await page.waitForFunction(() => window.wifiAudit.connects.length === 2);
      assert.equal(await page.evaluate(() => window.wifiAudit.connects[1].passwordLength), 0);
      await page.clock.runFor(33_000);
      await page.waitForFunction(() => document.querySelector('.device-wifi-status')?.textContent?.startsWith('尚未连接'));
      assert.equal(await connect.isEnabled(), true);
      await page.evaluate(() => { window.wifiAudit.mode = 'connect-error'; });
      await connect.click();
      await page.waitForFunction(() => document.querySelector('.device-wifi-status')?.textContent === '测试连接失败');
      for (const mode of ['scan-error', 'malformed', 'empty', 'normal']) {
        await page.evaluate(value => { window.wifiAudit.mode = value; }, mode);
        await scan.click();
        await page.waitForFunction(() => !document.querySelector('.device-wifi .glass-modal-body > button').disabled);
        const message = await status.innerText();
        if (mode === 'scan-error') assert.match(message, /测试扫描失败/);
        if (mode === 'malformed') assert.match(message, /信息无效/);
        if (mode === 'empty') assert.match(message, /未发现/);
      }
      await dialog.getByRole('button', { name: /特别长/ }).click();
      const overflow = await dialog.evaluate(element => [...element.querySelectorAll('.device-wifi-network, input:not([type=checkbox])')]
        .some(item => item.getBoundingClientRect().right > innerWidth || item.scrollWidth > item.clientWidth + 2));
      assert.equal(overflow, false, '长SSID和密码框不能横向溢出');
      await page.screenshot({ path: path.join(output, `wifi-${viewport.width}.png`) });
      await page.evaluate(() => { window.wifiAudit.mode = 'late'; });
      await scan.click();
      await page.waitForFunction(() => Boolean(window.wifiAudit.resolveScan));
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      await page.evaluate(() => { window.wifiAudit.resolveScan({ networks: [] }); });
      await openDeviceSettings(page);
      await page.getByRole('button', { name: 'Wi-Fi 网络', exact: true }).click();
      await page.evaluate(() => { window.wifiAudit.resolveScan({ networks: [] }); });
      await page.waitForFunction(() => document.querySelector('.device-wifi-status')?.textContent?.startsWith('未发现'));
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      await page.evaluate(() => { delete window.MagicMirrorKiosk; });
      await openDeviceSettings(page);
      await page.getByRole('button', { name: 'Wi-Fi 网络', exact: true }).click();
      assert.match(await status.innerText(), /Windows 广告机客户端/);
      assert.equal(await scan.isDisabled(), true);
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      await openDeviceSettings(page);
      await settings.getByRole('button', { name: '后台管理', exact: true }).click();
      assert.equal(await page.locator('.device-wifi').count(), 0, '离开首页清理网络弹层');
      assert.equal(await page.getByRole('button', { name: 'Wi-Fi 网络', exact: true }).count(), 0, '后台不再保留重复入口');
      assert.deepEqual(errors, []);
      console.log(`PASS ${viewport.width}: 设置内网络入口、中文扫描、纯文本SSID、密码校验/清理、开放网络、连接状态确认、超时、失败重试、迟到隔离及离页释放；本机接口模拟，未切换网络`);
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
