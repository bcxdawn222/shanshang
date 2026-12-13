import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openFixture, sizes } from './tryon-display-fixture.mjs';

export async function checkCameraRecovery(browser, root, base, output) {
  const publicHttp = new URL(base).protocol === 'http:' && new URL(base).hostname !== '127.0.0.1';
  for (const secure of [false, true, ...(publicHttp ? [null] : [])]) {
    const unavailable = await openFixture(browser, root, base, sizes[3], secure === null ? { mode: 'browser-camera' } : {});
    try {
      if (secure !== null) await unavailable.page.evaluate(secure => {
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
        Object.defineProperty(window, 'isSecureContext', { configurable: true, value: secure });
      }, secure);
      else assert.deepEqual(await unavailable.page.evaluate(() => ({
        secure: isSecureContext, camera: typeof navigator.mediaDevices?.getUserMedia,
      })), { secure: false, camera: 'undefined' }, '公网HTTP使用真实浏览器能力，没有注入摄像头');
      let keyRequests = 0;
      await unavailable.page.route('**/device/xmax-key', route => { keyRequests++; return route.abort(); });
      await unavailable.page.locator('.garment-card').first().click();
      await unavailable.page.getByText(secure ? '当前浏览器不支持摄像头采集，请使用设备客户端或更新浏览器。' :
        '当前HTTP网页无法使用摄像头，请使用HTTPS地址或设备客户端。', { exact: true }).waitFor();
      await unavailable.page.clock.runFor(15000);
      assert.equal(await unavailable.page.getByText(/秒后重连/).count(), 0, '环境不支持时不自动重连');
      assert.equal(await unavailable.page.getByRole('button', { name: '重新试穿', exact: true }).count(), 0);
      assert.equal(await unavailable.page.getByRole('button', { name: '下载设备客户端', exact: true }).count(), 1);
      assert.equal(await unavailable.page.evaluate(() => window.sdkAudit.connections), 0);
      assert.equal(keyRequests, 0, '不获取上游密钥或建立付费连接');
      const disabledStyles = await unavailable.page.locator('.tryon-end,.badge-qr').evaluateAll(buttons => buttons.map(el => {
        const style = getComputedStyle(el);
        const luminance = color => color.match(/\d+/g).slice(0, 3).map(Number).map(value => {
          const c = value / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
        }).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
        const fg = luminance(style.color), bg = luminance(style.backgroundColor);
        return { disabled: el.disabled, opacity: style.opacity, image: style.backgroundImage,
          contrast: (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05) };
      }));
      for (const style of disabledStyles) {
        assert.equal(style.disabled, true);
        assert.equal(style.opacity, '1');
        assert.equal(style.image, 'none');
        assert.ok(style.contrast >= 4.5, '结束与扫码禁用文字对比度至少4.5:1');
      }
      await unavailable.page.screenshot({ path: path.join(output, secure === null ? 'camera-http-native.png' :
        secure ? 'camera-unsupported.png' : 'camera-http-blocked.png'), animations: 'disabled' });
      await unavailable.page.getByRole('button', { name: '返回', exact: true }).first().click();
      await unavailable.page.getByRole('button', { name: '上装', exact: true }).waitFor();
      assert.deepEqual(unavailable.audit.errors, []);
      assert.deepEqual(unavailable.audit.unexpected, []);
    } finally { await unavailable.context.close(); }
  }
  console.log('PASS HTTP与不支持采集环境明确提示、不重试、不取密钥、可返回；环境状态为隔离模拟');
  const tapPage = await browser.newPage();
  try {
    const source = fs.readFileSync(path.join(root, 'apps/device/src/tap.js')).toString('base64');
    await tapPage.evaluate(async source => {
      const { bindTap } = await import(`data:text/javascript;base64,${source}`);
      window.tapCount = 0;
      const button = document.createElement('button');
      button.textContent = '输入检查';
      bindTap(button, () => { window.tapCount++; });
      document.body.append(button);
    }, source);
    const button = tapPage.getByRole('button', { name: '输入检查' });
    await button.click();
    assert.equal(await tapPage.evaluate(() => window.tapCount), 1, 'pointer后click不重复触发');
    await button.press('Enter');
    assert.equal(await tapPage.evaluate(() => window.tapCount), 2, '键盘可触发');
    await button.dispatchEvent('click');
    assert.equal(await tapPage.evaluate(() => window.tapCount), 3, '单独click可触发');
    await button.evaluate(el => {
      el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, pointerType: 'touch' }));
      el.dispatchEvent(new PointerEvent('pointerup', { pointerId: 7, pointerType: 'touch' }));
      el.dispatchEvent(new MouseEvent('click', { detail: 1 }));
      el.disabled = true;
      el.dispatchEvent(new MouseEvent('click'));
    });
    assert.equal(await tapPage.evaluate(() => window.tapCount), 4, '触摸只触发一次且禁用按钮不触发');
  } finally { await tapPage.close(); }
  if (new URL(base).hostname === '127.0.0.1') {
    const native = await openFixture(browser, root, base, sizes[0], { nativeCamera: true });
    try {
      await native.page.locator('.garment-card').first().click();
      await native.page.waitForFunction(() => window.sdkAudit.connections === 1);
      const source = await native.page.locator('.tryon-local video').evaluate(async video => {
        const first = await new Promise(resolve => video.requestVideoFrameCallback((_, data) => resolve(data.mediaTime)));
        const next = await new Promise(resolve => video.requestVideoFrameCallback((_, data) => resolve(data.mediaTime)));
        const track = video.srcObject.getVideoTracks()[0];
        return { first, next, state: track.readyState, setting: track.getSettings() };
      });
      assert.ok(source.next > source.first, 'Chromium 原生采集持续输出新帧');
      assert.equal(source.state, 'live');
      assert.ok(source.setting.width > 0 && source.setting.height > 0);
      await native.page.getByRole('button', { name: '结束试穿', exact: true }).click();
      assert.equal(await native.page.evaluate(() => window.cameraAudit.streams[0].getVideoTracks()[0].readyState), 'live');
      await native.page.getByRole('button', { name: '返回', exact: true }).click();
      assert.equal(await native.page.evaluate(() => window.cameraAudit.streams[0].getVideoTracks()[0].readyState), 'ended');
      assert.deepEqual(native.audit.unexpected, []);
      assert.deepEqual(native.audit.errors, []);
      console.log('PASS Chromium原生模拟设备采集、新帧持续、结束保留原始流、退出释放；非现场摄像头');
    } finally { await native.context.close(); }
  }
  const timed = await openFixture(browser, root, base, sizes[0], { mode: 'capture-timeout' });
  try {
    await timed.page.locator('.garment-card').first().click();
    await timed.page.waitForFunction(() => window.sdkAudit.connections === 1);
    await timed.page.clock.runFor(300);
    const activeEnd = await timed.page.getByRole('button', { name: '结束试穿', exact: true }).evaluate(el => {
      const style = getComputedStyle(el);
      return { disabled: el.disabled, foreground: style.color, background: style.backgroundColor, image: style.backgroundImage };
    });
    assert.deepEqual(activeEnd, { disabled: false, foreground: 'rgb(255, 255, 255)',
      background: 'rgb(180, 35, 45)', image: 'none' }, '结束按钮启用时红底白字，不受贴图覆盖');
    assert.equal(await timed.page.evaluate(() => window.cameraAudit.requests.length), 2);
    assert.deepEqual(await timed.page.evaluate(() => window.cameraAudit.requests[1]), { video: true, audio: false });
    assert.equal(await timed.page.locator('.tryon-local video').evaluate(v => v.readyState >= 2), true);
    await timed.page.evaluate(() => window.sdkAudit.frames[0]());
    await timed.page.waitForFunction(() => document.querySelector('.tryon-stage').classList.contains('remote-ready'));
    await timed.page.evaluate(() => { window.sdkAudit.pauseSet = true; });
    await timed.page.locator('.tryon-thumb').nth(1).click();
    await timed.page.waitForFunction(() => Boolean(window.sdkAudit.resolveSet));
    assert.equal(await timed.page.locator('.remote-ready').count(), 1, '换衣等待时保留正在播放的生成画面');
    assert.equal(await timed.page.locator('.tryon-local').evaluate(el => getComputedStyle(el).visibility), 'hidden',
      '生成图已可见时不再重复绘制被遮住的本地预览');
    assert.equal(await timed.page.evaluate(() => window.cameraAudit.streams.at(-1).getVideoTracks()[0].readyState), 'live',
      '减少显示工作不能停止上行所用的原始摄像头轨道');
    await timed.page.screenshot({ path: path.join(output, 'switching-continuous.png'), animations: 'disabled' });
    await timed.page.evaluate(() => window.sdkAudit.resolveSet());
    await timed.page.waitForFunction(() => !document.querySelector('.badge-qr').disabled);
    assert.equal(await timed.page.evaluate(() => window.sdkAudit.connections), 1, '切衣复用会话');
    const label = await timed.page.locator('.tryon-thumb').first().evaluate(el => {
      const image = el.querySelector('img').getBoundingClientRect();
      const text = el.querySelector('span').getBoundingClientRect();
      return { imageBottom: image.bottom, imageHeight: image.height, textTop: text.top, textHeight: text.height };
    });
    assert.ok(label.textTop >= label.imageBottom, '文件名独立显示在图片下方');
    assert.ok(label.imageHeight >= 190, '广告机选衣图片加大');
    assert.ok(label.textHeight <= 32, '照片名称最多两行且不露出第三行');
    await timed.page.getByRole('button', { name: '结束试穿', exact: true }).focus();
    await timed.page.keyboard.press('Enter');
    await timed.page.waitForFunction(() => window.sdkAudit.disconnects === 1);
    await timed.page.getByRole('button', { name: '返回', exact: true }).dispatchEvent('click');
    await timed.page.getByRole('button', { name: '上装', exact: true }).waitFor();
    assert.deepEqual(timed.audit.unexpected, []);
    assert.deepEqual(timed.audit.errors, []);
  } finally { await timed.context.close(); }

  const failed = await openFixture(browser, root, base, sizes[3], { mode: 'capture-unavailable' });
  try {
    const reported = failed.page.waitForResponse(response => response.url().endsWith('/device/tryon/error'));
    await failed.page.locator('.garment-card').first().click();
    await failed.page.getByText('摄像头启动超时，请返回后重试；若持续失败，请工作人员检查摄像头连接和驱动。', { exact: true }).waitFor();
    await reported;
    assert.equal(failed.audit.failures.at(-1).errorCode, 'CAMERA_START_TIMEOUT');
    assert.equal(failed.audit.failures.at(-1).failureStage, 'camera_capture');
    assert.equal(await failed.page.evaluate(() => window.sdkAudit.connections), 0);
    await failed.page.evaluate(() => { window.cameraAudit.failure = 'manual'; });
    await failed.page.getByRole('button', { name: '重新试穿', exact: true }).dispatchEvent('click');
    await failed.page.waitForFunction(() => window.sdkAudit.connections === 1);
    await failed.page.getByRole('button', { name: '返回', exact: true }).dispatchEvent('click');
    await failed.page.getByRole('button', { name: '上装', exact: true }).waitFor();
    assert.deepEqual(failed.audit.errors, []);
    assert.deepEqual(failed.audit.unexpected, []);
  } finally { await failed.context.close(); }
  const pending = await openFixture(browser, root, base, sizes[3], { mode: 'camera-pending' });
  try {
    const p = pending.page;
    await p.locator('.garment-card').first().click();
    await p.waitForFunction(() => Boolean(window.resolveCamera));
    await p.evaluate(() => { window.oldCameraRequest = window.resolveCamera; });
    await p.getByRole('button', { name: '返回', exact: true }).click();
    await p.locator('.garment-card').first().click();
    await p.clock.runFor(500);
    assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1,
      '原生摄像头打开未完成时，返回重进不能重叠第二次请求');
    await p.evaluate(() => window.oldCameraRequest());
    await p.waitForFunction(() => window.cameraAudit.requests.length === 2);
    assert.equal(await p.evaluate(() => window.cameraAudit.streams[0].getVideoTracks()[0].readyState), 'ended');
    await p.evaluate(() => window.resolveCamera());
    await p.waitForFunction(() => window.sdkAudit.connections === 1);
    await p.getByRole('button', { name: '返回', exact: true }).click();
    assert.equal(await p.evaluate(() => window.cameraAudit.streams.every(s =>
      s.getTracks().every(t => t.readyState === 'ended'))), true);
    assert.deepEqual(pending.audit.errors, []);
    assert.deepEqual(pending.audit.unexpected, []);
  } finally { await pending.context.close(); }
  console.log('PASS 摄像头原生请求未完成时返回重进，先释放迟到流再打开新流，不重复建生成连接');
  console.log('PASS 摄像头启动超时后普通采集、持续失败后手动恢复、换衣保留远端画面、键盘和click返回');
}
