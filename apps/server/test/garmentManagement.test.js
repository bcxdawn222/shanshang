import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

const image = Buffer.concat([Buffer.from([255, 216, 255, 224]), Buffer.alloc(32, 1)]);
function form(fields, images = { image }) {
  const boundary = '----management-boundary';
  const parts = Object.entries(fields).map(([key, value]) =>
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`));
  for (const [key, value] of Object.entries(images)) parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${key}"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
  value, Buffer.from('\r\n'));
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: Buffer.concat(parts) };
}
async function setup(t) {
  const h = await makeApp({ fetchImpl: async (url, init) => {
    if (String(url).endsWith('/cos/sts')) return new Response(JSON.stringify({ code: 0, data: {
      credentials: { accessKeyId: 'test', secretAccessKey: 'test', sessionToken: 'test' },
      bucket: 'test', region: 'test', prefix: 'garments/',
    } }));
    if (init?.method === 'PUT') return new Response('');
    throw new Error(`Unexpected test request ${url}`);
  } });
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const merchant = await registerMerchant(h.app);
  await approve(h.app, admin, merchant.id);
  const request = (method, url, payload, cookie = merchant.cookie) => h.app.inject({
    method, url: `/api/${url}`, payload, headers: { cookie },
  });
  const upload = (fields = {}, images) => {
    const body = form({ title: '新衣', gender: 'female', ...fields }, images);
    return h.app.inject({ method: 'POST', url: '/api/merchant/garments',
      headers: { cookie: merchant.cookie, ...body.headers }, payload: body.payload });
  };
  const replace = (id, kind, bytes = image, cookie = merchant.cookie) => {
    const body = form({}, { image: bytes });
    return h.app.inject({ method: 'PUT', url: `/api/merchant/garments/${id}/${kind}`,
      headers: { cookie, ...body.headers }, payload: body.payload });
  };
  return { ...h, admin, merchant, request, upload, replace };
}
test('零售价以分保存，空白不写零；非法金额拒绝且设备清单可读', async t => {
  const s = await setup(t);
  const result = await s.upload({ suitPrice: '299.99', topPrice: '199', bottomPrice: '0.50' });
  assert.equal(result.statusCode, 201, result.body);
  assert.equal(result.json().garment.suitPriceFen, 29999);
  assert.equal(result.json().garment.topPriceFen, 19900);
  assert.equal(result.json().garment.bottomPriceFen, 50);
  const empty = await s.upload({ suitPrice: '' });
  assert.equal(empty.json().garment.suitPriceFen, null);
  for (const value of ['-1', '1.001', 'NaN', '1e2', '1000000'])
    assert.equal((await s.upload({ topPrice: value })).statusCode, 400, value);
});
test('仅传试穿图可以建款，后补展示图保留试穿图，补参考图不改展示图', async t => {
  const s = await setup(t);
  const created = await s.upload({}, { tryonReference: image });
  assert.equal(created.statusCode, 201, created.body);
  const g = created.json().garment;
  assert.equal(g.tryonReferencePath, null, '只有一张图时共用，不必复制存储');
  const row = s.db.prepare('SELECT * FROM garment WHERE id=?').get(g.id);
  const display = Buffer.concat([image, Buffer.from('new display')]);
  assert.equal((await s.replace(g.id, 'display-image', display)).statusCode, 200);
  const changed = s.db.prepare('SELECT * FROM garment WHERE id=?').get(g.id);
  assert.equal(changed.tryon_reference_key, row.image_key);
  assert.deepEqual(await s.storage.read(changed.tryon_reference_key), image);
  assert.deepEqual(await s.storage.read(changed.image_key), display);
  const reference = Buffer.concat([image, Buffer.from('new reference')]);
  assert.equal((await s.replace(g.id, 'tryon-reference', reference)).statusCode, 200);
  const final = s.db.prepare('SELECT * FROM garment WHERE id=?').get(g.id);
  assert.equal(final.image_key, changed.image_key);
  assert.deepEqual(await s.storage.read(final.tryon_reference_key), reference);
  assert.equal(await s.storage.exists(row.image_key), false);
  const other = await registerMerchant(s.app, { username: 'other02' });
  await approve(s.app, s.admin, other.id);
  assert.equal((await s.replace(g.id, 'display-image', display, other.cookie)).statusCode, 404);
});
test('商户批量删除仅限自己，展示仓库均可删除；重复ID不重复审计并保留历史行', async t => {
  const s = await setup(t);
  const first = (await s.upload()).json().garment;
  const second = (await s.upload({ placement: 'warehouse' })).json().garment;
  const other = await registerMerchant(s.app, { username: 'other02' });
  await approve(s.app, s.admin, other.id);
  s.db.prepare('UPDATE garment SET merchant_id=? WHERE id=?').run(other.id, second.id);
  const result = await s.request('POST', 'merchant/garments/batch', {
    ids: [first.id, first.id, second.id, 999999], action: 'delete',
  });
  assert.equal(result.statusCode, 200, result.body);
  assert.deepEqual(result.json().ok, [first.id]);
  assert.equal(result.json().skipped.length, 2);
  assert.notEqual(s.db.prepare('SELECT deleted_at FROM garment WHERE id=?').pluck().get(first.id), null);
  assert.equal(s.db.prepare('SELECT deleted_at FROM garment WHERE id=?').pluck().get(second.id), null);
  assert.equal(s.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action='garment.delete'").pluck().get(), 1);
  assert.equal((await s.request('GET', 'merchant/garments')).json().slots.used, 0);
  assert.equal((await s.request('POST', 'merchant/garments/batch', { ids: [], action: 'delete' })).statusCode, 400);
});
test('管理员可单件和批量删除所有状态；图片清理，商户不可调用管理员删除', async t => {
  const s = await setup(t);
  const a = (await s.upload()).json().garment;
  const b = (await s.upload({ placement: 'warehouse' }, { image, tryonReference: image })).json().garment;
  const row = s.db.prepare('SELECT * FROM garment WHERE id=?').get(b.id);
  assert.equal((await s.request('DELETE', `admin/garments/${a.id}`)).statusCode, 403);
  assert.equal((await s.request('DELETE', `admin/garments/${a.id}`, undefined, s.admin)).statusCode, 200);
  const result = await s.request('POST', 'admin/garments/batch', {
    ids: [a.id, b.id], action: 'delete',
  }, s.admin);
  assert.equal(result.statusCode, 200, result.body);
  assert.deepEqual(result.json().ok, [b.id]);
  assert.equal(result.json().skipped.length, 1);
  assert.equal(await s.storage.exists(row.image_key), false);
  assert.equal(await s.storage.exists(row.tryon_reference_key), false);
  assert.equal(s.db.prepare('SELECT COUNT(*) FROM garment').pluck().get(), 2);
});

test('商家不可修改其他商家的服饰、审核状态或上新计划', async t => {
  const s = await setup(t);
  const owner = await registerMerchant(s.app, { username: 'garment_owner' });
  await approve(s.app, s.admin, owner.id);
  async function create(fields = {}) {
    const body = form({ title: '商家自有服饰', gender: 'female', ...fields });
    const res = await s.app.inject({ method: 'POST', url: '/api/merchant/garments',
      headers: { cookie: owner.cookie, ...body.headers }, payload: body.payload });
    assert.equal(res.statusCode, 201, res.body);
    return res.json().garment.id;
  }
  const reviewing = await create();
  const manual = await create();
  s.db.prepare("UPDATE garment SET confirm_mode='manual',available_at=? WHERE id=?").run(s.now(), manual);
  const warehouse = await create({ placement: 'warehouse' });
  const offline = await create();
  assert.equal((await s.request('POST', `merchant/garments/${offline}/offline`, undefined, owner.cookie)).statusCode, 200);

  const ownRows = s.db.prepare('SELECT * FROM garment WHERE merchant_id=? ORDER BY id');
  const before = ownRows.all(owner.id);
  for (const kind of ['display-image', 'tryon-reference']) {
    const res = await s.replace(reviewing, kind);
    assert.equal(res.statusCode, 404, `${kind}: ${res.body}`);
    assert.deepEqual(ownRows.all(owner.id), before);
  }
  for (const [method, suffix, payload] of [
    ['DELETE', `${reviewing}/tryon-reference`],
    ['DELETE', `${reviewing}`],
    ['PATCH', `${reviewing}/placement`, { placement: 'warehouse' }],
    ['PATCH', `${warehouse}/schedule`, { publishAt: s.now() + 3600_000 }],
    ['POST', `${reviewing}/offline`],
    ['POST', `${offline}/online`],
  ]) {
    const res = await s.request(method, `merchant/garments/${suffix}`, payload);
    assert.equal(res.statusCode, 404, `${method} ${suffix}: ${res.body}`);
    assert.deepEqual(ownRows.all(owner.id), before);
  }
  for (const [route, id, extra] of [
    ['batch', reviewing, { action: 'delete' }], ['confirm', manual, {}], ['advance-review', reviewing, {}],
  ]) {
    const res = await s.request('POST', `merchant/garments/${route}`, { ids: [id], ...extra });
    assert.equal(res.statusCode, 200, `${route}: ${res.body}`);
    assert.deepEqual(res.json().ok, []);
    assert.deepEqual(res.json().skipped.map(item => item.id), [id]);
    assert.deepEqual(ownRows.all(owner.id), before);
  }
  for (const row of before) assert.deepEqual(await s.storage.read(row.image_key), image);
});
