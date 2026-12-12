import assert from 'node:assert/strict';
import test from 'node:test';
import { openDb } from '../src/db.js';
import { garmentFunnel, IDLE_DAYS, LOW_RATE_MIN_IMPRESSIONS } from '../src/merchandising/garmentFunnel.ts';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

// 服饰排行：曝光 → 点击 → 试穿 → 拍照 → 核销，以及「该换的款」提示
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 12, 2, 0, 0);
const RANGE = { from: '2026-11-13', to: '2026-12-12' };

function setup() {
  const db = openDb(':memory:');
  for (const [id, name] of [[10, '汉邦'], [11, '别家']]) {
    db.prepare("INSERT INTO account(id,role,username,password_hash,status,created_at,updated_at) VALUES(?,'merchant',?,'x','approved',?,?)")
      .run(id, `m${id}`, NOW, NOW);
    db.prepare('INSERT INTO merchant(account_id,brand_name) VALUES(?,?)').run(id, name);
  }
  db.prepare("INSERT INTO device(id,code,secret_hash,status,created_at,merchant_id) VALUES(1,'D1','h1','bound',?,10)").run(NOW);
  const cat = db.prepare("SELECT id FROM dict_item WHERE kind='category' ORDER BY id LIMIT 1").pluck().get();
  const color = db.prepare("SELECT id FROM dict_item WHERE kind='color' ORDER BY id LIMIT 1").pluck().get();
  const garment = (id, merchantId, { availableAt = NOW - 30 * DAY, status = 'ready', deletedAt = null } = {}) => db.prepare(
    `INSERT INTO garment(id,merchant_id,title,gender,set_type,category_id,color_id,image_key,status,available_at,created_at,updated_at,deleted_at)
     VALUES(?,?,?,'female','single',?,?,?,?,?,?,?,?)`,
  ).run(id, merchantId, `款${id}`, cat, color, `garments/${id}.jpg`, status, availableAt, NOW - 40 * DAY, NOW, deletedAt);
  let seq = 0;
  const event = (garmentId, type, { day = '2026-12-10', counted = 1, viewKey = '' } = {}) => db.prepare(
    `INSERT INTO event(device_id,session_id,seq,type,ts,day,merchant_id,garment_id,counted,created_at,view_key)
     VALUES(1,'s1',?,?,?,?,10,?,?,?,?)`,
  ).run(seq++, type, NOW, day, garmentId, counted, NOW, viewKey);
  return { db, garment, event };
}

test('漏斗口径：曝光按 view_key 去重、去重掉的试穿不算、拍照照算、核销取日汇总', () => {
  const { db, garment, event } = setup();
  garment(1, 10);
  event(1, 'garment_impression', { viewKey: 'v-1' });
  event(1, 'garment_impression', { viewKey: 'v-1' });
  event(1, 'garment_impression', { viewKey: 'v-2' });
  event(1, 'garment_click');
  event(1, 'tryon_start');
  event(1, 'tryon_start');
  event(1, 'tryon_start', { counted: 0 });
  event(1, 'snapshot_create', { counted: 0 });
  event(1, 'tryon_start', { day: '2026-10-01' });
  db.prepare("INSERT INTO stat_daily(day,merchant_id,garment_id,device_id,redeem_count) VALUES('2026-12-10',10,1,1,1)").run();
  const [g] = garmentFunnel(db, { ...RANGE, merchantId: 10, now: NOW }).items;
  assert.deepEqual(
    { impressions: g.impressions, clicks: g.clicks, tryons: g.tryons, snapshots: g.snapshots, redeems: g.redeems, rate: g.tryonRate },
    { impressions: 2, clicks: 1, tryons: 2, snapshots: 1, redeems: 1, rate: 1 },
  );
  assert.equal(g.hint, null);
  assert.equal(g.hasSizeChart, false);
});

test('提示：上架满 7 天没人试才算 idle；曝光多试穿少为 low_rate；删除的、别家的不列；按试穿排序', () => {
  const { db, garment, event } = setup();
  garment(1, 10);
  event(1, 'tryon_start');
  garment(2, 10);
  garment(3, 10, { availableAt: NOW - (IDLE_DAYS - 2) * DAY });
  garment(4, 10);
  for (let i = 0; i < LOW_RATE_MIN_IMPRESSIONS; i += 1) event(4, 'garment_impression', { viewKey: `k-${i}` });
  garment(5, 11);
  garment(6, 10, { deletedAt: NOW - DAY });
  garment(7, 10, { status: 'offline' });
  const report = garmentFunnel(db, { ...RANGE, merchantId: 10, now: NOW });
  const hints = Object.fromEntries(report.items.map(i => [i.garmentId, i.hint]));
  assert.deepEqual(hints, { 1: null, 2: 'idle', 3: null, 4: 'low_rate', 7: null });
  assert.equal(report.items[0].garmentId, 1, '试穿多的排前面');
  assert.deepEqual(report.summary, { garments: 5, idle: 1, lowRate: 1, noSizeChart: 5 });
  assert.equal(garmentFunnel(db, { ...RANGE, now: NOW }).items.length, 6, '总后台不限商家时含别家');
  const short = garmentFunnel(db, { from: '2026-12-10', to: '2026-12-12', merchantId: 10, now: NOW });
  assert.equal(short.thresholds.judgeIdle, false);
  assert.equal(short.items.find(i => i.garmentId === 2).hint, null, '范围不足 7 天不判断没人试');
});

test('接口：商家只看自己的；商家调不了总后台的排行；导出可下载', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const m = await registerMerchant(h.app);
  await approve(h.app, admin, m.id);
  const mine = await h.app.inject({ url: '/api/merchant/stats/garments', headers: { cookie: m.cookie } });
  assert.equal(mine.statusCode, 200, mine.body);
  assert.ok(Array.isArray(mine.json().items));
  assert.ok(mine.json().items.every(i => i.merchantId === m.id));
  assert.equal((await h.app.inject({ url: '/api/admin/stats/garments', headers: { cookie: m.cookie } })).statusCode, 403);
  const all = await h.app.inject({ url: `/api/admin/stats/garments?merchantId=${m.id}`, headers: { cookie: admin } });
  assert.equal(all.statusCode, 200, all.body);
  const file = await h.app.inject({ url: '/api/merchant/stats/garments/export', headers: { cookie: m.cookie } });
  assert.equal(file.statusCode, 200);
  assert.match(file.body, /服饰排行/);
});
