import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

async function setup() {
  const h = await makeApp();
  const admin = await loginAdmin(h.app);
  const demo = await registerMerchant(h.app, { username: 'demo01', brandName: '平台演示商家' });
  const hanbang = await registerMerchant(h.app, { username: 'suqian01', brandName: '宿迁合作商家' });
  const other = await registerMerchant(h.app, { username: 'other01', brandName: '其他商家' });
  const pending = await registerMerchant(h.app, { username: 'pending01', brandName: '待审商家' });
  for (const m of [demo, hanbang, other]) await approve(h.app, admin, m.id);
  const patch = (id, payload, cookie = admin) => h.app.inject({ method: 'PATCH', url: `/api/admin/merchants/${id}`, headers: { cookie }, payload });
  const audits = () => h.db.prepare("SELECT target_id, detail FROM audit_log WHERE action = 'merchant.update' ORDER BY id").all()
    .map((r) => ({ id: Number(r.target_id), ...JSON.parse(r.detail) }));
  return { h, admin, demo, hanbang, other, pending, patch, audits };
}

const code = (r) => r.json().error?.code;

test('改品牌名并写审计，before/after 正确；登录名不变', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  const r = await s.patch(s.hanbang.id, { brandName: '  汉邦  ' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().merchant.merchant.brandName, '汉邦');
  assert.equal(r.json().merchant.username, 'suqian01');
  assert.deepEqual(s.audits(), [{ id: s.hanbang.id, before: { brandName: '宿迁合作商家' }, after: { brandName: '汉邦' } }]);
  assert.equal(code(await s.patch(s.hanbang.id, { brandName: '   ' })), 'BAD_REQUEST');
  assert.equal((await s.patch(s.hanbang.id, { brandName: 'x'.repeat(41) })).statusCode, 400);
});

test('设代付方：自己/未审核/不存在→400 PAYER_INVALID；代付方已被代付→409 PAYER_CHAIN；本商家正给别人代付→409 PAYER_CHAIN', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  const self = await s.patch(s.hanbang.id, { pointsPayerId: s.hanbang.id });
  assert.equal(self.statusCode, 400);
  assert.equal(code(self), 'PAYER_INVALID');
  assert.equal(code(await s.patch(s.hanbang.id, { pointsPayerId: s.pending.id })), 'PAYER_INVALID');
  assert.equal(code(await s.patch(s.hanbang.id, { pointsPayerId: 99999 })), 'PAYER_INVALID');

  const ok = await s.patch(s.hanbang.id, { pointsPayerId: s.demo.id });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().merchant.pointsPayerId, s.demo.id);

  const chain = await s.patch(s.other.id, { pointsPayerId: s.hanbang.id });
  assert.equal(chain.statusCode, 409);
  assert.equal(code(chain), 'PAYER_CHAIN');
  const giver = await s.patch(s.demo.id, { pointsPayerId: s.other.id });
  assert.equal(giver.statusCode, 409);
  assert.equal(code(giver), 'PAYER_CHAIN');

  const cleared = await s.patch(s.hanbang.id, { pointsPayerId: null });
  assert.equal(cleared.statusCode, 200);
  assert.equal(cleared.json().merchant.pointsPayerId, null);
  const logs = s.audits();
  assert.deepEqual(logs.at(-2), { id: s.hanbang.id, before: { pointsPayerId: null }, after: { pointsPayerId: s.demo.id } });
  assert.deepEqual(logs.at(-1), { id: s.hanbang.id, before: { pointsPayerId: s.demo.id }, after: { pointsPayerId: null } });

  // 商家列表带代付方和训练覆盖
  const list = (await s.h.app.inject({ method: 'GET', url: '/api/admin/merchants', headers: { cookie: s.admin } })).json().items;
  const row = list.find((m) => m.id === s.hanbang.id);
  assert.equal(row.pointsPayerId, null);
  assert.equal(row.trainMinutes, null);
});

test('trainMinutes：{40,40} 通过；{50,40}→400；{0,10}→400；null 清除覆盖', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  const ok = await s.patch(s.hanbang.id, { trainMinutes: { min: 40, max: 40 } });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.deepEqual(ok.json().merchant.trainMinutes, { min: 40, max: 40 });
  assert.deepEqual(s.h.db.prepare('SELECT train_min_minutes AS a, train_max_minutes AS b FROM merchant WHERE account_id = ?').get(s.hanbang.id), { a: 40, b: 40 });
  assert.equal((await s.patch(s.hanbang.id, { trainMinutes: { min: 50, max: 40 } })).statusCode, 400);
  assert.equal((await s.patch(s.hanbang.id, { trainMinutes: { min: 0, max: 10 } })).statusCode, 400);
  assert.equal((await s.patch(s.hanbang.id, { trainMinutes: { min: 10, max: 241 } })).statusCode, 400);
  const cleared = await s.patch(s.hanbang.id, { trainMinutes: null });
  assert.equal(cleared.json().merchant.trainMinutes, null);
  assert.deepEqual(s.audits().at(-1), { id: s.hanbang.id, before: { trainMinutes: { min: 40, max: 40 } }, after: { trainMinutes: null } });
});

test('一次改多项写一条审计；没变化的项不记；商家账号 403；空 body 400；不存在 404', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  const r = await s.patch(s.hanbang.id, { brandName: '汉邦', pointsPayerId: s.demo.id, trainMinutes: { min: 40, max: 40 } });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(s.audits(), [{
    id: s.hanbang.id,
    before: { brandName: '宿迁合作商家', pointsPayerId: null, trainMinutes: null },
    after: { brandName: '汉邦', pointsPayerId: s.demo.id, trainMinutes: { min: 40, max: 40 } },
  }]);
  await s.patch(s.hanbang.id, { brandName: '汉邦' });
  assert.equal(s.audits().length, 1);

  assert.equal((await s.patch(s.hanbang.id, { brandName: '汉邦' }, s.hanbang.cookie)).statusCode, 403);
  assert.equal((await s.patch(s.hanbang.id, {})).statusCode, 400);
  assert.equal((await s.patch(99999, { brandName: 'x' })).statusCode, 404);
});
