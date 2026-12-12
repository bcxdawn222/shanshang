import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

test('商家不能读取或修改其他商家的优惠券和订阅', async t => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const a = await registerMerchant(h.app, { username: 'scope_shop_a' });
  const b = await registerMerchant(h.app, { username: 'scope_shop_b' });
  await approve(h.app, admin, a.id);
  await approve(h.app, admin, b.id);
  const request = (cookie, method, resource, payload) => h.app.inject({ method,
    url: `/api/merchant/${resource}`, headers: { cookie }, payload });

  const coupon = await request(b.cookie, 'POST', 'coupons', {
    name: '店铺 B 专享', kind: 'reduce', amountFen: 100, minSpendFen: 1000, discount: 100, totalCount: 5,
    validDays: 3, startsAt: h.now(), endsAt: h.now() + 86400_000, collectionKey: 'all', weekdays: [1],
    startMinute: 0, endMinute: 1440,
  });
  assert.equal(coupon.statusCode, 201, coupon.body);
  const couponId = coupon.json().item.id;
  const subscription = await request(b.cookie, 'POST', 'subscriptions', {
    amountFen: 289900, cycleMonths: 3, startDay: '2026-10-30',
  });
  assert.equal(subscription.statusCode, 201, subscription.body);
  const subscriptionId = subscription.json().item.id;
  const beforeCoupon = h.db.prepare('SELECT * FROM coupon WHERE id=?');
  const beforeSubscription = h.db.prepare('SELECT * FROM merchant_subscription WHERE id=?');
  const couponRow = beforeCoupon.get(couponId);
  const subscriptionRow = beforeSubscription.get(subscriptionId);
  for (const resource of ['coupons', 'subscriptions']) {
    const res = await request(a.cookie, 'GET', resource);
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json().items, []);
  }
  for (const [method, resource, payload] of [
    ['PATCH', `coupons/${couponId}`, { enabled: false }],
    ['PUT', `subscriptions/${subscriptionId}`, { amountFen: 100, cycleMonths: 1, startDay: '2026-11-01' }],
    ['GET', `subscriptions/${subscriptionId}/effect`],
    ['GET', `subscriptions/${subscriptionId}/effect/export`],
  ]) {
    const res = await request(a.cookie, method, resource, payload);
    assert.equal(res.statusCode, 404, `${method} ${resource}: ${res.body}`);
    assert.deepEqual(beforeCoupon.get(couponId), couponRow);
    assert.deepEqual(beforeSubscription.get(subscriptionId), subscriptionRow);
  }
});
