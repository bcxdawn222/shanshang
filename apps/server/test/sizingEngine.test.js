import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrate, openDb } from '../src/db.js';
import {
  buildCalibration,
  classifyBodyShape,
  defaultCategoryRule,
  estimateBodyMeasurements,
  estimateHeightFromCalibration,
  matchGarmentSize,
  recommendGarmentsForBody,
} from '../../../packages/shared/src/bodySizingEngine.ts';
import {
  detectFramingMode,
  extractVisualFrame,
  quickHoldPose,
} from '../../device/src/views/bodySizing.ts';

test('029 迁移幂等、外键完整、回填历史尺码维度并补齐下装与默认开关关闭', () => {
  const db = openDb(':memory:');
  try {
    // 验证下装品类已入库
    const cats = db.prepare("SELECT name FROM dict_item WHERE kind='category'").pluck().all();
    assert.ok(cats.includes('裤装'));
    assert.ok(cats.includes('半身裙'));

    // 验证所有 10 个品类都已有默认规则
    const rulesCount = db.prepare('SELECT COUNT(*) FROM size_category_rule').pluck().get();
    assert.ok(rulesCount >= 10);

    // 验证 device.sizing_enabled 默认 0 且有 sizing_calibration_json 列
    db.prepare("INSERT INTO device (code, secret_hash, status, created_at) VALUES ('DEV00001', 'hash1', 'pending', 1000)").run();
    const dev = db.prepare('SELECT sizing_enabled, sizing_calibration_json FROM device WHERE code=?').get('DEV00001');
    assert.equal(dev.sizing_enabled, 0);
    assert.equal(dev.sizing_calibration_json, null);

    // 重复执行 migrate 幂等且外键检查为零
    migrate(db);
    migrate(db);
    assert.deepEqual(db.pragma('foreign_key_check'), []);
  } finally {
    db.close();
  }
});

test('固定机位标定与身高估算：同站位准确、偏移做透视修正并下调置信度', () => {
  const cal = buildCalibration({
    referenceHeightCm: 170,
    headYNorm: 0.18,
    footYNorm: 0.90,
    shoulderTiltDeg: 0.3,
    frameWidth: 720,
    frameHeight: 1280,
    calibratedAt: 1_700_000_000_000,
  });
  const exact = estimateHeightFromCalibration(cal, 0.18, 0.90);
  assert.equal(exact.heightCm, 170);
  assert.equal(exact.confidence, 'high');

  const taller = estimateHeightFromCalibration(cal, 0.138, 0.90);
  assert.ok(taller.heightCm >= 178 && taller.heightCm <= 182, `expected ~180 got ${taller.heightCm}`);
  assert.equal(taller.confidence, 'high');

  const shifted = estimateHeightFromCalibration(cal, 0.15, 0.97);
  assert.equal(shifted.confidence, 'medium');
});

test('竖屏广告机膝上入镜（双脚出画）可完成站稳检测、躯干提取与虚拟脚底标定', () => {
  const width = 180;
  const height = 320;
  const points = Array.from({ length: 33 }, () => ({ x: 0.5, y: 1.2, visibility: 0.05 }));
  // 模拟 1.8m~2.2m 站位：头到膝盖完全入镜，脚踝与脚尖在画面底边之外
  points[0] = { x: 0.50, y: 0.14, visibility: 0.98 };
  points[11] = { x: 0.36, y: 0.28, visibility: 0.96 };
  points[12] = { x: 0.64, y: 0.28, visibility: 0.96 };
  points[23] = { x: 0.41, y: 0.56, visibility: 0.94 };
  points[24] = { x: 0.59, y: 0.56, visibility: 0.94 };
  points[25] = { x: 0.42, y: 0.85, visibility: 0.88 };
  points[26] = { x: 0.58, y: 0.85, visibility: 0.88 };
  // 脚踝和脚尖完全出画且低置信度
  points[27] = { x: 0.43, y: 1.08, visibility: 0.12 };
  points[28] = { x: 0.57, y: 1.08, visibility: 0.10 };
  points[31] = { x: 0.43, y: 1.15, visibility: 0.05 };
  points[32] = { x: 0.57, y: 1.15, visibility: 0.05 };

  assert.equal(detectFramingMode(points, 1.0), 'knee_up');

  let state = quickHoldPose(null, points, 0, 'front', width, height, 1500);
  assert.equal(state.aligned, true);
  assert.equal(state.framing, 'knee_up');
  state = quickHoldPose(state, points, 800, 'front', width, height, 1500);
  assert.equal(state.aligned, true);
  state = quickHoldPose(state, points, 1600, 'front', width, height, 1500);
  assert.equal(state.ready, true);

  const mask = new Float32Array(width * height);
  for (let y = 26; y < height; y += 1) {
    const half = y < 140 ? 28 : y < 180 ? 22 : 29;
    for (let x = 90 - half; x <= 90 + half; x += 1) mask[y * width + x] = 0.92;
  }
  const visual = extractVisualFrame(mask, width, height, points);
  assert.ok(visual.bodyPixels > height * 0.95 && visual.bodyPixels < height * 1.35, `bodyPixels=${visual.bodyPixels}`);
  assert.ok(visual.footYNorm > 1.0 && visual.footYNorm <= 1.85, `footYNorm=${visual.footYNorm}`);

  const cal = buildCalibration({
    referenceHeightCm: 175,
    headYNorm: visual.headYNorm,
    footYNorm: visual.footYNorm,
    shoulderTiltDeg: visual.shoulderSlopeDeg,
    frameWidth: width,
    frameHeight: height,
    calibratedAt: 1_700_000_000_000,
  });
  const estSame = estimateHeightFromCalibration(cal, visual.headYNorm, visual.footYNorm);
  assert.equal(estSame.heightCm, 175);
  assert.equal(estSame.confidence, 'high');

  const shorterHead = visual.headYNorm + (visual.footYNorm - visual.headYNorm) * 0.085;
  const estShorter = estimateHeightFromCalibration(cal, shorterHead, visual.footYNorm);
  assert.ok(estShorter.heightCm >= 158 && estShorter.heightCm <= 162, `expected ~160 got ${estShorter.heightCm}`);
});

test('ANSUR II 先验融合与厚外套降权：厚外套不盲信轮廓膨胀并自动下调置信度', () => {
  const frontThin = {
    bodyPixels: 900, chestPx: 172, waistPx: 145, hipPx: 180, shoulderPx: 190,
    shoulderRatio: 0.21, headYNorm: 0.15, footYNorm: 0.85, torsoPixels: 280, legPixels: 450,
    shoulderSlopeDeg: 1.0, frameCount: 10,
  };
  const frontCoat = { ...frontThin, chestPx: 245, waistPx: 235, hipPx: 245 };
  const sideThin = { ...frontThin, chestPx: 122, waistPx: 105, hipPx: 126, shoulderRatio: 0.08 };

  const highConf = estimateBodyMeasurements({
    heightCm: 172, weightKg: 62, gender: 'male', clothingThickness: 'thin',
    front: frontThin, side: sideThin, heightConfidence: 'high',
  });
  assert.equal(highConf.overallConfidence, 'high');
  assert.equal(highConf.usedSideView, true);

  const coatEst = estimateBodyMeasurements({
    heightCm: 172, weightKg: 62, gender: 'male', clothingThickness: 'heavy_coat',
    front: frontCoat, heightConfidence: 'high',
  });
  assert.equal(coatEst.overallConfidence, 'low');
  // 厚外套轮廓原本对应 >120cm 胸围，融合先验与扣减后应被拉回合理区间 (<105cm)
  assert.ok((coatEst.measurements.chest?.value ?? 999) < 105, `coat chest=${coatEst.measurements.chest?.value}`);
});

test('容差软打分尺码引擎：跨码、区间空隙、成衣松量、未关联拒码、童装仅手选身高', () => {
  const bodyChart = {
    id: 1, brand: 'TestBrand', categoryId: 2, audience: 'adult', gender: 'male', fit: 'regular',
    measurementKind: 'body', sourceNote: '官方表', enabled: true,
    rows: [
      { label: 'M', height: { min: 165, max: 172 }, chest: { min: 88, max: 92 }, waist: { min: 74, max: 78 }, hip: { min: 90, max: 94 } },
      { label: 'L', height: { min: 173, max: 180 }, chest: { min: 95, max: 100 }, waist: { min: 80, max: 85 }, hip: { min: 96, max: 101 } },
      { label: 'XL', height: { min: 181, max: 188 }, chest: { min: 102, max: 108 }, waist: { min: 87, max: 93 }, hip: { min: 103, max: 108 } },
    ],
  };
  const topRule = defaultCategoryRule(2, 'top');

  // 1. 胸围偏 L(97) 但腰围偏 M(77)：旧 matchSize 返回空，新引擎返回 L + 备选/提示
  const cross = matchGarmentSize(bodyChart, topRule, {
    overallConfidence: 'high',
    measurements: {
      height: { value: 174, sigma: 1.5, source: 'visual' },
      chest: { value: 97, sigma: 2.5, source: 'fused' },
      waist: { value: 77, sigma: 3.0, source: 'fused' },
      hip: { value: 95, sigma: 2.8, source: 'fused' },
    },
  });
  assert.equal(cross.primary, 'L');
  assert.ok(cross.confidence === 'medium' || cross.confidence === 'high');

  // 2. 落在 M(92) 与 L(95) 之间的行间空隙 93.5，按宽松偏好应倾向 L
  const gapLoose = matchGarmentSize(bodyChart, topRule, {
    overallConfidence: 'medium',
    measurements: {
      height: { value: 172.5, sigma: 2.0, source: 'visual' },
      chest: { value: 93.5, sigma: 2.5, source: 'fused' },
      waist: { value: 79, sigma: 3.0, source: 'fused' },
    },
  }, 'loose');
  assert.equal(gapLoose.primary, 'L');
  assert.equal(gapLoose.alternate, 'M');

  // 3. 成衣平铺表 + 常规外套松量（胸围 +12cm）：成衣胸围 108~112 对应净胸围 96~100 -> 命中 L
  const garmentChart = {
    id: 2, brand: 'CoatBrand', categoryId: 4, audience: 'adult', gender: 'male', fit: 'regular',
    measurementKind: 'garment', sourceNote: '成衣表', enabled: true,
    rows: [
      { label: 'M', height: null, chest: { min: 100, max: 104 }, waist: null, hip: null, dims: { chest: { min: 100, max: 104 }, shoulder: { min: 44, max: 45 } } },
      { label: 'L', height: null, chest: { min: 108, max: 112 }, waist: null, hip: null, dims: { chest: { min: 108, max: 112 }, shoulder: { min: 46, max: 48 } } },
    ],
  };
  const outerRule = defaultCategoryRule(4, 'outer');
  const coatMatch = matchGarmentSize(garmentChart, outerRule, {
    overallConfidence: 'high',
    measurements: {
      chest: { value: 98, sigma: 2.5, source: 'fused' },
      shoulder: { value: 44, sigma: 1.5, source: 'fused' },
    },
  });
  assert.equal(coatMatch.primary, 'L');
  assert.ok(coatMatch.fitNotes.some(n => n.includes('成衣平铺表')));

  // 4. 未关联尺码表必须拒绝给出确定码
  const unlinked = matchGarmentSize(null, topRule, { overallConfidence: 'high', measurements: {} });
  assert.equal(unlinked.primary, null);
  assert.equal(unlinked.confidence, 'none');

  // 5. 童装仅允许按身高/体重查表，缺身高时即使有胸围也不给码
  const childChart = {
    id: 3, brand: 'KidBrand', categoryId: 2, audience: 'child', gender: 'unisex', fit: 'regular',
    measurementKind: 'body', sourceNote: '童装表', enabled: true,
    rows: [
      { label: '120', height: { min: 115, max: 125 }, chest: { min: 58, max: 62 }, waist: null, hip: null },
      { label: '130', height: { min: 125, max: 135 }, chest: { min: 62, max: 66 }, waist: null, hip: null },
    ],
  };
  const childNoHeight = matchGarmentSize(childChart, topRule, {
    overallConfidence: 'medium',
    measurements: { chest: { value: 60, sigma: 2, source: 'visual' } },
  });
  assert.equal(childNoHeight.primary, null);
  const childWithHeight = matchGarmentSize(childChart, topRule, {
    overallConfidence: 'high',
    measurements: { height: { value: 128, sigma: 1, source: 'manual' } },
  });
  assert.equal(childWithHeight.primary, '130');
});

test('穿搭体型分类（H/X/A/O/V）与推荐款式排序', () => {
  const pearEst = {
    heightCm: 164, weightKg: 54, gender: 'female', clothingThickness: 'thin', usedSideView: false,
    overallConfidence: 'medium', confidenceNotes: [],
    measurements: {
      height: { value: 164, sigma: 1.5, source: 'visual' },
      chest: { value: 84, sigma: 2.5, source: 'fused' },
      waist: { value: 66, sigma: 2.5, source: 'fused' },
      hip: { value: 95, sigma: 2.5, source: 'fused' },
      shoulder: { value: 37, sigma: 1.5, source: 'fused' },
    },
  };
  const shape = classifyBodyShape({ estimate: pearEst });
  assert.equal(shape.shape, 'A');
  assert.ok(shape.stylingAdvice.length >= 2);

  const charts = new Map([[10, {
    id: 10, brand: 'B', categoryId: 1, audience: 'adult', gender: 'female', fit: 'regular',
    measurementKind: 'body', sourceNote: 's', enabled: true,
    rows: [{ label: 'M', height: { min: 160, max: 168 }, chest: { min: 82, max: 88 }, waist: { min: 64, max: 70 }, hip: { min: 90, max: 98 } }],
  }]]);
  const rules = new Map([[1, defaultCategoryRule(1, 'dress')]]);
  const ranked = recommendGarmentsForBody(
    [
      { id: 1, title: '收腰A字裙', gender: 'female', categoryId: 1, sizeChartId: 10 },
      { id: 2, title: '男装夹克', gender: 'male', categoryId: 4, sizeChartId: null },
      { id: 3, title: '童装T恤', gender: 'kid', categoryId: 2, sizeChartId: null },
    ],
    charts, rules, pearEst, shape,
  );
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].garment.id, 1);
  assert.equal(ranked[0].sizeMatch?.primary, 'M');
});
