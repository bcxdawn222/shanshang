import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { migrate } from '../src/db.js';
import { allocated, daysBetween, endDay, subscriptionCost } from '../src/subscriptions/cost.ts';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

const DAY = 86400000;
const t0 = Date.UTC(2026, 9, 30, 8);
const sample = { id: 1, amountFen: 289900, cycleMonths: 3, startDay: '2026-11-05',
  endDay: '2027-02-05', createdAt: 0, updatedAt: 0 };

test('季度按92天精确分摊，跨北京时间午夜结转，未开始与到期停止', () => {
  assert.equal(daysBetween(sample.startDay, sample.endDay), 92);
  const before = subscriptionCost(sample, Date.parse('2026-11-04T15:59:59Z'));
  assert.equal(before.elapsedDays, 0);
  assert.equal(before.remainingFen, 289900);
  const today = subscriptionCost(sample, Date.parse('2026-11-05T15:59:59Z'));
  assert.equal(today.consumedFen, 0);
  const first = subscriptionCost(sample, Date.parse('2026-11-05T16:00:00Z'));
  assert.equal(first.consumedFen, 3151);
  assert.equal(first.remainingFen, 286749);
  assert.equal(first.monthlyAverageFen, 289900 / 3);
  const last = subscriptionCost(sample, Date.parse('2027-02-04T16:00:00Z'));
  assert.equal(last.consumedFen, 289900);
  assert.equal(last.remainingDays, 0);
  assert.deepEqual(subscriptionCost(sample, Date.parse('2027-03-01T00:00:00Z')), last);
  assert.equal(Array.from({ length: 92 }, (_, i) => allocated(sample, i + 1) - allocated(sample, i))
    .reduce((a, b) => a + b, 0), 289900);
  assert.equal(allocated({ ...sample, amountFen: 1 }, 91), 0);
  assert.equal(allocated({ ...sample, amountFen: 1 }, 92), 1);
});
test('日历月末夹日、闰年和非法日期', () => {
  assert.equal(endDay('2026-01-31', 1), '2026-02-28');
  assert.equal(endDay('2028-01-31', 1), '2028-02-29');
  assert.equal(endDay('2028-02-29', 12), '2029-02-28');
  assert.equal(endDay('2026-11-30', 3), '2027-02-28');
  assert.throws(() => endDay('2026-02-30', 1), /日期/);
  assert.throws(() => endDay('9999-12-31', 12), /日期/);
});

async function setup(t) {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const merchant = await registerMerchant(h.app);
  await approve(h.app, admin, merchant.id);
  h.db.prepare("UPDATE setting SET value=? WHERE key='garment_impression_since'").run(String(t0));
  h.db.prepare('UPDATE merchant SET balance_milli=100000 WHERE account_id=?').run(merchant.id);
  const request = (method, url, payload, cookie = merchant.cookie) =>
    h.app.inject({ method, url: `/api/merchant/subscriptions${url}`, headers: { cookie }, payload });
  const create = async (body = {}) => {
    const res = await request('POST', '', { amountFen: 289900, cycleMonths: 3, startDay: '2026-10-30', ...body });
    assert.equal(res.statusCode, 201, res.body);
    return res.json().item;
  };
  return { h, admin, merchant, request, create };
}

test('订阅录入、更正审计、续费衔接及刷新持久化，不改积分或付款', async t => {
  const s = await setup(t);
  const balance = s.h.db.prepare('SELECT balance_milli FROM merchant').all();
  const first = await s.create();
  assert.equal(first.endDay, '2027-01-30');
  assert.equal((await s.request('POST', '', { amountFen: 1, cycleMonths: 1, startDay: '2027-01-29' })).statusCode, 409);
  await s.create({ startDay: first.endDay });
  assert.equal((await s.request('PUT', `/${first.id}`, { amountFen: 300000, cycleMonths: 3, startDay: first.startDay })).statusCode, 200);
  assert.equal((await s.request('GET', '')).json().items[1].amountFen, 300000);
  const logs = s.h.db.prepare("SELECT * FROM audit_log WHERE action LIKE 'subscription.%' ORDER BY id").all();
  assert.equal(logs.length, 3);
  const corrected = JSON.parse(logs.at(-1).detail);
  assert.equal(corrected.before.amountFen, 289900);
  assert.equal(corrected.after.amountFen, 300000);
  assert.deepEqual(s.h.db.prepare('SELECT balance_milli FROM merchant').all(), balance);
  assert.equal(s.h.db.prepare('SELECT COUNT(*) FROM recharge_order').pluck().get(), 0);
});
test('商家权限隔离、待审核/管理员/未登录和输入边界', async t => {
  const s = await setup(t);
  const first = await s.create();
  const other = await registerMerchant(s.h.app, { username: 'other_sub' });
  assert.equal((await s.request('GET', '', undefined, other.cookie)).statusCode, 403);
  await approve(s.h.app, s.admin, other.id);
  assert.deepEqual((await s.request('GET', '', undefined, other.cookie)).json().items, []);
  for (const suffix of [`/${first.id}/effect`, `/${first.id}/effect/export`])
    assert.equal((await s.request('GET', suffix, undefined, other.cookie)).statusCode, 404);
  assert.equal((await s.request('PUT', `/${first.id}`, sample, other.cookie)).statusCode, 400);
  assert.equal((await s.request('PUT', `/${first.id}`, { amountFen: 1, cycleMonths: 1, startDay: '2026-10-30' }, other.cookie)).statusCode, 404);
  assert.equal((await s.request('GET', '', undefined, s.admin)).statusCode, 403);
  assert.equal((await s.h.app.inject('/api/merchant/subscriptions')).statusCode, 401);
  for (const invalid of [{ amountFen: 0 }, { amountFen: 1.1 }, { cycleMonths: 2 }, { startDay: '2026-02-30' },
    { merchantId: other.id }, { amountFen: 100000001 }]) {
    assert.equal((await s.request('POST', '', { amountFen: 1, cycleMonths: 1, startDay: '2026-12-01', ...invalid })).statusCode, 400);
  }
  assert.equal((await s.request('GET', `/${first.id}/effect?from=2025-01-01&to=2026-12-01`)).json().error.code, 'RANGE_TOO_LARGE');
});

async function garmentEvents(s) {
  const dict = (await s.h.app.inject('/api/dicts')).json();
  const g = s.h.db.prepare(`INSERT INTO garment
    (merchant_id,title,gender,set_type,category_id,color_id,image_key,status,available_at,created_at,updated_at)
    VALUES(?,'测试款','male','single',?,?,'garments/test.jpg','ready',0,0,0) RETURNING id`)
    .get(s.merchant.id, dict.category[0].id, dict.color[0].id);
  const d = (await s.h.app.inject({ method: 'POST', url: '/api/device/register' })).json();
  await s.h.app.inject({ method: 'POST', url: '/api/admin/devices/bind',
    headers: { cookie: s.admin }, payload: { code: d.code, name: '曝光测试' } });
  const post = events => s.h.app.inject({ method: 'POST', url: '/api/device/events',
    headers: { authorization: `Bearer ${d.token}` }, payload: { sessionId: 'exposure-test-session', events } });
  return { g, post };
}
const key = '128a219c-c8ac-4b40-b40e-f3aad48a26f0';
test('乱序与重复曝光/点击只计一次有点击曝光，旧点击保留，日费用与核销同范围', async t => {
  const s = await setup(t);
  const sub = await s.create();
  const { g, post } = await garmentEvents(s);
  const event = (seq, type, viewKey = key) => ({ seq, type, ts: t0, garmentId: g.id, ...(viewKey ? { viewKey } : {}) });
  assert.equal((await post([event(1, 'garment_click')])).json().accepted, 1);
  const batch = [event(2, 'garment_impression'), event(3, 'garment_impression'), event(4, 'garment_click'), event(5, 'garment_click', '')];
  assert.equal((await post(batch)).json().accepted, 4);
  assert.equal((await post(batch)).json().duplicates, 4);
  s.h.db.prepare(`INSERT INTO stat_daily(day,merchant_id,garment_id,redeem_count) VALUES('2026-10-30',?,?,2)`).run(s.merchant.id, g.id);
  s.h.advance(DAY);
  const report = (await s.request('GET', `/${sub.id}/effect?from=2026-10-30&to=2026-10-31`)).json();
  assert.equal(report.totals.impressions, 1);
  assert.equal(report.totals.clicks, 3);
  assert.equal(report.totals.clickedImpressions, 1);
  assert.equal(report.totals.ctr, 1);
  assert.equal(report.totals.redeems, 2);
  assert.equal(report.totals.costFen, 3151);
  assert.equal(report.totals.costPerRedeemFen, 1575.5);
  assert.equal(report.coverage.rate, 1);
  assert.equal(report.daily[1].closed, false);
  assert.equal(report.daily[1].costFen, 0);
  assert.equal(report.daily[1].costPerClickFen, null);
  const file = await s.request('GET', `/${sub.id}/effect/export`);
  assert.equal(file.statusCode, 200);
  assert.ok(file.body.includes('商户自填成本'));
  assert.ok(file.body.includes('今日未结日'));
  assert.equal((await post([{ ...event(6, 'garment_impression'), viewKey: undefined }])).statusCode, 400);
  assert.equal((await post([event(6, 'garment_click', 'invalid')])).statusCode, 400);
});
test('跨午夜CTR归曝光日、点击次数归点击日；越权服饰不入库', async t => {
  const s = await setup(t);
  const sub = await s.create();
  const { g, post } = await garmentEvents(s);
  await post([{ seq: 1, type: 'garment_impression', ts: t0, garmentId: g.id, viewKey: key }]);
  s.h.advance(DAY);
  await post([{ seq: 2, type: 'garment_click', ts: t0 + DAY, garmentId: g.id, viewKey: key }]);
  const r = (await s.request('GET', `/${sub.id}/effect`)).json();
  assert.equal(r.daily[0].clickedImpressions, 1);
  assert.equal(r.daily[0].clicks, 0);
  assert.equal(r.daily[1].clicks, 1);
  assert.equal(r.daily[1].ctr, null);
  const other = await registerMerchant(s.h.app, { username: 'other_garment' });
  s.h.db.prepare('UPDATE garment SET merchant_id=? WHERE id=?').run(other.id, g.id);
  s.h.db.exec(`UPDATE device SET merchant_id=${s.merchant.id}`);
  assert.equal((await post([{ seq: 3, type: 'garment_impression', ts: t0 + DAY, garmentId: g.id, viewKey: key }])).json().skipped, 1);
});
test('历史未知不当零，曝光成本只用采集日；无交集、零分母和当前在架覆盖', async t => {
  const s = await setup(t);
  const sub = await s.create({ startDay: '2026-10-28' });
  const { g, post } = await garmentEvents(s);
  await post([{ seq: 1, type: 'garment_impression', ts: t0, garmentId: g.id, viewKey: key }]);
  s.h.advance(DAY);
  const r = (await s.request('GET', `/${sub.id}/effect`)).json();
  assert.equal(r.daily[0].impressions, null);
  assert.equal(r.measurement.historyComplete, false);
  assert.equal(r.totals.exposureCostFen, r.daily[2].costFen);
  assert.equal(r.totals.costPerImpressionFen, r.daily[2].costFen);
  assert.equal(r.totals.costPerRedeemFen, null);
  s.h.db.prepare("UPDATE garment SET placement='warehouse' WHERE id=?").run(g.id);
  assert.equal((await s.request('GET', `/${sub.id}/effect`)).json().coverage.currentDisplayGarments, 0);
  const empty = (await s.request('GET', `/${sub.id}/effect?from=2026-09-01&to=2026-09-02`)).json();
  assert.deepEqual(empty.daily, []);
  assert.equal(empty.range, null);
  assert.equal(empty.totals.costFen, 0);
  assert.equal(empty.totals.ctr, null);
  const expired = await s.create({ startDay: '2025-01-01' });
  const historical = (await s.request('GET', `/${expired.id}/effect`)).json();
  assert.equal(historical.range.to, '2025-03-31');
  assert.equal(historical.daily.length, 30);
  assert.equal(historical.totals.impressions, null);
});
test('011迁移保留历史字段、ID、索引、去重及日汇总，重复迁移不变', () => {
  const db = new Database(':memory:');
  try {
    const dir = new URL('../src/migrations/', import.meta.url);
    db.exec('CREATE TABLE schema_migration(name TEXT PRIMARY KEY,applied_at INTEGER NOT NULL)');
    for (const name of fs.readdirSync(dir).filter(name => name < '011_' && name.endsWith('.sql')).sort()) {
      db.exec(fs.readFileSync(new URL(name, dir), 'utf8'));
      db.prepare('INSERT INTO schema_migration VALUES(?,0)').run(name);
    }
    db.exec(`INSERT INTO device(id,code,secret_hash,status,created_at) VALUES(1,'OLD','OLD','bound',0);
      INSERT INTO event(id,device_id,session_id,seq,type,ts,day,merchant_id,garment_id,counted,created_at,source_key)
      VALUES(42,1,'old-session',7,'garment_click',1,'2026-10-30',2,3,1,1,'hot');
      INSERT INTO stat_daily(day,merchant_id,garment_id,tryon_count) VALUES('2026-10-30',2,3,9);`);
    const before = db.prepare('SELECT * FROM event').get();
    migrate(db);
    assert.deepEqual(db.prepare('SELECT * FROM event').get(), { ...before, view_key: '' });
    const since = db.prepare("SELECT value FROM setting WHERE key='garment_impression_since'").get();
    migrate(db);
    assert.deepEqual(db.prepare("SELECT value FROM setting WHERE key='garment_impression_since'").get(), since);
    assert.equal(db.prepare('SELECT tryon_count FROM stat_daily').pluck().get(), 9);
    assert.throws(() => db.exec(`INSERT INTO event(device_id,session_id,seq,type,ts,day,created_at)
      VALUES(1,'old-session',7,'garment_click',2,'2026-10-30',2)`), /UNIQUE/);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.equal(db.prepare('SELECT COUNT(*) FROM point_ledger').pluck().get(), 0);
  } finally { db.close(); }
});
