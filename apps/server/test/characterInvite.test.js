import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { consumerFixture } from './consumerFixture.js';

const errorCode = response => response.json().error.code;
const selection = (f, kind = 'character') => ({ kind, contentId: f.ids[kind], requestId: randomUUID() });

test('邀请码未配置时默认锁定角色，线上款式及普通试衣不需要邀请码', async t => {
  const f = await consumerFixture(t, { CONSUMER_CHARACTER_INVITE_CODE: '', CONSUMER_TEST_DEVICE_IDS: '1' });
  assert.equal(errorCode(await f.rawCall('POST', 'character-invite', { inviteCode: 'any-valid-looking-code' })), 'CHARACTER_INVITE_UNAVAILABLE');
  for (const endpoint of ['consumer-orders', 'consumer-test-access']) {
    assert.equal(errorCode(await f.rawCall('POST', endpoint, selection(f))), 'CHARACTER_INVITE_UNAVAILABLE');
    assert.equal((await f.rawCall('POST', endpoint, selection(f, 'online'))).statusCode, 201);
  }
  assert.equal((await f.rawCall('GET', 'garments')).statusCode, 200);
});

test('验证接口不解锁整机：正确邀请码仍须跟随免费体验、付费订单、付费体验请求', async t => {
  const f = await consumerFixture(t, { CONSUMER_TEST_DEVICE_IDS: '1' });
  const { inviteCode } = f;
  const approved = await f.rawCall('POST', 'character-invite', { inviteCode });
  assert.equal(approved.statusCode, 200);
  assert.equal(approved.headers['cache-control'], 'no-store');
  assert.deepEqual(approved.json(), { ok: true });
  for (const endpoint of ['consumer-orders', 'consumer-test-access']) {
    const payload = selection(f);
    assert.equal(errorCode(await f.rawCall('POST', endpoint, payload)), 'CHARACTER_INVITE_REQUIRED');
    assert.equal(errorCode(await f.rawCall('POST', endpoint, { ...payload, inviteCode: 'invalid-code' })), 'CHARACTER_INVITE_INVALID');
    const response = await f.rawCall('POST', endpoint, { ...payload, inviteCode });
    assert.equal(response.statusCode, 201, response.body);
  }
  const order = await f.paid('character');
  const args = { orderNo: order.orderNo };
  assert.equal(errorCode(await f.rawCall('POST', 'character-sessions', args)), 'CHARACTER_INVITE_REQUIRED');
  assert.equal(errorCode(await f.rawCall('POST', 'character-sessions', { ...args, inviteCode: 'invalid-code' })), 'CHARACTER_INVITE_INVALID');
  assert.equal((await f.rawCall('POST', 'character-sessions', { ...args, inviteCode })).statusCode, 201);
});

test('错误次数跨邀请入口和角色启动路径累计，达到上限暂时锁定', async t => {
  const f = await consumerFixture(t, { CONSUMER_TEST_DEVICE_IDS: '1' });
  const wrong = { inviteCode: 'invalid-code' };
  for (let i = 0; i < 4; i++) {
    assert.equal(errorCode(await f.rawCall('POST', 'character-invite', wrong)), 'CHARACTER_INVITE_INVALID');
  }
  assert.equal(errorCode(await f.rawCall('POST', 'consumer-test-access', { ...selection(f), ...wrong })), 'CHARACTER_INVITE_INVALID');
  const locked = await f.rawCall('POST', 'character-invite', { inviteCode: f.inviteCode });
  assert.equal(locked.statusCode, 429);
  assert.equal(errorCode(locked), 'CHARACTER_INVITE_LOCKED');
  assert.equal((await f.rawCall('GET', 'garments')).statusCode, 200);
});
