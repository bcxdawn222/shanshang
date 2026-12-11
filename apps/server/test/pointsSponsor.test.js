import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';
import { deviceGarments, findVisibleDeviceGarment, findVisibleGarmentByRefUrl } from '../src/lib/garments.js';
import { pointsPayerId } from '../src/lib/points.js';
import { onSessionClosed, onTryonRelayGarment } from '../src/lib/rtCapability.ts';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const bearer = (token) => ({ authorization: `Bearer ${token}` });

function multipart(fields, file) {
  const boundary = '----shanshangSponsorBoundary';
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
    file,
    Buffer.from('\r\n'),
  );
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

/** demo（平台演示商家）、hanbang（汉邦）、other（其他商家），均已审核；hanbang 默认由 demo 代付 */
export async function sponsorSetup({ sponsor = true } = {}) {
  const h = await makeApp();
  const admin = await loginAdmin(h.app);
  const demo = await registerMerchant(h.app, { username: 'demo01', brandName: '平台演示商家' });
  const hanbang = await registerMerchant(h.app, { username: 'hanbang01', brandName: '汉邦' });
  const other = await registerMerchant(h.app, { username: 'other01', brandName: '其他商家' });
  for (const m of [demo, hanbang, other]) await approve(h.app, admin, m.id);
  const dicts = (await h.app.inject({ method: 'GET', url: '/api/dicts' })).json();
  const inject = (method, url, cookie, payload) => h.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload !== undefined ? { payload } : {}) });
  const adjust = (id, type, amount) => inject('POST', `/api/admin/merchants/${id}/points`, admin, { type, amount, note: '测试' });
  const setPayer = (merchantId, payerId) => h.db.prepare('UPDATE merchant SET points_payer_id = ? WHERE account_id = ?').run(payerId, merchantId);
  const balanceOf = (id) => h.db.prepare('SELECT balance_milli FROM merchant WHERE account_id = ?').pluck().get(id);

  let seq = 0;
  async function garment(m, title = `服饰${++seq}`) {
    const body = multipart({ title, gender: 'female', setType: 'single', categoryId: dicts.category[0].id, colorId: dicts.color[0].id }, JPEG);
    const r = await h.app.inject({ method: 'POST', url: '/api/merchant/garments', headers: { cookie: m.cookie, ...body.headers }, payload: body.payload });
    assert.equal(r.statusCode, 201, r.body);
    const id = r.json().garment.id;
    const ok = await inject('POST', `/api/admin/garments/${id}/approve`, admin, {});
    assert.equal(ok.statusCode, 200, ok.body);
    h.db.prepare('UPDATE garment SET xmax_url = ? WHERE id = ?').run(`https://cdn.example.test/g${id}.png`, id);
    return id;
  }

  async function device(m) {
    const dev = (await h.app.inject({ method: 'POST', url: '/api/device/register' })).json();
    const r = await inject('POST', '/api/admin/devices/bind', admin, { code: dev.code, name: `宿迁${++seq}`, merchantId: m.id });
    assert.equal(r.statusCode, 200, r.body);
    dev.id = r.json().device.id;
    return dev;
  }

  /** 服务端权威计费：中转一次服饰，推进 ms 后关闭会话 */
  let rt = 0;
  function rtTryon(dev, garmentId, ms) {
    const tokenId = `tok-sponsor-${++rt}`;
    const t = h.now();
    h.db.prepare(
      `INSERT INTO rt_capability (token_id, device_id, scope, entitlement_type, entitlement_id, model, max_deadline_at, created_at)
       VALUES (?, ?, 'tryon', 'tryon', ?, 'x2.1', ?, ?)`,
    ).run(tokenId, dev.id, tokenId, t + 3_600_000, t);
    const cap = h.db.prepare('SELECT * FROM rt_capability WHERE token_id = ?').get(tokenId);
    const ctx = { db: h.db, now: h.now, config: { xmax: { apiBase: '', apiKey: '', keyExpireSeconds: 60 } } };
    const owner = h.db.prepare('SELECT merchant_id FROM garment WHERE id = ?').pluck().get(garmentId);
    const sessionId = `sess-sponsor-${rt}`;
    onTryonRelayGarment(ctx, cap, sessionId, { id: garmentId, merchant_id: owner });
    h.advance(ms);
    onSessionClosed(ctx, cap, sessionId);
    return sessionId;
  }

  await inject('PUT', '/api/admin/points/config', admin, { hideThreshold: 5, pointsPerMinute: 1 });
  if (sponsor) setPayer(hanbang.id, demo.id);
  return { h, admin, demo, hanbang, other, inject, adjust, setPayer, balanceOf, garment, device, rtTryon };
}

test('代付：汉邦服饰扣演示商家积分，流水记服饰与代付备注', async (t) => {
  const s = await sponsorSetup();
  t.after(() => s.h.close());
  await s.adjust(s.demo.id, 'add', 500);
  const g = await s.garment(s.hanbang);
  const dev = await s.device(s.hanbang);
  assert.equal(pointsPayerId(s.h.db, s.hanbang.id), s.demo.id);
  assert.equal(pointsPayerId(s.h.db, s.other.id), s.other.id);

  const sessionId = s.rtTryon(dev, g, 60_000);
  const ledger = s.h.db.prepare("SELECT * FROM point_ledger WHERE type = 'TRYON_CONSUME' AND session_id = ?").get(`rt:${sessionId}`);
  assert.equal(ledger.merchant_id, s.demo.id);
  assert.equal(ledger.garment_id, g);
  assert.equal(ledger.device_id, dev.id);
  assert.equal(ledger.note, '代付·汉邦');
  assert.equal(ledger.amount_milli, -1000);
  assert.equal(s.balanceOf(s.demo.id), 499_000);
  assert.equal(s.balanceOf(s.hanbang.id), 0);
});

test('代付：设备补报分段也扣代付方积分', async (t) => {
  const s = await sponsorSetup();
  t.after(() => s.h.close());
  await s.adjust(s.demo.id, 'add', 500);
  const g = await s.garment(s.hanbang);
  const dev = await s.device(s.hanbang);
  const r = await s.h.app.inject({
    method: 'POST', url: '/api/device/tryon/segments', headers: bearer(dev.token),
    payload: { sessionId: 'sess-legacy-1', segments: [{ seq: 0, garmentId: g, durationMs: 60_000 }] },
  });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().accepted, 1);
  const ledger = s.h.db.prepare("SELECT * FROM point_ledger WHERE session_id = 'sess-legacy-1'").get();
  assert.equal(ledger.merchant_id, s.demo.id);
  assert.equal(ledger.note, '代付·汉邦');
  assert.equal(s.balanceOf(s.hanbang.id), 0);
});

test('代付：绑定 hanbang 的设备同时看到 hanbang 与 demo 的服饰；demo 的设备看不到 hanbang 的', async (t) => {
  const s = await sponsorSetup();
  t.after(() => s.h.close());
  await s.adjust(s.demo.id, 'add', 500);
  const gh = await s.garment(s.hanbang);
  const gd = await s.garment(s.demo);
  const go = await s.garment(s.other);
  await s.adjust(s.other.id, 'add', 500);
  const tm = s.h.now();
  assert.deepEqual(deviceGarments(s.h.db, tm, s.hanbang.id).map((g) => g.id).sort(), [gh, gd].sort());
  assert.deepEqual(deviceGarments(s.h.db, tm, s.demo.id).map((g) => g.id), [gd]);
  assert.ok(findVisibleDeviceGarment(s.h.db, tm, gd, s.hanbang.id));
  assert.ok(findVisibleDeviceGarment(s.h.db, tm, gh, s.hanbang.id));
  assert.equal(findVisibleDeviceGarment(s.h.db, tm, go, s.hanbang.id), undefined);
  assert.equal(findVisibleDeviceGarment(s.h.db, tm, gh, s.demo.id), undefined);
  assert.equal(findVisibleGarmentByRefUrl(s.h.db, tm, `https://cdn.example.test/g${gd}.png`, s.hanbang.id)?.id, gd);
  assert.equal(findVisibleGarmentByRefUrl(s.h.db, tm, `https://cdn.example.test/g${gh}.png`, s.demo.id), null);

  // 拍照预约与设备服饰清单同口径
  const dev = await s.device(s.hanbang);
  const list = await s.h.app.inject({ method: 'GET', url: '/api/device/garments', headers: bearer(dev.token) });
  assert.deepEqual(list.json().items.map((g) => g.id).sort(), [gh, gd].sort());
  const snap = await s.h.app.inject({ method: 'POST', url: '/api/device/snapshots', headers: bearer(dev.token), payload: { garmentId: gd } });
  assert.notEqual(snap.statusCode, 404, snap.body);
  const snapOther = await s.h.app.inject({ method: 'POST', url: '/api/device/snapshots', headers: bearer(dev.token), payload: { garmentId: go } });
  assert.equal(snapOther.statusCode, 404);
});

test('代付：代付方余额低于隐藏阈值或被停用时两边服饰都隐藏', async (t) => {
  const s = await sponsorSetup();
  t.after(() => s.h.close());
  await s.adjust(s.demo.id, 'add', 4);
  await s.adjust(s.hanbang.id, 'add', 500); // 被代付商家自己的余额不起作用
  const gh = await s.garment(s.hanbang);
  await s.garment(s.demo);
  const tm = s.h.now();
  assert.equal(deviceGarments(s.h.db, tm, s.hanbang.id).length, 0);
  assert.equal(findVisibleDeviceGarment(s.h.db, tm, gh, s.hanbang.id), undefined);
  assert.equal(findVisibleGarmentByRefUrl(s.h.db, tm, `https://cdn.example.test/g${gh}.png`, s.hanbang.id), null);

  await s.adjust(s.demo.id, 'add', 100);
  assert.equal(deviceGarments(s.h.db, s.h.now(), s.hanbang.id).length, 2);
  const off = await s.inject('POST', `/api/admin/merchants/${s.demo.id}/disable`, s.admin);
  assert.equal(off.statusCode, 200, off.body);
  assert.equal(deviceGarments(s.h.db, s.h.now(), s.hanbang.id).length, 0);
  assert.equal(findVisibleDeviceGarment(s.h.db, s.h.now(), gh, s.hanbang.id), undefined);
});

test('代付：解除后新扣费回到服饰商家，余额 0 时其服饰隐藏，历史流水不动', async (t) => {
  const s = await sponsorSetup();
  t.after(() => s.h.close());
  await s.adjust(s.demo.id, 'add', 500);
  const gh = await s.garment(s.hanbang);
  const dev = await s.device(s.hanbang);
  const first = s.rtTryon(dev, gh, 60_000);

  s.setPayer(s.hanbang.id, null);
  assert.equal(deviceGarments(s.h.db, s.h.now(), s.hanbang.id).filter((g) => g.id === gh).length, 0);
  await s.adjust(s.hanbang.id, 'add', 100);
  const second = s.rtTryon(dev, gh, 60_000);
  const rows = s.h.db.prepare("SELECT session_id, merchant_id, note FROM point_ledger WHERE type = 'TRYON_CONSUME' ORDER BY id").all();
  assert.deepEqual(rows, [
    { session_id: `rt:${first}`, merchant_id: s.demo.id, note: '代付·汉邦' },
    { session_id: `rt:${second}`, merchant_id: s.hanbang.id, note: '' },
  ]);
  // 解除代付后 hanbang 的设备只看自己的服饰
  assert.deepEqual(deviceGarments(s.h.db, s.h.now(), s.hanbang.id).map((g) => g.id), [gh]);
});

test('无代付：设备只看自己商家的服饰，扣费与备注同现状', async (t) => {
  const s = await sponsorSetup({ sponsor: false });
  t.after(() => s.h.close());
  await s.adjust(s.demo.id, 'add', 500);
  await s.adjust(s.hanbang.id, 'add', 500);
  const gh = await s.garment(s.hanbang);
  await s.garment(s.demo);
  assert.deepEqual(deviceGarments(s.h.db, s.h.now(), s.hanbang.id).map((g) => g.id), [gh]);
  const dev = await s.device(s.hanbang);
  const sid = s.rtTryon(dev, gh, 60_000);
  const row = s.h.db.prepare('SELECT merchant_id, note FROM point_ledger WHERE session_id = ?').get(`rt:${sid}`);
  assert.deepEqual(row, { merchant_id: s.hanbang.id, note: '' });
});

// ---------- Task 2：设备侧范围与积分显示 ----------

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('代付：设备上报 demo 服饰的分段与埋点被接受，第三方商家的被拒', async (t) => {
  const s = await sponsorSetup();
  t.after(() => s.h.close());
  await s.adjust(s.demo.id, 'add', 500);
  await s.adjust(s.other.id, 'add', 500);
  const gd = await s.garment(s.demo);
  const go = await s.garment(s.other);
  const dev = await s.device(s.hanbang);
  const seg = await s.h.app.inject({
    method: 'POST', url: '/api/device/tryon/segments', headers: bearer(dev.token),
    payload: { sessionId: 'sess-scope-01', segments: [{ seq: 0, garmentId: gd, durationMs: 30_000 }, { seq: 1, garmentId: go, durationMs: 30_000 }] },
  });
  assert.equal(seg.statusCode, 200, seg.body);
  assert.equal(seg.json().accepted, 1);
  assert.equal(seg.json().skipped, 1);

  const ev = await s.h.app.inject({
    method: 'POST', url: '/api/device/events', headers: bearer(dev.token),
    payload: { sessionId: 'sess-scope-02', events: [
      { seq: 0, type: 'garment_impression', ts: s.h.now(), garmentId: gd, viewKey: uuid(1) },
      { seq: 1, type: 'garment_impression', ts: s.h.now(), garmentId: go, viewKey: uuid(2) },
      { seq: 2, type: 'brand_click', ts: s.h.now(), merchantId: s.demo.id },
      { seq: 3, type: 'brand_click', ts: s.h.now(), merchantId: s.other.id },
    ] },
  });
  assert.equal(ev.statusCode, 200, ev.body);
  assert.equal(ev.json().accepted, 2, ev.body);
});

test('代付：心跳、结算响应、设备积分看板都不返回余额', async (t) => {
  const s = await sponsorSetup();
  t.after(() => s.h.close());
  await s.inject('PUT', '/api/admin/points/config', s.admin, { hideThreshold: 0 });
  s.h.db.prepare("UPDATE setting SET value = '350' WHERE key = 'low_points_warn_threshold'").run();
  await s.adjust(s.demo.id, 'add', 4);
  const gh = await s.garment(s.hanbang);
  const dev = await s.device(s.hanbang);

  const hb = (await s.h.app.inject({ method: 'POST', url: '/api/device/heartbeat', headers: bearer(dev.token) })).json();
  assert.equal(hb.pointsBalance, null);
  assert.equal(hb.lowPointsAlert, false);

  const settle = (await s.h.app.inject({
    method: 'POST', url: '/api/device/tryon/segments', headers: bearer(dev.token),
    payload: { sessionId: 'sess-nobal-01', segments: [{ seq: 0, garmentId: gh, durationMs: 30_000 }] },
  })).json();
  assert.equal(settle.accepted, 1);
  assert.equal(settle.balance, null);
  assert.equal(settle.lowPointsAlert, false);

  const dash = await s.h.app.inject({ method: 'GET', url: '/api/device/points/dashboard', headers: bearer(dev.token) });
  assert.equal(dash.statusCode, 200, dash.body);
  const body = dash.json();
  assert.equal(body.balance, null);
  assert.equal(body.hidden, false);
  assert.equal(body.lowPointsAlert, false);
  assert.equal(body.recharge, null);
  assert.equal(body.items.length, 1);
  assert.ok(body.items.every((i) => !('balanceAfter' in i)));
  assert.equal(JSON.stringify(body).includes('平台演示商家'), false);
});

test('代付：设备积分看板只列本商家名下设备的记录；仅看本机只列本机', async (t) => {
  const s = await sponsorSetup();
  t.after(() => s.h.close());
  await s.adjust(s.demo.id, 'add', 500);
  const gh = await s.garment(s.hanbang);
  const gd = await s.garment(s.demo);
  const devA = await s.device(s.hanbang);
  const devB = await s.device(s.hanbang);
  const devDemo = await s.device(s.demo);
  s.rtTryon(devA, gh, 60_000);
  s.rtTryon(devB, gd, 60_000);
  s.rtTryon(devDemo, gd, 60_000); // 演示商家其他门店的消耗，汉邦设备看不到

  const all = (await s.h.app.inject({ method: 'GET', url: '/api/device/points/dashboard?scope=merchant', headers: bearer(devA.token) })).json();
  assert.deepEqual(all.items.map((i) => i.deviceId).sort(), [devA.id, devB.id].sort());
  assert.equal(all.total, 2);
  assert.equal(all.summary.last24h.count, 2);
  const mine = (await s.h.app.inject({ method: 'GET', url: '/api/device/points/dashboard?scope=device', headers: bearer(devA.token) })).json();
  assert.deepEqual(mine.items.map((i) => i.deviceId), [devA.id]);
  assert.equal(mine.summary.last24h.count, 1);

  // 演示商家自己的设备照旧看到本店全部记录（含汉邦设备上试穿演示商家服饰的流水）
  const demoView = (await s.h.app.inject({ method: 'GET', url: '/api/device/points/dashboard?scope=merchant', headers: bearer(devDemo.token) })).json();
  assert.equal(typeof demoView.balance, 'number');
  assert.equal(demoView.total, 3);
});

test('无代付：心跳和看板的余额字段与现状一致', async (t) => {
  const s = await sponsorSetup({ sponsor: false });
  t.after(() => s.h.close());
  await s.adjust(s.hanbang.id, 'add', 100);
  const gh = await s.garment(s.hanbang);
  const dev = await s.device(s.hanbang);
  s.rtTryon(dev, gh, 60_000);
  const hb = (await s.h.app.inject({ method: 'POST', url: '/api/device/heartbeat', headers: bearer(dev.token) })).json();
  assert.equal(hb.pointsBalance, 99);
  const body = (await s.h.app.inject({ method: 'GET', url: '/api/device/points/dashboard', headers: bearer(dev.token) })).json();
  assert.equal(body.balance, 99);
  assert.equal(body.items[0].balanceAfter, 99);
  assert.equal(typeof body.recharge, 'object');
  assert.notEqual(body.recharge, null);
});

// ---------- Task 3：被代付商家后台隐藏余额与充值拦截 ----------

async function sponsoredUsage(s) {
  await s.adjust(s.demo.id, 'add', 500);
  const gh = await s.garment(s.hanbang, '汉邦外套');
  const gd = await s.garment(s.demo, '演示连衣裙');
  const dev = await s.device(s.hanbang);
  s.rtTryon(dev, gh, 60_000);
  s.rtTryon(dev, gd, 120_000); // 演示商家服饰在汉邦设备上的试穿不算汉邦的消耗
  return { gh, gd, dev };
}

test('被代付商家：积分页不含任何余额字段，只有自己服饰消耗', async (t) => {
  const s = await sponsorSetup();
  t.after(() => s.h.close());
  await sponsoredUsage(s);
  const r = await s.inject('GET', '/api/merchant/points', s.hanbang.cookie);
  assert.equal(r.statusCode, 200, r.body);
  const body = r.json();
  assert.equal(body.sponsored, true);
  assert.equal(body.balance, null);
  assert.equal(body.balanceMilli, null);
  for (const k of ['hideThreshold', 'hidden', 'lowPointsAlert', 'lowPointsWarnThreshold']) assert.ok(!(k in body), k);
  assert.equal(body.usageMs, 60_000);
  assert.equal(body.summary.last24h.count, 1);
  assert.equal(body.summary.last24h.consumedPoints, 1);
  assert.equal(JSON.stringify(body).includes('平台演示商家'), false);
});

test('被代付商家：流水与导出只有自己服饰的试穿消耗，且没有余额列', async (t) => {
  const s = await sponsorSetup();
  t.after(() => s.h.close());
  const { gh } = await sponsoredUsage(s);
  for (const view of ['raw', 'sessions']) {
    const r = await s.inject('GET', `/api/merchant/points/ledger?view=${view}`, s.hanbang.cookie);
    assert.equal(r.statusCode, 200, r.body);
    const body = r.json();
    assert.equal(body.total, 1, view);
    assert.equal(body.items[0].garmentId, gh);
    assert.ok(!('balanceAfter' in body.items[0]));
    assert.equal(JSON.stringify(body).includes('平台演示商家'), false, view);
  }
  const add = (await s.inject('GET', '/api/merchant/points/ledger?type=ADMIN_ADD', s.hanbang.cookie)).json();
  assert.equal(add.total, 0);
  const xls = await s.inject('GET', '/api/merchant/points/ledger/export', s.hanbang.cookie);
  assert.equal(xls.statusCode, 200);
  assert.ok(xls.body.includes('汉邦外套'));
  assert.equal(xls.body.includes('演示连衣裙'), false);
  assert.equal(xls.body.includes('余额'), false);
  assert.equal(xls.body.includes('平台演示商家'), false);
});

test('被代付商家：充值方式与下单返回 409 POINTS_SPONSORED', async (t) => {
  const s = await sponsorSetup();
  t.after(() => s.h.close());
  for (const [method, url, payload] of [['GET', '/api/merchant/recharge'], ['POST', '/api/merchant/recharge/orders', { packageId: 'compute-1h' }]]) {
    const r = await s.inject(method, url, s.hanbang.cookie, payload);
    assert.equal(r.statusCode, 409, `${url} ${r.body}`);
    assert.equal(r.json().error.code, 'POINTS_SPONSORED');
  }
});

test('普通商家：积分页 sponsored 为 false，其余结构不变', async (t) => {
  const s = await sponsorSetup();
  t.after(() => s.h.close());
  await s.adjust(s.demo.id, 'add', 500);
  const body = (await s.inject('GET', '/api/merchant/points', s.demo.cookie)).json();
  assert.equal(body.sponsored, false);
  assert.equal(body.balance, 500);
  assert.equal(body.hidden, false);
  assert.equal(typeof body.lowPointsWarnThreshold, 'number');
  const ledger = (await s.inject('GET', '/api/merchant/points/ledger', s.demo.cookie)).json();
  assert.equal(ledger.items[0].balanceAfter, 500);
  assert.equal((await s.inject('GET', '/api/merchant/recharge', s.demo.cookie)).statusCode, 200);
});

// ---------- 最终复查：订阅效果只统计自己的服饰 ----------

test('被代付商家：订阅效果的当前展示服饰只算自己的，不含代付方的服饰', async (t) => {
  const s = await sponsorSetup();
  t.after(() => s.h.close());
  await s.adjust(s.demo.id, 'add', 500);
  await s.garment(s.hanbang);
  await s.garment(s.demo);
  await s.garment(s.demo);
  const sub = await s.inject('POST', '/api/merchant/subscriptions', s.hanbang.cookie, { amountFen: 289900, cycleMonths: 3, startDay: '2026-10-30' });
  assert.equal(sub.statusCode, 201, sub.body);
  const effect = await s.inject('GET', `/api/merchant/subscriptions/${sub.json().item.id}/effect`, s.hanbang.cookie);
  assert.equal(effect.statusCode, 200, effect.body);
  assert.equal(effect.json().coverage.currentDisplayGarments, 1);
});
