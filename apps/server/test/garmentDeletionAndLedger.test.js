import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deleteGarment } from '../src/lib/garmentDeletion.js';
import { appendEntry } from '../src/lib/points.js';
import { makeApp, registerMerchant } from './helpers.js';

test('删除服饰时必须显式指定总后台范围或有效商家', async () => {
  for (const scope of [undefined, null, { scope: 'merchant' }, { scope: 'merchant', merchantId: null }]) {
    await assert.rejects(deleteGarment({}, {}, 1, scope), /garment deletion scope/i);
  }
});

test('写积分流水同时返回余额与该笔流水 ID', async t => {
  const h = await makeApp();
  t.after(() => h.close());
  const merchant = await registerMerchant(h.app);
  const { balance, ledgerId } = appendEntry(h.db, {
    merchantId: merchant.id, type: 'ADMIN_ADD', amountMilli: 1000, now: h.now(),
  });
  assert.equal(balance, 1000);
  assert.deepEqual(h.db.prepare('SELECT merchant_id, balance_after_milli FROM point_ledger WHERE id=?').get(ledgerId),
    { merchant_id: merchant.id, balance_after_milli: 1000 });
});
