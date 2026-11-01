import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const DAY = 24 * 3600_000;

/** 手工拼 multipart（同 snapshots.test.js） */
function multipart(fields, files = []) {
  const boundary = '----shanshangRedeemExport';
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

test('核销记录：日期 / 关键字筛选与导出，只含自己数据，不接受 merchantId，未登录 401', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const d = (await h.app.inject({ method: 'GET', url: '/api/dicts' })).json();
  const get = (url, cookie) => h.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });

  async function merchant(username, brandName) {
    const m = await registerMerchant(h.app, { username, password: `${username}-pass-01`, brandName });
    await approve(h.app, admin, m.id);
    return m;
  }
  async function garment(m, title) {
    const body = multipart(
      { title, gender: 'female', setType: 'single', categoryId: d.category[0].id, colorId: d.color[0].id },
      [{ field: 'image', data: JPEG }],
    );
    const r = await h.app.inject({ method: 'POST', url: '/api/merchant/garments', headers: { cookie: m.cookie, ...body.headers }, payload: body.payload });
    assert.equal(r.statusCode, 201, r.body);
    return r.json().garment.id;
  }

  const m1 = await merchant('shop01', '测试女装');
  const m2 = await merchant('shop02', '别家男装');
  const g1 = await garment(m1, '碎花连衣裙');
  const g2 = await garment(m1, '100%_羊毛外套');
  const g3 = await garment(m2, '别家衬衫');

  // 直接造已核销快照：t0 为当前时钟
  const t0 = Date.UTC(2026, 9, 30, 8, 0, 0);
  const insert = h.db.prepare(
    `INSERT INTO snapshot (token, code, garment_id, merchant_id, image_key, created_at, expires_at, redeemed_at, redeemed_by)
     VALUES (@token, @code, @g, @m, 'snapshots/x.jpg', @c, @c + 7 * 86400000, @r, @m)`,
  );
  let n = 0;
  const snap = (g, m, r) => insert.run({ token: `tok-redeem-export-${(n += 1)}`, code: String(100000 + n), g, m, c: r - 3600_000, r });
  snap(g1, m1.id, t0 - 3 * DAY);
  snap(g1, m1.id, t0 - DAY);
  snap(g2, m1.id, t0);
  snap(g3, m2.id, t0); // 别家的
  insert.run({ token: 'tok-redeem-export-unredeemed', code: '999999', g: g1, m: m1.id, c: t0, r: null }); // 未核销

  // 列表：只看自己已核销的；日期筛选 total 与列表同口径
  assert.equal((await get('/api/merchant/redemptions', m1.cookie)).json().total, 3);
  const ranged = (await get(`/api/merchant/redemptions?from=${t0 - 2 * DAY}&to=${t0}`, m1.cookie)).json();
  assert.equal(ranged.total, 2);
  assert.equal(ranged.items.length, 2);
  // 关键字：% _ 按字面匹配
  assert.equal((await get(`/api/merchant/redemptions?keyword=${encodeURIComponent('%_')}`, m1.cookie)).json().total, 1);
  assert.equal((await get(`/api/merchant/redemptions?keyword=${encodeURIComponent('碎花')}`, m1.cookie)).json().total, 2);
  assert.equal((await get(`/api/merchant/redemptions?keyword=${'x'.repeat(51)}`, m1.cookie)).statusCode, 400);

  // 导出：200 + 附件头，只含自己数据，日期筛选生效
  const ex = await get(`/api/merchant/redemptions/export?from=${t0 - 2 * DAY}&to=${t0}`, m1.cookie);
  assert.equal(ex.statusCode, 200, ex.body);
  assert.match(ex.headers['content-type'], /application\/vnd\.ms-excel/);
  assert.match(ex.headers['content-disposition'], /^attachment;/);
  assert.ok(ex.headers['content-disposition'].includes(encodeURIComponent('核销记录_2026-10-30.xls')));
  assert.ok(ex.body.includes('碎花连衣裙'));
  assert.ok(ex.body.includes('100%_羊毛外套'));
  assert.ok(!ex.body.includes('别家衬衫'));
  // 3 天前那条被日期筛掉：表头 + 2 行
  assert.equal((ex.body.match(/<Row>/g) ?? []).length, 3);

  const all = await get('/api/merchant/redemptions/export', m2.cookie);
  assert.equal(all.statusCode, 200);
  assert.ok(all.body.includes('别家衬衫'));
  assert.ok(!all.body.includes('碎花连衣裙'));

  // 不接受 merchantId；未登录 401
  assert.equal((await get(`/api/merchant/redemptions/export?merchantId=${m2.id}`, m1.cookie)).statusCode, 400);
  assert.equal((await get('/api/merchant/redemptions/export', null)).statusCode, 401);
});
