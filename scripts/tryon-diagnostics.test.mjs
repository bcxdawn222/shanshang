import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLocalDiagnostics } from '../apps/device/src/views/diagnostics.ts';
import * as diagnostics from '../apps/device/src/views/diagnostics.ts';

test('诊断默认关闭，开启后按类别保留最新样本，释放后丢弃迟到回调', () => {
  const target = {};
  assert.equal(createLocalDiagnostics(false, target), undefined);
  assert.equal(target.shanshangDiagnostics, undefined);
  const diagnostics = createLocalDiagnostics(true, target);
  assert.deepEqual(target.shanshangDiagnostics(), {});
  diagnostics.onDiagnostic({ kind: 'uplink', sample: { captureFrameRate: 12 }, count: 1 });
  diagnostics.onDiagnostic({ kind: 'network', sample: null, count: 1 });
  diagnostics.onDiagnostic({ kind: 'uplink', sample: { captureFrameRate: 8 }, count: 2 });
  assert.deepEqual(target.shanshangDiagnostics(), {
    uplink: { sample: { captureFrameRate: 8 }, count: 2 },
    network: { sample: null, count: 1 },
  });
  diagnostics.dispose();
  diagnostics.onDiagnostic({ kind: 'uplink', sample: { captureFrameRate: 99 }, count: 3 });
  assert.equal(target.shanshangDiagnostics, undefined);
});

function playbackFixture(scene = 'tryon') {
  assert.equal(typeof diagnostics.createPlaybackTracker, 'function',
    '应记录心跳之间的本地/结果停帧，而不只保留SDK最新帧率');
  const issues = [];
  const tracker = diagnostics.createPlaybackTracker(scene, issue => issues.push(issue));
  let now = 0, localFrames = 1, resultFrames = 0;
  const tick = (change = {}, elapsed = 250) => {
    now += elapsed;
    tracker.sample({ now, visible: true, phase: 'generation', localFrames: localFrames++,
      resultFrames, resultVisible: false, trackState: 'live', ...change });
  };
  return { issues, tracker, tick };
}

test('心跳之间的原始镜像停帧只报告一次，恢复时记录停顿时长档位', () => {
  const { issues, tick } = playbackFixture();
  tick({ localFrames: 10 });
  for (let i = 0; i < 26; i++) tick({ localFrames: 10 });
  assert.deepEqual(issues, [{
    errorCode: 'CAMERA_PREVIEW_STALLED', reasonCode: 'TRACK_LIVE',
    failureStage: 'tryon_generation',
  }]);
  tick({ localFrames: 11 });
  assert.deepEqual(issues.at(-1), {
    errorCode: 'CAMERA_PREVIEW_RECOVERED', reasonCode: 'GAP_6_TO_10S',
    failureStage: 'tryon_generation',
  });
});

test('角色结果停帧与原始镜像区分，不把隐藏的原始video判为摄像头故障', () => {
  const { issues, tick } = playbackFixture('character');
  for (let i = 0; i < 12; i++) tick({
    phase: 'result', localFrames: 1, resultVisible: true, resultFrames: 10,
  });
  assert.deepEqual(issues, [{
    errorCode: 'RESULT_VIDEO_STALLED', reasonCode: 'NO_NEW_FRAMES',
    failureStage: 'character_result',
  }]);
  tick({ phase: 'result', resultVisible: true, resultFrames: 11 });
  assert.equal(issues.at(-1).errorCode, 'RESULT_VIDEO_RECOVERED');
});

test('6秒主线程阻塞有单独记录，不同时误报摄像头停帧', () => {
  const { issues, tick } = playbackFixture();
  tick();
  tick({ localFrames: 1 }, 6500);
  assert.deepEqual(issues, [{
    errorCode: 'UI_THREAD_STALLED', reasonCode: 'GAP_6_TO_10S',
    failureStage: 'tryon_generation',
  }]);
  tick({ localFrames: 2 });
  assert.equal(issues.length, 1);
});

test('相机还未输出首帧与输出后停止区分，设备静音状态留证', () => {
  const { issues, tick } = playbackFixture();
  for (let i = 0; i < 8; i++) tick({
    phase: 'camera', localFrames: 0, trackState: 'pending',
  });
  assert.equal(issues[0].errorCode, 'CAMERA_FIRST_FRAME_SLOW');
  assert.equal(issues[0].reasonCode, 'TRACK_PENDING');
  tick({ phase: 'camera', localFrames: 1 });
  for (let i = 0; i < 8; i++) tick({
    phase: 'camera', localFrames: 1, trackState: 'muted',
  });
  assert.equal(issues.at(-1).errorCode, 'CAMERA_PREVIEW_STALLED');
  assert.equal(issues.at(-1).reasonCode, 'TRACK_MUTED');
});

test('镜像正常但生成超过5秒，单独记录等待阶段，不冒充摄像头卡顿', () => {
  const { issues, tick } = playbackFixture('character');
  for (let i = 0; i < 24; i++) tick();
  assert.deepEqual(issues, [{
    errorCode: 'VIDEO_STAGE_SLOW', reasonCode: 'WAIT_OVER_5S',
    failureStage: 'character_generation',
  }]);
});

test('页面隐藏不报卡顿，恢复后重新取样，正常连续视频不报异常', () => {
  const { issues, tick } = playbackFixture();
  tick();
  tick({ visible: false }, 9000);
  tick({ visible: true }, 9000);
  for (let i = 0; i < 20; i++) tick({ phase: 'result', resultVisible: true, resultFrames: i });
  assert.deepEqual(issues, []);
});
