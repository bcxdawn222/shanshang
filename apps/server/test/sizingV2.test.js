import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

async function setupSizingFixture(t) {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const m1 = await registerMerchant(h.app, { username: 'size_m1', brandName: '极光服饰' });
  await approve(h.app, admin, m1.id);
  const m2 = await registerMerchant(h.app, { username: 'size_m2', brandName: '星辰服饰' });
  await approve(h.app, admin, m2.id);
  const reg = (await h.app.inject({ method: 'POST', url: '/api/device/register' })).json();
  const bind = await h.app.inject({
    method: 'POST',
    url: '/api/admin/devices/bind',
    headers: { cookie: admin },
    payload: { code: reg.code, name: '测试广告机1', merchantId: m1.id },
  });
  assert.equal(bind.statusCode, 200, bind.body);
  const deviceId = bind.json().device.id;

  const dicts = (await h.app.inject({ method: 'GET', url: '/api/dicts' })).json();
  const pantsCat = dicts.category.find(c => c.name === '裤装');
  const topCat = dicts.category.find(c => c.name === 'T恤');
  const color = dicts.color[0];
  assert.ok(pantsCat && topCat && color);

  const now = h.now();
  const g1Id = Number(
    h.db.prepare(
      `INSERT INTO garment (merchant_id, title, gender, set_type, category_id, color_id, image_key, status, available_at, created_at, updated_at)
       VALUES (?, '极光T恤', 'male', 'single', ?, ?, 'media/test/g1.jpg', 'ready', 0, ?, ?)`,
    ).run(m1.id, topCat.id, color.id, now, now).lastInsertRowid,
  );
  const g2Id = Number(
    h.db.prepare(
      `INSERT INTO garment (merchant_id, title, gender, set_type, category_id, color_id, image_key, status, available_at, created_at, updated_at)
       VALUES (?, '星辰T恤', 'male', 'single', ?, ?, 'media/test/g2.jpg', 'ready', 0, ?, ?)`,
    ).run(m2.id, topCat.id, color.id, now, now).lastInsertRowid,
  );
  // 给商家 1/2 充足够余额以保证 deviceGarments 可见
  for (const mid of [m1.id, m2.id]) {
    const r = await h.app.inject({
      method: 'POST', url: `/api/admin/merchants/${mid}/points`, headers: { cookie: admin },
      payload: { type: 'add', amount: 500, note: '测试充值' },
    });
    assert.equal(r.statusCode, 200, r.body);
  }

  return { h, admin, m1, m2, deviceId, deviceToken: reg.token, topCat, pantsCat, g1: { id: g1Id }, g2: { id: g2Id } };
}

test('商家自有尺码表支持成衣平铺与扩展维度，跨商家读写严格隔离', async t => {
  const { h, admin, m1, m2, deviceToken, topCat, g1, g2 } = await setupSizingFixture(t);

  // 平台先建一张极光服饰的公用表
  const platRes = await h.app.inject({
    method: 'POST', url: '/api/admin/size-charts', headers: { cookie: admin },
    payload: {
      brand: '极光服饰', categoryId: topCat.id, audience: 'adult', gender: 'male', fit: 'regular',
      measurementKind: 'body', sourceNote: '平台录入', enabled: true,
      rows: [{ label: 'L', dims: { height: { min: 173, max: 180 }, chest: { min: 94, max: 100 }, shoulder: { min: 44, max: 46 } } }],
    },
  });
  assert.equal(platRes.statusCode, 201, platRes.body);
  const platChart = platRes.json();

  // 商家 1 创建自有成衣平铺尺码表（即便请求里传入别家品牌名，服务端强制写为商家 1 自己的品牌）
  const m1Create = await h.app.inject({
    method: 'POST', url: '/api/merchant/size-charts', headers: { cookie: m1.cookie },
    payload: {
      brand: '试图伪造品牌', categoryId: topCat.id, audience: 'adult', gender: 'male', fit: 'loose',
      measurementKind: 'garment', sourceNote: '门店成衣实测', enabled: true,
      rows: [{ label: 'L', dims: { chest: { min: 108, max: 114 }, shoulder: { min: 48, max: 50 }, garment_length: { min: 70, max: 72 } } }],
    },
  });
  assert.equal(m1Create.statusCode, 201, m1Create.body);
  const m1Chart = m1Create.json();
  assert.equal(m1Chart.brand, '极光服饰');
  assert.equal(m1Chart.merchantId, m1.id);
  assert.equal(m1Chart.measurementKind, 'garment');
  assert.equal(m1Chart.rows[0].dims.shoulder.min, 48);

  // 商家 1 列表可见自己的表 + 平台同品牌公用表（带 readOnly），不能修改平台公用表
  const m1List = (await h.app.inject({ method: 'GET', url: '/api/merchant/size-charts', headers: { cookie: m1.cookie } })).json();
  assert.equal(m1List.total, 2);
  assert.equal(m1List.items.find(c => c.id === platChart.id).readOnly, true);
  assert.equal(m1List.items.find(c => c.id === m1Chart.id).readOnly, false);

  const editPlat = await h.app.inject({
    method: 'PUT', url: `/api/merchant/size-charts/${platChart.id}`, headers: { cookie: m1.cookie },
    payload: {
      categoryId: topCat.id, audience: 'adult', sourceNote: '越权修改', enabled: true,
      rows: [{ label: 'L', dims: { chest: { min: 90, max: 96 } } }],
    },
  });
  assert.equal(editPlat.statusCode, 403);

  // 商家 2 既看不到商家 1 的表，也不能修改或关联商家 1 的服饰/尺码表
  const m2List = (await h.app.inject({ method: 'GET', url: '/api/merchant/size-charts', headers: { cookie: m2.cookie } })).json();
  assert.equal(m2List.total, 0);
  const m2EditM1 = await h.app.inject({
    method: 'PUT', url: `/api/merchant/size-charts/${m1Chart.id}`, headers: { cookie: m2.cookie },
    payload: {
      categoryId: topCat.id, audience: 'adult', sourceNote: '越权', enabled: true,
      rows: [{ label: 'L', dims: { chest: { min: 90, max: 96 } } }],
    },
  });
  assert.equal(m2EditM1.statusCode, 404);
  const m2LinkM1 = await h.app.inject({
    method: 'PATCH', url: `/api/merchant/garments/${g1.id}/size-chart`, headers: { cookie: m2.cookie },
    payload: { sizeChartId: m1Chart.id },
  });
  assert.equal(m2LinkM1.statusCode, 404);
  const m2LinkOwnWithM1Chart = await h.app.inject({
    method: 'PATCH', url: `/api/merchant/garments/${g2.id}/size-chart`, headers: { cookie: m2.cookie },
    payload: { sizeChartId: m1Chart.id },
  });
  assert.equal(m2LinkOwnWithM1Chart.statusCode, 400);

  // 商家 1 关联自有服饰并从设备端拉取完整 rules + items + garments
  const linked = await h.app.inject({
    method: 'PATCH', url: `/api/merchant/garments/${g1.id}/size-chart`, headers: { cookie: m1.cookie },
    payload: { sizeChartId: m1Chart.id },
  });
  assert.equal(linked.statusCode, 200, linked.body);

  const devRes = await h.app.inject({
    method: 'GET', url: '/api/device/size-charts', headers: { authorization: `Bearer ${deviceToken}` },
  });
  assert.equal(devRes.statusCode, 200, devRes.body);
  const devBody = devRes.json();
  assert.ok(Array.isArray(devBody.rules) && devBody.rules.length >= 10);
  assert.equal(devBody.items.length, 1);
  assert.equal(devBody.items[0].measurementKind, 'garment');
  assert.equal(devBody.garments.find(g => g.id === g1.id).sizeChartId, m1Chart.id);
});

test('单台设备体型开关默认关闭，总后台开启后心跳与配置立即下发；标定受 PIN 保护', async t => {
  const { h, admin, deviceId, deviceToken } = await setupSizingFixture(t);
  const auth = { authorization: `Bearer ${deviceToken}` };

  const cfgBefore = (await h.app.inject({ method: 'GET', url: '/api/device/config', headers: auth })).json();
  assert.equal(cfgBefore.sizing.enabled, false);
  assert.equal(cfgBefore.sizing.calibration, null);

  const hbBefore = (await h.app.inject({ method: 'POST', url: '/api/device/heartbeat', headers: auth, payload: {} })).json();
  assert.equal(hbBefore.sizingEnabled, false);

  // 总后台开启单台设备体型尺码开关
  const toggle = await h.app.inject({
    method: 'PATCH', url: `/api/admin/devices/${deviceId}`, headers: { cookie: admin },
    payload: { sizingEnabled: true },
  });
  assert.equal(toggle.statusCode, 200, toggle.body);
  assert.equal(toggle.json().device.sizingEnabled, true);

  const hbAfter = (await h.app.inject({ method: 'POST', url: '/api/device/heartbeat', headers: auth, payload: {} })).json();
  assert.equal(hbAfter.sizingEnabled, true);

  // 错误 PIN 被拒 403
  const badPin = await h.app.inject({
    method: 'PUT', url: '/api/device/sizing/calibration', headers: auth,
    payload: { pin: '000000', referenceHeightCm: 170, headYNorm: 0.18, footYNorm: 0.90, shoulderTiltDeg: 0.2, frameWidth: 720, frameHeight: 1280 },
  });
  assert.equal(badPin.statusCode, 403);

  // 正确 PIN 保存标定并写入设备配置
  const okCal = await h.app.inject({
    method: 'PUT', url: '/api/device/sizing/calibration', headers: auth,
    payload: { pin: '886629', referenceHeightCm: 172, headYNorm: 0.16, footYNorm: 0.91, shoulderTiltDeg: -0.4, frameWidth: 720, frameHeight: 1280 },
  });
  assert.equal(okCal.statusCode, 200, okCal.body);
  assert.equal(okCal.json().calibration.referenceHeightCm, 172);

  const cfgCal = (await h.app.inject({ method: 'GET', url: '/api/device/config', headers: auth })).json();
  assert.equal(cfgCal.sizing.enabled, true);
  assert.equal(cfgCal.sizing.calibration.referenceHeightCm, 172);

  // 删除标定
  const delCal = await h.app.inject({
    method: 'DELETE', url: '/api/device/sizing/calibration', headers: auth,
    payload: { pin: '886629' },
  });
  assert.equal(delCal.statusCode, 200, delCal.body);
  assert.equal(delCal.json().calibration, null);
});

test('匿名尺码统计拒绝原始厘米/图像字段、按 requestId 幂等去重、商家报表严格隔离', async t => {
  const { h, admin, m1, m2, deviceToken, topCat, g1 } = await setupSizingFixture(t);
  const auth = { authorization: `Bearer ${deviceToken}` };

  // 夹带原始厘米字段必须 400 拒绝
  const rejected = await h.app.inject({
    method: 'POST', url: '/api/device/sizing-events', headers: auth,
    payload: {
      requestId: randomUUID(), categoryId: topCat.id, garmentId: g1.id, recommendedLabel: 'L',
      confidence: 'medium', bodyShape: 'H', usedSideView: false, manualAdjusted: false, durationBucket: 'fast',
      heightCm: 175,
    },
  });
  assert.equal(rejected.statusCode, 400);

  const reqId = randomUUID();
  const payload = {
    requestId: reqId, categoryId: topCat.id, garmentId: g1.id, recommendedLabel: 'L', alternateLabel: 'XL',
    confidence: 'medium', bodyShape: 'V', usedSideView: true, manualAdjusted: true, durationBucket: 'normal',
  };
  const first = await h.app.inject({ method: 'POST', url: '/api/device/sizing-events', headers: auth, payload });
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(first.json().counted, true);

  const dup = await h.app.inject({ method: 'POST', url: '/api/device/sizing-events', headers: auth, payload });
  assert.equal(dup.statusCode, 200);
  assert.equal(dup.json().counted, false);

  const adminStats = (await h.app.inject({ method: 'GET', url: '/api/admin/stats/sizing', headers: { cookie: admin } })).json();
  assert.equal(adminStats.totalSessions, 1);
  assert.equal(adminStats.byBodyShape.V, 1);
  assert.equal(adminStats.bySize[0].label, 'L');

  const m1Stats = (await h.app.inject({ method: 'GET', url: '/api/merchant/stats/sizing', headers: { cookie: m1.cookie } })).json();
  assert.equal(m1Stats.totalSessions, 1);

  const m2Stats = (await h.app.inject({ method: 'GET', url: '/api/merchant/stats/sizing', headers: { cookie: m2.cookie } })).json();
  assert.equal(m2Stats.totalSessions, 0);
});
