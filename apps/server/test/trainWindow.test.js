import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';
import { domesticTrainWindow } from '../src/lib/trainWindow.js';

const MIN = 60_000;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);

function multipart(fields, file) {
  const boundary = '----shanshangTrainBoundary';
  const parts = Object.entries(fields).map(([k, v]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  parts.push(
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
    file,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

async function setup() {
  const h = await makeApp();
  const admin = await loginAdmin(h.app);
  const m = await registerMerchant(h.app, { username: 'suqian01', brandName: '汉邦' });
  const n = await registerMerchant(h.app, { username: 'other01', brandName: '其他商家' });
  for (const x of [m, n]) await approve(h.app, admin, x.id);
  const dicts = (await h.app.inject({ method: 'GET', url: '/api/dicts' })).json();
  const inject = (method, url, cookie, payload) => h.app.inject({ method, url, headers: { cookie }, ...(payload !== undefined ? { payload } : {}) });
  async function upload(merchant) {
    const body = multipart({ title: '训练测试', gender: 'female', setType: 'single', categoryId: dicts.category[0].id, colorId: dicts.color[0].id }, JPEG);
    const r = await h.app.inject({ method: 'POST', url: '/api/merchant/garments', headers: { cookie: merchant.cookie, ...body.headers }, payload: body.payload });
    assert.equal(r.statusCode, 201, r.body);
    return h.db.prepare('SELECT available_at - created_at FROM garment WHERE id = ?').pluck().get(r.json().garment.id);
  }
  return { h, admin, m, n, inject, upload };
}

test('默认 50–70 分钟', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  assert.deepEqual(domesticTrainWindow(s.h.db, s.m.id), { minMs: 3_000_000, maxMs: 4_200_000 });
  const settings = (await s.inject('GET', '/api/admin/settings', s.admin)).json();
  assert.equal(settings.domesticTrainMinMinutes, 50);
  assert.equal(settings.domesticTrainMaxMinutes, 70);
});

test('商家覆盖 40–40 → available_at = created_at + 2_400_000；其他商家仍 50–70', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  const r = await s.inject('PATCH', `/api/admin/merchants/${s.m.id}`, s.admin, { trainMinutes: { min: 40, max: 40 } });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(domesticTrainWindow(s.h.db, s.m.id), { minMs: 2_400_000, maxMs: 2_400_000 });
  assert.equal(await s.upload(s.m), 2_400_000);
  const other = await s.upload(s.n);
  assert.ok(other >= 50 * MIN && other <= 70 * MIN, `${other / MIN}`);
});

test('平台改为 30–45 后未覆盖商家用新值；PUT settings 最短>最长返回 400', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  const put = await s.inject('PUT', '/api/admin/settings', s.admin, { domesticTrainMinMinutes: 30, domesticTrainMaxMinutes: 45 });
  assert.equal(put.statusCode, 200, put.body);
  assert.equal(put.json().domesticTrainMinMinutes, 30);
  assert.deepEqual(domesticTrainWindow(s.h.db, s.n.id), { minMs: 30 * MIN, maxMs: 45 * MIN });
  const d = await s.upload(s.n);
  assert.ok(d >= 30 * MIN && d <= 45 * MIN, `${d / MIN}`);

  const bad = await s.inject('PUT', '/api/admin/settings', s.admin, { domesticTrainMinMinutes: 50 });
  assert.equal(bad.statusCode, 400, bad.body);
  assert.equal((await s.inject('PUT', '/api/admin/settings', s.admin, { domesticTrainMaxMinutes: 241 })).statusCode, 400);
  assert.equal((await s.inject('PUT', '/api/admin/settings', s.admin, { domesticTrainMinMinutes: 0 })).statusCode, 400);
  assert.deepEqual(domesticTrainWindow(s.h.db, s.n.id), { minMs: 30 * MIN, maxMs: 45 * MIN });
  const logs = s.h.db.prepare("SELECT detail FROM audit_log WHERE action = 'settings.update'").pluck().all().map((x) => JSON.parse(x).changed);
  assert.deepEqual(logs, [['domesticTrainMinMinutes', 'domesticTrainMaxMinutes']]);
});

test('海外商家仍用 overseas_train_* 设置', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  await s.inject('PUT', '/api/admin/settings', s.admin, { domesticTrainMinMinutes: 200, domesticTrainMaxMinutes: 200 });
  const ui = await s.inject('PUT', `/api/admin/merchants/${s.n.id}/ui-mode`, s.admin, { uiMode: 'overseas' });
  assert.equal(ui.statusCode, 200, ui.body);
  const d = await s.upload(s.n);
  assert.ok(d <= 60 * MIN, `${d / MIN}`);
});
