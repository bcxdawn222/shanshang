import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from '../apps/admin/node_modules/typescript/lib/typescript.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
assert.equal(new URL(base).hostname, '127.0.0.1', '性能采样只允许本机隔离环境');
const folder = path.join(root, 'logs', `tryon-profile-${new Date().toISOString().replace(/[:.]/g, '-')}`);
fs.mkdirSync(folder, { recursive: true });
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const observations = [];
try {
  for (const rate of [1, 4]) for (const mode of ['cold', 'sdk-entry', 'rtc-pending', 'agora-pending', 'rtc-warm']) for (let repeat = 1; repeat <= 2; repeat++) {
    const context = await browser.newContext({ permissions: ['camera'], viewport: { width: 1080, height: 1920 } });
    const page = await context.newPage(), blocked = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => {
      if (new URL(request.url()).origin === new URL(base).origin)
        console.error('LOCAL REQUEST FAILED', request.url(), request.failure()?.errorText);
    });
    page.on('response', response => { if (response.status() >= 400) console.error('LOCAL HTTP', response.status(), response.url()); });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(base).origin || url.pathname.startsWith('/api/')) {
        blocked.push(url.origin + url.pathname); return route.abort();
      }
      if (url.pathname === '/__startup_profile__') return route.fulfill({ contentType: 'text/html',
        body: '<!doctype html><html><body style="margin:0;background:#333"></body></html>' });
      return route.continue();
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    await cdp.send('Profiler.enable');
    await cdp.send('Performance.enable');
    await page.goto(new URL('/__startup_profile__', base).href);
    const transformed = await page.request.get(new URL('/src/views/xmaxSession.ts', base).href);
    assert.equal(transformed.status(), 200, '开发服务须已就绪');
    const source = ts.createSourceFile('xmaxSession.ts', await transformed.text(), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const imports = [];
    const walk = node => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteral(node.arguments[0]))
        imports.push(node.arguments[0].text);
      ts.forEachChild(node, walk);
    };
    walk(source);
    const modules = { sdk: imports.find(url => url.includes('@xmaxai_web-sdk.js')),
      agora: imports.find(url => url.includes('agora-rtc-sdk-ng.js')), trtc: imports.find(url => url.includes('trtc-sdk-v5.js')) };
    if (!modules.trtc) {
      const trtc = new URL('trtc-sdk-v5.js', new URL(modules.agora, base));
      trtc.search = new URL(modules.agora, base).search;
      modules.trtc = trtc.pathname + trtc.search;
    }
    assert.ok(Object.values(modules).every(Boolean), '使用应用实际转换后的完整模块URL，避免查询串不同造成重复实例');
    await page.evaluate(() => import('/src/views/tryonCamera.ts'));
    const preload = await page.evaluate(async ({ mode, modules }) => {
      const start = performance.now();
      window.profileModules = modules;
      window.profileLongTasks = [];
      window.profileObserver = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) window.profileLongTasks.push({ startMs: entry.startTime, durationMs: entry.duration });
      });
      window.profileObserver.observe({ entryTypes: ['longtask'] });
      if (mode === 'rtc-pending') {
        void Promise.all([import(modules.sdk), import(modules.agora), import(modules.trtc)]).catch(() => {});
      } else if (mode === 'agora-pending') {
        void Promise.all([import(modules.sdk), import(modules.agora)]).catch(() => {});
      } else if (mode !== 'cold') await import(modules.sdk);
      if (mode === 'rtc-warm') await Promise.all([import(modules.agora), import(modules.trtc)]);
      return performance.now() - start;
    }, { mode, modules });
    if (mode === 'sdk-entry' || mode === 'rtc-warm') await page.waitForLoadState('networkidle');
    await cdp.send('Profiler.start');
    const before = await cdp.send('Performance.getMetrics');
    let result;
    try {
      result = await page.evaluate(async () => {
        const { createTryonCamera, tryonStream } = await import('/src/views/tryonCamera.ts');
        const phases = [], frames = [], gaps = [];
        const start = performance.now();
        let lastTick = start, frameHandle = 0, video;
        const interval = setInterval(() => {
          const now = performance.now(); gaps.push(Math.max(0, now - lastTick - 20)); lastTick = now;
        }, 20);
        const measure = async (name, fn) => {
          const at = performance.now();
          const value = await fn();
          await new Promise(resolve => setTimeout(resolve, 0));
          phases.push({ name, startMs: at, durationMs: performance.now() - at });
          return value;
        };
        let source, manager, view, borrowed;
        try {
          const local = document.createElement('div');
          local.style.cssText = 'position:absolute;inset:0'; document.body.append(local);
          const camera = createTryonCamera(local);
          window.profileCamera = camera;
          source = await measure('camera_first_frame', () => camera.acquire(tryonStream(null)));
          video = camera.video;
          const frame = now => { frames.push(now); frameHandle = video.requestVideoFrameCallback(frame); };
          frameHandle = video.requestVideoFrameCallback(frame);
          const sdk = await measure('sdk_import', () => import(window.profileModules.sdk));
          await measure('client_manager_view', async () => {
            const client = new sdk.XmaxClient(new sdk.XmaxConfiguration({ apiKey: 'isolated-no-generation',
              environment: sdk.XmaxEnvironment.china, loggerOptions: sdk.XmaxLoggerOption.none }));
            manager = client.createRealtimeManager(new sdk.RealtimeConfiguration({ model: 'x2.1', isAdaptiveQualityEnabled: true }));
            view = new sdk.XmaxRealtimeVideoView({ videoContentMode: sdk.VideoContentMode.fill,
              isInteractionEnabled: false, fadeInDurationMs: 0 });
            Object.assign(view.element.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
            view.attach(document.body);
          });
          await measure('local_rtc_initialize_and_wrap', async () => {
            await manager.setRemoteVideoBeauty(undefined);
            await manager.setRemoteAudioVolume(0);
            borrowed = source.getVideoTracks()[0].clone();
            const settings = borrowed.getSettings();
            const stream = await manager.createExternalVideoStream({ videoTrack: borrowed,
              videoFormat: new sdk.RealtimeVideoFormat({ width: settings.width, height: settings.height,
                fps: 24, maximumBitrate: 3000, encoderPreference: sdk.RealtimeVideoEncoderPreference.maintainFramerate }) });
            view.track = stream.videoTrack;
          });
          const entryComplete = performance.now();
          await new Promise(resolve => setTimeout(resolve, 1200));
          const maxFrameGap = frames.slice(1).reduce((max, at, i) => Math.max(max, at - frames[i]), 0);
          const capture = source.getVideoTracks()[0].getSettings();
          return { startMs: start, entryCompleteMs: entryComplete, entryMs: entryComplete - start,
            phases, frameCount: frames.length, maxPreviewFrameGapMs: maxFrameGap,
            maxEventLoopDelayMs: Math.max(0, ...gaps),
            longTasks: window.profileLongTasks.filter(task => task.startMs >= start),
            capture: { width: capture.width, height: capture.height, frameRate: capture.frameRate }, generationStarted: false,
            rtcResources: performance.getEntriesByType('resource').map(entry => entry.name).filter(url => /agora-rtc-sdk-ng\.js|trtc-sdk-v5\.js/.test(url)) };
        } finally {
          clearInterval(interval);
          if (video && frameHandle) video.cancelVideoFrameCallback(frameHandle);
          view?.detach();
          await manager?.close();
          borrowed?.stop();
          window.profileCamera?.dispose();
          window.profileObserver.disconnect();
        }
      });
    } finally {
      const { profile } = await cdp.send('Profiler.stop');
      fs.writeFileSync(path.join(folder, `${mode}-cpu${rate}-${repeat}.cpuprofile`), JSON.stringify(profile));
      const after = await cdp.send('Performance.getMetrics');
      const metric = name => (after.metrics.find(m => m.name === name)?.value ?? 0) - (before.metrics.find(m => m.name === name)?.value ?? 0);
      if (result) result.mainThread = { taskMs: metric('TaskDuration') * 1000, scriptMs: metric('ScriptDuration') * 1000,
        layoutMs: metric('LayoutDuration') * 1000, styleMs: metric('RecalcStyleDuration') * 1000 };
    }
    assert.deepEqual(errors, [], '隔离采样页面出现未处理异常');
    assert.equal(new Set(result.rtcResources.filter(url => url.includes('agora-rtc-sdk-ng.js'))).size, 1,
      '不可重复载入不同URL的Agora模块再归因于热启动');
    const value = { mode, cpuThrottleRate: rate, repeat, preloadMs: preload, ...result,
      blockedExternalCount: blocked.length, blockedExternalOrigins: [...new Set(blocked.map(url => new URL(url).origin))] };
    observations.push(value);
    fs.writeFileSync(path.join(folder, 'summary.json'), JSON.stringify({ environment: 'local Chromium fake camera, no cloud generation', observations }, null, 2));
    console.log(JSON.stringify({ mode, rate, repeat, preloadMs: Math.round(preload), entryMs: Math.round(result.entryMs),
      maxUiDelayMs: Math.round(result.maxEventLoopDelayMs), phases: result.phases.map(p => [p.name, Math.round(p.durationMs)]),
      longTasks: result.longTasks.map(t => Math.round(t.durationMs)) }));
    await context.close();
  }
  console.log(`PROFILE: ${folder}`);
} finally { await browser.close(); }
