import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const online = Boolean(process.env.DEVICE_UI_ONLINE);
const output = path.join(root, 'discuss/garment-library-camera-review/screens/regression', online ? 'online' : 'local');
fs.mkdirSync(output, { recursive: true });
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright');
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const errors = [];
const observations = [];
const sizes = [
  { width: 1080, height: 1920 }, { width: 1440, height: 900 }, { width: 768, height: 1024 },
  { width: 390, height: 844 }, { width: 320, height: 740 },
];
const labels = { male: '流行男装', female: '流行女装', kid: '童装' };
const garments = Object.keys(labels).flatMap((gender, group) =>
  ['外套', '衬衫', '长裤', '半身裙', '外套', '连衣裙', ...Array(8).fill('针织衫')].map((category, index) => ({
    id: group * 100 + index + 1, merchantId: 2, gender, category,
    setType: index === 4 ? 'suit' : 'single', title: `${labels[gender]}-${index}-${'长款穿搭'.repeat(3)}`,
    imagePath: 'media/garments/male.jpg', xmaxUrl: `https://example.invalid/${gender}/${index}.jpg`,
    brandName: '演示品牌', shopLocation: '二楼 201 店铺', discountText: '到店优惠', scenes: ['宴会'],
  })));
const sdk = `
export const models={realtime:name=>({name})};
export function createXmaxClient(){return {realtime:{connectCamera:async options=>{
  window.sdkAudit.connections++;
  options.render.remoteContainer.append(document.createElement('canvas'));
  options.render.localContainer.append(document.createElement('video'));
  options.onRemoteVideoFirstFrame?.({userId:'test',width:960,height:1280});
  return {set:async context=>{window.sdkAudit.sets.push(context.refImageUrl)},
    disconnect:async()=>{window.sdkAudit.disconnects++}};
}}}}
export const t={models,createXmaxClient};`;

async function open(viewport, { items = garments, theme = 'black', failLoad = false } = {}) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(() => {
    localStorage.setItem('shanshang.device', JSON.stringify({ code: 'OUTFIT88', token: 'isolated-ui-test' }));
    window.sdkAudit = { connections: 0, sets: [], disconnects: 0 };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  const audit = { keys: 0, events: [], segments: [], garmentCalls: 0, unexpected: [] };
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(base).origin) {
      audit.unexpected.push(url.href); await route.abort(); return;
    }
    if (/\/assets\/dist-[^/]+\.js$|\/@xmaxai_sdk\.js$/.test(url.pathname)) {
      await route.fulfill({ contentType: 'text/javascript', body: sdk }); return;
    }
    const endpoint = url.pathname.split('/api/')[1];
    if (!endpoint) { await route.continue(); return; }
    if (endpoint === 'media/garments/male.jpg') {
      await route.fulfill({ path: path.join(root, 'apps/device/src/assets/demo-home/male.jpg') }); return;
    }
    let data;
    switch (endpoint) {
      case 'device/status': data = { code: 'OUTFIT88', status: 'bound', merchantId: 2, background: theme }; break;
      case 'device/config': data = { platformName: '闪裳Live', background: theme, idleMinutes: 60 }; break;
      case 'device/playlist': data = { items: [], version: 'test' }; break;
      case 'device/fun/config': data = {}; break;
      case 'device/garments':
        audit.garmentCalls++;
        if (failLoad && audit.garmentCalls === 1) {
          await route.fulfill({ status: 503, json: { error: { message: '分类加载测试失败' } } }); return;
        }
        data = { items }; break;
      case 'device/xmax-key': audit.keys++; data = { temporaryApiKey: 'not-a-real-key' }; break;
      case 'device/events': audit.events.push(...route.request().postDataJSON().events); data = { ok: true }; break;
      case 'device/tryon/segments':
        audit.segments.push(...route.request().postDataJSON().segments); data = { ok: true }; break;
      case 'device/heartbeat':
      case 'device/tryon/error': data = { ok: true }; break;
      default: audit.unexpected.push(endpoint); await route.abort(); return;
    }
    await route.fulfill({ json: data });
  });
  const url = new URL(base);
  url.searchParams.set('home', 'demo');
  await page.goto(url.href);
  return { context, page, audit };
}

async function sidebar(page, viewport) {
  const result = await page.evaluate(() => {
    const box = selector => {
      const r = document.querySelector(selector).getBoundingClientRect();
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const rail = document.querySelector('.tryon-rail');
    return { side: box('.tryon-bar'), badge: box('.tryon-badge'), end: box('.tryon-end'),
      rail: box('.tryon-rail'), active: box('.tryon-thumb.active'), status: box('.tryon-status-actions'),
      direction: getComputedStyle(rail).flexDirection, overflow: getComputedStyle(rail).overflowY,
      documentScroll: document.querySelector('#view').scrollTop,
      overflowX: document.documentElement.scrollWidth > innerWidth };
  });
  assert.ok(result.side.x >= viewport.width * .6, '选衣区靠右，不在底部');
  assert.ok(result.side.height > result.side.width, '侧栏纵向布局');
  assert.equal(result.direction, 'column');
  assert.equal(result.overflow, 'auto');
  assert.equal(result.overflowX, false);
  assert.equal(result.documentScroll, 0, '滚动当前项不能移动整个页面');
  assert.ok(result.badge.bottom <= result.side.y, '店铺信息不遮挡选衣');
  assert.ok(result.side.bottom <= viewport.height - 96, '保留右下角客户端操作空间');
  assert.ok(result.end.bottom <= result.side.y, '结束按钮位于选衣区上方，不遮挡衣服');
  assert.ok(result.end.x >= result.side.x && result.end.right <= result.side.right,
    '结束按钮位于右侧操作列内');
  assert.ok(result.active.y >= result.rail.y - 1 && result.active.bottom <= result.rail.bottom + 1, '当前项完整可见');
  return result;
}

try {
  for (const viewport of sizes) {
    const { page, context, audit } = await open(viewport);
    for (const [gender, label] of Object.entries(labels)) {
      await page.getByRole('button', { name: label, exact: true }).click();
      await page.getByRole('tab', { name: '上装', exact: true }).waitFor();
      assert.deepEqual(await page.getByRole('tab').allTextContents(), ['上装', '下装', '套装']);
      const own = garments.filter(item => item.gender === gender);
      for (const [tab, indices] of [['上装', [0, 1, 6, 7, 8, 9, 10, 11, 12, 13]], ['下装', [2, 3]], ['套装', [4, 5]]]) {
        await page.getByRole('tab', { name: tab, exact: true }).click();
        assert.deepEqual(await page.locator('.garment-title').allTextContents(), indices.map(index => own[index].title));
        assert.equal(audit.keys, 0, '选分组时不建立试穿会话');
      }
      await page.getByRole('button', { name: '返回首页', exact: true }).click();
    }
    await page.getByRole('button', { name: labels.male, exact: true }).click();
    await page.getByRole('tab', { name: '下装', exact: true }).click();
    await page.screenshot({ path: path.join(output, `category-${viewport.width}.png`), fullPage: true, animations: 'disabled' });
    assert.equal(await page.getByRole('button', { name: '试穿', exact: true }).count(), 0);
    await page.locator('.garment-card').first().click();
    await page.waitForFunction(() => window.sdkAudit.connections === 1 && document.querySelector('.tryon-status').hidden);
    assert.equal(audit.keys, 1);
    assert.equal(await page.locator('.tryon-thumb').count(), 2);
    await sidebar(page, viewport);
    await page.locator('.tryon-thumb').last().click();
    await page.waitForFunction(() => window.sdkAudit.sets.length === 1 && !document.querySelector('.badge-qr').disabled);
    assert.equal(await page.evaluate(() => window.sdkAudit.connections), 1);
    assert.equal(audit.keys, 1, '换衣复用当前会话和临时密钥');
    assert.equal(await page.evaluate(() => window.sdkAudit.sets[0]), garments[3].xmaxUrl);
    await page.screenshot({ path: path.join(output, `tryon-${viewport.width}.png`), fullPage: true, animations: 'disabled' });
    await page.getByRole('button', { name: '扫码领优惠', exact: true }).click();
    await page.getByRole('heading', { name: '扫码将保存您的试穿照片', exact: true }).waitFor();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('button', { name: '结束试穿', exact: true }).click();
    await page.getByRole('tab', { name: '下装', exact: true }).waitFor();
    assert.equal(await page.getByRole('tab', { name: '下装', exact: true }).getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('.garment-card').count(), 2);
    assert.equal(await page.evaluate(() => window.sdkAudit.disconnects), 1);
    const events = [...audit.events, ...await page.evaluate(() => JSON.parse(localStorage.getItem('shanshang.events.v1') || '[]'))];
    assert.equal(events.filter(item => item.type === 'brand_click').length, 1);
    assert.ok(events.some(item => item.type === 'brand_dwell' && item.merchantId === 2));
    assert.ok(events.filter(item => item.type === 'tryon_start').every(item => item.sourceKey === 'male'));
    const queued = await page.evaluate(() => JSON.parse(localStorage.getItem('shanshang.segments.v1') || '[]'));
    const segments = [...audit.segments, ...queued];
    assert.ok(segments.some(item => item.garmentId === garments[2].id));
    assert.ok(segments.some(item => item.garmentId === garments[3].id));
    observations.push({ viewport, submittedSegments: audit.segments.length, queuedSegments: queued.length,
      limitation: '仅验证服饰切段归属；原补报实现未修改，入队不等于服务端扣分成功。' });
    await page.getByRole('tab', { name: '上装', exact: true }).click();
    await page.locator('.garment-card').first().click();
    await page.waitForFunction(() => window.sdkAudit.connections === 2 && document.querySelector('.tryon-status').hidden);
    await page.locator('.tryon-thumb').last().scrollIntoViewIfNeeded();
    await page.locator('.tryon-thumb').last().click();
    await page.waitForFunction(() => window.sdkAudit.sets.length === 2);
    await sidebar(page, viewport);
    await page.screenshot({ path: path.join(output, `long-rail-${viewport.width}.png`), fullPage: true, animations: 'disabled' });
    await page.getByRole('button', { name: '结束试穿', exact: true }).click();
    assert.deepEqual(audit.unexpected, []);
    await context.close();
    console.log(`PASS ${viewport.width}x${viewport.height}: 三类筛选、直接试穿、同会话切换、品牌统计、计费切段入队、返回恢复、右侧长列表`);
  }
  for (const theme of ['black', 'white']) {
    for (const items of [[], [garments[4]], [garments[2]]]) {
      const { page, context, audit } = await open(sizes[3], { items, theme });
      await page.getByRole('button', { name: labels.male, exact: true }).click();
      const selected = items.length ? items[0].setType === 'suit' ? '套装' : '下装' : '上装';
      await page.getByRole('tab', { name: selected, exact: true }).waitFor();
      await page.waitForFunction(label => document.querySelector('[role=tab][aria-selected=true]')?.textContent === label, selected);
      assert.equal(await page.locator('.garment-card').count(), items.length);
      await page.getByRole('tab', { name: '上装', exact: true }).click();
      await page.getByText('暂无可试穿的上装', { exact: true }).waitFor();
      assert.equal(await page.getByRole('tab').count(), 3);
      assert.equal(audit.keys, 0);
      if (items.length && items[0].setType === 'suit') {
        await page.getByRole('tab', { name: '套装', exact: true }).click();
        await page.locator('.garment-card').first().click();
        await page.waitForFunction(() => window.sdkAudit.connections === 1 && document.querySelector('.tryon-status').hidden);
        await sidebar(page, sizes[3]);
        await page.screenshot({ path: path.join(output, `tryon-${theme}-390.png`), fullPage: true, animations: 'disabled' });
        await page.getByRole('button', { name: '结束试穿', exact: true }).click();
      }
      await context.close();
    }
  }
  const failure = await open(sizes[3], { failLoad: true });
  await failure.page.getByRole('button', { name: labels.female, exact: true }).click();
  await failure.page.getByText('分类加载测试失败', { exact: true }).waitFor();
  assert.equal(await failure.page.getByRole('tab').count(), 3);
  await failure.page.getByRole('button', { name: '重新加载', exact: true }).click();
  await failure.page.locator('.garment-card').first().waitFor();
  assert.equal(failure.audit.garmentCalls, 2);
  await failure.context.close();
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(output, 'session-observations.json'), JSON.stringify(observations, null, 2));
  console.log(`PASS 空分组、无上装默认、白色主题、失败重试；真实Xmax会话0；截图：${output}`);
} finally {
  await browser.close();
}
