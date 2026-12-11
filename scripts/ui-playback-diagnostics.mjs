import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openFixture, sizes } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true });
try {
  const f = await openFixture(browser, root, process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/',
    sizes[3], { home: true });
  try {
    const p = f.page;
    await p.evaluate(async () => {
      const { observePlayback } = await import(new URL('./src/views/diagnostics.ts', location.href));
      const queue = await import(new URL('./src/diagnosticQueue.ts', location.href));
      const local = document.createElement('video'), remote = document.createElement('video');
      const output = document.createElement('div');
      output.append(remote);
      const canvas = document.createElement('canvas');
      local.srcObject = canvas.captureStream();
      const state = { localFrames: 1, remoteFrames: 10, visible: false };
      local.getVideoPlaybackQuality = () => ({ totalVideoFrames: state.localFrames, droppedVideoFrames: 0 });
      remote.getVideoPlaybackQuality = () => ({ totalVideoFrames: state.remoteFrames, droppedVideoFrames: 0 });
      const observer = observePlayback({ scene: 'tryon', local, output,
        resultVisible: () => state.visible }, queue.reportPlaybackIssue);
      observer.phase('generation');
      window.playbackTest = { state, observer, queue, stream: local.srcObject };
    });
    await p.clock.runFor(2000);
    await p.waitForFunction(() => JSON.parse(localStorage.getItem('shanshang.diagnostics.v1')).length === 0);
    assert.ok(f.audit.failures.some(row => row.errorCode === 'CAMERA_PREVIEW_STALLED'
      && row.failureStage === 'tryon_generation' && row.reasonCode === 'TRACK_LIVE'));
    await p.clock.runFor(4500);
    await p.evaluate(() => { window.playbackTest.state.localFrames++; });
    await p.clock.runFor(250);
    await p.waitForFunction(() => JSON.parse(localStorage.getItem('shanshang.diagnostics.v1')).length === 0);
    assert.ok(f.audit.failures.some(row => row.errorCode === 'CAMERA_PREVIEW_RECOVERED'
      && row.reasonCode === 'GAP_6_TO_10S'));
    await p.evaluate(() => {
      window.playbackTest.state.visible = true;
      window.playbackTest.observer.phase('result');
    });
    await p.clock.runFor(2000);
    await p.waitForFunction(() => JSON.parse(localStorage.getItem('shanshang.diagnostics.v1')).length === 0);
    assert.ok(f.audit.failures.some(row => row.errorCode === 'RESULT_VIDEO_STALLED'
      && row.failureStage === 'tryon_result'));
    await p.evaluate(() => {
      window.playbackTest.observer.dispose();
      window.playbackTest.stream.getTracks().forEach(track => track.stop());
    });
    const count = f.audit.failures.length;
    await p.clock.runFor(7000);
    assert.equal(f.audit.failures.length, count, '释放后不得继续上报');
    await p.route('**/api/device/tryon/error', route => route.fulfill({ status: 503, json: {} }));
    await p.evaluate(async () => {
      window.playbackTest.queue.reportPlaybackIssue({
        errorCode: 'UI_THREAD_STALLED', reasonCode: 'GAP_6_TO_10S', failureStage: 'tryon_generation',
      });
      await window.playbackTest.queue.flushDiagnostics();
    });
    assert.equal(await p.evaluate(() => window.playbackTest.queue.pendingDiagnostics()), 1);
    await p.unroute('**/api/device/tryon/error');
    await p.reload();
    await p.evaluate(async () => {
      const queue = await import(new URL('./src/diagnosticQueue.ts', location.href));
      await queue.flushDiagnostics();
    });
    assert.ok(f.audit.failures.some(row => row.errorCode === 'UI_THREAD_STALLED'
      && row.reasonCode === 'GAP_6_TO_10S'), '重启后补传仍保留故障类型');
    assert.deepEqual(f.audit.errors, []);
    assert.deepEqual(f.audit.unexpected, []);
    console.log('PASS 视频帧监测适配器、原始/结果停帧分类、恢复时长、释放停止以及断网队列重启补传；未使用真实摄像头或生产接口');
  } finally { await f.context.close(); }
} finally { await browser.close(); }
