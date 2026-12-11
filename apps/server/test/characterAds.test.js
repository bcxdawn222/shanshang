import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { loginAdmin, makeApp, registerMerchant } from './helpers.js';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 2)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(500, 3)]);
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(500, 4)]);
const LIMITS = { image: 1024, video: 4096 };

function multipart(fields, files = []) {
  const boundary = '----shanshangCharacterAdsBoundary';
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  for (const f of files) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${f.field}"; filename="${f.filename ?? 'ad.bin'}"\r\nContent-Type: ${f.type ?? 'application/octet-stream'}\r\n\r\n`,
      ),
      f.data,
      Buffer.from('\r\n'),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

async function setup(t) {
  const h = await makeApp({ uploadLimits: LIMITS });
  t.after(() => h.close());
  const cookie = await loginAdmin(h.app);
  const inject = (method, url, payload, hdrs = { cookie }) =>
    h.app.inject({ method, url, headers: hdrs, payload });
  const upload = (fields, files, hdrs = { cookie }) => {
    const body = multipart(fields, files);
    return h.app.inject({ method: 'POST', url: '/api/admin/character-ads', headers: { ...hdrs, ...body.headers }, payload: body.payload });
  };
  const bindDevice = async () => {
    const reg = (await h.app.inject({ method: 'POST', url: '/api/device/register' })).json();
    await inject('POST', '/api/admin/devices/bind', { code: reg.code, name: '角色广告测试机' });
    return reg;
  };
  return { ...h, cookie, inject, upload, bindDevice };
}

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

test('角色广告浮窗：上传图片与视频、排序、启停并在设备角色目录返回', async (t) => {
  const s = await setup(t);
  const dev = await s.bindDevice();

  const imgRes = await s.upload({ name: '春季活动', seconds: '12', sort: '10', enabled: 'true' },
    [{ field: 'file', data: PNG, filename: 'spring.png', type: 'image/png' }]);
  assert.equal(imgRes.statusCode, 201, imgRes.body);
  const img = imgRes.json().item;
  assert.equal(img.type, 'image');
  assert.equal(img.name, '春季活动');
  assert.equal(img.seconds, 12);
  assert.equal(img.sort, 10);
  assert.equal(img.enabled, true);
  assert.equal(img.sizeBytes, PNG.length);
  assert.match(img.url, /^media\/ads\/[a-f0-9]{24}\.png$/);

  const mediaRes = await s.app.inject({ method: 'GET', url: `/api/${img.url}` });
  assert.equal(mediaRes.statusCode, 200);
  assert.ok(mediaRes.rawPayload.equals(PNG));

  const vidRes = await s.upload({ name: '品牌短片', sort: '5', enabled: 'true' },
    [{ field: 'file', data: MP4, filename: 'brand.mp4', type: 'video/mp4' }]);
  assert.equal(vidRes.statusCode, 201, vidRes.body);
  const vid = vidRes.json().item;
  assert.equal(vid.type, 'video');
  assert.equal(vid.seconds, 8);
  assert.equal(vid.sort, 5);
  assert.match(vid.url, /^media\/ads\/[a-f0-9]{24}\.mp4$/);

  const hiddenRes = await s.upload({ name: '草稿图', sort: '1', enabled: 'false' },
    [{ field: 'file', data: JPEG, filename: 'draft.jpg', type: 'image/jpeg' }]);
  assert.equal(hiddenRes.statusCode, 201, hiddenRes.body);
  const hidden = hiddenRes.json().item;
  assert.equal(hidden.enabled, false);

  const adminList = (await s.inject('GET', '/api/admin/character-ads')).json().items;
  assert.deepEqual(adminList.map(i => i.id), [hidden.id, vid.id, img.id]);

  const catalog1 = await s.app.inject({
    method: 'GET', url: '/api/device/consumer-catalog', headers: { authorization: `Bearer ${dev.token}` },
  });
  assert.equal(catalog1.statusCode, 200, catalog1.body);
  assert.deepEqual(catalog1.json().characterAds.map(i => ({ id: i.id, type: i.type, name: i.name, seconds: i.seconds, sort: i.sort })), [
    { id: vid.id, type: 'video', name: '品牌短片', seconds: 8, sort: 5 },
    { id: img.id, type: 'image', name: '春季活动', seconds: 12, sort: 10 },
  ]);

  const patched = await s.inject('PATCH', `/api/admin/character-ads/${img.id}`, {
    name: '春季主推', seconds: 6, sort: 1, enabled: true,
  });
  assert.equal(patched.statusCode, 200, patched.body);
  assert.equal(patched.json().item.name, '春季主推');
  assert.equal(patched.json().item.seconds, 6);
  assert.equal(patched.json().item.sort, 1);

  const disabled = await s.inject('PATCH', `/api/admin/character-ads/${vid.id}`, { enabled: false });
  assert.equal(disabled.statusCode, 200, disabled.body);

  const catalog2 = await s.app.inject({
    method: 'GET', url: '/api/device/consumer-catalog', headers: { authorization: `Bearer ${dev.token}` },
  });
  assert.deepEqual(catalog2.json().characterAds.map(i => i.id), [img.id]);

  const actions = s.db.prepare('SELECT action FROM audit_log ORDER BY id').all().map(r => r.action);
  assert.ok(actions.includes('character_ad.upload'));
  assert.ok(actions.includes('character_ad.update'));
});

test('角色广告浮窗：单条删除与批量删除同步清理存储文件并记录审计', async (t) => {
  const s = await setup(t);
  const a = (await s.upload({ name: '广告A' }, [{ field: 'file', data: JPEG, filename: 'a.jpg' }])).json().item;
  const b = (await s.upload({ name: '广告B' }, [{ field: 'file', data: PNG, filename: 'b.png' }])).json().item;
  const c = (await s.upload({ name: '广告C' }, [{ field: 'file', data: WEBM, filename: 'c.webm' }])).json().item;
  assert.equal(listFiles(s.mediaDir).length, 3);

  const delOne = await s.inject('DELETE', `/api/admin/character-ads/${a.id}`);
  assert.equal(delOne.statusCode, 200, delOne.body);
  assert.equal((await s.inject('DELETE', `/api/admin/character-ads/${a.id}`)).statusCode, 404);
  assert.equal(await s.storage.exists(a.url.replace(/^media\//, '')), false);
  assert.equal(listFiles(s.mediaDir).length, 2);

  const batch = await s.inject('POST', '/api/admin/character-ads/batch-delete', { ids: [b.id, c.id] });
  assert.equal(batch.statusCode, 200, batch.body);
  assert.equal(batch.json().deletedCount, 2);
  assert.equal(listFiles(s.mediaDir).length, 0);
  assert.deepEqual((await s.inject('GET', '/api/admin/character-ads')).json().items, []);

  const actions = s.db.prepare('SELECT action FROM audit_log ORDER BY id').all().map(r => r.action);
  assert.ok(actions.includes('character_ad.delete'));
  assert.ok(actions.includes('character_ad.batch_delete'));
});

test('角色广告浮窗：权限隔离与非法上传拦截，失败不残留文件', async (t) => {
  const s = await setup(t);
  const merchant = await registerMerchant(s.app);

  for (const [hdrs, expected] of [[{}, 401], [{ cookie: merchant.cookie }, 403]]) {
    assert.equal((await s.inject('GET', '/api/admin/character-ads', undefined, hdrs)).statusCode, expected);
    assert.equal((await s.upload({ name: '越权' }, [{ field: 'file', data: JPEG }], hdrs)).statusCode, expected);
    assert.equal((await s.inject('PATCH', '/api/admin/character-ads/1', { enabled: false }, hdrs)).statusCode, expected);
    assert.equal((await s.inject('DELETE', '/api/admin/character-ads/1', undefined, hdrs)).statusCode, expected);
    assert.equal((await s.inject('POST', '/api/admin/character-ads/batch-delete', { ids: [1] }, hdrs)).statusCode, expected);
  }

  assert.equal((await s.upload({ name: '无文件' }, [])).statusCode, 400);
  assert.equal((await s.upload({ name: '坏文件' }, [{ field: 'file', data: Buffer.from('not-media') }])).statusCode, 400);
  assert.equal((await s.upload({ name: '' }, [{ field: 'file', data: JPEG, filename: '   ' }])).statusCode, 400);
  assert.equal((await s.upload({ name: '超长'.repeat(31) }, [{ field: 'file', data: JPEG }])).statusCode, 400);
  assert.equal((await s.upload({ name: '坏秒数', seconds: '0' }, [{ field: 'file', data: JPEG }])).statusCode, 400);
  assert.equal((await s.upload({ name: '大图' }, [{ field: 'file', data: Buffer.concat([JPEG, Buffer.alloc(1200)]) }])).statusCode, 413);
  assert.equal((await s.upload({ name: '大视频' }, [{ field: 'file', data: Buffer.concat([MP4, Buffer.alloc(4200)]) }])).statusCode, 413);
  assert.equal((await s.inject('POST', '/api/admin/character-ads/batch-delete', { ids: [] })).statusCode, 400);
  assert.equal(listFiles(s.mediaDir).length, 0, '被拒上传不得残留孤儿文件');
});
