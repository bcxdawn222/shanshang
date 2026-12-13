import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { setupPayment } from './rechargeHarness.ts';
import { createWechat, parseTransaction } from '../src/payments/wechat.ts';
import { applyTransaction } from '../src/payments/orders.ts';
import { appendEntry, costMilli } from '../src/lib/points.js';

test('浏览器关闭后由后台查单履约，查单间隔和最多十次核验有效', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const o = await s.create();
  s.state.query = 'SUCCESS'; s.advance(6000);
  await s.h.app.pollRecharges();
  assert.equal(s.balance(), 60000);
  assert.equal((await s.inject('GET', `/api/merchant/recharge/orders/${o.orderNo}`)).json().order.status, 'paid');
  const next = await s.create();
  s.state.query = 'timeout';
  for (let i = 0; i < 12; i++) { s.advance(3_600_000); await s.h.app.pollRecharges(); }
  const row = s.h.db.prepare('SELECT * FROM recharge_order WHERE order_no=?').get(next.orderNo);
  assert.equal(row.check_attempts, 10); assert.equal(row.status, 'pending'); assert.ok(row.last_error_code);
});

test('下单超时保留原订单，原单查单和下单可恢复二维码，不重复建单', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  s.state.create = 'timeout';
  const o = await s.create();
  assert.equal(o.qrDataUrl, null); assert.equal(o.needsReview, true);
  assert.equal((await s.create()).orderNo, o.orderNo);
  s.state.create = 'ok'; s.advance(6000);
  const recovered = await s.inject('POST', `/api/merchant/recharge/orders/${o.orderNo}/sync`);
  assert.ok(recovered.json().order.qrDataUrl);
  assert.equal(s.h.db.prepare('SELECT COUNT(*) FROM recharge_order').pluck().get(), 1);
  assert.equal(s.balance(), 0);
});

test('二维码超时先查单；关单结果不明不关闭；可信延迟付款仍入账', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const o = await s.create(); s.advance(16 * 60_000);
  s.state.close = 'timeout';
  assert.equal((await s.inject('POST', `/api/merchant/recharge/orders/${o.orderNo}/sync`)).statusCode, 502);
  assert.equal((await s.inject('GET', `/api/merchant/recharge/orders/${o.orderNo}`)).json().order.status, 'pending');
  s.advance(6000); s.state.close = 'ok';
  const closed = await s.inject('POST', `/api/merchant/recharge/orders/${o.orderNo}/sync`);
  assert.equal(closed.json().order.status, 'closed');
  assert.ok(s.state.calls.at(-2).startsWith('GET ')); assert.ok(s.state.calls.at(-1).endsWith('/close'));
  assert.equal((await s.notify(s.notification(o.orderNo))).statusCode, 204);
  assert.equal(s.balance(), 60000);
});

test('微信未支付查询可省略金额；成功支付缺少金额时禁止到账', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const o = await s.create(); s.advance(16 * 60_000); s.state.omitAmount = true;
  const closed = await s.inject('POST', `/api/merchant/recharge/orders/${o.orderNo}/sync`);
  assert.equal(closed.statusCode, 200, closed.body);
  assert.equal(closed.json().order.status, 'closed'); assert.equal(s.balance(), 0);
  assert.equal((await s.notify(s.notification(o.orderNo))).statusCode, 400);
  assert.equal(s.balance(), 0);
});

test('同一渠道交易号不能给两个订单加分，渠道响应验签失败不改变积分', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const first = await s.create();
  assert.equal((await s.notify(s.notification(first.orderNo))).statusCode, 204);
  const second = await s.create();
  assert.equal((await s.notify(s.notification(second.orderNo, { transaction_id: `WX${first.orderNo}` }))).statusCode, 400);
  s.state.query = 'SUCCESS'; s.state.corrupt = true; s.advance(6000);
  const badSig = await s.inject('POST', `/api/merchant/recharge/orders/${second.orderNo}/sync`);
  assert.equal(badSig.statusCode, 502);
  assert.equal(badSig.json().error.code, 'PAYMENT_SIGNATURE');
  assert.equal(s.balance(), 60000);
});

test('商户充值单过期且渠道无单时自动关单，不锁死同套餐重新下单', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  s.state.create = 'network_fail';
  const first = await s.create();
  assert.equal(first.qrDataUrl, null);
  s.advance(16 * 60_000);
  s.state.query = 'ORDER_NOT_EXIST';
  const synced = await s.inject('POST', `/api/merchant/recharge/orders/${first.orderNo}/sync`);
  assert.equal(synced.statusCode, 200, synced.body);
  assert.equal(synced.json().order.status, 'closed');
  s.state.create = 'ok';
  const second = await s.create();
  assert.notEqual(second.orderNo, first.orderNo);
  assert.match(second.qrDataUrl ?? '', /^data:image\/png;base64,/);
});

test('按单号并发核验只查询一次，通知与查询交错到账保持同一笔流水', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const o = await s.create(); s.advance(6000); s.state.query = 'SUCCESS';
  const responses = await Promise.all([
    s.inject('POST', `/api/merchant/recharge/orders/${o.orderNo}/sync`),
    s.inject('POST', `/api/merchant/recharge/orders/${o.orderNo}/sync`),
    s.notify(s.notification(o.orderNo)),
  ]);
  assert.ok(responses.every(r => r.statusCode === 200 || r.statusCode === 204));
  assert.equal(s.balance(), 60000);
  assert.equal(s.h.db.prepare('SELECT COUNT(*) FROM point_ledger').pluck().get(), 1);
  assert.ok(s.state.calls.filter(c => c.startsWith('GET ')).length <= 1);
});

test('关闭新下单开关后仍可以接收有效通知和查询旧订单', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const o = await s.create();
  const payment = createWechat({ enabled: false,
    appid: s.env.WECHAT_APP_ID, mchid: s.env.WECHAT_MCH_ID, serial: s.env.WECHAT_CERT_SERIAL,
    privateKeyPath: s.env.WECHAT_PRIVATE_KEY_PATH, publicKeyId: s.env.WECHAT_PUBLIC_KEY_ID,
    publicKeyPath: s.env.WECHAT_PUBLIC_KEY_PATH, apiV3Key: s.env.WECHAT_API_V3_KEY, notifyUrl: s.env.WECHAT_NOTIFY_URL,
  }, fetch, () => Date.UTC(2026, 9, 30, 8));
  assert.equal(payment.status().configured, true); assert.equal(payment.status().enabled, false);
  const n = s.notification(o.orderNo);
  assert.equal(payment.notification(n.raw, new Headers(n.headers)).orderNo, o.orderNo);
  assert.throws(() => parseTransaction({}), /支付报文/);
});

test('充值先抵扣已有负积分，订单记录完整入账额度且不混入人工调整', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const adjusted = await s.inject('POST', `/api/admin/merchants/${s.merchant.id}/points`, s.admin,
    { type: 'deduct', amount: 10, note: '隔离测试：原有欠额' });
  assert.equal(adjusted.statusCode, 200, adjusted.body);
  assert.equal(s.balance(), -10000);
  const order = await s.create();
  assert.equal((await s.notify(s.notification(order.orderNo))).statusCode, 204);
  assert.equal(s.balance(), 50000);
  const linked = s.h.db.prepare(`SELECT o.amount_fen,o.points_milli,l.amount_milli,l.balance_after_milli
    FROM recharge_order o JOIN point_ledger l ON l.id=o.ledger_id WHERE o.order_no=?`).get(order.orderNo);
  assert.deepEqual(linked, { amount_fen: 3900, points_milli: 60000, amount_milli: 60000, balance_after_milli: 50000 });
  const reconciliation = await s.inject('GET', '/api/admin/points/reconcile', s.admin);
  assert.equal(reconciliation.statusCode, 200, reconciliation.body);
  assert.ok(reconciliation.json().items.every(item => item.diffMilli === 0));
  assert.equal(s.h.db.prepare('SELECT COUNT(*) FROM recharge_order').pluck().get(), 1);
  assert.equal(s.h.db.prepare('SELECT COUNT(*) FROM point_ledger').pluck().get(), 2);
});

test('非空模拟账务压缩备份恢复：订单、流水、余额一致，恢复后重放付款不重复加分', async t => {
  const s = await setupPayment(); t.after(() => s.close());
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-accounting-restore-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const paid = await s.create();
  assert.equal((await s.notify(s.notification(paid.orderNo))).statusCode, 204);
  const closed = await s.create();
  s.advance(16 * 60_000);
  const closeResponse = await s.inject('POST', `/api/merchant/recharge/orders/${closed.orderNo}/sync`);
  assert.equal(closeResponse.statusCode, 200, closeResponse.body);
  assert.equal(closeResponse.json().order.status, 'closed');
  const pending = await s.create();
  const now = Date.UTC(2026, 9, 30, 8, 16);
  // 直接构造账本消费与调整；本项不验证摄像头、设备上报或渠道退款。
  appendEntry(s.h.db, { merchantId: s.merchant.id, type: 'TRYON_CONSUME',
    amountMilli: -costMilli(45000, 1), durationMs: 45000, now });
  const adjusted = await s.inject('POST', `/api/admin/merchants/${s.merchant.id}/points`, s.admin,
    { type: 'deduct', amount: 2, note: '隔离测试：人工调整' });
  assert.equal(adjusted.statusCode, 200, adjusted.body);
  assert.equal(s.balance(), 57250);
  const orderSnapshot = s.h.db.prepare('SELECT * FROM recharge_order ORDER BY order_no').all();
  const ledgerSnapshot = s.h.db.prepare('SELECT * FROM point_ledger ORDER BY id').all();
  const merchantSnapshot = s.h.db.prepare('SELECT account_id,balance_milli FROM merchant ORDER BY account_id').all();
  const backup = path.join(directory, 'backup.db');
  const archive = path.join(directory, 'backup.db.gz');
  const restoredFile = path.join(directory, 'restored.db');
  await s.h.db.backup(backup);
  fs.writeFileSync(archive, gzipSync(fs.readFileSync(backup)));
  fs.writeFileSync(restoredFile, gunzipSync(fs.readFileSync(archive)));
  // 备份之后确认另一笔付款，证明恢复副本不会跟随源库变化。
  assert.equal((await s.notify(s.notification(pending.orderNo))).statusCode, 204);
  assert.equal(s.balance(), 117250);
  const restored = new Database(restoredFile, { readonly: true, fileMustExist: true });
  try {
    assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(restored.pragma('foreign_key_check'), []);
    assert.deepEqual(restored.prepare('SELECT * FROM recharge_order ORDER BY order_no').all(), orderSnapshot);
    assert.deepEqual(restored.prepare('SELECT * FROM point_ledger ORDER BY id').all(), ledgerSnapshot);
    assert.deepEqual(restored.prepare('SELECT account_id,balance_milli FROM merchant ORDER BY account_id').all(), merchantSnapshot);
    assert.equal(restored.prepare(`SELECT COUNT(*) FROM merchant m WHERE m.balance_milli<>
      (SELECT COALESCE(SUM(l.amount_milli),0) FROM point_ledger l WHERE l.merchant_id=m.account_id)`).pluck().get(), 0);
    assert.equal(restored.prepare(`SELECT COUNT(*) FROM recharge_order o LEFT JOIN point_ledger l ON l.id=o.ledger_id
      WHERE o.status='paid' AND (l.id IS NULL OR l.merchant_id<>o.merchant_id OR l.amount_milli<>o.points_milli)`).pluck().get(), 0);
    assert.equal(restored.prepare('SELECT status FROM recharge_order WHERE order_no=?').pluck().get(pending.orderNo), 'pending');
  } finally { restored.close(); }
  const replay = new Database(restoredFile, { fileMustExist: true });
  try {
    const transaction = parseTransaction(s.transaction(paid.orderNo, { trade_state: 'SUCCESS' }));
    assert.equal(applyTransaction(replay, transaction, now).status, 'paid');
    assert.equal(replay.prepare('SELECT COUNT(*) FROM point_ledger').pluck().get(), 3);
    assert.equal(replay.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(s.merchant.id), 57250);
    assert.deepEqual(replay.prepare('SELECT * FROM point_ledger ORDER BY id').all(), ledgerSnapshot);
  } finally { replay.close(); }
});
