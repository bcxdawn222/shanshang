import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDeviceSettings, openFixture, sizes } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const browser = await chromium.launch({ headless: true });
const results = [];
const output = path.join(root, 'logs', 'device-controls');
fs.mkdirSync(output, { recursive: true });

async function extraTouchClick(locator) {
  await locator.evaluate(element => {
    element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 2, pointerType: 'touch' }));
    element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 2, pointerType: 'touch' }));
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  });
}

try {
  const selected = process.env.DEVICE_CONTROLS_CASE;
  if (selected === 'framing') await import('./ui-camera-framing.mjs');
  if (selected === 'live-preview') {
    for (const viewport of [sizes[0], sizes[3]]) {
      const f = await openFixture(browser, root, base, viewport, { touch: true });
      try {
        const p = f.page;
        await p.evaluate(() => { window.sdkAudit.freezeResult = true; });
        await p.locator('.garment-try').first().tap();
        await p.waitForFunction(() => window.sdkAudit.connections === 1);
        const local = p.locator('.tryon-local video');
        const initialFrame = await local.evaluate(video => video.getVideoPlaybackQuality().totalVideoFrames);
        await p.evaluate(() => window.sdkAudit.frames.at(-1)());
        await p.evaluate(async () => {
          for (let frame = 0; frame < 2; frame++) {
            window.sdkAudit.pushResultFrame();
            await new Promise(resolve => setTimeout(resolve, 320));
          }
        });
        assert.equal(await p.locator('.remote-ready').count(), 0, '云端只返回一帧时不能遮住正在动的本地预览');
        assert.equal(await local.isVisible(), true);
        assert.ok(await local.evaluate(video => video.getVideoPlaybackQuality().totalVideoFrames) > initialFrame);
        await p.evaluate(() => { window.sdkAudit.freezeResult = false; });
        await p.locator('.remote-ready').waitFor();
        assert.deepEqual(f.audit.errors, []);
        console.log(`PASS ${viewport.width}: 单帧停顿期间原始预览持续更新，远端连续出帧后接管`);
      } finally { await f.context.close(); }
    }
  }
  if (selected === 'timing') {
    for (const viewport of [sizes[0], sizes[3]]) {
      const f = await openFixture(browser, root, base, viewport, { home: true, touch: true });
      try {
        const p = f.page;
        await openDeviceSettings(p, { touch: true });
        await p.getByRole('button', { name: '时长设置', exact: true }).tap();
        const input = p.getByRole('textbox', { name: '每次试穿（秒）' });
        const role = p.getByRole('spinbutton', { name: '角色体验（秒）' });
        const save = p.getByRole('button', { name: '保存', exact: true });
        assert.equal(await input.inputValue(), '40');
        assert.equal(await role.inputValue({ timeout: 2000 }), '20');
        for (const invalid of ['41', '0', '3.5', '']) {
          await input.fill(invalid);
          await save.tap();
          await p.getByText('请输入 1～40 之间的整数').waitFor();
        }
        await input.fill('7');
        for (const invalid of ['0', '61', '3.5', '']) {
          await role.fill(invalid);
          await save.tap();
          await p.getByText('角色体验请输入 1～60 之间的整数').waitFor();
        }
        await role.fill('11');
        await p.screenshot({ path: path.join(output, `duration-${viewport.width}.png`) });
        await save.tap();
        await p.reload();
        await openDeviceSettings(p, { touch: true });
        await p.getByRole('button', { name: '时长设置', exact: true }).tap();
        assert.equal(await input.inputValue(), '7', '刷新后保留已保存的整数秒');
        assert.equal(await role.inputValue(), '11', '刷新后独立保存角色体验时长');
        await p.getByRole('dialog', { name: '试穿时长' }).getByRole('button', { name: '关闭' }).tap();
        await p.getByRole('dialog', { name: '设备设置' }).getByRole('button', { name: '关闭', exact: true }).tap();
        await p.getByRole('button', { name: '流行男装', exact: true }).tap();
        await p.locator('.garment-add').nth(1).tap();
        await p.locator('.garment-add').nth(2).tap();
        await p.locator('.garment-try').first().tap();
        const qr = p.locator('.badge-qr');
        const end = p.locator('.tryon-end');
        const count = p.locator('.tryon-wardrobe-title');
        const showFrame = async connections => {
          await p.waitForFunction(n => window.sdkAudit.connections === n, connections);
          await p.evaluate(() => window.sdkAudit.frames.at(-1)());
          await p.waitForFunction(() => document.querySelector('.remote-ready .tryon-remote video')?.readyState >= 2);
        };
        await showFrame(1);
        assert.equal(await qr.isDisabled(), true);
        assert.match(await p.locator('.tryon-remaining').innerText(), /^00:0[67]$/);
        await p.getByRole('button', { name: '移出第 2 件服饰' }).tap();
        assert.equal(await count.innerText(), '闪裳列表 2 件');
        assert.equal(await p.evaluate(() => window.sdkAudit.disconnects), 0);
        await end.tap();
        assert.equal(await qr.isEnabled(), true);
        assert.equal(f.audit.upload, null, '试穿结束尚未确认，未上传');
        await qr.tap();
        await p.getByRole('button', { name: '确认', exact: true }).tap();
        await p.getByRole('dialog', { name: '微信扫码保存试穿照片' }).waitFor();
        assert.equal(await p.locator('.snap-id').innerText(), '编号 #101');
        assert.ok(f.audit.upload?.length);
        await p.getByRole('dialog', { name: '微信扫码保存试穿照片' }).getByRole('button', { name: '关闭', exact: true }).last().tap();
        await qr.tap();
        await p.locator('.snap-id').waitFor();
        assert.equal(f.audit.reservations, 1, '同轮重复打开复用同一张券');
        await p.getByRole('dialog', { name: '微信扫码保存试穿照片' }).getByRole('button', { name: '关闭', exact: true }).last().tap();
        await p.locator('.tryon-thumb').last().tap();
        assert.equal(await qr.isDisabled(), true);
        await showFrame(2);
        await p.clock.runFor(7500);
        assert.equal(await p.locator('.tryon-remaining').innerText(), '00:00');
        assert.equal(await qr.isEnabled(), true, '自动结束后可以领券');
        await p.locator('.tryon-thumb').first().tap();
        await showFrame(3);
        await p.getByRole('button', { name: '移出第 1 件服饰' }).tap();
        assert.equal(await count.innerText(), '闪裳列表 1 件');
        assert.equal(await qr.isDisabled(), true);
        await p.waitForFunction(() => window.sdkAudit.disconnects === 3);
        await p.getByRole('button', { name: '清空列表' }).tap();
        assert.equal(await count.innerText(), '闪裳列表 0 件');
        await p.locator('.tryon-back').tap();
        assert.equal(await p.getByRole('button', { name: '移出列表', exact: true }).count(), 0);
        assert.deepEqual(f.audit.errors, []);
        assert.deepEqual(f.audit.unexpected, []);
        console.log(`PASS ${viewport.width}: 时长校验和刷新保存、手动/自动结束领券、试穿中移除与清理衣柜`);
      } finally { await f.context.close(); }
    }
  }
  if (selected === 'ads') {
    for (const viewport of [sizes[0], sizes[3]]) {
      const f = await openFixture(browser, root, base, viewport, { home: true, touch: true });
      try {
        const p = f.page;
        const options = p.getByRole('dialog', { name: '广告轮播设置' });
        const enable = options.getByRole('checkbox', { name: '开启空闲自动轮播' });
        const wait = options.getByRole('textbox', { name: '无操作等待时长（秒）' });
        const save = options.getByRole('button', { name: '保存' });
        const open = async () => {
          await openDeviceSettings(p, { touch: true });
          await p.getByRole('button', { name: '广告轮播设置', exact: true }).tap();
        };
        await open();
        assert.equal(await enable.isChecked(), true);
        await wait.fill('0');
        await save.tap();
        await options.getByRole('alert').getByText('请输入 1～3600 之间的整数').waitFor();
        await wait.fill('5');
        await save.tap();
        await p.clock.runFor(2800);
        await p.locator('.demo-home').dispatchEvent('pointerdown');
        await p.clock.runFor(2800);
        assert.equal(await p.locator('.player').count(), 0, '操作后重新计时');
        await p.clock.runFor(2400);
        await p.locator('.player').waitFor();
        await p.getByRole('button', { name: '触摸屏幕，开始实时试穿' }).tap();
        await p.locator('.demo-home').waitFor();
        await open();
        assert.equal(await wait.inputValue(), '5');
        await enable.uncheck();
        assert.equal(await wait.isDisabled(), true);
        await save.tap();
        await p.reload();
        await p.locator('.demo-home').waitFor();
        await p.clock.fastForward(600_000);
        assert.equal(await p.locator('.player').count(), 0, '关闭开关刷新后仍不轮播');
        assert.deepEqual(f.audit.errors, []);
        assert.deepEqual(f.audit.unexpected, []);
        console.log(`PASS ${viewport.width}: 广告待机秒数、触摸重新计时、触摸退出、关闭选项刷新后生效`);
      } finally { await f.context.close(); }
    }
  }
  if (!selected || selected === 'wardrobe') {
    for (const viewport of [sizes[0], sizes[3]]) {
      const f = await openFixture(browser, root, base, viewport, { home: true, touch: true });
      try {
        const p = f.page;
        await p.getByRole('button', { name: '流行男装', exact: true }).tap();
        const card = p.locator('.garment-card').first();
        await card.waitFor();
        assert.equal(await p.locator('.garment-title').count(), 0);
        await card.locator('.garment-try').tap();
        const rail = p.locator('.tryon-rail');
        const thumb = rail.locator('.tryon-thumb');
        await thumb.waitFor();
        const image = thumb.locator('img');
        await p.waitForFunction(() => document.querySelector('.tryon-thumb img')?.naturalWidth > 0);
        const [railBox, thumbBox, imageBox] = await Promise.all([rail.boundingBox(), thumb.boundingBox(), image.boundingBox()]);
        assert.ok(Math.abs(railBox.y - thumbBox.y) <= 2, '单件衣服紧接试衣柜标题排列');
        assert.ok(thumbBox.height <= thumbBox.width * 1.6, '单件衣服不能填满剩余侧栏');
        assert.ok(Math.abs(thumbBox.y - imageBox.y) <= 3, '图片贴在缩略卡片顶部');
        assert.equal(await image.evaluate(el => getComputedStyle(el).objectPosition), '50% 0%');
        assert.equal((await thumb.innerText()).trim(), '');
        assert.equal(await image.getAttribute('alt'), '');
        await p.screenshot({ path: path.join(output, `single-wardrobe-${viewport.width}.png`) });
        await p.locator('.tryon-back').tap();
        await card.waitFor();
        assert.equal(await card.locator('img').getAttribute('alt'), '', '图片加载失败时也不显示文件名');
        assert.deepEqual(f.audit.errors, []); assert.deepEqual(f.audit.unexpected, []);
        console.log(`PASS ${viewport.width}: 单件试衣柜贴顶、图片完整、不显示文件名`);
      } finally { await f.context.close(); }
    }
  }
  if (!selected || selected === 'navigation') {
    for (const viewport of [sizes[0], sizes[3]]) {
      const f = await openFixture(browser, root, base, viewport, { touch: true });
      try {
        const p = f.page;
        await extraTouchClick(p.locator('.garment-card').first());
        await p.waitForFunction(() => window.sdkAudit.connections > 0);
        await p.evaluate(() => window.sdkAudit.frames.at(-1)());
        await p.locator('.remote-ready').waitFor();
        assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1,
          '一次触摸及其补发click只能打开一次摄像头，不能重复入栈');
        await p.clock.runFor(1000);
        await p.getByRole('button', { name: '返回', exact: true }).press('Enter');
        assert.equal(await p.locator('.workspace-catalog').isVisible(), true, '返回只恢复当前工作区目录，不重复入栈');
        await p.locator('.garment-grid').waitFor();
        await p.clock.runFor(16000);
        assert.equal(await p.locator('.remote-ready').count(), 0, '返回后不重新生成另一层试穿');
        assert.equal(await p.evaluate(() => window.sdkAudit.connections), 1, '一次触摸只创建一次试穿');
        assert.equal(await p.evaluate(() => window.sdkAudit.disconnects), 1);
        assert.equal(await p.evaluate(() => window.cameraAudit.streams.every(stream => stream.getTracks().every(track => track.readyState === 'live'))), true, '回目录保留原始流');
        // 正常触屏和键盘仍可在退出后再次主动进入。
        await p.locator('.garment-card').first().tap();
        await p.waitForFunction(() => window.sdkAudit.connections === 2);
        await p.getByRole('button', { name: '返回', exact: true }).focus();
        await p.keyboard.press('Enter');
        await p.locator('.garment-grid').waitFor();
        assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1, '再次主动试穿仍使用同一原始相机');
        await p.getByRole('button', { name: '返回首页', exact: true }).tap();
        await p.waitForFunction(() => window.cameraAudit.streams.every(stream => stream.getTracks().every(t => t.readyState === 'ended')));
        assert.deepEqual(f.audit.errors, []); assert.deepEqual(f.audit.unexpected, []);
        results.push({ scenario: 'touch-extra-click-and-return', viewport, passed: true });
        console.log(`PASS ${viewport.width}: 补发click不重复试穿、回目录复用相机、退出释放、触摸及键盘可重新操作`);
      } finally { await f.context.close(); }
    }
  }
  if (!selected || selected === 'settings') {
    for (const mode of ['browser', 'client', 'failure', 'restart']) {
      const f = await openFixture(browser, root, base, sizes[3], { home: true, touch: true });
      try {
        const p = f.page;
        if (mode !== 'browser') await p.evaluate(fail => {
          window.shutdownCalls = 0;
          window.MagicMirrorKiosk = {
            shutdownWindowsComputer: async () => {
              window.shutdownCalls++;
              if (fail) throw new Error('隔离测试：系统拒绝关机');
              return { shutdown: true };
            },
          };
        }, mode === 'failure');
        if (mode === 'restart') await p.evaluate(() => {
          window.restartCalls = 0;
          window.MagicMirrorKiosk.restartWindowsComputer = async () => {
            window.restartCalls++;
            return { restart: true };
          };
        });
        await openDeviceSettings(p, { touch: true });
        const settings = p.getByRole('dialog', { name: '设备设置', exact: true });
        await settings.waitFor();
        assert.equal(await settings.getByRole('button', { name: '后台管理', exact: true }).count(), 1);
        const shutdown = settings.getByRole('button', { name: '关闭设备', exact: true });
        const restart = settings.getByRole('button', { name: '重启设备', exact: true });
        assert.equal(await restart.isEnabled(), mode === 'restart');
        if (mode === 'restart') {
          await restart.tap();
          const confirmation = p.getByRole('dialog', { name: '重启设备确认', exact: true });
          await confirmation.getByRole('button', { name: '取消', exact: true }).tap();
          assert.equal(await p.evaluate(() => window.restartCalls), 0);
          await restart.tap();
          await confirmation.getByRole('button', { name: '确认重启', exact: true }).tap();
          await confirmation.getByText('重启指令已发送', { exact: true }).waitFor();
          assert.equal(await p.evaluate(() => window.restartCalls), 1);
          await confirmation.getByRole('button', { name: '关闭', exact: true }).tap();
        } else if (mode === 'browser') {
          assert.equal(await shutdown.isDisabled(), true);
          await settings.getByText('关机需要使用 Windows 广告机客户端', { exact: true }).waitFor();
          await Promise.all([
            p.waitForEvent('framenavigated', frame => frame === p.mainFrame()),
            settings.getByRole('button', { name: '刷新页面', exact: true }).tap({ timeout: 2500 }),
          ]);
          await openDeviceSettings(p, { touch: true });
        } else {
          await shutdown.tap();
          const confirmation = p.getByRole('dialog', { name: '关闭设备确认', exact: true });
          await confirmation.waitFor();
          assert.equal(await p.evaluate(() => window.shutdownCalls), 0);
          await confirmation.getByRole('button', { name: '取消', exact: true }).tap();
          assert.equal(await p.evaluate(() => window.shutdownCalls), 0);
          await shutdown.tap();
          await extraTouchClick(confirmation.getByRole('button', { name: '确认关机', exact: true }));
          await p.waitForFunction(() => window.shutdownCalls === 1);
          if (mode === 'failure') {
            await confirmation.getByRole('alert').filter({ hasText: '系统拒绝关机' }).waitFor();
            assert.equal(await confirmation.getByRole('button', { name: '确认关机', exact: true }).isDisabled(), false);
            await confirmation.getByRole('button', { name: '取消', exact: true }).tap();
          } else {
            await confirmation.getByText('关机指令已发送', { exact: true }).waitFor();
            assert.equal(await confirmation.getByRole('button', { name: '确认关机', exact: true }).isDisabled(), true);
            await confirmation.getByRole('button', { name: '关闭', exact: true }).tap();
          }
        }
        assert.equal(await settings.isVisible(), true, '关闭确认层的触摸不能穿透关闭设备设置');
        await p.screenshot({ path: path.join(output, `settings-${mode}.png`) });
        await settings.getByRole('button', { name: '后台管理', exact: true }).tap();
        await p.locator('.device-admin-frame').waitFor();
        await p.getByRole('button', { name: '返回首页', exact: true }).tap();
        await p.getByRole('heading', { name: '随心穿搭', exact: true }).waitFor();
        assert.equal(await p.getByRole('dialog').count(), 0, '返回首页不保留旧设置层');
        assert.deepEqual(f.audit.errors, []); assert.deepEqual(f.audit.unexpected, []);
        results.push({ scenario: `settings-${mode}`, passed: true });
        console.log(`PASS ${mode}: 设置、关机二次确认/取消/单次请求/错误提示、后台及返回；没有真实关机`);
      } finally { await f.context.close(); }
    }
  }
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(results, null, 2));
} finally { await browser.close(); }
