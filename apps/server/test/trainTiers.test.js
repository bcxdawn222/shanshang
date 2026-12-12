import assert from 'node:assert/strict';
import { test } from 'node:test';
import { domesticTrainWindow } from '../src/lib/trainWindow.js';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

// 训练包三档：展示格位 59 / 89 / 199（男女童合计），不低于总后台手动给的；扩容再加 99；Max 训练 1 分钟内
async function setup(t) {
  const h = await makeApp({ featureGate: true });
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const m = await registerMerchant(h.app, { username: 'tier01', brandName: '汉邦' });
  await approve(h.app, admin, m.id);
  const get = (url) => h.app.inject({ url, headers: { cookie: m.cookie } });
  const setFeature = async (key, enabled) => {
    const res = await h.app.inject({ method: 'PUT', url: `/api/admin/merchants/${m.id}/features/${key}`,
      headers: { cookie: admin }, payload: { enabled, expiresAt: null } });
    assert.equal(res.statusCode, 200, res.body);
  };
  const quota = async () => (await get('/api/merchant/garments')).json().slots.quota;
  return { h, admin, m, get, setFeature, quota };
}

test('三档格位、同时开几档按最高、扩容加 99、账号信息一致、到期恢复', async (t) => {
  const { h, m, get, setFeature, quota } = await setup(t);
  assert.equal(await quota(), 18, '没开训练包：总后台设的格位（默认 18）');

  await setFeature('train_basic', true);
  assert.equal(await quota(), 59);
  await setFeature('train_pro', true);
  assert.equal(await quota(), 89, '同时开着按最高一档');
  await setFeature('train_max', true);
  assert.equal(await quota(), 199);

  await setFeature('slot_expand', true);
  assert.equal(await quota(), 298, '扩容再加 99');
  assert.equal((await get('/api/auth/me')).json().account.merchant.slotQuota, 298, '账号信息里的格位一致');

  await setFeature('train_max', false);
  await setFeature('train_pro', false);
  assert.equal(await quota(), 59 + 99, '回到基础 + 扩容');

  h.db.prepare('UPDATE merchant SET slot_quota = 100 WHERE account_id = ?').run(m.id);
  assert.equal(await quota(), 199, '总后台手动给得更多就按多的，再加扩容');

  // 扩容到期（到期日改成很早以前）：回到 100
  h.db.prepare("UPDATE merchant_feature SET expires_at = 1 WHERE merchant_id = ? AND feature = 'slot_expand'").run(m.id);
  assert.equal(await quota(), 100);

  h.db.prepare('UPDATE merchant SET slot_quota = 0 WHERE account_id = ?').run(m.id);
  assert.equal(await quota(), 0, '总后台设成不限的照旧不限');
});

test('训练等待：基础 / Pro 5–10 分钟，Max 30–60 秒，都优先于商家单独设置', async (t) => {
  const { h, m, setFeature } = await setup(t);
  h.db.prepare('UPDATE merchant SET train_min_minutes = 40, train_max_minutes = 40 WHERE account_id = ?').run(m.id);
  assert.deepEqual(domesticTrainWindow(h.db, m.id, h.now()), { minMs: 40 * 60_000, maxMs: 40 * 60_000 });
  await setFeature('train_pro', true);
  assert.deepEqual(domesticTrainWindow(h.db, m.id, h.now()), { minMs: 5 * 60_000, maxMs: 10 * 60_000 });
  await setFeature('train_max', true);
  assert.deepEqual(domesticTrainWindow(h.db, m.id, h.now()), { minMs: 30_000, maxMs: 60_000 });
});

test('总后台调格位：按调完后的实际格位判断，开了训练包时可以把手动格位调低', async (t) => {
  const { h, admin, m, setFeature } = await setup(t);
  await setFeature('train_basic', true);
  const res = await h.app.inject({ method: 'PUT', url: `/api/admin/merchants/${m.id}/slots`,
    headers: { cookie: admin }, payload: { quota: 5 } });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().slots.quota, 59);
  assert.equal(res.json().slots.base, 5);
});
