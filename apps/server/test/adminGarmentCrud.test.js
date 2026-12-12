import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

// 总后台服饰增改：替商家上传（复用商家上传流程）、编辑信息
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);

function multipart(fields, file) {
  const boundary = '----shanshangAdminBoundary';
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  if (file) {
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
      file,
      Buffer.from('\r\n'),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

async function setup() {
  const h = await makeApp();
  const admin = await loginAdmin(h.app);
  const m = await registerMerchant(h.app);
  await approve(h.app, admin, m.id);
  const pending = await registerMerchant(h.app, { username: 'shop_pending' });
  const d = (await h.app.inject({ method: 'GET', url: '/api/dicts' })).json();
  const base = { title: '总后台代传连衣裙', gender: 'female', setType: 'single', categoryId: d.category[0].id, colorId: d.color[0].id };
  const adminUpload = (fields, cookie = admin, file = JPEG) => {
    const body = multipart({ ...base, ...fields }, file);
    return h.app.inject({ method: 'POST', url: '/api/admin/garments', headers: { cookie, ...body.headers }, payload: body.payload });
  };
  const patch = (id, payload, cookie = admin) =>
    h.app.inject({ method: 'PATCH', url: `/api/admin/garments/${id}`, headers: { cookie }, payload });
  return { h, admin, m, pending, d, base, adminUpload, patch };
}

test('总后台替商家上传：进该商家名下，走同一套审核等待流程', async (t) => {
  const { h, m, adminUpload } = await setup();
  t.after(() => h.close());
  const res = await adminUpload({ merchantId: m.id });
  assert.equal(res.statusCode, 201, res.body);
  const { garment, slots } = res.json();
  assert.equal(garment.status, 'reviewing');
  assert.equal(garment.title, '总后台代传连衣裙');
  assert.ok(slots, '返回该商家的格位占用');
  const mine = (await h.app.inject({ url: '/api/merchant/garments', headers: { cookie: m.cookie } })).json().items;
  assert.ok(mine.some((g) => g.id === garment.id), '商家后台能看到总后台代传的衣服');
});

test('总后台上传：缺商家、商家不存在、商家未审核都拒绝；校验同商家上传', async (t) => {
  const { h, pending, m, adminUpload } = await setup();
  t.after(() => h.close());
  assert.equal((await adminUpload({})).statusCode, 400);
  assert.equal((await adminUpload({ merchantId: 999999 })).statusCode, 400);
  assert.equal((await adminUpload({ merchantId: pending.id })).statusCode, 409);
  assert.equal((await adminUpload({ merchantId: m.id, title: '' })).statusCode, 400, '名称必填');
  const notImage = await adminUpload({ merchantId: m.id }, undefined, Buffer.from('not an image'));
  assert.equal(notImage.statusCode, 400);
  assert.equal(notImage.json().code ?? notImage.json().error?.code, 'UNSUPPORTED_MEDIA', notImage.body);
});

test('商家账号调不了总后台的新增和编辑', async (t) => {
  const { h, m, adminUpload, patch } = await setup();
  t.after(() => h.close());
  const created = (await adminUpload({ merchantId: m.id })).json().garment;
  assert.equal((await adminUpload({ merchantId: m.id }, m.cookie)).statusCode, 403);
  assert.equal((await patch(created.id, { title: '改名', gender: 'female' }, m.cookie)).statusCode, 403);
});

test('总后台编辑：改名称和价格，只记改动字段；非法值和不存在的衣服拒绝', async (t) => {
  const { h, m, base, adminUpload, patch } = await setup();
  t.after(() => h.close());
  const created = (await adminUpload({ merchantId: m.id })).json().garment;
  const form = { title: '新名字', gender: 'female', setType: 'single', categoryId: String(base.categoryId), colorId: String(base.colorId),
    sceneIds: '', discountText: '', shopLocation: '', suitPrice: '199.5', topPrice: '', bottomPrice: '' };
  const res = await patch(created.id, form);
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().garment.title, '新名字');
  assert.deepEqual(res.json().changed.sort(), ['suit_price_fen', 'title']);
  const again = await patch(created.id, form);
  assert.deepEqual(again.json().changed, [], '没改东西不写库');
  assert.equal((await patch(created.id, { ...form, title: '' })).statusCode, 400);
  assert.equal((await patch(created.id, { ...form, categoryId: '999999' })).statusCode, 400);
  assert.equal((await patch(created.id, { ...form, suitPrice: '1.234' })).statusCode, 400);
  assert.equal((await patch(created.id, { ...form, unknown: 'x' })).statusCode, 400);
  assert.equal((await patch(999999, form)).statusCode, 404);
});

test('总后台编辑：挂尺码表；下拉只列能挂的；改品类后原尺码表对不上整笔拒绝', async (t) => {
  const { h, admin, m, d, base, adminUpload, patch } = await setup();
  t.after(() => h.close());
  const created = (await adminUpload({ merchantId: m.id })).json().garment;
  assert.equal(created.sizeChartId, null);
  const listed = async () => (await h.app.inject({ url: '/api/admin/garments', headers: { cookie: admin } }))
    .json().items.find((g) => g.id === created.id);
  const brand = (await listed()).brandName;
  const chart = async (overrides) => {
    const res = await h.app.inject({ method: 'POST', url: '/api/admin/size-charts', headers: { cookie: admin }, payload: {
      brand, categoryId: base.categoryId, audience: 'adult', gender: 'female', fit: 'regular', measurementKind: 'body',
      sourceNote: '测试', enabled: true, rows: [{ label: 'M', dims: { height: { min: 160, max: 168 }, chest: { min: 84, max: 90 } } }],
      ...overrides,
    } });
    assert.equal(res.statusCode, 201, res.body);
    return res.json();
  };
  const fit = await chart({});
  const male = await chart({ gender: 'male' });
  const otherBrand = await chart({ brand: '别家品牌' });

  const options = await h.app.inject({
    url: `/api/admin/size-chart-options?merchantId=${m.id}&categoryId=${base.categoryId}&gender=female`, headers: { cookie: admin } });
  assert.equal(options.statusCode, 200, options.body);
  assert.deepEqual(options.json().items.map((c) => c.id), [fit.id], '性别不符、别家品牌的不列');
  assert.deepEqual(options.json().items[0].labels, ['M']);
  const noCategory = await h.app.inject({ url: `/api/admin/size-chart-options?merchantId=${m.id}&gender=female`, headers: { cookie: admin } });
  assert.deepEqual(noCategory.json().items, [], '没选品类时没有可选项');

  const form = { title: base.title, gender: 'female', setType: 'single', categoryId: String(base.categoryId), colorId: String(base.colorId),
    sceneIds: '', discountText: '', shopLocation: '', suitPrice: '', topPrice: '', bottomPrice: '' };
  const linked = await patch(created.id, { ...form, sizeChartId: fit.id });
  assert.equal(linked.statusCode, 200, linked.body);
  assert.equal(linked.json().garment.sizeChartId, fit.id);
  assert.deepEqual(linked.json().changed, ['size_chart_id']);
  assert.deepEqual((await patch(created.id, form)).json().changed, [], '不传 sizeChartId 表示不动');
  assert.equal((await patch(created.id, { ...form, sizeChartId: male.id })).statusCode, 400, '性别不符');
  assert.equal((await patch(created.id, { ...form, sizeChartId: otherBrand.id })).statusCode, 400, '品牌不符');

  const other = d.category.find((c) => c.id !== base.categoryId);
  const moved = await patch(created.id, { ...form, title: '换品类', categoryId: String(other.id) });
  assert.equal(moved.statusCode, 400, moved.body);
  const kept = await listed();
  assert.equal(kept.categoryId, base.categoryId, '整笔回滚，品类没改');
  assert.equal(kept.title, base.title, '整笔回滚，名称也没改');
  assert.equal(kept.sizeChartId, fit.id);

  const unlinked = await patch(created.id, { ...form, categoryId: String(other.id), sizeChartId: null });
  assert.equal(unlinked.statusCode, 200, unlinked.body);
  assert.equal(unlinked.json().garment.sizeChartId, null);
  assert.deepEqual(unlinked.json().changed.sort(), ['category_id', 'size_chart_id']);
});
