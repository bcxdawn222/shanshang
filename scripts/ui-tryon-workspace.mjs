import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDeviceSettings, openFixture, sizes } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const output = path.join(root, 'logs', 'tryon-workspace');
fs.mkdirSync(output, { recursive: true });
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const browser = await chromium.launch({ headless: true });
const results = [];
try {
  for (const viewport of sizes) {
    const f = await openFixture(browser, root, base, viewport, { home: true, touch: true });
    const p = f.page;
    let keys = 0;
    p.on('request', req => { if (req.url().endsWith('/api/device/xmax-key')) keys++; });
    try {
      assert.equal(await p.locator('.demo-home-tools > button').count(), 1);
      assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 0, '首页不采集');
      await p.getByRole('button', { name: '流行男装', exact: true }).tap();
      await p.locator('.garment-card').first().waitFor();
      assert.equal(await p.locator('video[aria-label="原始摄像头"]').count(), 1,
        '进入选衣页就挂载本地实时相机，而不是等立即试穿才打开');
      assert.equal(await p.locator('.tryon-camera-starting').count(), 0, '不再显示相机启动图标和正常启动提示');
      const stageBefore = await p.locator('.tryon-stage').boundingBox();
      assert.deepEqual(stageBefore, { x: 0, y: 0, width: viewport.width, height: viewport.height },
        '相机始终是视口背景，不得并排缩成半屏小画面');
      const catalogBounds = await p.locator('.workspace-catalog').boundingBox();
      assert.ok(catalogBounds.width >= viewport.width - 40, '整页选衣，不做右侧半屏目录');
      await p.locator('.camera-ready').waitFor();
      assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1);
      assert.equal(keys, 0, '本地选衣不申请生成凭证');
      assert.equal(await p.evaluate(() => window.sdkAudit.connections), 0);
      await p.evaluate(() => { window.originalPreview = document.querySelector('.tryon-local video'); });
      const brands = p.getByRole('button', { name: '全部品牌', exact: true });
      assert.equal(await brands.getAttribute('aria-expanded'), 'false');
      await brands.tap();
      await p.getByRole('button', { name: '测试品牌', exact: true }).tap();
      assert.equal(await p.locator('.workspace-brands').isVisible(), false);
      await p.getByRole('button', { name: '流行女装', exact: true }).click();
      await p.getByText('暂无符合条件的服饰', { exact: true }).waitFor();
      assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1, '空筛选不重开相机');
      await p.getByRole('button', { name: '流行男装', exact: true }).click();
      assert.equal(await p.locator('.tryon-local video').evaluate(v => getComputedStyle(v).objectFit), 'cover', '原始画面等比铺满，不缩成居中小窗');
      await p.screenshot({ path: path.join(output, `catalog-${viewport.width}.png`) });
      await p.evaluate(() => { window.catalogImage = document.querySelector('.workspace-catalog .garment-img'); });
      for (let i = 0; i < 6; i++) await p.locator('.workspace-add').nth(i).click();
      assert.equal(await p.evaluate(() => document.querySelector('.workspace-catalog .garment-img') === window.catalogImage), true,
        '加入试衣柜只更新按钮，不重建图片列表或重复记录曝光');
      assert.equal(await p.locator('.workspace-add').first().textContent(), '已加入');
      await p.locator('.workspace-add').first().click();
      assert.equal(await p.locator('.tryon-thumb').count(), 6, '重复加入不增加数量');
      await p.locator('.workspace-add').nth(6).click();
      await p.getByText('试衣柜最多6件，请先移除一件', { exact: true }).waitFor();
      assert.equal(await p.locator('.tryon-thumb').count(), 6);
      assert.equal(await p.getByText('null', { exact: true }).count(), 0, '空占位不能渲染为可见文字');
      assert.equal(keys, 0, '加入试衣柜不生成');
      await p.clock.runFor(3000);
      await p.locator('.workspace-try').first().click();
      await p.waitForFunction(() => window.sdkAudit.connections === 1);
      assert.equal(await p.evaluate(() => window.sdkAudit.diagnosticView.options.videoContentMode), 'fill',
        '真实SDK同样等比铺满，不额外缩小');
      assert.deepEqual(await p.locator('.tryon-stage').boundingBox(), stageBefore, '试穿前后视频容器不改大小');
      assert.equal(await p.evaluate(() => document.querySelector('.tryon-local video') === window.originalPreview), true);
      assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1);
      assert.equal(await p.locator('.workspace-catalog').isVisible(), false);
      assert.equal(await p.locator('.badge-qr').isDisabled(), true, '原始画面不能作为生成成功');
      await p.evaluate(() => window.sdkAudit.frames.at(-1)());
      await p.waitForFunction(() => !document.querySelector('.badge-qr').disabled);
      await p.evaluate(() => { window.originalRemote = document.querySelector('.tryon-remote video'); });
      await p.locator('.tryon-thumb').nth(1).click();
      await p.waitForFunction(() => window.sdkAudit.options.length >= 2);
      assert.equal(await p.evaluate(() => document.querySelector('.tryon-remote video') === window.originalRemote), true);
      assert.equal(await p.evaluate(() => window.sdkAudit.connections), 1, '柜内换衣复用生成任务');
      assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1);
      assert.equal(await p.getByRole('button', { name: '时长设置', exact: true }).count(), 0);
      assert.equal(await p.locator('.tryon-commands .tryon-framing-open').count(), 0);
      await p.screenshot({ path: path.join(output, `tryon-${viewport.width}.png`) });
      await p.getByRole('button', { name: '结束试穿', exact: true }).click();
      await p.waitForFunction(() => window.sdkAudit.disconnects === 1);
      assert.equal(await p.locator('.remote-ready').count(), 0);
      assert.equal(await p.evaluate(() => window.originalPreview.srcObject.getVideoTracks()[0].readyState), 'live');
      await p.getByRole('button', { name: '继续选衣', exact: true }).click();
      await p.locator('.workspace-catalog').waitFor();
      assert.equal(await p.getByRole('button', { name: '测试品牌', exact: true }).getAttribute('aria-expanded'), 'false');
      await p.getByRole('button', { name: '收起选衣', exact: true }).click();
      await p.getByRole('button', { name: '移除服饰', exact: false }).first().click();
      assert.equal(await p.locator('.tryon-thumb').count(), 5);
      await p.getByRole('button', { name: '返回首页', exact: true }).click();
      const settings = await openDeviceSettings(p, { touch: true });
      await settings.getByRole('button', { name: '时长设置', exact: true }).click();
      await p.getByRole('dialog', { name: '试穿时长', exact: true }).getByText('最长 1 分钟', { exact: true }).waitFor();
      await p.getByRole('dialog', { name: '试穿时长', exact: true }).getByRole('button', { name: '保存', exact: true }).click();
      await settings.getByRole('button', { name: '关闭', exact: true }).click();
      await p.waitForFunction(() => window.cameraAudit.streams.every(s => s.getTracks().every(t => t.readyState === 'ended')));
      assert.equal(await p.locator('.tryon-local video').count(), 0);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.deepEqual(f.audit.errors, []); assert.deepEqual(f.audit.unexpected, []);
      results.push({ viewport, passed: true, captureCount: 1, clothingContentVerified: false });
      console.log(`PASS ${viewport.width}: 先预览、折叠品牌、六件上限、同相机同任务换衣、设置迁移、退出释放；云SDK隔离模拟`);
    } catch (error) {
      console.log('工作区诊断', await p.evaluate(() => ({
        text: document.querySelector('.tryon-workspace')?.innerText, camera: window.cameraAudit.requests,
        sdk: { connections: window.sdkAudit.connections, sets: window.sdkAudit.options.length }, errors: window.sdkAudit.errors,
      })));
      await p.screenshot({ path: path.join(output, `failed-${viewport.width}.png`) });
      throw error;
    } finally { await f.context.close(); }
  }
  for (const scenario of ['key-failure', 'timing', 'hidden', 'slow-catalog']) {
    const f = await openFixture(browser, root, base, sizes[3], { home: true,
      delayGarments: scenario === 'slow-catalog', maximum: scenario === 'timing' ? 30 : 1 });
    const p = f.page;
    try {
      await p.getByRole('button', { name: '流行男装', exact: true }).click();
      await p.locator('.camera-ready').waitFor();
      if (scenario === 'slow-catalog') {
        assert.equal(await p.locator('.garment-card').count(), 0, '目录仍挂起，相机已经显示');
        assert.ok(f.audit.releaseGarments.length > 0);
        f.audit.holdGarments = false;
        f.audit.releaseGarments.forEach(resolve => resolve());
        await p.locator('.garment-card').first().waitFor();
      } else if (scenario === 'hidden') {
        await p.evaluate(() => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
          document.dispatchEvent(new Event('visibilitychange'));
        });
        await p.waitForFunction(() => window.cameraAudit.streams.every(s => s.getTracks().every(t => t.readyState === 'ended')));
        assert.equal(await p.locator('.tryon').count(), 0, '隐藏整个工作区释放原始相机');
      } else {
        await p.locator('.workspace-add').nth(1).click();
        if (scenario === 'key-failure') await p.route('**/api/device/xmax-key', route => route.fulfill({
          status: 503, json: { error: { code: 'NOT_CONFIGURED', message: '隔离测试：服务未配置' } },
        }));
        await p.locator('.workspace-try').first().click();
        if (scenario === 'key-failure') {
          await p.getByText('隔离测试：服务未配置', { exact: true }).waitFor();
          assert.equal(await p.evaluate(() => window.sdkAudit.connections), 0);
          assert.equal(await p.locator('.tryon-local video').evaluate(v => v.srcObject.getTracks()[0].readyState), 'live');
          assert.equal(await p.locator('.badge-qr').isDisabled(), true);
        } else {
          await p.waitForFunction(() => window.sdkAudit.connections === 1);
          await p.clock.runFor(10_000);
          assert.equal(await p.locator('.tryon-remaining').textContent(), '01:00', '原始预览和等待不开始计时');
          await p.evaluate(() => window.sdkAudit.frames[0]());
          await p.waitForFunction(() => !document.querySelector('.badge-qr').disabled);
          await p.clock.runFor(10_250);
          await p.locator('.tryon-thumb').first().click();
          await p.waitForFunction(() => window.sdkAudit.options.length === 2);
          assert.equal(await p.locator('.tryon-remaining').textContent(), '00:50', '换衣不延长时长');
          await p.clock.runFor(50_100);
          await p.waitForFunction(() => window.sdkAudit.disconnects === 1);
          assert.equal(await p.locator('.badge-qr').isDisabled(), true);
          assert.equal(await p.locator('.tryon-local video').evaluate(v => v.srcObject.getTracks()[0].readyState), 'live');
          await p.locator('.tryon-thumb').first().click();
          await p.waitForFunction(() => window.sdkAudit.connections === 2);
          assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1, '到时后主动再试不重开原始相机');
        }
      }
      await p.getByRole('button', { name: '返回首页', exact: true }).count().then(async count => {
        if (count) await p.getByRole('button', { name: '返回首页', exact: true }).click();
      });
      assert.deepEqual(f.audit.errors, []); assert.deepEqual(f.audit.unexpected, []);
      console.log(`PASS ${scenario}: 真实状态与生命周期专项；没有调用付费上游`);
    } finally { await f.context.close(); }
  }
  for (const landscape of [false, true]) {
    const f = await openFixture(browser, root, base, sizes[0], { home: true, landscape, mode: 'early' });
    const p = f.page;
    try {
      await p.getByRole('button', { name: '流行男装', exact: true }).click();
      await p.locator('.workspace-try').first().click();
      await p.waitForFunction(() => !document.querySelector('.badge-qr').disabled);
      assert.equal(await p.locator('.tryon-remote video').evaluate(video => getComputedStyle(video).objectFit), 'cover');
      await p.getByRole('button', { name: '扫码领优惠', exact: true }).click();
      await p.getByRole('button', { name: '确认', exact: true }).click();
      await p.getByRole('heading', { name: '微信扫码保存试穿照片', exact: true }).waitFor();
      const start = f.audit.upload.indexOf(Buffer.from([0xff, 0xd8, 0xff]));
      const end = f.audit.upload.lastIndexOf(Buffer.from([0xff, 0xd9])) + 2;
      assert.ok(start >= 0 && end > start);
      const jpeg = f.audit.upload.subarray(start, end);
      fs.writeFileSync(path.join(output, `snapshot-${landscape ? 'landscape' : 'portrait'}.jpg`), jpeg);
      const colors = await p.evaluate(async ({ b64, landscape }) => {
        const image = new Image(); image.src = `data:image/jpeg;base64,${b64}`; await image.decode();
        const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
        const ctx = c.getContext('2d'); ctx.drawImage(image, 0, 0);
        const w = image.width, h = landscape ? 360 : 640;
        return [[20, 20], [w - 20, 20], [20, h - 20], [w - 20, h - 20]]
          .map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3));
      }, { b64: jpeg.toString('base64'), landscape });
      assert.ok(colors[0][0] > 200 && colors[0][1] < 50, '截图保留远端四角，而不是原始摄像头');
      assert.ok(colors[1][1] > 200 && colors[1][0] < 50);
      assert.ok(colors[2][2] > 200 && colors[2][0] < 50);
      assert.ok(colors[3][0] > 200 && colors[3][1] > 200);
      assert.deepEqual(f.audit.errors, []); assert.deepEqual(f.audit.unexpected, []);
      console.log(`PASS snapshot-${landscape ? 'landscape' : 'portrait'}: 早到首帧、领取确认、实际JPEG完整四角`);
    } finally { await f.context.close(); }
  }
  for (const mode of ['denied', 'camera-pending']) {
    const f = await openFixture(browser, root, base, sizes[3], { home: true, mode });
    const p = f.page;
    try {
      await p.getByRole('button', { name: '流行男装', exact: true }).click();
      await p.locator('.garment-card').first().waitFor();
      if (mode === 'denied') {
        await p.getByText(/摄像头没有权限/).first().waitFor();
        assert.equal(await p.locator('.camera-ready').count(), 0);
        assert.equal(await p.evaluate(() => window.sdkAudit.connections), 0);
      } else {
        await p.waitForFunction(() => Boolean(window.resolveCamera));
        await p.getByRole('button', { name: '返回首页', exact: true }).click();
        await p.evaluate(() => window.resolveCamera());
        await p.waitForFunction(() => window.cameraAudit.streams.every(s => s.getTracks().every(t => t.readyState === 'ended')));
        assert.equal(await p.locator('.tryon').count(), 0);
        assert.equal(await p.evaluate(() => window.sdkAudit.connections), 0);
      }
      assert.deepEqual(f.audit.errors, []); assert.deepEqual(f.audit.unexpected, []);
      console.log(`PASS ${mode}: 错误不伪装成功，离页迟到流释放且不生成`);
    } finally { await f.context.close(); }
  }
} finally {
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(results, null, 2));
  await browser.close();
}
