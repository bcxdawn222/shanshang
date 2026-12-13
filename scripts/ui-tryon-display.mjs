import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openFixture, sizes } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const output = path.join(root, 'discuss/garment-library-camera-review/screens', process.env.DEVICE_UI_ONLINE ? 'online' : 'local');
fs.mkdirSync(output, { recursive: true });
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright');
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const results = [];
const shot = (page, name) => page.screenshot({ path: path.join(output, `${name}.png`), animations: 'disabled' });
async function enter(page) {
  await page.locator('.garment-card').first().click();
  await page.waitForFunction(() => window.sdkAudit.frames.length === window.sdkAudit.connections);
}
async function frame(page) {
  await page.evaluate(() => window.sdkAudit.frames.at(-1)());
  await page.locator('.remote-ready').waitFor();
}
async function screenPixels(page, png) {
  const colors = await page.evaluate(async b64 => {
    const shotImage = new Image(); shotImage.src = `data:image/png;base64,${b64}`; await shotImage.decode();
    const canvas = document.createElement('canvas'); canvas.width = shotImage.width; canvas.height = shotImage.height;
    const ctx = canvas.getContext('2d'); ctx.drawImage(shotImage, 0, 0);
    const video = document.querySelector('.tryon-remote video'), box = video.getBoundingClientRect();
    const w = video.videoWidth, h = video.videoHeight, scale = Math.min(box.width / w, box.height / h);
    const left = box.x + (box.width - w * scale) / 2, top = box.y + (box.height - h * scale) / 2;
    return [[20, 20], [w - 20, 20], [20, h - 20], [w - 20, h - 20]]
      .map(([x, y]) => [...ctx.getImageData(Math.round(left + x * scale), Math.round(top + y * scale), 1, 1).data]);
  }, png.toString('base64'));
  assert.ok(colors[0][0] > 200 && colors[0][1] < 50, '屏幕左上红角可见');
  assert.ok(colors[1][1] > 200 && colors[1][0] < 50, '屏幕右上绿角可见');
  assert.ok(colors[2][2] > 200 && colors[2][0] < 50, '屏幕左下蓝角可见');
  assert.ok(colors[3][0] > 200 && colors[3][1] > 200, '屏幕右下黄角可见');
}
async function layout(page) {
  const observation = await page.evaluate(() => {
    const rect = selector => {
      const r = document.querySelector(selector).getBoundingClientRect();
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    return { stage: rect('.tryon-stage'), side: rect('.tryon-sidebar'), controls: rect('.tryon-controls'),
      end: rect('.tryon-end'), badge: rect('.tryon-badge'), bar: rect('.tryon-bar'), rail: rect('.tryon-rail'),
      remoteOpacity: getComputedStyle(document.querySelector('.tryon-remote')).opacity,
      localVisible: getComputedStyle(document.querySelector('.tryon-local')).visibility,
      fit: getComputedStyle(document.querySelector('.tryon-remote video')).objectFit,
      overflow: document.documentElement.scrollWidth > innerWidth };
  });
  assert.ok(observation.stage.right <= observation.side.x, '主画面不被侧栏覆盖');
  assert.ok(observation.badge.bottom <= observation.controls.y);
  assert.ok(observation.controls.bottom <= observation.bar.y);
  assert.ok(observation.end.x >= observation.side.x && observation.end.right <= observation.side.right + 1);
  assert.ok(observation.rail.height >= 100, '选衣区保留可用空间');
  assert.equal(observation.fit, 'contain');
  assert.equal(observation.overflow, false);
  return observation;
}
function checkAudit(audit) {
  assert.deepEqual(audit.unexpected, []);
  assert.deepEqual(audit.errors, []);
}
try {
  for (const viewport of sizes) {
    for (const theme of ['black', 'white']) {
      const { page, context, audit } = await openFixture(browser, root, base, viewport, { theme });
      const grid = await page.evaluate(() => {
        const card = document.querySelector('.garment-card');
        const image = card.querySelector('img');
        const r = image.getBoundingClientRect();
        return { columns: getComputedStyle(document.querySelector('.garment-grid')).gridTemplateColumns.split(' ').length,
          white: getComputedStyle(card).backgroundColor, fit: getComputedStyle(image).objectFit,
          padding: parseFloat(getComputedStyle(image).paddingLeft), height: r.height,
          cards: [...document.querySelectorAll('.garment-card')].map(el => {
            const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom };
          }) };
      });
      assert.equal(grid.columns, viewport.width < 768 ? 2 : 3);
      assert.equal(grid.white, 'rgb(255, 255, 255)'); assert.equal(grid.fit, 'contain');
      assert.ok(grid.padding >= 12);
      if (viewport.width === 1080) {
        assert.ok(grid.cards[11].bottom <= viewport.height, '至少四整行');
        assert.ok(grid.cards[12].top < viewport.height, '第五行可见');
        assert.ok(grid.height < 350, '图片明显小于原3:4铺满样式');
      }
      await shot(page, `library-${theme}-${viewport.width}`);
      await enter(page);
      await page.waitForFunction(() => document.querySelector('.tryon-local video')?.readyState >= 2);
      assert.equal(await page.locator('.badge-qr').isDisabled(), true);
      assert.equal(await page.locator('.tryon-status').isHidden(), true);
      assert.equal(await page.locator('.tryon-local').evaluate(el => getComputedStyle(el).width),
        await page.locator('.tryon-stage').evaluate(el => getComputedStyle(el).width));
      await shot(page, `camera-${theme}-${viewport.width}`);
      await frame(page);
      const measured = await layout(page);
      assert.equal(measured.localVisible, 'hidden'); assert.equal(measured.remoteOpacity, '1');
      assert.equal(await page.locator('.badge-qr').isEnabled(), true);
      await screenPixels(page, await shot(page, `result-${theme}-${viewport.width}`));
      await page.locator('.tryon-thumb').nth(1).click();
      assert.equal(await page.evaluate(() => window.sdkAudit.connections), 1);
      assert.equal(await page.evaluate(() => window.sdkAudit.sets.length), 1);
      await page.getByRole('button', { name: '结束试穿', exact: true }).click();
      assert.equal(await page.evaluate(() => window.sdkAudit.disconnects), 1);
      checkAudit(audit); results.push({ viewport, theme, grid, measured });
      await context.close();
    }
    console.log(`PASS ${viewport.width}x${viewport.height}: 黑白服装库、原始预览、首帧、右侧操作、同会话换衣`);
  }
  for (const landscape of [false, true]) {
    const { page, context, audit } = await openFixture(browser, root, base, sizes[0], { landscape, mode: 'early' });
    await enter(page);
    await page.waitForFunction(() => !document.querySelector('.badge-qr').disabled);
    assert.equal(await page.locator('.badge-qr').isEnabled(), true, '早到首帧不丢失');
    await page.getByRole('button', { name: '扫码领优惠', exact: true }).click();
    await page.getByRole('button', { name: '确认', exact: true }).click();
    await page.getByRole('heading', { name: '微信扫码保存试穿照片', exact: true }).waitFor();
    assert.ok(audit.upload?.length > 500);
    const start = audit.upload.indexOf(Buffer.from([0xff, 0xd8, 0xff]));
    const end = audit.upload.lastIndexOf(Buffer.from([0xff, 0xd9])) + 2;
    assert.ok(start >= 0 && end > start);
    const jpeg = audit.upload.subarray(start, end);
    fs.writeFileSync(path.join(output, `snapshot-${landscape ? 'landscape' : 'portrait'}.jpg`), jpeg);
    const pixels = await page.evaluate(async ({ b64, landscape }) => {
      const image = new Image(); image.src = `data:image/jpeg;base64,${b64}`; await image.decode();
      const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
      const ctx = c.getContext('2d'); ctx.drawImage(image, 0, 0);
      const w = image.width, h = landscape ? 360 : 640;
      return { w, height: image.height, colors: [[20, 20], [w - 20, 20], [20, h - 20], [w - 20, h - 20]]
        .map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3)) };
    }, { b64: jpeg.toString('base64'), landscape });
    assert.equal(pixels.w, landscape ? 640 : 480);
    assert.ok(pixels.colors[0][0] > 200 && pixels.colors[0][1] < 50);
    assert.ok(pixels.colors[1][1] > 200 && pixels.colors[1][0] < 50);
    assert.ok(pixels.colors[2][2] > 200 && pixels.colors[2][0] < 50);
    assert.ok(pixels.colors[3][0] > 200 && pixels.colors[3][1] > 200);
    await page.getByRole('button', { name: '关闭', exact: true }).last().click();
    await shot(page, `ratio-${landscape ? 'landscape' : 'portrait'}`);
    checkAudit(audit); await context.close();
  }
  console.log('PASS 早到首帧、横竖可播放画面及扫码照片四角像素，无cover裁切');
  const timed = await openFixture(browser, root, base, sizes[0]);
  const p = timed.page;
  await enter(p); await frame(p);
  assert.equal(await p.locator('.tryon-remaining').textContent(), '01:00');
  await p.clock.fastForward(10_000);
  await p.locator('.tryon-thumb').nth(2).click();
  assert.equal(await p.locator('.tryon-remaining').textContent(), '00:50');
  await p.getByRole('button', { name: '时长设置', exact: true }).click();
  await p.getByLabel('本机试穿时长').selectOption('10');
  assert.match(await p.locator('.tryon-settings-effective').textContent(), /实际生效 1 分钟/);
  await shot(p, 'settings');
  await p.getByRole('button', { name: '保存', exact: true }).click();
  assert.equal(await p.locator('.tryon-remaining').textContent(), '00:50');
  await p.clock.fastForward(50_000);
  await p.locator('.tryon-limit:not([hidden])').waitFor();
  await p.locator('.tryon-limit').click();
  assert.equal(await p.locator('.tryon-remaining').textContent(), '01:00');
  await p.clock.fastForward(60_000);
  await p.clock.fastForward(15_000);
  await p.getByRole('button', { name: '流行男装', exact: true }).waitFor();
  assert.equal(await p.evaluate(() => window.sdkAudit.disconnects), 1);
  await p.reload();
  assert.equal(await p.evaluate(() => localStorage.getItem('shanshang.tryon-minutes.v1.DISPLAY1')), '10');
  await timed.context.addInitScript(() => {
    localStorage.setItem('shanshang.device', JSON.stringify({ code: 'DISPLAY2', token: 'isolated-display-test-2' }));
  });
  await p.reload();
  await p.getByRole('button', { name: '流行男装', exact: true }).click();
  await enter(p);
  await p.getByRole('button', { name: '时长设置', exact: true }).click();
  assert.equal(await p.getByLabel('本机试穿时长').inputValue(), '', '更换设备身份不继承其他设备偏好');
  checkAudit(timed.audit); await timed.context.close();
  console.log('PASS 倒计时、换衣不重置、后台上限、本机持久化、继续一轮、无人操作结束');
  const changed = await openFixture(browser, root, base, sizes[0], { mode: 'early', maximum: 5 });
  const q = changed.page;
  await enter(q);
  await q.waitForFunction(() => !document.querySelector('.badge-qr').disabled);
  await q.clock.fastForward(30_000);
  await q.evaluate(() => window.sdkAudit.options[0].onDisconnect('network'));
  assert.equal(await q.locator('.badge-qr').isDisabled(), true);
  await q.clock.fastForward(3_000);
  await q.waitForFunction(() => window.sdkAudit.connections === 2 && document.querySelector('.remote-ready'));
  assert.equal(await q.locator('.tryon-remaining').textContent(), '04:27', '重连没有重置计时');
  await q.getByRole('button', { name: '时长设置', exact: true }).click();
  await q.getByLabel('本机试穿时长').selectOption('2');
  await q.getByRole('button', { name: '保存', exact: true }).click();
  changed.audit.config = 3;
  await q.clock.fastForward(267_000);
  await q.locator('.tryon-limit:not([hidden])').waitFor();
  await q.waitForFunction(() => JSON.parse(localStorage.getItem('shanshang.config.v1')).tryonMaxMinutes === 3);
  await q.locator('.tryon-limit').click();
  assert.equal(await q.locator('.tryon-remaining').textContent(), '02:00', '下一轮采用本机较短间隔');
  await q.getByRole('button', { name: '时长设置', exact: true }).click();
  await q.getByLabel('本机试穿时长').selectOption('');
  await q.getByRole('button', { name: '保存', exact: true }).click();
  assert.equal(await q.locator('.tryon-remaining').textContent(), '02:00', '改值不延长当前轮');
  await q.clock.fastForward(120_000);
  await q.locator('.tryon-limit').click();
  assert.equal(await q.locator('.tryon-remaining').textContent(), '03:00', '跟随后台新值');
  await q.getByRole('button', { name: '时长设置', exact: true }).click();
  await q.getByLabel('本机试穿时长').selectOption('1');
  await q.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key.startsWith('shanshang.tryon-minutes')) throw new Error('测试存储拒绝');
      return original.call(this, key, value);
    };
  });
  await q.getByRole('button', { name: '保存', exact: true }).click();
  await q.getByText('测试存储拒绝', { exact: true }).waitFor();
  assert.equal(await q.evaluate(() => localStorage.getItem('shanshang.tryon-minutes.v1.DISPLAY1')), null);
  checkAudit(changed.audit); await changed.context.close();
  console.log('PASS 重连不重置、后台刷新不覆盖本机偏好、下一轮生效、跟随后台、保存失败提示');
  for (const mode of ['denied', 'pending']) {
    const { page, context, audit } = await openFixture(browser, root, base, sizes[3], { mode });
    await page.locator('.garment-card').first().click();
    if (mode === 'denied') {
      await page.getByText('摄像头没有权限，请联系工作人员', { exact: true }).waitFor();
      await shot(page, 'camera-error');
    } else {
      await page.waitForFunction(() => Boolean(window.sdkAudit.resolve));
      await page.getByRole('button', { name: '结束试穿', exact: true }).click();
      await page.evaluate(() => { window.sdkAudit.resolve(); });
      await page.waitForFunction(() => window.sdkAudit.disconnects === 1);
      await page.evaluate(() => window.sdkAudit.options[0].onRemoteVideoFirstFrame({ width: 480, height: 640 }));
      assert.equal(await page.locator('.tryon').count(), 0, '退出后迟到首帧不恢复页面');
    }
    checkAudit(audit); await context.close();
  }
  fs.writeFileSync(path.join(output, 'observations.json'), JSON.stringify(results, null, 2));
  console.log(`PASS 权限失败、待决连接退出/返回后释放、迟到回调；真实Xmax会话0；输出 ${output}`);
} finally { await browser.close(); }
