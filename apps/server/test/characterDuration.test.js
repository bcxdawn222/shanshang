import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { consumerFixture } from './consumerFixture.js';

test('免费角色时长按首次请求保存，首帧和重试不改变时长', async t => {
  const f = await consumerFixture(t, { CONSUMER_TEST_DEVICE_IDS: '1', WECHAT_PAY_ENABLED: '0' });
  for (const durationSeconds of [1, 12, 60]) {
    const payload = { requestId: randomUUID(), kind: 'character', contentId: f.ids.character, durationSeconds };
    const response = await f.call('POST', 'consumer-test-access', payload);
    assert.equal(response.statusCode, 201, response.body);
    const access = response.json().access;
    assert.equal(access.durationSeconds, durationSeconds);
    const replay = await f.call('POST', 'consumer-test-access', { ...payload, durationSeconds: 20 });
    assert.equal(replay.json().access.durationSeconds, durationSeconds);
    const endpoint = `consumer-test-access/${access.id}`;
    const ready = (await f.call('POST', `${endpoint}/ready`, {})).json().access;
    assert.equal(ready.deadlineAt - ready.startedAt, durationSeconds * 1000);
    for (let elapsed = 0; elapsed < durationSeconds; elapsed++) {
      if (elapsed % 5 === 0) await f.call('POST', `${endpoint}/heartbeat`, {});
      f.advance(1000);
    }
    assert.equal((await f.call('POST', `${endpoint}/end`, { reason: 'completed' })).json().access.state, 'ended');
  }
  assert.equal(f.h.db.prepare('SELECT COUNT(*) FROM consumer_order').pluck().get(), 0);
});

test('付费角色时长锁定在原订单，付款金额不变，会话按订单计时', async t => {
  const f = await consumerFixture(t);
  const payload = { requestId: randomUUID(), kind: 'character', contentId: f.ids.character, durationSeconds: 35 };
  const created = await f.call('POST', 'consumer-orders', payload);
  assert.equal(created.statusCode, 201, created.body);
  const order = created.json().order;
  assert.equal(order.durationSeconds, 35);
  assert.equal(order.amountFen, 100);
  const replay = await f.call('POST', 'consumer-orders', { ...payload, durationSeconds: 10 });
  assert.equal(replay.json().order.orderNo, order.orderNo);
  assert.equal(replay.json().order.durationSeconds, 35);
  await f.notify(f.notification(order.orderNo));
  const started = (await f.call('POST', 'character-sessions', { orderNo: order.orderNo })).json().session;
  assert.equal(started.durationSeconds, 35);
  const ready = (await f.call('POST', `character-sessions/${started.id}/ready`, {})).json().session;
  assert.equal(ready.deadlineAt - ready.startedAt, 35000);
  f.advance(5000);
  const repeated = (await f.call('POST', `character-sessions/${started.id}/ready`, {})).json().session;
  assert.equal(repeated.deadlineAt, ready.deadlineAt);
});

test('旧客户端默认20秒，非法时长拒绝且不创建订单', async t => {
  const f = await consumerFixture(t, { CONSUMER_TEST_DEVICE_IDS: '1' });
  for (const endpoint of ['consumer-orders', 'consumer-test-access']) {
    for (const durationSeconds of [0, -1, 61, 12.5]) {
      const response = await f.call('POST', endpoint, {
        requestId: randomUUID(), kind: 'character', contentId: f.ids.character, durationSeconds,
      });
      assert.equal(response.statusCode, 400, response.body);
    }
    const response = await f.call('POST', endpoint, {
      requestId: randomUUID(), kind: 'character', contentId: f.ids.character,
    });
    assert.equal(response.statusCode, 201, response.body);
    assert.equal(response.json()[endpoint === 'consumer-orders' ? 'order' : 'access'].durationSeconds, 20);
  }
  assert.equal(f.h.db.prepare('SELECT COUNT(*) FROM consumer_order').pluck().get(), 1);
});
