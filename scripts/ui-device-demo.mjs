import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEMO_GARMENTS, DEMO_MERCHANT_ID } from '../apps/device/src/demoGarments.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright');
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const output = path.join(root, process.env.DEVICE_UI_BASELINE ? 'discuss/outfit-display-ui/screens/baseline'
  : 'discuss/outfit-display-ui/screens', process.env.DEVICE_UI_ONLINE ? 'online' : 'local');
fs.mkdirSync(output, { recursive: true });
const cameraImage = `data:image/jpeg;base64,${fs.readFileSync(
  path.join(root, 'apps/device/src/assets/home-photos/male.jpg')).toString('base64')}`;
const browser = await chromium.launch({
  headless: true,
  channel: 'chromium',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const errors = [];
const garments = DEMO_GARMENTS.map((sample, index) => ({
  id: 100 + index, merchantId: DEMO_MERCHANT_ID, title: sample.title, gender: sample.gender,
  setType: sample.setType, category: sample.category, color: sample.color, scenes: [],
  imagePath: `media/garments/${sample.key}.jpg`, xmaxUrl: `https://example.invalid/${sample.key}.jpg`,
}));
const keyRequests = [];
const stopMessage = '测试在 Xmax 连接前停止';
const names = ['流行男装', '流行女装', '童装', '运势穿搭', '热门榜', 'AI智趣推荐',
  '星座轮盘', '角色体验', '线上款式'];
const sizes = [
  { width: 1080, height: 1920 }, { width: 1440, height: 900 },
  { width: 768, height: 1024 }, { width: 390, height: 844 }, { width: 320, height: 740 },
];

async function open(viewport, { pending = false, broken = false, demo = true, empty = false,
  defaultHome = false, theme = 'black', brokenCover = false, invalidIdentity = false } = {}) {
  const context = await browser.newContext({ viewport, permissions: ['camera'] });
  await context.addInitScript(({ faceImage }) => {
    localStorage.setItem('shanshang.device', JSON.stringify({ code: 'UITEST88', token: 'local-ui-test' }));
    const NativeWorker = window.Worker;
    const workerProbe = window.__deviceUiHeadMock = { workers: [], posts: [], heads: 0 };
    class TestWorker {
      constructor(url, options) {
        this.mock = String(url).includes('headDetector.worker');
        workerProbe.workers.push({ url: String(url), mock: this.mock });
        this.native = this.mock ? null : new NativeWorker(url, options);
        this.onmessage = null;
        this.onerror = null;
      }
      postMessage(message, transfer) {
        if (!this.mock) {
          this.native.postMessage(message, transfer);
          return;
        }
        workerProbe.posts.push(message.type);
        queueMicrotask(() => {
          if (message.type === 'init') this.onmessage?.({ data: { type: 'ready' } });
          if (message.type === 'frame') {
            const canvas = new OffscreenCanvas(message.image.width, message.image.height);
            const context = canvas.getContext('2d');
            context.fillStyle = '#808080'; context.fillRect(0,0,canvas.width,canvas.height);
            const input = canvas.transferToImageBitmap();
            message.image.close?.();
            message.remote?.close();
            workerProbe.heads += 1;
            this.onmessage?.({ data: { type: 'heads', boxes: [{ x: .24, y: .06, width: .52, height: .62 }],
              generation:message.generation,timestamp:message.timestamp,input,output:null,elapsed:1,coverage:0,
              timings:{face:1,local:0,remote:0,composite:0} } });
          }
        });
      }
      terminate() {
        this.native?.terminate();
      }
    }
    Object.defineProperty(window, 'Worker', { configurable: true, value: TestWorker });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => {
          const canvas = document.createElement('canvas');
          canvas.width = 960;
          canvas.height = 1280;
          const context = canvas.getContext('2d');
          const image = new Image();
          image.src = faceImage;
          await image.decode();
          const scale = Math.max(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
          const width = image.naturalWidth * scale;
          const height = image.naturalHeight * scale;
          const draw = () => {
            context.fillStyle = '#d8d9dc';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
          };
          draw();
          setInterval(draw, 40);
          return canvas.captureStream(24);
        },
      },
    });
  }, { faceImage: cameraImage });
  const page = await context.newPage();
  if (invalidIdentity) await page.clock.install();
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/api/**', async route => {
    if (process.env.DEVICE_EXPECTED_API) assert.ok(
      new URL(route.request().url()).pathname.startsWith(process.env.DEVICE_EXPECTED_API));
    const endpoint = new URL(route.request().url()).pathname.split('/api/')[1];
    if (endpoint === 'device/status' && invalidIdentity) {
      await route.fulfill({ status: 401, json: { error: { code: 'DEVICE_UNAUTHENTICATED', message: '设备凭证无效' } } });
      return;
    }
    let data;
    switch (endpoint) {
      case 'device/status': data = { code: 'UITEST88', status: pending ? 'pending' : 'bound', background: theme }; break;
      case 'device/config': data = { platformName: '闪裳Live', background: theme, idleMinutes: 60 }; break;
      case 'device/playlist': data = { items: [], version: 'test' }; break;
      case 'device/garments': data = { items: empty ? [] : garments }; break;
      case 'device/fun/config': data = { zodiacWheel: null, recommendOptions: null, fortuneLibrary: null }; break;
      case 'device/hot':
      case 'device/dramas': data = { items: [] }; break;
      case 'device/heartbeat':
      case 'device/events':
      case 'device/tryon/error':
      case 'device/tryon/segments': data = { ok: true, background: theme }; break;
      case 'device/xmax-key':
        keyRequests.push(route.request().method());
        await route.fulfill({ status: 503, json: { error: { code: 'XMAX_NOT_CONFIGURED', message: stopMessage } } });
        return;
      default: throw new Error(`Unexpected API call: ${endpoint}`);
    }
    await route.fulfill({ json: data });
  });
  await page.route('**/api/media/garments/*.jpg', async route => {
    const sample = DEMO_GARMENTS.find(item => new URL(route.request().url()).pathname.endsWith(`/${item.key}.jpg`));
    assert.ok(sample);
    await route.fulfill({ path: path.join(root, 'apps/device/src/assets/demo-home', `${sample.key}.jpg`) });
  });
  if (broken) await page.route('**/api/media/garments/male.jpg', route => route.abort());
  if (brokenCover) await page.route(/\/(?:home-photos\/male|assets\/male-)[^/]*\.jpg/,
    route => route.request().resourceType() === 'image' ? route.abort() : route.continue());
  const url = new URL(base);
  if (defaultHome) url.search = '';
  else url.searchParams.set('home', demo ? 'demo' : 'standard');
  await page.goto(url.href);
  return { page, context };
}

async function home(page) {
  await page.getByRole('button', { name: '返回首页', exact: true }).click();
  await page.locator('.demo-cover').first().waitFor();
  assert.equal(await page.locator('#view video, #view canvas, .tryon, .tryon-thumb, .tryon-local').count(), 0,
    '返回首页后移除实时画面、画布和试穿浮层');
  assert.equal(await page.locator('.demo-home').count(), 1);
}

async function layout(page, viewport) {
  await page.waitForFunction(() => [...document.querySelectorAll('.demo-picture img')]
    .every(image => image.complete && image.naturalWidth > 0));
  await page.evaluate(async () => {
    await Promise.all([...document.querySelectorAll('.demo-picture img, .brand-logo')].map(image => image.decode()));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const result = await page.evaluate(() => {
    const rect = el => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const buttons = [...document.querySelectorAll('.demo-home button')].map(rect);
    return { buttons, images: [...document.querySelectorAll('.demo-picture')].map(rect),
      title: rect(document.querySelector('.demo-heading h1')),
      titleSize: parseFloat(getComputedStyle(document.querySelector('.demo-heading h1')).fontSize),
      overflow: document.documentElement.scrollWidth > innerWidth,
      textFits: [...document.querySelectorAll('.demo-label')].every(el => el.scrollWidth <= el.clientWidth),
      background: getComputedStyle(document.querySelector('#app')).backgroundColor,
      first: rect(document.querySelector('.demo-cover-grid')), last: rect(document.querySelector('.demo-secondary-grid')) };
  });
  assert.equal(result.overflow, false);
  assert.ok(result.textFits, '全部图片下方的文字完整');
  assert.equal(await page.getByRole('button', { name: '体型尺码', exact: true }).count(), 0);
  for (const key of ['zodiac', 'drama', 'ads']) {
    const image = page.locator(`[data-entry-key="${key}"] img`);
    const expected = key === 'zodiac' ? 'zodiac-wheel' : key;
    const src = await image.getAttribute('src');
    assert.ok(src.includes(`/${expected}.jpg`) || src.includes(`/${expected}-`), `${key} 使用独立参考图片`);
  }
  for (const [index, image] of result.images.entries()) {
    const ratio = index < 6 ? 1 : 16 / 9;
    assert.ok(Math.abs(image.width / image.height - ratio) < .02, '上方六张方图、下方三张完整横图');
  }
  for (const button of result.buttons) {
    assert.ok(button.width >= 44 && button.height >= 44, '触摸目标最小尺寸');
    assert.ok(button.x >= 0 && button.right <= viewport.width + 1, '按钮不出屏');
  }
  for (let i = 0; i < result.buttons.length; i++) {
    for (const other of result.buttons.slice(i + 1)) {
      const current = result.buttons[i];
      assert.ok(current.right <= other.x + 1 || other.right <= current.x + 1 ||
        current.bottom <= other.y + 1 || other.bottom <= current.y + 1, '入口互不遮挡');
    }
  }
  if (viewport.width >= 768) assert.ok(result.buttons.every(b => b.bottom <= viewport.height),
    `大屏首屏显示全部入口: ${JSON.stringify(result)}`);
  if (viewport.height === 1920) {
    if (!process.env.DEVICE_UI_BASELINE) {
      const baseline = JSON.parse(fs.readFileSync(path.join(root, 'discuss/outfit-display-ui/screens/baseline/local/home-1080.json'), 'utf8'));
      assert.ok(result.first.y < baseline.first.y, '主要入口高于旧版本');
      assert.ok(result.titleSize > baseline.titleSize, '标题大于旧版本');
      assert.ok(result.images.every((image, index) => image.width > baseline.images[index].width), '入口图片大于旧版本');
      assert.ok(Math.abs((result.title.x + result.title.right) / 2 - viewport.width / 2) <= 1, '标题居中');
    }
  }
  assert.equal(result.background, 'rgb(255, 255, 255)', '设备首页统一白色');
  return result;
}

try {
  if (process.env.DEVICE_UI_BASELINE) {
    const { page, context } = await open(sizes[0]);
    await page.locator('.demo-cover').first().waitFor();
    const result = await layout(page, sizes[0]);
    await page.screenshot({ path: path.join(output, 'home-1080.png'), fullPage: true });
    fs.writeFileSync(path.join(output, 'home-1080.json'), JSON.stringify(result, null, 2));
    await context.close();
    console.log(`PASS homepage baseline: ${output}`);
  } else {
  if (process.env.DEVICE_UI_DEFAULT_DEMO) {
    const { page, context } = await open(sizes[0], { defaultHome: true });
    await page.locator('.demo-cover').first().waitFor();
    assert.equal(await page.locator('.demo-cover').count(), names.length);
    await page.getByRole('button', { name: '精选试穿', exact: true }).click();
    await page.locator('.garment-card').first().waitFor();
    assert.equal(await page.locator('.garment-card').count(), 6);
    assert.equal(new URL(page.url()).search, '');
    await context.close();
    console.log('PASS /mc/ default homepage and demo selection');
  }
  for (const viewport of sizes) {
    const { page, context } = await open(viewport);
    await page.locator('.demo-cover').first().waitFor();
    assert.deepEqual(await page.locator('.demo-label').allTextContents(), names);
    const homeLayout = await layout(page, viewport);
    fs.writeFileSync(path.join(output, `home-${viewport.width}.json`), JSON.stringify(homeLayout, null, 2));
    await page.screenshot({ path: path.join(output, `home-${viewport.width}.png`), fullPage: true });
    for (const [name, choices] of [['星座轮盘', 12], ['AI智趣推荐', 3], ['运势穿搭', 12]]) {
      await page.getByRole('button', { name, exact: true }).click();
      await page.getByRole('heading', { name, exact: true }).waitFor();
      assert.equal(await page.locator('.pick').count(), choices);
      await page.screenshot({ path: path.join(output, `${name}-${viewport.width}.png`), fullPage: true });
      await home(page);
    }
    await page.getByRole('button', { name: '热门榜', exact: true }).click();
    await page.getByText('暂无内容', { exact: true }).waitFor();
    await home(page);
    for (const label of names.slice(0, 3)) {
      const before = keyRequests.length;
      await page.getByRole('button', { name: label, exact: true }).click();
      await page.getByRole('heading', { name: label, exact: true }).waitFor();
      for (const type of ['上装', '下装', '套装'])
        await page.locator('.catalog-filters').getByRole('button', { name: type, exact: true }).waitFor();
      assert.equal(await page.locator('.outfit-types').count(), 0);
      assert.equal(keyRequests.length, before, '分类图片先选择衣服，不直接启动试穿');
      await home(page);
    }
    for (const garment of garments) {
      await page.getByRole('button', { name: '精选试穿', exact: true }).click();
      await page.locator('.garment-card').first().waitFor();
      assert.equal(await page.locator('.garment-card').count(), 6);
      const before = keyRequests.length;
      await page.locator('.garment-card').filter({ hasText: garment.title }).click();
      try {
        await page.getByText(stopMessage, { exact: true }).waitFor();
      } catch (error) {
        const status = await page.locator('.tryon-status-text').textContent().catch(() => '');
        const headMock = await page.evaluate(() => window.__deviceUiHeadMock).catch(() => null);
        await page.screenshot({
          path: path.join(output, `tryon-diagnostic-${viewport.width}.png`),
          fullPage: true,
          animations: 'disabled',
        });
        throw new Error(`等待 Xmax 停止提示失败；当前状态：${status || '无'}；头部模拟：${JSON.stringify(headMock)}；页面错误：${errors.join(' | ') || '无'}`, {
          cause: error,
        });
      }
      const controls = await page.evaluate(() => {
        const rect = selector => {
          const r = document.querySelector(selector).getBoundingClientRect();
          return { x: r.x, right: r.right, y: r.y, bottom: r.bottom };
        };
        return { actions: rect('.tryon-status-actions'), side: rect('.tryon-bar'), end: rect('.tryon-end') };
      });
      assert.ok(controls.actions.right <= controls.side.x, '失败重试和返回操作不被右侧栏遮挡');
      assert.ok(controls.actions.bottom <= controls.end.y || controls.actions.x >= controls.end.right,
        '失败操作不与结束按钮重叠');
      assert.equal(keyRequests.length, before + 1);
      assert.equal(await page.locator('.tryon-thumb.active img').getAttribute('alt'), garment.title);
      assert.equal(await page.locator('.tryon-thumb').count(), 6);
      if (garment === garments[0]) await page.screenshot({
        path: path.join(output, `tryon-error-${viewport.width}.png`), fullPage: true, animations: 'disabled',
      });
      await page.getByRole('button', { name: '结束试穿', exact: true }).click();
      await page.locator('.tryon-sidebar').getByRole('button', { name: '返回', exact: true }).click();
      await page.getByRole('heading', { name: '精选试穿', exact: true }).waitFor();
      await home(page);
    }
    await page.reload();
    await page.locator('.demo-cover').first().waitFor();
    assert.equal(await page.locator('.demo-cover').count(), names.length);
    console.log(`PASS ${viewport.width}x${viewport.height}: photo navigation, categories, fun, six Xmax entries, cleanup, reload`);
    await context.close();
  }

  for (const theme of ['black', 'white']) {
    const { page, context } = await open(sizes[1], { demo: false, theme });
    await page.locator('.demo-cover').first().waitFor();
    await page.evaluate(async () => {
      await Promise.all([...document.querySelectorAll('.demo-picture img, .brand-logo')].map(image => image.decode()));
    });
    assert.equal(await page.locator('.demo-cover').count(), names.length);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#app')).backgroundColor),
      'rgb(255, 255, 255)');
    await page.screenshot({ path: path.join(output, `home-${theme}-1440.png`), fullPage: true });
    await page.getByRole('button', { name: 'AI智趣推荐', exact: true }).click();
    await page.getByRole('heading', { name: 'AI智趣推荐', exact: true }).waitFor();
    await page.screenshot({ path: path.join(output, `recommend-${theme}-1440.png`), fullPage: true });
    await home(page);
    await page.getByRole('button', { name: '运势穿搭', exact: true }).click();
    await page.getByRole('tab', { name: '五行穿搭', exact: true }).click();
    await page.locator('.pick').filter({ hasText: '新灵感' }).click();
    await page.locator('.pick').filter({ hasText: '女士' }).click();
    await page.locator('.element-result').waitFor();
    assert.equal(await page.locator('.garment-card').count(), 3);
    assert.ok(['0px', 'normal'].includes(await page.locator('.element-result').evaluate(el => getComputedStyle(el).letterSpacing)));
    await page.screenshot({ path: path.join(output, `elements-${theme}-1440.png`), fullPage: true });
    await context.close();
  }
  const pending = await open(sizes[3], { pending: true });
  await pending.page.getByText('设备尚未绑定', { exact: true }).waitFor();
  assert.equal(await pending.page.locator('.demo-cover').count(), 0);
  await pending.context.close();

  for (const viewport of [sizes[0], sizes[3]]) {
    const invalid = await open(viewport, { invalidIdentity: true });
    await invalid.page.getByText('设备凭证暂时无法验证，已保留原设备码', { exact: true }).waitFor();
    await invalid.page.clock.runFor(45_000);
    assert.equal(await invalid.page.locator('.code').textContent(), 'UITEST88');
    assert.equal(await invalid.page.evaluate(() => JSON.parse(localStorage.getItem('shanshang.device')).code), 'UITEST88');
    invalid.page.on('dialog', dialog => dialog.dismiss());
    await invalid.page.getByRole('button', { name: '重新登记设备', exact: true }).click();
    await invalid.page.clock.runFor(15_000);
    assert.equal(await invalid.page.locator('.code').textContent(), 'UITEST88');
    assert.equal(await invalid.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await invalid.page.screenshot({ path: path.join(output, `identity-invalid-${viewport.width}.png`), fullPage: true });
    await invalid.context.close();
  }

  const broken = await open(sizes[3], { broken: true, brokenCover: true });
  await broken.page.locator('.demo-picture.is-unavailable').first().waitFor();
  await broken.page.getByRole('button', { name: '流行男装', exact: true }).click();
  await broken.page.getByRole('heading', { name: '流行男装', exact: true }).waitFor();
  await home(broken.page);
  await broken.page.getByRole('button', { name: '精选试穿', exact: true }).click();
  await broken.page.locator('.garment-card').filter({ hasText: garments[0].title }).click();
  await broken.page.getByText(stopMessage, { exact: true }).waitFor();
  await broken.context.close();

  const empty = await open(sizes[3], { empty: true });
  await empty.page.locator('.demo-cover').first().waitFor();
  assert.equal(await empty.page.locator('.demo-cover').count(), names.length, '余额不足不隐藏玩法导航');
  await empty.page.getByRole('button', { name: '精选试穿', exact: true }).click();
  await empty.page.locator('.demo-empty').waitFor();
  assert.equal(await empty.page.locator('.garment-card').count(), 0, '没有可见服饰不能试穿');
  await empty.page.screenshot({ path: path.join(output, 'empty-mobile.png'), fullPage: true });
  await home(empty.page);
  await empty.page.getByRole('button', { name: '星座轮盘', exact: true }).click();
  assert.equal(await empty.page.locator('.pick').count(), 12);
  await empty.context.close();
  assert.deepEqual(errors, []);
  console.log(`PASS black/white themes, standard home, binding, retained invalid identity, broken images, empty garments; screenshots: ${output}`);
  }
} finally {
  await browser.close();
}
