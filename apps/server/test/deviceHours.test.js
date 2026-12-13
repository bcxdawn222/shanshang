import assert from 'node:assert/strict';
import test from 'node:test';
import { openDb } from '../src/db.js';
import {
  GIFT_HOURS, PROMPT_BEFORE_MS, WINDOW_MS,
  addHours, billingModeForDevice, canStart, ensureAccount, ensureWindow, hoursView,
} from '../src/lib/deviceHours.ts';

const T0 = Date.UTC(2026, 11, 12, 2, 0, 0);
const HOURLY = { domesticBilling: 'hourly', siteUiMode: 'domestic' };

function setup() {
  const db = openDb(':memory:');
  const merchant = (id, name, uiMode = 'domestic') => {
    db.prepare("INSERT INTO account(id,role,username,password_hash,status,created_at,updated_at) VALUES(?,'merchant',?,'x','approved',?,?)")
      .run(id, `m${id}`, T0, T0);
    db.prepare('INSERT INTO merchant(account_id,brand_name,ui_mode) VALUES(?,?,?)').run(id, name, uiMode);
  };
  merchant(10, '汉邦');
  merchant(11, '别家');
  merchant(12, '海外商家', 'overseas');
  const device = (id, merchantId, isDemo = 0) => db.prepare(
    "INSERT INTO device(id,code,secret_hash,status,created_at,merchant_id,is_demo) VALUES(?,?,?,'bound',?,?,?)",
  ).run(id, `D${id}`, `h${id}`, T0, merchantId, isDemo);
  device(1, 10);
  device(2, 10, 1);
  device(3, 12);
  return db;
}
const ledger = (db, deviceId) => db.prepare('SELECT type,bucket,hours,gift_after,paid_after,order_no FROM hour_ledger WHERE device_id=? ORDER BY id').all(deviceId);

test('国内商家的设备第一次用时送 1 小时，只送一次', () => {
  const db = setup();
  assert.equal(GIFT_HOURS, 1);
  ensureAccount(db, 1, T0);
  ensureAccount(db, 1, T0 + 1000);
  const v = hoursView(db, 1, T0);
  assert.equal(v.giftHours, 1);
  assert.equal(v.paidHours, 0);
  assert.deepEqual(ledger(db, 1).map(r => [r.type, r.bucket, r.hours]), [['GIFT', 'gift', 1]]);
});

test('开窗口先扣赠送再扣充值；窗口内不重复扣；到点再扣', () => {
  const db = setup();
  addHours(db, { deviceId: 1, bucket: 'paid', hours: 2, type: 'RECHARGE', orderNo: 'H1', now: T0 });
  const first = ensureWindow(db, { deviceId: 1, now: T0, rtSessionId: 's1' });
  assert.deepEqual(first, { ok: true, charged: 'gift', windowEndsAt: T0 + WINDOW_MS });
  const inside = ensureWindow(db, { deviceId: 1, now: T0 + WINDOW_MS - 1, rtSessionId: 's2' });
  assert.deepEqual(inside, { ok: true, charged: null, windowEndsAt: T0 + WINDOW_MS });
  const next = ensureWindow(db, { deviceId: 1, now: T0 + WINDOW_MS, rtSessionId: 's2' });
  assert.deepEqual(next, { ok: true, charged: 'paid', windowEndsAt: T0 + 2 * WINDOW_MS });
  const v = hoursView(db, 1, T0 + WINDOW_MS);
  assert.equal(v.giftHours, 0);
  assert.equal(v.paidHours, 1);
  assert.deepEqual(ledger(db, 1).filter(r => r.type === 'CONSUME').map(r => [r.bucket, r.hours, r.gift_after, r.paid_after]),
    [['gift', -1, 0, 2], ['paid', -1, 0, 1]]);
});

test('没有时长：拒绝开窗口，不能开始试穿', () => {
  const db = setup();
  assert.equal(ensureWindow(db, { deviceId: 1, now: T0, rtSessionId: 's1' }).ok, true);
  assert.equal(canStart(db, 1, T0 + 10 * 60_000), true, '窗口内可以继续开始');
  const later = T0 + WINDOW_MS + 1;
  assert.equal(canStart(db, 1, later), false);
  assert.deepEqual(ensureWindow(db, { deviceId: 1, now: later, rtSessionId: 's2' }), { ok: false, code: 'HOURS_EXHAUSTED' });
  assert.equal(ledger(db, 1).filter(r => r.type === 'CONSUME').length, 1);
});

test('演示机不扣时长，但每个窗口照样记一条使用流水', () => {
  const db = setup();
  assert.equal(canStart(db, 2, T0), true);
  const a = ensureWindow(db, { deviceId: 2, now: T0, rtSessionId: 's1' });
  assert.deepEqual(a, { ok: true, charged: 'demo', windowEndsAt: T0 + WINDOW_MS });
  ensureWindow(db, { deviceId: 2, now: T0 + 5 * WINDOW_MS, rtSessionId: 's2' });
  const rows = ledger(db, 2);
  assert.deepEqual(rows.map(r => [r.type, r.bucket, r.hours]), [['CONSUME', 'demo', 0], ['CONSUME', 'demo', 0]]);
  assert.equal(hoursView(db, 2, T0).isDemo, true);
});

test('同一个充值订单号只入账一次', () => {
  const db = setup();
  const a = addHours(db, { deviceId: 1, bucket: 'paid', hours: 3, type: 'RECHARGE', orderNo: 'H9', now: T0 });
  const b = addHours(db, { deviceId: 1, bucket: 'paid', hours: 3, type: 'RECHARGE', orderNo: 'H9', now: T0 + 1 });
  assert.equal(a.duplicate, false);
  assert.equal(b.duplicate, true);
  assert.equal(hoursView(db, 1, T0).paidHours, 3);
});

test('人工调整不能把时长扣成负数', () => {
  const db = setup();
  addHours(db, { deviceId: 1, bucket: 'paid', hours: 2, type: 'ADJUST', note: '补偿', actorId: null, now: T0 });
  assert.throws(() => addHours(db, { deviceId: 1, bucket: 'paid', hours: -3, type: 'ADJUST', note: '扣回', now: T0 }), { code: 'HOURS_INSUFFICIENT' });
  addHours(db, { deviceId: 1, bucket: 'paid', hours: -2, type: 'ADJUST', note: '扣回', now: T0 });
  assert.equal(hoursView(db, 1, T0).paidHours, 0);
});

test('设备换绑到别的商家：时长清零，不再送', () => {
  const db = setup();
  addHours(db, { deviceId: 1, bucket: 'paid', hours: 5, type: 'RECHARGE', orderNo: 'H2', now: T0 });
  db.prepare('UPDATE device SET merchant_id=11 WHERE id=1').run();
  const v = hoursView(db, 1, T0 + 1);
  assert.equal(v.merchantId, 11);
  assert.equal(v.giftHours, 0);
  assert.equal(v.paidHours, 0);
  const last = ledger(db, 1).at(-1);
  assert.equal(last.type, 'ADJUST');
  assert.equal(last.gift_after + last.paid_after, 0);
});

test('计费方式：国内按小时；海外商家、全站切回积分时按积分', () => {
  const db = setup();
  assert.equal(billingModeForDevice(db, HOURLY, 1), 'hourly');
  assert.equal(billingModeForDevice(db, HOURLY, 3), 'points');
  assert.equal(billingModeForDevice(db, { ...HOURLY, siteUiMode: 'overseas' }, 1), 'points');
  assert.equal(billingModeForDevice(db, { ...HOURLY, domesticBilling: 'points' }, 1), 'points');
  db.prepare('UPDATE device SET merchant_id=NULL WHERE id=1').run();
  assert.equal(billingModeForDevice(db, HOURLY, 1), 'points', '没绑商家的设备不走按小时');
});

test('余额为 0 且窗口只剩 5 分钟：提示弹收款码', () => {
  const db = setup();
  ensureWindow(db, { deviceId: 1, now: T0, rtSessionId: 's1' });
  assert.equal(hoursView(db, 1, T0 + WINDOW_MS - PROMPT_BEFORE_MS - 1).promptRecharge, false);
  const v = hoursView(db, 1, T0 + WINDOW_MS - PROMPT_BEFORE_MS);
  assert.equal(v.promptRecharge, true);
  assert.equal(v.windowRemainingMs, PROMPT_BEFORE_MS);
  addHours(db, { deviceId: 1, bucket: 'paid', hours: 1, type: 'RECHARGE', orderNo: 'H3', now: T0 });
  assert.equal(hoursView(db, 1, T0 + WINDOW_MS - 1000).promptRecharge, false, '有余额就不弹');
});
