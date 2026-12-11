import assert from 'node:assert/strict';
import { test } from 'node:test';

const api = await import('../apps/device/src/deviceSync.ts').catch(() => null);
const drain = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
function fixture() {
  const target = new EventTarget(), timers = [];
  target.navigator = { onLine: true };
  target.setInterval = callback => { timers.push(callback); return timers.length; };
  target.clearInterval = () => {};
  let busy = false, enabled = true, pulls = 0, pushes = 0, fail = false, release;
  const sync = api.createDeviceSync({ enabled: () => enabled, busy: () => busy,
    pull: async signal => { pulls++; if (fail) throw new Error('network');
      if (release !== undefined) await new Promise(resolve => { release = resolve; });
      if (signal.aborted) throw new DOMException('cancelled', 'AbortError'); },
    push: async () => { pushes++; },
  }, target);
  return { sync, target, timers, counts: () => ({ pulls, pushes }),
    busy: value => { busy = value; }, enabled: value => { enabled = value; },
    fail: value => { fail = value; }, pause() { release = null; }, resume() { release?.(); } };
}
test('自动轮询、联网恢复会同步；禁用状态不访问资料', async () => {
  assert.ok(api, '应有统一同步控制器');
  const f = fixture(); await f.sync.trigger();
  assert.deepEqual(f.counts(), { pulls: 1, pushes: 1 });
  f.target.navigator.onLine = false; await f.sync.trigger();
  assert.deepEqual(f.counts(), { pulls: 1, pushes: 1 });
  f.target.navigator.onLine = true; f.target.dispatchEvent(new Event('online')); await drain();
  assert.deepEqual(f.counts(), { pulls: 2, pushes: 2 });
  f.enabled(false); await f.sync.trigger(); assert.equal(f.counts().pulls, 2); f.sync.dispose();
});
test('试穿期间延后资料下发，但仍补传记录；回到空闲自动补同步', async () => {
  assert.ok(api); const f = fixture(); f.busy(true); await f.sync.trigger();
  assert.deepEqual(f.counts(), { pulls: 0, pushes: 1 });
  f.busy(false); f.target.dispatchEvent(new Event('shanshang:navigation')); await drain();
  assert.deepEqual(f.counts(), { pulls: 1, pushes: 2 }); f.sync.dispose();
});
test('失败后保留重试能力，同步不重叠，进入试穿中止下载', async () => {
  assert.ok(api); const f = fixture(); f.fail(true); await f.sync.trigger();
  assert.equal(f.sync.status().state, 'error');
  f.fail(false); f.pause(); const a = f.sync.trigger(), b = f.sync.trigger(); await drain();
  assert.equal(f.counts().pulls, 2); f.busy(true); f.target.dispatchEvent(new Event('shanshang:navigation'));
  f.resume(); await Promise.all([a, b]); assert.equal(f.sync.status().state, 'deferred'); f.sync.dispose();
});
test('释放后不再接受在线事件或定时器', async () => {
  assert.ok(api); const f = fixture(); f.sync.dispose();
  f.target.dispatchEvent(new Event('online')); f.timers[0]?.(); await drain();
  assert.deepEqual(f.counts(), { pulls: 0, pushes: 0 });
});
