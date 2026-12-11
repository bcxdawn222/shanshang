import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openFixture, sizes } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true });
try {
  for (const mode of ['manual', 'prepare-pending', 'prepare-failure']) {
    const f = await openFixture(browser, root, base, sizes[3], { mode });
    const p = f.page;
    try {
      await p.waitForFunction(() => window.sdkAudit.inputs.length === 1);
      assert.equal(await p.evaluate(() => window.sdkAudit.connections), 0, '选衣准备不能启动生成');
      assert.equal(f.audit.segments, 0, '选衣准备不能计费');
      assert.equal(f.audit.keys, 1, '同一次准备只获取一次短期凭证');
      await p.locator('.garment-try').first().click();
      await p.locator('.camera-ready').waitFor();
      if (mode === 'prepare-pending') {
        assert.equal(await p.evaluate(() => window.sdkAudit.connections), 0);
        await p.evaluate(() => window.sdkAudit.resolvePreparation());
      }
      await p.waitForFunction(() => window.sdkAudit.connections === 1);
      const expected = mode === 'prepare-failure' ? 2 : 1;
      assert.equal(await p.evaluate(() => window.sdkAudit.inputs.length), expected,
        '成功准备必须复用原流；失败后只在点击时重新准备');
      assert.equal(await p.evaluate(() => window.cameraAudit.requests.length), 1, '复用原相机');
      assert.equal(f.audit.keys, expected);
      await p.getByRole('button', { name: '返回', exact: true }).click();
      await p.waitForFunction(count => window.sdkAudit.inputs.slice(0, count)
        .every(s => s.getTracks().every(t => t.readyState === 'ended')), expected);
      assert.equal(await p.evaluate(() => window.cameraAudit.streams[0].getTracks()[0].readyState), 'live',
        '返回选衣释放旧SDK副本，但保留原摄像头');
      assert.deepEqual(f.audit.errors, []);
      assert.deepEqual(f.audit.unexpected, []);
      console.log(`PASS ${mode}: 选衣仅本地准备、点击复用、返回释放SDK并保留原摄像头`);
    } finally { await f.context.close(); }
  }
  for (const enter of [false, true]) {
    const f = await openFixture(browser, root, base, sizes[3], { mode: 'prepare-pending' });
    try {
      await f.page.waitForFunction(() => window.sdkAudit.inputs.length === 1);
      if (enter) await f.page.locator('.garment-try').first().click();
      await f.page.getByRole('button', { name: enter ? '返回' : '返回首页', exact: true }).click();
      await f.page.evaluate(() => window.sdkAudit.resolvePreparation());
      await f.page.waitForFunction(() => window.sdkAudit.inputs.every(s => s.getTracks().every(t => t.readyState === 'ended')));
      assert.equal(await f.page.evaluate(() => window.sdkAudit.connections), 0, '离开后迟到准备不能生成');
      assert.equal(f.audit.segments, 0);
      assert.deepEqual(f.audit.errors, []);
      console.log(`PASS ${enter ? '试穿' : '选衣'}时退出，释放迟到准备且不生成、不计费`);
    } finally { await f.context.close(); }
  }
  const f = await openFixture(browser, root, base, sizes[3]);
  try {
    await f.page.waitForFunction(() => window.sdkAudit.inputs.length === 1);
    await f.page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await f.page.waitForFunction(() => window.sdkAudit.inputs[0].getTracks()[0].readyState === 'ended'
      && window.cameraAudit.streams[0].getTracks()[0].readyState === 'ended');
    await f.page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await f.page.waitForFunction(() => window.sdkAudit.inputs.length === 2);
    assert.equal(await f.page.evaluate(() => window.sdkAudit.connections), 0);
    await f.page.locator('.garment-try').first().click();
    await f.page.waitForFunction(() => window.sdkAudit.connections === 1);
    assert.equal(await f.page.evaluate(() => window.sdkAudit.inputs.length), 2, '恢复后复用新准备的视频');
    assert.deepEqual(f.audit.errors, []);
    assert.deepEqual(f.audit.unexpected, []);
    console.log('PASS 隐藏页面释放视频，恢复后重新准备并正常复用');
  } finally { await f.context.close(); }
} finally { await browser.close(); }
