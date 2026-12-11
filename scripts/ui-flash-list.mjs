import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openFixture, sizes } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const output = path.join(root, 'logs', 'flash-list');
fs.mkdirSync(output, { recursive: true });
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of [sizes[0], sizes[1], sizes[3], sizes[4]]) {
    const garments = Array.from({ length: 32 }, (_, index) => ({
      id: index + 1, merchantId: 2, gender: 'male', category: '外套', setType: 'single',
      title: `服装 ${index + 1}`, imagePath: 'media/test.jpg',
      xmaxUrl: `https://example.invalid/garment-${index + 1}.jpg`,
    }));
    const f = await openFixture(browser, root, base, viewport, { home: true, touch: true, garments });
    try {
      const p = f.page;
      await p.getByRole('button', { name: '流行男装', exact: true }).tap();
      await p.locator('.garment-card').first().waitFor();
      const toggle = p.locator('.flash-list-toggle');
      assert.equal(await toggle.count(), 1, '选衣页须有可收起的闪裳列表');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      const imageBefore = await p.locator('.garment-img').first().boundingBox();
      for (let index = 0; index < 32; index++) await p.locator('.garment-add').nth(index).tap();
      assert.match(await toggle.innerText(), /闪裳列表\s*32 件/);
      assert.equal(await p.getByRole('button', { name: '移出列表', exact: true }).count(), 32);
      assert.equal(await p.evaluate(() => window.sdkAudit.connections), 0, '只加入列表不启动生成');
      await p.locator('.catalog-results').evaluate(el => { el.scrollTop = 0; });
      const compact = await p.locator('.flash-list').boundingBox();
      assert.ok(compact.height > compact.width * 2 && compact.width <= 48, '收起后是窄的竖向入口');
      assert.ok(Math.abs(compact.x + compact.width - viewport.width) <= 1, '入口紧贴右侧屏幕边');
      assert.equal(await toggle.locator('.flash-list-name').evaluate(el => getComputedStyle(el).writingMode),
        'vertical-rl');
      const middle = { x: compact.x + compact.width / 2, y: compact.y + compact.height / 2 };
      await p.mouse.move(middle.x, middle.y);
      await p.mouse.down();
      await p.mouse.move(middle.x - 80, middle.y - 110, { steps: 8 });
      await p.mouse.up();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false', '拖动松手不能误展开');
      const dragged = await p.locator('.flash-list').boundingBox();
      assert.ok(dragged.y < compact.y - 80, '拖动可以向上调整位置');
      assert.ok(Math.abs(dragged.x + dragged.width - viewport.width) <= 1, '横向拖动仍贴右边');
      const position = await p.evaluate(() => localStorage.getItem('shanshang.flash-list-position.v1'));
      assert.ok(Number(position) < 0.5, '保存拖动后的位置');
      await p.screenshot({ path: path.join(output, `collapsed-${viewport.width}.png`) });
      await toggle.tap();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      assert.equal(await p.locator('.flash-list-item').count(), 32);
      const panel = await p.locator('.flash-list').boundingBox();
      assert.ok(panel.x >= 0 && panel.y >= 0 && panel.x + panel.width <= viewport.width);
      assert.ok(panel.y + panel.height <= viewport.height);
      assert.equal(await p.locator('.flash-list-items').evaluate(el => el.scrollHeight > el.clientHeight), true);
      assert.equal(await p.locator('.flash-list-items').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 2);
      assert.deepEqual(await p.locator('.garment-img').first().boundingBox(), imageBefore,
        '展开不改变商品原有大小和位置');
      await p.screenshot({ path: path.join(output, `expanded-${viewport.width}.png`) });
      await toggle.tap();
      await p.getByRole('button', { name: '女装', exact: true }).tap();
      assert.equal(await p.locator('.garment-card').count(), 0);
      assert.match(await toggle.innerText(), /32 件/, '空筛选也能访问已选列表');
      await p.getByRole('button', { name: '男装', exact: true }).tap();
      await toggle.tap();
      await p.getByRole('button', { name: '移出第 32 件服饰', exact: true }).tap();
      assert.match(await toggle.innerText(), /31 件/);
      await toggle.focus();
      await p.keyboard.press('Escape');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      await p.keyboard.press('Enter');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      await p.getByRole('button', { name: '开始试穿', exact: true }).tap();
      await p.locator('.tryon').waitFor();
      assert.equal(await p.locator('.tryon-thumb').count(), 31);
      assert.equal(await p.locator('.tryon-wardrobe-title').innerText(), '闪裳列表 31 件');
      await p.locator('.tryon-back').tap();
      assert.match(await p.locator('.flash-list-toggle').innerText(), /31 件/);
      assert.equal(await p.locator('.flash-list').evaluate(el =>
        el.style.getPropertyValue('--flash-list-position')), position, '返回选衣保留拖动位置');
      await p.locator('.flash-list-toggle').tap();
      await p.getByRole('button', { name: '清空闪裳列表', exact: true }).tap();
      assert.match(await p.locator('.flash-list-toggle').innerText(), /0 件/);
      assert.equal(await p.locator('.flash-list-item').count(), 0);
      assert.equal(await p.getByRole('button', { name: '开始试穿', exact: true }).isDisabled(), true);
      await toggle.tap();
      await p.getByRole('button', { name: '加入列表', exact: true }).first().tap();
      await p.getByRole('button', { name: '移出列表', exact: true }).tap();
      assert.match(await p.locator('.flash-list-toggle').innerText(), /0 件/, '重复加入移出不产生重复项');
      assert.deepEqual(f.audit.errors, []);
      assert.deepEqual(f.audit.unexpected, []);
      console.log(`PASS ${viewport.width}: 竖向贴边与拖动记忆、折叠/展开、32件无限制、内部滚动、移除清空及返回保留`);
    } finally { await f.context.close(); }
  }
  const f = await openFixture(browser, root, base, sizes[3], { home: true, touch: true });
  try {
    const p = f.page;
    await p.evaluate(() => localStorage.setItem('shanshang.flash-list-position.v1', 'invalid'));
    await p.getByRole('button', { name: '流行男装', exact: true }).tap();
    const panel = p.locator('.flash-list');
    const toggle = p.locator('.flash-list-toggle');
    assert.equal(await panel.evaluate(el => el.style.getPropertyValue('--flash-list-position')), '0.5');
    const cdp = await f.context.newCDPSession(p);
    const touchDrag = async (locator, endY, cancel = false) => {
      const box = await locator.boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let step = 1; step <= 8; step++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x, y: y + (endY - y) * step / 8 }],
        });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] });
    };
    await touchDrag(toggle, 2);
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.ok(Math.abs((await panel.boundingBox()).y - 8) <= 1, '触屏拖到顶边时保留可操作入口');
    await touchDrag(toggle, 842);
    const bottom = await panel.boundingBox();
    assert.ok(Math.abs(bottom.y + bottom.height - 836) <= 1, '触屏拖到底边不会出屏');
    const saved = await p.evaluate(() => localStorage.getItem('shanshang.flash-list-position.v1'));
    await touchDrag(toggle, 300, true);
    assert.equal(await panel.evaluate(el => el.style.getPropertyValue('--flash-list-position')), saved,
      '中断拖动恢复原位置');
    await p.reload();
    await p.getByRole('button', { name: '流行男装', exact: true }).tap();
    assert.equal(await panel.evaluate(el => el.style.getPropertyValue('--flash-list-position')), saved,
      '刷新仍记住位置');
    for (let index = 0; index < 8; index++) await p.locator('.garment-add').nth(index).tap();
    await toggle.tap();
    const before = await panel.boundingBox();
    assert.ok(before.y + before.height <= 837, '底部展开时面板自动留在屏内');
    const list = p.locator('.flash-list-items');
    const listBox = await list.boundingBox();
    await touchDrag(list, listBox.y + 20);
    await p.waitForFunction(() => document.querySelector('.flash-list-items').scrollTop > 0);
    assert.equal(await p.evaluate(() => window.sdkAudit.connections), 0, '滚动缩略图不触发试穿');
    await touchDrag(toggle, 80);
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true', '拖动展开面板不会将其收起');
    await p.setViewportSize({ width: 320, height: 480 });
    const resized = await panel.boundingBox();
    assert.ok(resized.y >= 7 && resized.y + resized.height <= 473 && resized.x >= 0,
      '更换横竖屏尺寸后仍在屏内');
    await p.screenshot({ path: path.join(output, 'touch-drag-resized.png') });
    assert.deepEqual(f.audit.errors, []);
    assert.deepEqual(f.audit.unexpected, []);
    console.log('PASS 触屏上下拖动、边界限制、取消拖动、刷新记忆、列表滚动和屏幕尺寸变化');
  } finally { await f.context.close(); }
} finally { await browser.close(); }
