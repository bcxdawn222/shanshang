import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { consumerFixture } from './consumerFixture.js';
import { failInterruptedSessions } from '../src/consumer/poll.ts';
import { migrate } from '../src/db.js';
import { estimateBody, matchSize, profileFromMask } from '../../device/src/views/bodySizing.ts';

test('目录按设备分配，未付无购买链接，商家不能维护平台内容', async t => {
  const f = await consumerFixture(t);
  const r = await f.call('GET', 'consumer-catalog');
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().online.length, 1);
  assert.equal('targetUrl' in r.json().online[0], false);
  assert.equal((await f.inject('POST', '/api/admin/online-styles', f.merchant.cookie, {})).statusCode, 403);
  const other = (await f.h.app.inject({ method: 'POST', url: '/api/device/register' })).json();
  await f.inject('POST', '/api/admin/devices/bind', f.admin, { code: other.code, name: '其他设备' });
  assert.equal((await f.call('GET', 'consumer-catalog', undefined, other.token)).json().online.length, 0);
  const order = await f.createConsumer();
  assert.equal((await f.call('GET', `consumer-orders/${order.orderNo}`, undefined, other.token)).statusCode, 404);
  assert.equal((await f.inject('POST', '/api/admin/online-styles', f.admin, {
    title: '错误网址', targetUrl: 'https://127.0.0.1/admin', enabled: true, sort: 0, deviceIds: [],
  })).statusCode, 400);
});

test('原请求幂等、错金额拒绝、重复支付通知只记一笔，顾客付款不加商家积分', async t => {
  const f = await consumerFixture(t), requestId = randomUUID(), before = f.balance();
  const first = await f.createConsumer('online', requestId), second = await f.createConsumer('online', requestId);
  assert.equal(first.orderNo, second.orderNo);
  assert.equal(f.state.calls.filter(c => c.endsWith('/native')).length, 1);
  assert.equal((await f.notify(f.notification(first.orderNo, { amount: { total: 101, currency: 'CNY' } }))).statusCode, 400);
  for (let i = 0; i < 3; i++) assert.equal((await f.notify(f.notification(first.orderNo))).statusCode, 204);
  assert.equal(f.balance(), before);
  assert.equal(f.h.db.prepare("SELECT count(*) FROM consumer_event WHERE kind='paid'").pluck().get(), 1);
  assert.equal(f.h.db.prepare('SELECT count(*) FROM recharge_order').pluck().get(), 0);
});

test('并发重复下单只生成一张订单，重复请求仍命中同一张订单', async t => {
  const f = await consumerFixture(t), requestId = randomUUID();
  const orders = await Promise.all(Array.from({ length: 6 }, () => f.createConsumer('online', requestId)));
  assert.equal(new Set(orders.map(order => order.orderNo)).size, 1);
  assert.equal(f.state.calls.filter(c => c.endsWith('/native')).length, 1);
  assert.equal(f.h.db.prepare("SELECT count(*) FROM consumer_order WHERE request_id=?").pluck().get(requestId), 1);
});

test('渠道未建单时用原订单号恢复付款二维码，且过期无单自动关闭', async t => {
  const f = await consumerFixture(t), order = await f.createConsumer('online');
  assert.match(order.paymentQrSvg ?? '', /^<svg[\s\S]*<\/svg>\s*$/);
  f.h.db.prepare('UPDATE consumer_order SET payment_url=NULL,next_check_at=0 WHERE order_no=?').run(order.orderNo);
  f.state.query = 'ORDER_NOT_EXIST';
  const response = await f.call('POST', `consumer-orders/${order.orderNo}/reconcile`, {});
  assert.equal(response.statusCode, 200, response.body);
  const restored = response.json().order;
  assert.equal(restored.orderNo, order.orderNo);
  assert.match(restored.paymentQrSvg ?? '', /^<svg[\s\S]*<\/svg>\s*$/);
  assert.equal(f.state.calls.filter(c => c.endsWith('/native')).length, 2);

  // 过期且渠道无单：自动关闭且不卡死在 pending
  f.advance(301_000);
  f.state.query = 'ORDER_NOT_EXIST';
  const expired = await f.call('POST', `consumer-orders/${order.orderNo}/reconcile`, {});
  assert.equal(expired.statusCode, 200, expired.body);
  assert.equal(expired.json().order.paymentStatus, 'closed');
});

test('领取GET不消费，手机确认后303；同手机重复只计一次，异手机不能领', async t => {
  const f = await consumerFixture(t), order = await f.paid();
  assert.match(order.pickupQrSvg ?? '', /^<svg[\s\S]*<\/svg>\s*$/);
  const token = f.h.db.prepare('SELECT pickup_token FROM consumer_order').pluck().get();
  const url = `/api/consumer/pickup/${token}`;
  const landing = await f.h.app.inject({ method: 'GET', url });
  assert.equal(landing.statusCode, 200, landing.body);
  assert.ok(landing.headers['cache-control'].includes('no-store'));
  assert.equal(f.h.db.prepare("SELECT count(*) FROM consumer_event WHERE kind='redirect'").pluck().get(), 0);
  const cookie = landing.cookies.find(c => c.name === 'sl_pickup');
  const headers = { cookie: `sl_pickup=${cookie.value}`, origin: 'https://device.example.test' };
  assert.equal((await f.h.app.inject({ method: 'POST', url: `${url}/claim`, headers: { cookie: headers.cookie, origin: 'https://evil.test' } })).statusCode, 403);
  for (let i = 0; i < 2; i++) {
    const claim = await f.h.app.inject({ method: 'POST', url: `${url}/claim`, headers });
    assert.equal(claim.statusCode, 303, claim.body);
    assert.equal(claim.headers.location, 'https://shop.example.test/product/123');
  }
  assert.equal(f.h.db.prepare("SELECT count(*) FROM consumer_event WHERE kind='redirect'").pluck().get(), 1);
  const other = await f.h.app.inject({ method: 'GET', url });
  assert.equal((await f.h.app.inject({ method: 'POST', url: `${url}/claim`, headers: {
    cookie: `sl_pickup=${other.cookies[0].value}`, origin: headers.origin,
  } })).statusCode, 409);
});

test('未用到期退款：受理不算到账，重复轮询只保留原退款号', async t => {
  const f = await consumerFixture(t), order = await f.paid();
  f.advance(600001);
  await f.h.app.pollRecharges();
  let refund = f.h.db.prepare('SELECT * FROM consumer_refund').get();
  assert.equal(refund.status, 'processing');
  const status = (await f.call('GET', `consumer-orders/${order.orderNo}`)).json().order;
  assert.equal(status.refundStatus, 'processing');
  assert.equal(status.pickupQrSvg, null);
  const report = await f.inject('GET', '/api/admin/consumer-settlement', f.admin);
  assert.equal(report.json().totals.refundedFen, 0);
  assert.equal(report.json().totals.refundPendingCount, 1);
  f.state.refund = 'SUCCESS';
  f.advance(60001);
  await f.h.app.pollRecharges();
  refund = f.h.db.prepare('SELECT * FROM consumer_refund').get();
  assert.equal(refund.status, 'success');
  await f.h.app.pollRecharges();
  assert.equal(f.h.db.prepare('SELECT count(*) FROM consumer_refund').pluck().get(), 1);
  assert.equal(f.h.db.prepare("SELECT count(*) FROM consumer_event WHERE kind='refund_succeeded'").pluck().get(), 1);
});

test('角色需先付，仅一次签key，重复首帧不延长，20秒截止', async t => {
  const f = await consumerFixture(t), unpaid = await f.createConsumer('character');
  assert.equal((await f.call('POST', 'character-sessions', { orderNo: unpaid.orderNo })).statusCode, 403);
  await f.notify(f.notification(unpaid.orderNo));
  const connected = await f.call('POST', 'character-sessions', { orderNo: unpaid.orderNo });
  assert.equal(connected.statusCode, 201, connected.body);
  assert.ok(connected.json().connection.temporaryApiKey);
  const again = await f.call('POST', 'character-sessions', { orderNo: unpaid.orderNo });
  assert.equal(again.json().connection, null);
  const id = connected.json().session.id;
  const start = (await f.call('POST', `character-sessions/${id}/ready`, {})).json().session;
  f.advance(5000);
  assert.equal((await f.call('POST', `character-sessions/${id}/ready`, {})).json().session.deadlineAt, start.deadlineAt);
  assert.equal((await f.call('POST', `character-sessions/${id}/end`, { reason: 'completed' })).statusCode, 409);
  f.advance(5000); await f.call('POST', `character-sessions/${id}/heartbeat`, {});
  f.advance(10000);
  const ended = await f.call('POST', `character-sessions/${id}/end`, { reason: 'completed' });
  assert.equal(ended.json().session.state, 'ended', ended.body);
  assert.equal(f.h.db.prepare('SELECT fulfillment_status FROM consumer_order').pluck().get(), 'completed');
  assert.equal(f.h.db.prepare('SELECT count(*) FROM consumer_refund').pluck().get(), 0);
  assert.equal(f.state.calls.filter(c => c.endsWith('/temporary-api-key')).length, 1);
});

test('无首帧、心跳中断、进程重启未完成按原单全退', async t => {
  const f = await consumerFixture(t);
  for (const mode of ['prepare', 'heartbeat', 'restart']) {
    const order = await f.paid('character');
    const r = (await f.call('POST', 'character-sessions', { orderNo: order.orderNo })).json();
    if (mode !== 'prepare') await f.call('POST', `character-sessions/${r.session.id}/ready`, {});
    if (mode === 'restart') failInterruptedSessions({ db: f.h.db, now: () => r.session.serverNow });
    else {
      f.advance(mode === 'prepare' ? 45001 : 15001);
      await f.call('POST', `character-sessions/${r.session.id}/heartbeat`, {});
    }
    assert.equal(f.h.db.prepare('SELECT status FROM consumer_refund WHERE order_no=?').pluck().get(order.orderNo), 'requested');
  }
});

test('取消待付之后迟到的付款通知只退款，不授予权益', async t => {
  const f = await consumerFixture(t), order = await f.createConsumer();
  await f.call('POST', `consumer-orders/${order.orderNo}/finish`, { reason: 'user_cancel' });
  const paid = await f.notify(f.notification(order.orderNo));
  assert.equal(paid.statusCode, 204, paid.body);
  const view = (await f.call('GET', `consumer-orders/${order.orderNo}`)).json().order;
  assert.equal(view.refundStatus, 'requested'); assert.equal(view.pickupQrSvg, null);
});

test('尺码按身体区间匹配，缺数不出码，跨码如实提示；轮廓估算需正侧面', () => {
  const chart = { enabled: true, rows: [
    { label: 'M', height: { min: 160, max: 180 }, chest: { min: 80, max: 95 }, waist: null, hip: null },
    { label: 'L', height: { min: 170, max: 190 }, chest: { min: 95, max: 105 }, waist: null, hip: null },
  ] };
  assert.deepEqual(matchSize(chart, { height: 175, chest: 90 }).labels, ['M']);
  assert.deepEqual(matchSize(chart, { height: 175, chest: 95 }).labels, ['M', 'L']);
  assert.deepEqual(matchSize(chart, { height: 175 }).labels, []);
  assert.deepEqual(matchSize(chart, { height: 175, chest: 110 }).labels, []);
  const front = { bodyPixels: 1000, chest: 280, waist: 230, hip: 290, shoulderRatio: .22 };
  const side = { bodyPixels: 1000, chest: 190, waist: 170, hip: 200, shoulderRatio: .06 };
  assert.ok(estimateBody(front, side, 170).chest > 100);
  assert.throws(() => estimateBody(front, front, 170), /角度/);
  assert.throws(() => profileFromMask(new Float32Array(1), 1, 1, []), /完整人体/);
});

test('迁移可重复执行且旧积分余额不变，外键有效', async t => {
  const f = await consumerFixture(t), before = f.balance();
  migrate(f.h.db); migrate(f.h.db);
  assert.equal(f.balance(), before);
  assert.deepEqual(f.h.db.pragma('foreign_key_check'), []);
  assert.equal(f.h.db.prepare("SELECT count(*) FROM schema_migration WHERE name='012_consumer.sql'").pluck().get(), 1);
});
