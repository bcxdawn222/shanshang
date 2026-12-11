import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openFixture } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const screensDir = path.join(root, 'spec/changes/body-posture-sizing/screens');
fs.mkdirSync(screensDir, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
};

process.env.DEVICE_UI_DIST = '1';

function startStatic(distDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const stripped = urlPath.replace(/^\/(?:mc|sl\/admin)\//, '/');
      const rel = stripped === '/' ? 'index.html' : stripped.replace(/^\/+/, '');
      let file = path.join(distDir, rel);
      if (!file.startsWith(distDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        file = path.join(distDir, 'index.html');
      }
      const ext = path.extname(file);
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, base: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright'
);

const { server: devServer, base: deviceBase } = await startStatic(path.join(root, 'apps/device/dist'));
const { server: adminServer, base: adminBase } = await startStatic(path.join(root, 'apps/admin/dist'));
const browser = await chromium.launch({ headless: true, channel: 'chromium' });

const chartFixture = {
  items: [
    {
      id: 101,
      merchantId: 2,
      brand: '极光服饰',
      categoryId: 2,
      audience: 'adult',
      gender: 'female',
      fit: 'regular',
      sizeSystem: 'US',
      measurementKind: 'garment',
      sourceNote: '品牌官方成衣尺码表',
      enabled: true,
      rows: [
        { label: 'S', height: { min: 155, max: 162 }, chest: { min: 88, max: 94 }, waist: { min: 68, max: 74 }, hip: null, dims: { height: { min: 155, max: 162 }, chest: { min: 88, max: 94 }, waist: { min: 68, max: 74 }, shoulder: { min: 38, max: 40 } } },
        { label: 'M', height: { min: 162, max: 169 }, chest: { min: 95, max: 102 }, waist: { min: 75, max: 82 }, hip: null, dims: { height: { min: 162, max: 169 }, chest: { min: 95, max: 102 }, waist: { min: 75, max: 82 }, shoulder: { min: 40, max: 42 } } },
        { label: 'L', height: { min: 169, max: 176 }, chest: { min: 103, max: 110 }, waist: { min: 83, max: 90 }, hip: null, dims: { height: { min: 169, max: 176 }, chest: { min: 103, max: 110 }, waist: { min: 83, max: 90 }, shoulder: { min: 42, max: 44 } } },
      ],
    },
    {
      id: 102,
      merchantId: 2,
      brand: '极光童装',
      categoryId: 2,
      audience: 'child',
      gender: 'unisex',
      fit: 'regular',
      measurementKind: 'body',
      sourceNote: '童装身高对照表',
      enabled: true,
      rows: [
        { label: '120', height: { min: 115, max: 125 }, chest: null, waist: null, hip: null, dims: { height: { min: 115, max: 125 } } },
        { label: '130', height: { min: 125, max: 135 }, chest: null, waist: null, hip: null, dims: { height: { min: 125, max: 135 } } },
      ],
    },
  ],
  rules: [
    {
      categoryId: 2,
      categoryName: 'T恤',
      garmentGroup: 'top',
      weights: { chest: 1, shoulder: 0.6, waist: 0.35, height: 0.3, weight: 0.25 },
      ease: {
        slim: { chest: 4, waist: 4, shoulder: 1 },
        regular: { chest: 8, waist: 8, shoulder: 2 },
        loose: { chest: 14, waist: 14, shoulder: 4 },
        oversize: { chest: 20, waist: 20, shoulder: 7 },
      },
    },
  ],
  garments: [
    { id: 1, title: '极光法式通勤衬衫', gender: 'female', categoryId: 2, categoryName: 'T恤', imagePath: '', sizeChartId: 101 },
    { id: 2, title: '无尺码表连衣裙', gender: 'female', categoryId: 1, categoryName: '连衣裙', imagePath: '', sizeChartId: null },
    { id: 3, title: '极光童装纯棉T恤', gender: 'kid', categoryId: 2, categoryName: 'T恤', imagePath: '', sizeChartId: 102 },
  ],
};

try {
  // 1. 设备端测试：默认 sizing.enabled=false 时隐藏入口；开启后展示入口 + 降级点选 + 体型推荐 + 试穿页推荐码 + 标定向导
  {
    const { page, context } = await openFixture(browser, root, deviceBase, { width: 1080, height: 1920 }, { home: true });
    assert.equal(await page.getByRole('button', { name: '体型尺码', exact: true }).count(), 0, '默认关闭时不展示体型尺码入口');
    assert.equal(await page.evaluate(() => performance.getEntriesByType('resource')
      .some(entry => /bodyPose|bodySizing|pose_landmarker/.test(entry.name))), false, '默认首页不预加载量体算法');
    await context.close();
  }

  {
    const { page, context } = await openFixture(browser, root, deviceBase, { width: 1080, height: 1920 }, { home: true });
    const capturedTelemetry = [];
    await page.route('**/api/device/config', route =>
      route.fulfill({
        json: {
          platformName: '闪裳Live',
          logoUrl: '',
          background: 'white',
          tryonMaxMinutes: 5,
          idleMinutes: 4,
          maintenancePinConfigured: true,
          voiceAgent: { enabled: false, devTextInput: false, maxAudioSeconds: 15, maxTextLength: 200 },
          sizing: { enabled: true, calibration: null },
          contact: {
            companyName: '智创交互科技',
            phone: '13800138000',
            address: '江苏省南通市创新中心',
            companyIntro: '我司主营包括AI接待终端、展厅讲解设备、服务设备、工程现场辅助记录设备、智能巡检与异常提醒设备，以及具有语音识别、图像识别能力的专业交互设备。我们会根据客户场所、使用对象、网络条件、安全要求和售后条件，确定合适的终端和能力组合。',
            agencyText: '诚邀全国各地渠道伙伴、系统集成商与商业空间运营方合作，提供场景定制方案、软硬件交付部署及长期售后技术支持。',
            wechatQrUrl: '',
          },
        },
      }),
    );
    await page.route('**/api/device/heartbeat', route =>
      route.fulfill({
        json: { ok: true, status: 'bound', code: 'TEST0001', merchantId: 2, background: 'white', sizingEnabled: true, serverTime: Date.now() },
      }),
    );
    await page.route('**/api/device/size-charts', route => route.fulfill({ json: chartFixture }));
    await page.route('**/api/device/sizing-events', async route => {
      capturedTelemetry.push(route.request().postDataJSON());
      await route.fulfill({ json: { ok: true, counted: true } });
    });
    await page.route('**/api/device/maintenance/verify', route =>
      route.fulfill({ json: { ok: true, validUntil: Date.now() + 600_000, verifier: '' } }),
    );
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '体型尺码', exact: true }).waitFor();
    await page.screenshot({ path: path.join(screensDir, 'home-sizing-enabled-1080.png') });

    // 验证 5 连点维护 PIN 门禁 -> 体型尺码设置（一键开关 + 折叠的可选机位标定）
    const title = page.locator('[data-maintenance-trigger="true"]');
    for (let i = 0; i < 5; i += 1) await title.click();
    await page.getByLabel('维护 PIN 码', { exact: true }).fill('886629');
    await page.getByRole('button', { name: '确认进入' }).click();
    await page.getByRole('button', { name: /体型尺码/ }).waitFor();
    await page.getByRole('button', { name: /体型尺码/ }).click();
    await page.getByText('体型尺码设置').waitFor();
    await page.getByRole('button', { name: '进入门店机位标定（可选）' }).click();
    await page.getByText('体型尺码 · 门店机位标定（可选）').waitFor();
    await page.screenshot({ path: path.join(screensDir, 'calibration-modal-1080.png') });
    await page.locator('.sizing-cal-modal .device-settings-actions').getByRole('button', { name: '关闭', exact: true }).click();

    // 进入体型尺码页：默认摄像头自动扫描优先（零表单打扰），点开「手动微调」可点选身高体重出穿搭身形与推荐码
    await page.getByRole('button', { name: '体型尺码', exact: true }).click();
    await page.locator('.sizing-scan-hero').waitFor();
    await page.getByRole('button', { name: '手动微调', exact: true }).click();
    await page.getByText('当前设备尚未机位标定').waitFor();
    await page.getByRole('button', { name: '165cm', exact: true }).click();
    await page.getByRole('button', { name: '58kg', exact: true }).click();
    await page.locator('.sizing-shape-card').waitFor();
    await page.locator('.sizing-match-card .sizing-size-main').waitFor();
    const sizeText = await page.locator('.sizing-match-card .sizing-size-main').textContent();
    assert.ok(/[SML]/.test(sizeText || ''), `应输出有效推荐码，实际：${sizeText}`);
    await page.screenshot({ path: path.join(screensDir, 'sizing-adult-1080.png') });

    // 切到未关联尺码表服饰，验证明确拒码
    await page.getByLabel('选择目标服饰').selectOption('2');
    const unlinkedText = await page.locator('.sizing-match-card').textContent();
    assert.ok(unlinkedText?.includes('暂无确定尺码'), `未关联表应提示暂无确定尺码，实际：${unlinkedText}`);

    // 切到童装模式：仅手选身高查表，且隐藏成人采集与身形推荐块
    await page.getByRole('button', { name: '童装（手选身高）', exact: true }).click();
    await page.getByRole('button', { name: '130cm', exact: true }).click();
    assert.equal(await page.locator('.sizing-quick-opts').isVisible(), false, '童装模式不得展示成人选项');
    assert.equal(await page.locator('.sizing-actions').isVisible(), false, '童装模式不得展示摄像头采集按钮');
    assert.equal(await page.locator('.sizing-shape-card').isVisible(), false, '童装模式不得展示成人穿搭身形卡');
    assert.equal(await page.locator('.sizing-recs').isVisible(), false, '童装模式不得展示成人推荐列表');
    const kidText = await page.locator('.sizing-match-card .sizing-size-main').textContent();
    assert.ok(kidText?.includes('130'), `童装 130cm 应命中 130 码，实际：${kidText}`);
    await page.screenshot({ path: path.join(screensDir, 'sizing-child-1080.png') });

    // 切回成人并点击一键试穿 -> 验证试穿页带出当前会话推荐码
    await page.getByRole('button', { name: '成人穿搭与尺码', exact: true }).click();
    await page.getByRole('button', { name: '165cm', exact: true }).click();
    await page.getByRole('button', { name: '58kg', exact: true }).click();
    await page.locator('.sizing-rec-tryon').first().click();
    await page.locator('.badge-sizing').waitFor();
    const badgeText = await page.locator('.badge-sizing').textContent();
    assert.ok(badgeText?.includes('推荐尺码：'), `试穿页应展示会话推荐码，实际：${badgeText}`);
    await page.screenshot({ path: path.join(screensDir, 'tryon-size-badge-1080.png') });

    // 验证纯内存会话：不写入 localStorage/sessionStorage，且触发 pagehide 后清空会话推荐码
    const storageDump = await page.evaluate(() => ({
      local: Object.entries(localStorage),
      session: Object.entries(sessionStorage),
    }));
    const serializedStorage = JSON.stringify(storageDump);
    assert.equal(/heightCm|waist|chest|bodyShape|sizingSession/i.test(serializedStorage), false,
      `不得将体型围度或会话写入本地存储: ${serializedStorage}`);
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await page.locator('.tryon-back').click();
    await page.getByRole('button', { name: '返回首页', exact: true }).click();
    await page.getByRole('button', { name: '流行男装', exact: true }).click();
    await page.locator('.garment-card').first().waitFor();
    await page.locator('.garment-card').first().click();
    await page.locator('.tryon-back').waitFor();
    assert.equal(await page.locator('.badge-sizing').isVisible(), false, 'pagehide 清空会话后再次试穿不得残留上一位顾客推荐码');

    // 验证所有外发遥测不含原始厘米或图像
    for (const ev of capturedTelemetry) {
      assert.equal('heightCm' in ev, false);
      assert.equal('chest' in ev, false);
      assert.equal('image' in ev, false);
    }

    // 验证中英文一键切换与海外英制（ft'in" / lbs / US 尺码体系）体验
    await page.locator('.tryon-back').click();
    await page.getByRole('button', { name: '返回首页', exact: true }).click();
    await page.locator('.demo-home-lang').click();
    await page.getByRole('heading', { name: 'Style Studio', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Body & Size', exact: true }).waitFor();
    await page.screenshot({ path: path.join(screensDir, 'home-en-1080.png') });

    await page.getByRole('button', { name: 'Body & Size', exact: true }).click();
    await page.getByRole('button', { name: 'Fine-Tune', exact: true }).click();
    await page.getByRole('button', { name: "5'5\"", exact: true }).click();
    await page.getByRole('button', { name: '130 lbs', exact: true }).click();
    await page.locator('.sizing-shape-card').waitFor();
    const enShapeText = await page.locator('.sizing-shape-card').textContent();
    assert.ok(/Shape/i.test(enShapeText || ''), `英文模式应展示英文身形文案，实际：${enShapeText}`);
    const enSizeText = await page.locator('.sizing-match-card .sizing-size-main').textContent();
    assert.ok(/US\s+[SML]/.test(enSizeText || ''), `US 尺码体系应展示 US 前缀，实际：${enSizeText}`);
    assert.equal(await page.locator('.sizing-height-val').textContent(), "5'5\"");
    await page.screenshot({ path: path.join(screensDir, 'sizing-adult-en-imperial-1080.png') });

    // 验证体型页内手动切换公英制（ft·in·lbs -> cm·kg）
    await page.getByRole('button', { name: 'cm·kg', exact: true }).click();
    assert.equal(await page.locator('.sizing-height-val').textContent(), '165 cm');

    // 验证共创款「联系我们」页面（英文 + 中文，含裁剪二维码、公司简介、诚招代理与管理员配置电话）
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await page.getByRole('button', { name: 'Contact Us', exact: true }).click();
    await page.getByRole('heading', { name: 'Company Profile', exact: true }).waitFor();
    await page.getByRole('heading', { name: 'Partner With Us', exact: true }).waitFor();
    await page.getByText('+86 138 0013 8000', { exact: true }).waitFor();
    await page.locator('.contact-qr-img').evaluate(img => img.complete && img.naturalWidth > 100);
    await page.screenshot({ path: path.join(screensDir, 'contact-us-en-1080.png') });

    await page.locator('#lang-toggle').click();
    await page.getByRole('heading', { name: '公司简介', exact: true }).waitFor();
    await page.getByRole('heading', { name: '诚招代理', exact: true }).waitFor();
    await page.getByText('13800138000', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(screensDir, 'contact-us-zh-1080.png') });
    await context.close();
  }

  // 1b. 验证海外设备（defaultLocale=en, defaultUnit=imperial）开机自动进入英文 + 英制
  {
    const { page, context } = await openFixture(browser, root, deviceBase, { width: 1080, height: 1920 }, { home: true });
    await page.route('**/api/device/config', route =>
      route.fulfill({
        json: {
          platformName: 'ShanShang Live',
          logoUrl: '',
          background: 'white',
          tryonMaxMinutes: 5,
          idleMinutes: 4,
          maintenancePinConfigured: true,
          voiceAgent: { enabled: false, devTextInput: false, maxAudioSeconds: 15, maxTextLength: 200 },
          sizing: { enabled: true, calibration: null },
          locale: { defaultLocale: 'en', defaultUnit: 'imperial' },
        },
      }),
    );
    await page.route('**/api/device/heartbeat', route =>
      route.fulfill({
        json: {
          ok: true, status: 'bound', code: 'USNY0001', merchantId: 2, background: 'white',
          sizingEnabled: true, defaultLocale: 'en', defaultUnit: 'imperial', serverTime: Date.now(),
        },
      }),
    );
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Style Studio', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Body & Size', exact: true }).waitFor();
    assert.equal(await page.locator('#lang-toggle').textContent(), '中文');
    await context.close();
  }

  // 2. 管理端 / 商家端 UI 检查与截图
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.route('**/api/auth/me', route =>
      route.fulfill({ json: { account: { id: 1, role: 'admin', username: 'root', nickname: '管理员' }, settings: { platformName: '闪裳Live', logoUrl: '' } } }),
    );
    await page.route('**/api/admin/merchants**', route => route.fulfill({ json: { items: [{ id: 2, brandName: '极光服饰', username: 'm1' }] } }));
    await page.route('**/api/admin/devices', route =>
      route.fulfill({
        json: {
          items: [
            {
              id: 6, code: 'DEMO0006', name: '试点6号机', location: '一楼中庭', status: 'bound',
              boundAt: Date.now() - 86400_000, lastSeenAt: Date.now() - 5000, lastSeenIp: '127.0.0.1',
              merchantId: 2, merchantName: '极光服饰', merchantAccount: 'm1', shellCode: 'AABBCCDD11',
              sizingEnabled: true, sizingCalibratedAt: Date.now() - 3600_000,
              defaultLocale: 'en', defaultUnit: 'imperial', online: true, performance: null,
            },
          ],
        },
      }),
    );
    await page.goto(`${adminBase}#/admin/devices`, { waitUntil: 'networkidle' });
    await page.locator('.devices-table').getByText('试点6号机').waitFor();
    const sizingSwitch = page.locator('.devices-table').getByLabel('试点6号机 体型尺码开关');
    await sizingSwitch.waitFor({ state: 'attached' });
    assert.equal(await sizingSwitch.getAttribute('aria-checked'), 'true');
    await page.locator('.devices-table .el-scrollbar__wrap').evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await page.screenshot({ path: path.join(screensDir, 'admin-devices-1440.png') });
    // 切换后台为英文并校验导航与默认语言/单位列
    await page.locator('.lang-btn').click();
    await page.getByText('Admin Console').waitFor();
    await page.getByText('EN · Imperial').first().waitFor();
    await page.screenshot({ path: path.join(screensDir, 'admin-devices-en-1440.png') });

    // 验证总后台站点信息页支持管理员编辑公司名称、电话、地址、简介、诚招代理与二维码
    await page.route('**/api/admin/site-extras', route =>
      route.fulfill({
        json: {
          companyName: '智创交互科技',
          contactPhone: '13800138000',
          contactAddress: '江苏省南通市创新中心',
          companyIntro: '我司主营包括AI接待终端、展厅讲解设备、服务设备、工程现场辅助记录设备、智能巡检与异常提醒设备，以及具有语音识别、图像识别能力的专业交互设备。我们会根据客户场所、使用对象、网络条件、安全要求和售后条件，确定合适的终端和能力组合。',
          agencyText: '诚邀全国各地渠道伙伴、系统集成商与商业空间运营方合作，提供场景定制方案、软硬件交付部署及长期售后技术支持。',
          wechatQrUrl: '',
          tipQrUrl: '',
        },
      }),
    );
    await page.locator('.lang-btn').click();
    await page.goto(`${adminBase}#/admin/site-extras`, { waitUntil: 'networkidle' });
    await page.getByText('公司简介').waitFor();
    await page.getByText('诚招代理说明').waitFor();
    await page.screenshot({ path: path.join(screensDir, 'admin-site-extras-1440.png') });
    await context.close();
  }

  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.route('**/api/auth/me', route =>
      route.fulfill({ json: { account: { id: 2, role: 'merchant', username: 'm1', nickname: '极光店长', status: 'approved' }, settings: { platformName: '闪裳Live', logoUrl: '' } } }),
    );
    await page.route('**/api/dicts', route =>
      route.fulfill({ json: { category: [{ id: 2, name: 'T恤' }, { id: 9, name: '裤装' }, { id: 10, name: '半身裙' }] } }),
    );
    await page.route('**/api/merchant/garments**', route =>
      route.fulfill({ json: { items: [{ id: 1, title: '极光法式通勤衬衫', brandName: '极光服饰' }] } }),
    );
    await page.route('**/api/merchant/size-charts**', route =>
      route.fulfill({
        json: {
          brandName: '极光服饰',
          total: 2,
          items: [
            { ...chartFixture.items[0], readOnly: false },
            { ...chartFixture.items[0], id: 105, merchantId: null, readOnly: true, sourceNote: '平台公用标准表' },
          ],
        },
      }),
    );
    await page.route('**/api/merchant/stats/sizing**', route =>
      route.fulfill({
        json: {
          from: '2026-11-01', to: '2026-11-30', totalSessions: 42, manualAdjustedSessions: 9, sideViewSessions: 14,
          bySize: [
            { categoryId: 2, categoryName: 'T恤', label: 'M', count: 21 },
            { categoryId: 2, categoryName: 'T恤', label: 'L', count: 15 },
            { categoryId: 9, categoryName: '裤装', label: 'M', count: 6 },
          ],
          byConfidence: { high: 12, medium: 24, low: 5, none: 1 },
          byBodyShape: { H: 14, X: 9, A: 11, O: 3, V: 5, unknown: 0 },
        },
      }),
    );
    await page.goto(`${adminBase}#/merchant/size-charts`, { waitUntil: 'networkidle' });
    await page.getByText('极光服饰尺码表').waitFor();
    await page.getByText('平台公用').waitFor();
    await page.screenshot({ path: path.join(screensDir, 'merchant-size-charts-1440.png') });

    await page.goto(`${adminBase}#/merchant/stats?view=sizing`, { waitUntil: 'networkidle' });
    await page.getByText('体型尺码推荐总次数').waitFor();
    await page.getByText('42', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(screensDir, 'merchant-sizing-stats-1440.png') });

    // 切换商家后台为英文并检查尺码表编辑器的英制 (in/lbs) 与 US 尺码体系
    await page.locator('.lang-btn').click();
    await page.getByText('Total Sizing Sessions').waitFor();
    await page.goto(`${adminBase}#/merchant/size-charts`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Edit' }).first().click();
    await page.getByText('Imperial (in / lbs)').waitFor();
    await page.getByText('Size System').waitFor();
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(screensDir, 'merchant-chart-editor-en-imperial-1440.png') });
    await context.close();
  }

  console.log('UI SIZING V2 CHECK PASSED: 15 screenshots captured');
} finally {
  await browser.close();
  devServer.close();
  adminServer.close();
}
