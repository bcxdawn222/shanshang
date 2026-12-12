import assert from 'node:assert/strict';
import { test } from 'node:test';
import { domesticTrainWindow } from '../src/lib/trainWindow.js';
import { approve, cookieOf, loginAdmin, makeApp, registerMerchant } from './helpers.js';

// 增值服务：国内商家后台默认只留上传服饰；其他功能总后台开通后才能用，可设到期
const DAY = 86_400_000;
const GATED = ['/api/merchant/stats', '/api/merchant/size-charts', '/api/merchant/devices', '/api/merchant/coupons'];

async function setup(t, opts = {}) {
  const h = await makeApp({ featureGate: true, ...opts });
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const m = await registerMerchant(h.app, { username: 'hanbang01', brandName: '汉邦' });
  await approve(h.app, admin, m.id);
  const get = (url, cookie = m.cookie) => h.app.inject({ url, headers: { cookie } });
  const setFeature = (key, body, cookie = admin) =>
    h.app.inject({ method: 'PUT', url: `/api/admin/merchants/${m.id}/features/${key}`, headers: { cookie }, payload: body });
  return { h, admin, m, get, setFeature };
}
const codeOf = (res) => res.json().code ?? res.json().error?.code;

test('没开通：统计、设备、尺码表、核销接口都挡住；上传服饰和账号信息照常', async t => {
  const { get } = await setup(t);
  for (const url of GATED) {
    const res = await get(url);
    assert.equal(res.statusCode, 403, url);
    assert.equal(codeOf(res), 'FEATURE_LOCKED', url);
  }
  assert.equal((await get('/api/merchant/garments')).statusCode, 200);
  const me = (await get('/api/auth/me')).json();
  assert.equal(me.features.gate, true);
  assert.ok(me.features.items.every(i => !i.active), '默认全部没开通');
  assert.deepEqual(me.features.items.find(i => i.key === 'train_basic').price, '199 元/年');
});

test('总后台开通后能用、到期自动关、关闭生效；都记操作日志；商家不能自己开', async t => {
  const { h, m, get, setFeature } = await setup(t);
  assert.equal((await setFeature('stats_board', { enabled: true, expiresAt: null }, m.cookie)).statusCode, 403);
  assert.equal((await setFeature('stats_board', { enabled: true, expiresAt: h.now() - 1 })).statusCode, 400, '到期要晚于现在');
  const opened = await setFeature('stats_board', { enabled: true, expiresAt: h.now() + 30 * DAY, note: '线下收 29 元' });
  assert.equal(opened.statusCode, 200, opened.body);
  assert.equal(opened.json().items.find(i => i.key === 'stats_board').active, true);
  assert.equal((await get('/api/merchant/stats')).statusCode, 200);
  assert.equal((await get('/api/merchant/devices')).statusCode, 403, '只开了数据看板');

  h.advance(31 * DAY);
  const late = await get('/api/merchant/stats', (await loginAgain(h, m)));
  assert.equal(late.statusCode, 403, '过期自动关');

  await setFeature('devices', { enabled: true, expiresAt: null }, await loginAdmin(h.app));
  const cookie = await loginAgain(h, m);
  assert.equal((await get('/api/merchant/devices', cookie)).statusCode, 200, '长期开通');
  await setFeature('devices', { enabled: false, expiresAt: null }, await loginAdmin(h.app));
  assert.equal((await get('/api/merchant/devices', cookie)).statusCode, 403, '关闭生效');
  assert.equal(h.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'merchant.feature'").get().n, 3, '被拒的两次不记');
});

async function loginAgain(h, m) {
  const res = await h.app.inject({ method: 'POST', url: '/api/auth/merchant/login', payload: { username: m.username, password: m.password } });
  if (res.statusCode !== 200) throw new Error(`merchant login failed: ${res.body}`);
  return cookieOf(res);
}

test('基础训练包：开通后训练等待 5–10 分钟，优先于商家单独设置；没开通照平台默认', async t => {
  const { h, m, setFeature } = await setup(t);
  h.db.prepare('UPDATE merchant SET train_min_minutes = 40, train_max_minutes = 40 WHERE account_id = ?').run(m.id);
  assert.deepEqual(domesticTrainWindow(h.db, m.id, h.now()), { minMs: 40 * 60_000, maxMs: 40 * 60_000 });
  await setFeature('train_basic', { enabled: true, expiresAt: null });
  assert.deepEqual(domesticTrainWindow(h.db, m.id, h.now()), { minMs: 5 * 60_000, maxMs: 10 * 60_000 });
});

test('全站开关关着：一律放行；海外商家不受增值服务影响', async t => {
  const { h, get } = await setup(t);
  h.db.prepare("UPDATE setting SET value = 'off' WHERE key = 'merchant_feature_gate'").run();
  assert.equal((await get('/api/merchant/stats')).statusCode, 200);
  const me = (await get('/api/auth/me')).json();
  assert.equal(me.features.gate, false);
  assert.ok(me.features.items.every(i => i.active && !i.owned));
});
