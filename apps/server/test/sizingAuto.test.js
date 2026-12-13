import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as sizing from '../../device/src/views/bodySizing.ts';

function pose() {
  const p = Array.from({ length: 33 }, () => ({ x: .5, y: .5, visibility: 1 }));
  p[0] = { x: .5, y: .1, visibility: 1 };
  p[11] = { x: .35, y: .3, visibility: 1 }; p[12] = { x: .65, y: .3, visibility: 1 };
  p[23] = { x: .4, y: .6, visibility: 1 }; p[24] = { x: .6, y: .6, visibility: 1 };
  for (const i of [27, 28, 31, 32]) p[i] = { x: i % 2 ? .4 : .6, y: .9, visibility: 1 };
  return p;
}
test('正面连续站稳5秒才采集，移动或缺双脚立即重置', () => {
  assert.equal(typeof sizing.steadyPose, 'function', '需提供可测试的自动站稳状态计算');
  const points = pose();
  let state = sizing.steadyPose(null, points, 0, 'front', 480, 640);
  assert.equal(state.remaining, 5);
  for (let now = 500; now <= 4500; now += 500) state = sizing.steadyPose(state, points, now, 'front', 480, 640);
  state = sizing.steadyPose(state, points, 4999, 'front', 480, 640);
  assert.equal(state.ready, false);
  assert.equal(sizing.steadyPose(state, points, 5000, 'front', 480, 640).ready, true);
  points[0].x += .1;
  state = sizing.steadyPose(state, points, 5100, 'front', 480, 640);
  assert.equal(state.remaining, 5);
  points[31].visibility = .1;
  assert.equal(sizing.steadyPose(state, points, 6000, 'front', 480, 640).startedAt, null);
});
test('侧面必须真正转侧，正面不能触发侧面采集', () => {
  assert.equal(typeof sizing.steadyPose, 'function');
  const points = pose();
  assert.equal(sizing.steadyPose(null, points, 0, 'side', 480, 640, .28).startedAt, null);
  points[11].x = .47; points[12].x = .53;
  let state = sizing.steadyPose(null, points, 0, 'side', 480, 640, .28);
  for (let now = 500; now <= 5000; now += 500) state = sizing.steadyPose(state, points, now, 'side', 480, 640, .28);
  assert.equal(state.ready, true);
});
test('识别中断后不把两张相隔很久的画面当成连续站稳', () => {
  const points = pose();
  const first = sizing.steadyPose(null, points, 0, 'front', 480, 640);
  const resumed = sizing.steadyPose(first, points, 6000, 'front', 480, 640);
  assert.equal(resumed.ready, false);
  assert.equal(resumed.remaining, 5);
  let state = resumed;
  for (let now = 6500; now <= 11000; now += 500) state = sizing.steadyPose(state, points, now, 'front', 480, 640);
  assert.equal(state.ready, true);
  const rewind = sizing.steadyPose(state, points, 10000, 'front', 480, 640);
  assert.equal(rewind.ready, false);
  assert.equal(rewind.remaining, 5);
});
