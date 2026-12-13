import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);

/** 手工拼 multipart；files: [{ field, data }] */
function multipart(fields, files = []) {
  const boundary = '----shanshangSearchBoundary';
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  for (const f of files) {
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${f.field}"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
      f.data,
      Buffer.from('\r\n'),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

async function setup() {
  const h = await makeApp();
  const admin = await loginAdmin(h.app);
  const inject = (method, url, cookie, payload) => h.app.inject({ method, url, headers: cookie ? { cookie } : {}, payload });
  async function merchant(username, brandName) {
    const m = await registerMerchant(h.app, { username, password: `${username}-pass-01`, brandName });
    await approve(h.app, admin, m.id);
    return m;
  }
  const q = (kw) => encodeURIComponent(kw);
  return { h, admin, inject, merchant, q };
}

test('留言反馈关键字搜索：品牌 / 用户名 / 留言 / 回复，total 同步，% _ 不当通配符', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  const m1 = await s.merchant('shop01', '测试女装');
  const m2 = await s.merchant('shop02', '隔壁男装');
  const post = (m, content) => s.inject('POST', '/api/merchant/feedback', m.cookie, { content });
  const f1 = (await post(m1, '满100%减活动怎么配置')).json().item;
  await post(m2, '想加格位');
  await post(m2, '设备黑屏');
  await s.inject('POST', `/api/admin/feedback/${f1.id}/reply`, s.admin, { reply: '已安排上门检修' });

  const list = async (kw, extra = '') => (await s.inject('GET', `/api/admin/feedback?keyword=${s.q(kw)}${extra}`, s.admin)).json();

  assert.equal((await list('隔壁')).total, 2, '品牌名命中');
  assert.equal((await list('shop01')).total, 1, '用户名命中');
  assert.equal((await list('格位')).total, 1, '留言命中');
  assert.equal((await list('上门')).items[0].id, f1.id, '回复命中');
  assert.equal((await list('不存在的词')).total, 0);
  assert.equal((await list('')).total, 3, '空关键字不过滤');
  // 与其他筛选叠加，total 按同样条件计数；分页时 total 不受 pageSize 影响
  assert.equal((await list('隔壁', '&status=replied')).total, 0);
  const paged = await list('隔壁', '&pageSize=1');
  assert.equal(paged.total, 2);
  assert.equal(paged.items.length, 1);
  // % 和 _ 按字面匹配
  assert.equal((await list('%')).total, 1);
  assert.equal((await list('100%')).items[0].id, f1.id);
  assert.equal((await list('_')).total, 0);
  // 超长关键字 400
  assert.equal((await s.inject('GET', `/api/admin/feedback?keyword=${'x'.repeat(51)}`, s.admin)).statusCode, 400);
});

test('快照关键字搜索：短码 / 品牌 / 服饰 / 设备，total 同步，% 不当通配符', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  const d = (await s.h.app.inject({ method: 'GET', url: '/api/dicts' })).json();
  const m1 = await s.merchant('shop01', '测试女装');
  await s.inject('POST', `/api/admin/merchants/${m1.id}/points`, s.admin, { type: 'add', amount: 100, note: '测试充值' });

  async function garment(title) {
    const body = multipart(
      { title, gender: 'female', setType: 'single', categoryId: d.category[0].id, colorId: d.color[0].id, discountText: '凭码 8 折', shopLocation: '3F-301' },
      [{ field: 'image', data: JPEG }],
    );
    const r = await s.h.app.inject({ method: 'POST', url: '/api/merchant/garments', headers: { cookie: m1.cookie, ...body.headers }, payload: body.payload });
    assert.equal(r.statusCode, 201, r.body);
    const id = r.json().garment.id;
    await s.inject('POST', `/api/admin/garments/${id}/approve`, s.admin, {});
    return id;
  }
  const g1 = await garment('碎花连衣裙');
  const g2 = await garment('牛仔外套');
  const dev = (await s.h.app.inject({ method: 'POST', url: '/api/device/register' })).json();
  await s.inject('POST', '/api/admin/devices/bind', s.admin, { code: dev.code, name: '门口机' });
  const reserve = async (garmentId) => {
    const r = await s.h.app.inject({ method: 'POST', url: '/api/device/snapshots', headers: { authorization: `Bearer ${dev.token}` }, payload: { garmentId } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const snap1 = await reserve(g1);
  await reserve(g2);
  await reserve(g2);

  const list = async (kw, extra = '') => (await s.inject('GET', `/api/admin/snapshots?keyword=${s.q(kw)}${extra}`, s.admin)).json();

  assert.equal((await list('碎花')).total, 1, '服饰名命中');
  assert.equal((await list('牛仔')).total, 2);
  assert.equal((await list('测试女装')).total, 3, '品牌名命中');
  assert.equal((await list('门口')).total, 3, '设备名命中');
  const byCode = await list(snap1.code);
  assert.ok(byCode.total >= 1);
  assert.ok(byCode.items.some((x) => x.id === snap1.id), '短码命中');
  assert.equal((await list('不存在的词')).total, 0);
  assert.equal((await list('')).total, 3);
  const paged = await list('牛仔', '&pageSize=1');
  assert.equal(paged.total, 2);
  assert.equal(paged.items.length, 1);
  assert.equal((await list('牛仔', '&state=redeemed')).total, 0);
  // % 和 _ 按字面匹配：没有任何字段含这些字符
  assert.equal((await list('%')).total, 0);
  assert.equal((await list('_')).total, 0);
  assert.equal((await s.inject('GET', `/api/admin/snapshots?keyword=${'x'.repeat(51)}`, s.admin)).statusCode, 400);
});
