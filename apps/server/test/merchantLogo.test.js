import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

// 商家自己的标志：上传、替换（删旧图）、删除；只认图片；记操作日志；待审核不能传
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

function multipart(file) {
  const boundary = '----shanshangLogoBoundary';
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="logo.png"\r\nContent-Type: image/png\r\n\r\n`),
    file, Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

test('商家标志：上传后账号信息带上，换新删旧，删除后为空；只收图片；待审核不能传；记操作日志', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const m = await registerMerchant(h.app, { username: 'logo01', brandName: '汉邦' });
  const upload = (file, cookie = m.cookie) => {
    const body = multipart(file);
    return h.app.inject({ method: 'POST', url: '/api/merchant/logo', headers: { cookie, ...body.headers }, payload: body.payload });
  };
  assert.equal((await upload(PNG)).statusCode, 403, '待审核不能传');
  await approve(h.app, admin, m.id);

  assert.equal((await upload(Buffer.from('not an image'))).statusCode, 400);
  const first = await upload(PNG);
  assert.equal(first.statusCode, 200, first.body);
  const url1 = first.json().account.merchant.logoUrl;
  assert.match(url1, /^media\/merchant-logo\//);
  const shown = await h.app.inject({ url: `/api/${url1}` });
  assert.equal(shown.statusCode, 200, '新标志能打开');
  assert.equal(shown.headers['content-type'], 'image/png');
  const me = (await h.app.inject({ url: '/api/auth/me', headers: { cookie: m.cookie } })).json();
  assert.equal(me.account.merchant.logoUrl, url1);

  const second = await upload(PNG);
  const url2 = second.json().account.merchant.logoUrl;
  assert.notEqual(url2, url1);
  assert.equal((await h.app.inject({ url: `/api/${url1}` })).statusCode, 404, '换掉的旧图已删');
  assert.equal((await h.app.inject({ url: `/api/${url2}` })).statusCode, 200, '换上的新图能打开');

  const removed = await h.app.inject({ method: 'DELETE', url: '/api/merchant/logo', headers: { cookie: m.cookie } });
  assert.equal(removed.statusCode, 200);
  assert.equal(removed.json().account.merchant.logoUrl, '');
  assert.equal(h.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'merchant.logo'").get().n, 3);
});
