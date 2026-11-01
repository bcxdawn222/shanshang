import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

test('商家留言列表：按 status 筛选，只看自己，非法值 400', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const inject = (method, url, cookie, payload) => h.app.inject({ method, url, headers: { cookie }, payload });
  const m1 = await registerMerchant(h.app, { username: 'shop01', password: 'shop01-pass-01', brandName: '测试女装' });
  const m2 = await registerMerchant(h.app, { username: 'shop02', password: 'shop02-pass-01', brandName: '隔壁男装' });
  await approve(h.app, admin, m1.id);

  const ids = [];
  for (const c of ['第一条', '第二条', '第三条']) {
    ids.push((await inject('POST', '/api/merchant/feedback', m1.cookie, { content: c })).json().item.id);
  }
  await inject('POST', '/api/merchant/feedback', m2.cookie, { content: '别人的' });
  assert.equal((await inject('POST', `/api/admin/feedback/${ids[0]}/reply`, admin, { reply: '收到' })).statusCode, 200);

  const list = async (qs = '') => (await inject('GET', `/api/merchant/feedback${qs}`, m1.cookie)).json();
  assert.equal((await list()).total, 3);
  const pending = await list('?status=pending');
  assert.equal(pending.total, 2);
  assert.ok(pending.items.every((x) => x.status === 'pending'));
  const replied = await list('?status=replied');
  assert.equal(replied.total, 1);
  assert.equal(replied.items[0].id, ids[0]);
  assert.equal(replied.items[0].reply, '收到');
  // 分页与筛选叠加
  const p2 = await list('?status=pending&page=2&pageSize=1');
  assert.equal(p2.total, 2);
  assert.equal(p2.items.length, 1);
  assert.equal(p2.items[0].id, ids[1]);

  assert.equal((await inject('GET', '/api/merchant/feedback?status=done', m1.cookie)).statusCode, 400);
});

test('商家留言列表：keyword 全量搜索留言与回复，只看自己，% 不当通配符', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const inject = (method, url, cookie, payload) => h.app.inject({ method, url, headers: { cookie }, payload });
  const m1 = await registerMerchant(h.app, { username: 'shop11', password: 'shop11-pass-01', brandName: '测试女装' });
  const m2 = await registerMerchant(h.app, { username: 'shop12', password: 'shop12-pass-01', brandName: '隔壁男装' });

  const ids = [];
  for (const c of ['镜子黑屏了', '折扣100%可以吗', '普通建议']) {
    ids.push((await inject('POST', '/api/merchant/feedback', m1.cookie, { content: c })).json().item.id);
  }
  await inject('POST', '/api/merchant/feedback', m2.cookie, { content: '镜子也黑屏' });
  assert.equal((await inject('POST', `/api/admin/feedback/${ids[2]}/reply`, admin, { reply: '已排查网络' })).statusCode, 200);

  const list = async (kw) =>
    (await inject('GET', `/api/merchant/feedback?keyword=${encodeURIComponent(kw)}`, m1.cookie)).json();
  // 命中留言内容，且看不到别家的同类留言
  const hit = await list('黑屏');
  assert.equal(hit.total, 1);
  assert.deepEqual(hit.items.map((x) => x.id), [ids[0]]);
  // 命中回复内容
  assert.deepEqual((await list('网络')).items.map((x) => x.id), [ids[2]]);
  // 不命中
  const miss = await list('不存在的词');
  assert.equal(miss.total, 0);
  assert.equal(miss.items.length, 0);
  // % 按字面匹配，不当通配符
  assert.deepEqual((await list('%')).items.map((x) => x.id), [ids[1]]);
  // 与 status 叠加；超长 400
  assert.equal((await list('黑屏')).total, 1);
  const pend = (await inject('GET', `/api/merchant/feedback?status=replied&keyword=${encodeURIComponent('黑屏')}`, m1.cookie)).json();
  assert.equal(pend.total, 0);
  assert.equal((await inject('GET', `/api/merchant/feedback?keyword=${'a'.repeat(51)}`, m1.cookie)).statusCode, 400);
});
