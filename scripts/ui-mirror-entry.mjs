import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openFixture, sizes } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const output = path.join(root, 'logs', 'mirror-entry');
fs.mkdirSync(output, { recursive: true });
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true });
try {
  for (const leaveEarly of [false, true]) {
    const f = await openFixture(browser, root, base, sizes[3]);
    const p = f.page;
    try {
      await p.waitForFunction(() => document.querySelector('.camera-warmup video')?.readyState >= 2);
      await p.waitForFunction(() => window.sdkAudit.inputs.length === 1);
      const keys = f.audit.keys;
      await p.evaluate(() => {
        window.paintCallbacks = new Map();
        let id = 100000;
        window.requestAnimationFrame = callback => {
          window.paintCallbacks.set(++id, callback);
          return id;
        };
        window.cancelAnimationFrame = id => window.paintCallbacks.delete(id);
        window.advancePaint = () => {
          const callbacks = [...window.paintCallbacks.values()];
          window.paintCallbacks.clear();
          callbacks.forEach(callback => callback(performance.now()));
        };
      });
      await p.locator('.garment-try').first().click();
      await p.locator('.camera-ready').waitFor();
      await p.waitForFunction(() => window.paintCallbacks.size > 0 || window.sdkAudit.connections > 0);
      assert.equal(f.audit.keys, keys, '原始镜像还未完成绘制，不再申请密钥');
      assert.equal(await p.evaluate(() => window.sdkAudit.connections), 0);
      if (leaveEarly) {
        await p.getByRole('button', { name: '返回', exact: true }).click();
        await p.evaluate(() => window.advancePaint());
        assert.equal(f.audit.keys, keys, '首屏绘制期间退出，不再申请密钥');
        assert.equal(await p.evaluate(() => window.paintCallbacks.size), 0);
        console.log('PASS 镜像首次绘制前退出，取消后台启动');
        continue;
      }
      await p.evaluate(() => window.advancePaint());
      assert.equal(f.audit.keys, keys, '直接复用选衣时的短期凭证');
      await p.evaluate(() => window.advancePaint());
      await p.waitForFunction(() => window.sdkAudit.connections === 1);
      const video = p.locator('.tryon-local video');
      const before = await video.evaluate(video => video.getVideoPlaybackQuality().totalVideoFrames);
      await p.clock.runFor(1500);
      await p.waitForFunction(before => document.querySelector('.tryon-local video')
        .getVideoPlaybackQuality().totalVideoFrames > before, before);
      assert.equal(await p.locator('.remote-ready').count(), 0, '结果尚未就绪，继续显示镜像');
      assert.equal(await video.isVisible(), true);
      await p.screenshot({ path: path.join(output, 'waiting-mirror-390.png') });
      await p.evaluate(() => {
        window.sdkAudit.freezeResult = true;
        return window.sdkAudit.frames.at(-1)();
      });
      await p.clock.runFor(500);
      assert.equal(await p.locator('.remote-ready').count(), 0, '静止结果首帧不能接替镜像');
      await p.evaluate(() => {
        const stage = document.querySelector('.tryon-stage');
        const observer = new MutationObserver(() => {
          if (!stage.classList.contains('remote-ready')) return;
          window.switchAudit = {
            opacity: getComputedStyle(stage.querySelector('.tryon-remote')).opacity,
            sourceVisibility: getComputedStyle(stage.querySelector('.tryon-local')).visibility,
          };
          observer.disconnect();
        });
        observer.observe(stage, { attributes: true, attributeFilter: ['class'] });
        window.sdkAudit.freezeResult = false;
      });
      await p.locator('.remote-ready').waitFor();
      assert.deepEqual(await p.evaluate(() => window.switchAudit),
        { opacity: '1', sourceVisibility: 'hidden' }, '直接接替，不得隐藏镜像后再渐显结果造成闪白');
      assert.deepEqual(await p.locator('.tryon-local').boundingBox(),
        await p.locator('.tryon-remote').boundingBox(), '前后画面保持同尺寸同位置');
      await p.screenshot({ path: path.join(output, 'ready-result-390.png') });
      assert.equal(await p.evaluate(() => window.headAudit.messages.length), 0);
      assert.deepEqual(f.audit.errors, []);
      assert.deepEqual(f.audit.unexpected, []);
      console.log('PASS 镜像先绘制、后台等待时继续动、静帧不接管、连续结果同尺寸替换');
    } finally { await f.context.close(); }
  }
} finally { await browser.close(); }
