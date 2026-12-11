import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loginAdmin, makeApp, registerMerchant } from './helpers.js';

async function setup(t) {
  const h = await makeApp();
  t.after(() => h.close());
  const cookie = await loginAdmin(h.app);
  const request = (method, url, payload) => h.app.inject({ method, url, payload, headers: { cookie } });
  return { ...h, cookie, request };
}

test('视频链接按输入顺序追加默认列表，设备可读，删除不触碰文件存储', async t => {
  const s = await setup(t);
  const urls = ['https://cdn.example.com/first.mp4?token=one', 'https://cdn.example.com/second.webm'];
  const result = await s.request('POST', '/api/admin/ads/links', { urls, playlistId: 'default' });
  assert.equal(result.statusCode, 201, result.body);
  const items = result.json().items;
  assert.deepEqual(items.map(item => item.url), urls);
  assert.ok(items.every(item => item.type === 'video' && item.source === 'link' && item.sizeBytes === 0));
  const more = await s.request('POST', '/api/admin/ads/links', {
    urls: ['https://cdn.example.com/third.mp4'], playlistId: 'default',
  });
  assert.equal(more.statusCode, 201, more.body);
  const list = (await s.request('GET', '/api/admin/playlists/default')).json();
  assert.deepEqual(list.items.map(item => item.assetId), [...items, ...more.json().items].map(item => item.id));
  const dev = (await s.app.inject({ method: 'POST', url: '/api/device/register' })).json();
  await s.request('POST', '/api/admin/devices/bind', { code: dev.code, name: '链接广告机' });
  const playlist = await s.app.inject({
    method: 'GET', url: '/api/device/playlist', headers: { authorization: `Bearer ${dev.token}` },
  });
  assert.equal(playlist.statusCode, 200, playlist.body);
  assert.deepEqual(playlist.json().items.map(item => item.url), [...urls, 'https://cdn.example.com/third.mp4']);
  assert.equal((await s.request('DELETE', `/api/admin/ads/assets/${items[0].id}`)).statusCode, 409);
  await s.request('PUT', '/api/admin/playlists/default', { items: [] });
  let removed = 0;
  s.storage.remove = async () => { removed++; };
  assert.equal((await s.request('DELETE', `/api/admin/ads/assets/${items[0].id}`)).statusCode, 200);
  assert.equal(removed, 0, '外链删除只移除记录');
  assert.equal(s.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'ad.link'").pluck().get(), 2);
});

test('视频链接只加到选中设备，满列表或非法输入整批拒绝', async t => {
  const s = await setup(t);
  const dev = (await s.app.inject({ method: 'POST', url: '/api/device/register' })).json();
  const bound = (await s.request('POST', '/api/admin/devices/bind', { code: dev.code, name: '专用列表' })).json().device;
  const first = await s.request('POST', '/api/admin/ads/links', {
    urls: ['https://cdn.example.com/first.mp4'], playlistId: String(bound.id),
  });
  assert.equal(first.statusCode, 201, first.body);
  assert.deepEqual((await s.request('GET', '/api/admin/playlists/default')).json().items, []);
  const id = first.json().items[0].id;
  await s.request('PUT', `/api/admin/playlists/${bound.id}`, {
    items: Array.from({ length: 100 }, () => ({ assetId: id })),
  });
  const full = await s.request('POST', '/api/admin/ads/links', {
    urls: ['https://cdn.example.com/overflow.mp4'], playlistId: String(bound.id),
  });
  assert.equal(full.statusCode, 409);
  for (const url of [
    'javascript:alert(1)', 'file:///tmp/video.mp4', 'http://cdn.example.com/video.mp4',
    'https://user:secret@cdn.example.com/video.mp4', 'https://127.0.0.1/video.mp4',
    'https://localhost/video.mp4', 'https://192.168.1.1/video.mp4', 'https://[::1]/video.mp4',
    'https://v.douyin.com/abc/', 'https://www.douyin.com/video/123456', 'https://cdn.example.com/page.html',
  ]) {
    const bad = await s.request('POST', '/api/admin/ads/links', {
      urls: ['https://cdn.example.com/valid.mp4', url], playlistId: 'default',
    });
    assert.equal(bad.statusCode, 400, `${url}: ${bad.body}`);
  }
  assert.equal((await s.request('POST', '/api/admin/ads/links', {
    urls: ['https://cdn.example.com/first.mp4'], playlistId: '999999',
  })).statusCode, 404);
  assert.equal((await s.request('POST', '/api/admin/ads/links', {
    urls: [], playlistId: 'default',
  })).statusCode, 400);
  assert.equal(s.db.prepare('SELECT COUNT(*) FROM ad_asset').pluck().get(), 1);
});

test('只有总后台可以添加视频链接', async t => {
  const s = await setup(t);
  const merchant = await registerMerchant(s.app);
  for (const cookie of [undefined, merchant.cookie]) {
    const res = await s.app.inject({
      method: 'POST', url: '/api/admin/ads/links',
      headers: cookie ? { cookie } : {}, payload: { urls: ['https://cdn.example.com/video.mp4'], playlistId: 'default' },
    });
    assert.equal(res.statusCode, cookie ? 403 : 401);
  }
  assert.equal(s.db.prepare('SELECT COUNT(*) FROM ad_asset').pluck().get(), 0);
});
