import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beijingMinutes, inSleepWindow, parseSleepWindow } from './afterHours.ts';

test('跨午夜 21:00–08:00：开始算休眠，结束不算', () => {
  assert.equal(inSleepWindow(20 * 60 + 59, '21:00', '08:00'), false);
  assert.equal(inSleepWindow(21 * 60, '21:00', '08:00'), true);
  assert.equal(inSleepWindow(23 * 60 + 59, '21:00', '08:00'), true);
  assert.equal(inSleepWindow(0, '21:00', '08:00'), true);
  assert.equal(inSleepWindow(7 * 60 + 59, '21:00', '08:00'), true);
  assert.equal(inSleepWindow(8 * 60, '21:00', '08:00'), false);
  assert.equal(inSleepWindow(12 * 60, '21:00', '08:00'), false);
});

test('同日 12:00–13:30', () => {
  assert.equal(inSleepWindow(11 * 60 + 59, '12:00', '13:30'), false);
  assert.equal(inSleepWindow(12 * 60, '12:00', '13:30'), true);
  assert.equal(inSleepWindow(13 * 60 + 29, '12:00', '13:30'), true);
  assert.equal(inSleepWindow(13 * 60 + 30, '12:00', '13:30'), false);
});

test('相同或非法时间不算休眠', () => {
  assert.equal(inSleepWindow(12 * 60, '12:00', '12:00'), false);
  assert.equal(inSleepWindow(12 * 60, '25:00', '08:00'), false);
});

test('服务器时间换算北京时间分钟', () => {
  // 2026-12-11 13:00 UTC = 21:00 北京
  assert.equal(beijingMinutes(Date.UTC(2026, 11, 11, 13, 0, 0)), 21 * 60);
  // 2026-12-11 23:59:59 UTC = 次日 07:59 北京
  assert.equal(beijingMinutes(Date.UTC(2026, 11, 11, 23, 59, 59)), 7 * 60 + 59);
  assert.equal(beijingMinutes(Date.UTC(2026, 11, 12, 0, 0, 0)), 8 * 60);
});

test('心跳里的 sleepWindow 校验', () => {
  assert.deepEqual(parseSleepWindow({ from: '21:00', to: '08:00' }), { from: '21:00', to: '08:00' });
  assert.equal(parseSleepWindow(null), null);
  assert.equal(parseSleepWindow(undefined), null);
  assert.equal(parseSleepWindow({ from: '21:00' }), null);
  assert.equal(parseSleepWindow({ from: '21:00', to: '21:00' }), null);
  assert.equal(parseSleepWindow('21:00-08:00'), null);
});
