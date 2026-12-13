import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cmToFeetInches,
  cmToInches,
  dimToCanonical,
  dimToDisplay,
  feetInchesToCm,
  formatHeight,
  formatSizeLabel,
  formatWeight,
  inchesToCm,
  kgToLbs,
  lbsToKg,
} from '../../../packages/shared/src/units.ts';
import {
  classifyBodyShape,
  defaultCategoryRule,
  estimateBodyMeasurements,
  matchGarmentSize,
  recommendGarmentsForBody,
} from '../../../packages/shared/src/bodySizingEngine.ts';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

test('units: 公英制换算精确且正确处理 5\'12" 进位与尺码体系前缀', () => {
  assert.deepEqual(cmToFeetInches(165), { feet: 5, inches: 5, totalInches: 65 });
  assert.deepEqual(cmToFeetInches(182.88), { feet: 6, inches: 0, totalInches: 72 });
  assert.deepEqual(cmToFeetInches(182.5), { feet: 6, inches: 0, totalInches: 72 });
  assert.equal(formatHeight(165, 'imperial'), '5\'5"');
  assert.equal(formatHeight(165, 'metric'), '165 cm');
  assert.equal(feetInchesToCm(5, 7), 170.2);

  assert.equal(cmToInches(92), 36.2);
  assert.equal(inchesToCm(36), 91.4);
  assert.equal(kgToLbs(58), 128);
  assert.equal(lbsToKg(130), 59);
  assert.equal(formatWeight(58, 'imperial'), '128 lbs');

  assert.equal(dimToDisplay('chest', 91.4, 'imperial'), 36);
  assert.equal(dimToCanonical('chest', 36, 'imperial'), 91.4);
  assert.equal(dimToDisplay('weight', 59, 'imperial'), 130);
  assert.equal(dimToCanonical('weight', 130, 'imperial'), 59);

  assert.equal(formatSizeLabel('M', 'US'), 'US M');
  assert.equal(formatSizeLabel('US 6', 'US'), 'US 6');
  assert.equal(formatSizeLabel('38', 'EU'), 'EU 38');
  assert.equal(formatSizeLabel('M', 'INTL'), 'M');
  assert.equal(formatSizeLabel('M', 'CN'), 'M');
});

test('bodySizingEngine: 英文模式输出完整英文身形、穿搭建议与海外尺码体系前缀', () => {
  const est = estimateBodyMeasurements({
    heightCm: 165,
    weightKg: 58,
    gender: 'female',
    clothingThickness: 'heavy_coat',
    locale: 'en',
  });
  assert.equal(est.overallConfidence, 'low');
  assert.match(est.confidenceNotes[0], /outerwear|reference-only/i);

  const shape = classifyBodyShape({ estimate: est, locale: 'en' });
  assert.match(shape.shapeLabel, /Shape/i);
  assert.match(shape.shoulderLabel, /Shoulders/i);
  assert.ok(shape.stylingAdvice.every(s => !/[\u4e00-\u9fa5]/.test(s)), `英文建议不应含中文: ${shape.stylingAdvice.join(' | ')}`);

  const chart = {
    id: 1,
    brand: 'Aurora',
    categoryId: 2,
    audience: 'adult',
    gender: 'female',
    fit: 'regular',
    sizeSystem: 'US',
    measurementKind: 'garment',
    sourceNote: 'Official US size chart',
    enabled: true,
    rows: [
      { label: 'S', height: { min: 155, max: 162 }, chest: { min: 88, max: 94 }, waist: { min: 68, max: 74 }, hip: null },
      { label: 'M', height: { min: 162, max: 169 }, chest: { min: 95, max: 102 }, waist: { min: 75, max: 82 }, hip: null },
    ],
  };
  const rule = defaultCategoryRule(2, 'top');
  const match = matchGarmentSize(chart, rule, est, 'regular', 'en');
  assert.equal(match.sizeSystem, 'US');
  assert.equal(match.displayPrimary, `US ${match.primary}`);
  assert.equal(/[\u4e00-\u9fa5]/.test(match.reason), false);
  assert.equal(match.fitNotes.some(n => /[\u4e00-\u9fa5]/.test(n)), false);

  const recs = recommendGarmentsForBody(
    [{ id: 10, title: 'Silk Shirt', gender: 'female', categoryId: 2, sizeChartId: 1 }],
    new Map([[1, chart]]),
    new Map([[2, rule]]),
    est,
    shape,
    'regular',
    4,
    'en',
  );
  assert.match(recs[0].badgeText, /^Rec\. US /);
});

test('API: 设备默认语言/单位制配置、心跳同步及尺码表 sizeSystem 持久化', async (t) => {
  const h = await makeApp();
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const merchant = await registerMerchant(h.app, { username: 'm_intl', brandName: 'NordicWear' });
  await approve(h.app, admin, merchant.id);

  // 注册并绑定设备
  const reg = await h.app.inject({ method: 'POST', url: '/api/device/register' });
  const { code, token } = reg.json();
  const bind = await h.app.inject({
    method: 'POST',
    url: '/api/admin/devices/bind',
    headers: { cookie: admin },
    payload: { code, name: 'NY Flagship 01', location: 'SoHo', merchantId: merchant.id },
  });
  assert.equal(bind.statusCode, 200);
  const devId = bind.json().device.id;
  assert.equal(bind.json().device.defaultLocale, 'zh');
  assert.equal(bind.json().device.defaultUnit, 'metric');

  // 管理员修改该设备默认语言为英文 + 英制
  const patch = await h.app.inject({
    method: 'PATCH',
    url: `/api/admin/devices/${devId}`,
    headers: { cookie: admin },
    payload: { defaultLocale: 'en', defaultUnit: 'imperial', sizingEnabled: true },
  });
  assert.equal(patch.statusCode, 200);
  assert.equal(patch.json().device.defaultLocale, 'en');
  assert.equal(patch.json().device.defaultUnit, 'imperial');

  // 心跳与 /device/config 均携带默认语言与单位制
  const hb = await h.app.inject({
    method: 'POST',
    url: '/api/device/heartbeat',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(hb.statusCode, 200);
  assert.equal(hb.json().defaultLocale, 'en');
  assert.equal(hb.json().defaultUnit, 'imperial');

  const cfg = await h.app.inject({
    method: 'GET',
    url: '/api/device/config',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(cfg.statusCode, 200);
  assert.deepEqual(cfg.json().locale, { defaultLocale: 'en', defaultUnit: 'imperial' });

  // 商家保存 US 尺码体系尺码表并校验 /device/size-charts 回传
  const catId = h.db.prepare("SELECT id FROM dict_item WHERE kind='category' LIMIT 1").get().id;
  const createChart = await h.app.inject({
    method: 'POST',
    url: '/api/merchant/size-charts',
    headers: { cookie: merchant.cookie },
    payload: {
      categoryId: catId,
      audience: 'adult',
      gender: 'female',
      fit: 'regular',
      sizeSystem: 'US',
      measurementKind: 'garment',
      sourceNote: 'US Flagship Chart',
      enabled: true,
      rows: [{ label: '6', dims: { chest: { min: 90, max: 96 }, waist: { min: 70, max: 76 } } }],
    },
  });
  assert.equal(createChart.statusCode, 201, createChart.body);
  assert.equal(createChart.json().sizeSystem, 'US');

  const merchantCharts = await h.app.inject({
    method: 'GET',
    url: '/api/merchant/size-charts',
    headers: { cookie: merchant.cookie },
  });
  assert.equal(merchantCharts.statusCode, 200);
  assert.equal(merchantCharts.json().items[0].sizeSystem, 'US');

  // 管理员在站点信息修改联系我们（名称、电话、简介、诚招代理），设备 /device/config 实时下发
  const extrasPut = await h.app.inject({
    method: 'PUT',
    url: '/api/admin/site-extras',
    headers: { cookie: admin },
    payload: {
      companyName: '智创交互设备',
      contactPhone: '13800138000',
      contactAddress: '江苏南通',
      companyIntro: '定制 AI 接待终端与展厅讲解设备',
      agencyText: '诚招全国区域代理与行业伙伴',
    },
  });
  assert.equal(extrasPut.statusCode, 200, extrasPut.body);
  const cfg2 = await h.app.inject({
    method: 'GET',
    url: '/api/device/config',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(cfg2.statusCode, 200);
  assert.deepEqual(cfg2.json().contact, {
    companyName: '智创交互设备',
    phone: '13800138000',
    address: '江苏南通',
    companyIntro: '定制 AI 接待终端与展厅讲解设备',
    agencyText: '诚招全国区域代理与行业伙伴',
    wechatQrUrl: '',
  });
});
