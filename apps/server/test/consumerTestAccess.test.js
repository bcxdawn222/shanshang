import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { consumerFixture } from './consumerFixture.js';
import { migrate } from '../src/db.js';

test('未配置支付的指定设备可免费体验，免费访问不增加收入或积分', async t => {
  const f = await consumerFixture(t, { CONSUMER_TEST_DEVICE_IDS: '1', WECHAT_PAY_ENABLED: '0' });
  const catalog = (await f.call('GET', 'consumer-catalog')).json();
  assert.equal(catalog.accessMode.online, 'test');
  assert.equal(catalog.accessMode.character, 'test');
  const request = { requestId: randomUUID(), kind: 'online', contentId: f.ids.online };
  const first = await f.call('POST', 'consumer-test-access', request);
  assert.equal(first.statusCode, 201, first.body);
  const again = await f.call('POST', 'consumer-test-access', request);
  assert.equal(again.json().access.id, first.json().access.id);
  assert.equal(first.json().targetUrl, 'https://shop.example.test/product/123');
  assert.equal(f.h.db.prepare('SELECT count(*) FROM consumer_order').pluck().get(), 0);
  assert.equal(f.h.db.prepare('SELECT count(*) FROM consumer_event').pluck().get(), 0);
  const admin = await f.inject('GET', '/api/admin/consumer-test-access?page=1&pageSize=20', f.admin);
  assert.equal(admin.statusCode, 200, admin.body);
  assert.equal(admin.json().total, 1);
  assert.equal(admin.json().items[0].kind, 'online');
});

test('免费角色只签一次密钥，首帧20秒不延长，结束不退款、不写订单', async t => {
  const f = await consumerFixture(t, { CONSUMER_TEST_DEVICE_IDS: '1', WECHAT_PAY_ENABLED: '0' });
  const payload = { requestId: randomUUID(), kind: 'character', contentId: f.ids.character };
  const response = await f.call('POST', 'consumer-test-access', payload);
  assert.equal(response.statusCode, 201, response.body);
  const { access, connection } = response.json();
  assert.ok(connection.temporaryApiKey);
  assert.equal((await f.call('POST', 'consumer-test-access', payload)).json().connection, null);
  const ready = await f.call('POST', `consumer-test-access/${access.id}/ready`, {});
  assert.equal(ready.statusCode, 200, ready.body);
  const deadline = ready.json().access.deadlineAt;
  f.advance(5000);
  assert.equal((await f.call('POST', `consumer-test-access/${access.id}/ready`, {})).json().access.deadlineAt, deadline);
  assert.equal((await f.call('POST', `consumer-test-access/${access.id}/end`, { reason: 'completed' })).statusCode, 409);
  await f.call('POST', `consumer-test-access/${access.id}/heartbeat`, {});
  f.advance(15000);
  const ended = await f.call('POST', `consumer-test-access/${access.id}/end`, { reason: 'completed' });
  assert.equal(ended.json().access.state, 'ended', ended.body);
  assert.equal(f.h.db.prepare('SELECT count(*) FROM consumer_order').pluck().get(), 0);
  assert.equal(f.h.db.prepare('SELECT count(*) FROM consumer_refund').pluck().get(), 0);
  assert.equal(f.state.calls.filter(c => c.endsWith('/temporary-api-key')).length, 1);
});

test('非测试设备、未分配内容与跨设备会话均拒绝', async t => {
  const f = await consumerFixture(t, { CONSUMER_TEST_DEVICE_IDS: '1' });
  const other = (await f.h.app.inject({ method: 'POST', url: '/api/device/register' })).json();
  await f.inject('POST', '/api/admin/devices/bind', f.admin, { code: other.code, name: '其他' });
  const request = { requestId: randomUUID(), kind: 'online', contentId: f.ids.online };
  assert.equal((await f.call('POST', 'consumer-test-access', request, other.token)).statusCode, 403);
  assert.equal((await f.call('POST', 'consumer-test-access', { ...request, contentId: 9999 })).statusCode, 404);
  const start = (await f.call('POST', 'consumer-test-access', { ...request, kind: 'character', contentId: f.ids.character })).json();
  assert.equal((await f.call('POST', `consumer-test-access/${start.access.id}/ready`, {}, other.token)).statusCode, 404);
  assert.equal((await f.inject('GET', '/api/admin/consumer-test-access', f.merchant.cookie)).statusCode, 403);
});

test('免费角色准备超时和心跳失联均不能被ready或请求重放恢复', async t => {
  const f = await consumerFixture(t, { CONSUMER_TEST_DEVICE_IDS: '1', WECHAT_PAY_ENABLED: '0' });
  for (const mode of ['prepare', 'heartbeat']) {
    const payload = { requestId: randomUUID(), kind: 'character', contentId: f.ids.character };
    const initial = (await f.call('POST', 'consumer-test-access', payload)).json();
    const url = `consumer-test-access/${initial.access.id}`;
    if (mode === 'heartbeat') await f.call('POST', `${url}/ready`, {});
    f.advance(mode === 'prepare' ? 45000 : 15000);
    const expired = await f.call('POST', `${url}/heartbeat`, {});
    assert.equal(expired.json().access.state, 'failed', expired.body);
    assert.equal((await f.call('POST', `${url}/ready`, {})).json().access.state, 'failed');
    const replay = await f.call('POST', 'consumer-test-access', payload);
    assert.equal(replay.json().access.id, initial.access.id);
    assert.equal(replay.json().connection, null);
    assert.equal(replay.json().access.state, 'failed');
    assert.equal((await f.call('POST', 'consumer-test-access', { ...payload, kind: 'online', contentId: f.ids.online })).statusCode, 409);
  }
  assert.equal(f.state.calls.filter(c => c.endsWith('/temporary-api-key')).length, 2);
  assert.equal(f.h.db.prepare('SELECT count(*) FROM consumer_order').pluck().get(), 0);
  assert.equal(f.h.db.prepare('SELECT count(*) FROM consumer_refund').pluck().get(), 0);
});

test('六分类可保存、迁移可重复且旧角色分类与分配不变', async t => {
  const f = await consumerFixture(t);
  for (const category of ['anime', 'future', 'cartoon', 'game', 'martial', 'funny']) {
    const r = await f.inject('POST', '/api/admin/characters', f.admin, {
      title: category, category, sourceNote: '授权素材', enabled: false, sort: 0, deviceIds: [f.deviceId],
    });
    assert.equal(r.statusCode, 201, r.body);
  }
  migrate(f.h.db); migrate(f.h.db);
  assert.equal(f.h.db.prepare('SELECT category FROM character_asset WHERE id=?').pluck().get(f.ids.character), 'future');
  assert.equal(f.h.db.prepare("SELECT count(*) FROM device_content WHERE kind='character'").pluck().get(), 7);
  assert.deepEqual(f.h.db.pragma('foreign_key_check'), []);
});
