import type {
  BodyShapeCode,
  Bounds,
  CategoryRule,
  ClothingThickness,
  DeviceSizingCalibration,
  FitPreference,
  GarmentFit,
  GarmentGroup,
  LocaleCode,
  SizeChart,
  SizeDimKey,
  SizeRow,
  SizeSystem,
  SizingConfidence,
} from './consumer.ts';
import { formatSizeLabel } from './units.ts';

export type AdultGender = 'female' | 'male';
export type ShoulderType = 'level' | 'sloped' | 'broad';

export interface VisualProfile {
  bodyPixels: number;
  chestPx: number;
  waistPx: number;
  hipPx: number;
  shoulderPx: number;
  shoulderRatio: number;
  headYNorm: number;
  footYNorm: number;
  torsoPixels: number;
  legPixels: number;
  shoulderSlopeDeg: number;
  frameCount: number;
}

export interface DimEstimate {
  value: number;
  sigma: number;
  source: 'fused' | 'prior' | 'visual' | 'manual';
}

export interface BodyEstimateResult {
  heightCm: number;
  weightKg: number | null;
  gender: AdultGender;
  clothingThickness: ClothingThickness;
  usedSideView: boolean;
  measurements: Partial<Record<SizeDimKey, DimEstimate>>;
  overallConfidence: Exclude<SizingConfidence, 'none'>;
  confidenceNotes: string[];
}

export interface BodyShapeResult {
  shape: BodyShapeCode;
  shapeLabel: string;
  shoulderType: ShoulderType;
  shoulderLabel: string;
  waistHipRatio: number | null;
  shoulderHipRatio: number | null;
  torsoLegRatio: number | null;
  summary: string;
  stylingAdvice: string[];
  preferredFits: GarmentFit[];
  preferredGroups: GarmentGroup[];
}

export interface SizeMatchResult {
  primary: string | null;
  alternate: string | null;
  displayPrimary?: string | null;
  displayAlternate?: string | null;
  sizeSystem?: SizeSystem;
  confidence: SizingConfidence;
  score: number | null;
  fitNotes: string[];
  reason: string;
}

export interface RecommendationCandidate {
  id: number;
  title: string;
  gender: 'female' | 'male' | 'kid';
  categoryId: number;
  categoryName?: string;
  sizeChartId: number | null;
  imagePath?: string;
}

export interface RankedGarmentRecommendation {
  garment: RecommendationCandidate;
  sizeMatch: SizeMatchResult | null;
  affinityScore: number;
  badgeText: string;
  matchHint: string;
}

const DEFAULT_WEIGHTS: Record<GarmentGroup, Partial<Record<SizeDimKey, number>>> = {
  top: { chest: 1.0, shoulder: 0.6, waist: 0.35, height: 0.3, weight: 0.25 },
  outer: { chest: 1.0, shoulder: 0.8, height: 0.4, waist: 0.25, weight: 0.25 },
  bottom: { waist: 1.0, hip: 0.85, height: 0.4, inseam: 0.5, outseam: 0.45, weight: 0.25 },
  dress: { chest: 0.85, waist: 0.85, hip: 0.7, height: 0.4, shoulder: 0.35, weight: 0.2 },
};

const DEFAULT_EASE: Record<GarmentGroup, Record<GarmentFit, Partial<Record<SizeDimKey, number>>>> = {
  top: {
    slim: { chest: 4, waist: 4, shoulder: 1 },
    regular: { chest: 8, waist: 8, shoulder: 2 },
    loose: { chest: 14, waist: 14, shoulder: 4 },
    oversize: { chest: 20, waist: 20, shoulder: 7 },
  },
  outer: {
    slim: { chest: 8, waist: 8, shoulder: 2 },
    regular: { chest: 12, waist: 12, shoulder: 3 },
    loose: { chest: 18, waist: 18, shoulder: 5 },
    oversize: { chest: 24, waist: 24, shoulder: 8 },
  },
  bottom: {
    slim: { waist: 2, hip: 4 },
    regular: { waist: 4, hip: 7 },
    loose: { waist: 6, hip: 12 },
    oversize: { waist: 8, hip: 16 },
  },
  dress: {
    slim: { chest: 4, waist: 3, hip: 4, shoulder: 1 },
    regular: { chest: 7, waist: 6, hip: 7, shoulder: 2 },
    loose: { chest: 12, waist: 12, hip: 12, shoulder: 3 },
    oversize: { chest: 18, waist: 18, hip: 16, shoulder: 5 },
  },
};

export function defaultCategoryRule(categoryId: number, garmentGroup: GarmentGroup = 'top'): CategoryRule {
  return {
    categoryId,
    garmentGroup,
    weights: { ...DEFAULT_WEIGHTS[garmentGroup] },
    ease: {
      slim: { ...DEFAULT_EASE[garmentGroup].slim },
      regular: { ...DEFAULT_EASE[garmentGroup].regular },
      loose: { ...DEFAULT_EASE[garmentGroup].loose },
      oversize: { ...DEFAULT_EASE[garmentGroup].oversize },
    },
  };
}

/**
 * 构建并校验单机站立标定记录。
 * 店员在地面站位贴处站直 2 秒后，记录已知身高与规范化头脚纵坐标，避免单目绝对尺度漂移。
 */
export function buildCalibration(input: {
  referenceHeightCm: number;
  headYNorm: number;
  footYNorm: number;
  shoulderTiltDeg: number;
  frameWidth: number;
  frameHeight: number;
  calibratedAt: number;
}): DeviceSizingCalibration {
  const { referenceHeightCm, headYNorm, footYNorm, shoulderTiltDeg, frameWidth, frameHeight, calibratedAt } = input;
  const bodyHeightNorm = footYNorm - headYNorm;
  if (!Number.isFinite(referenceHeightCm) || referenceHeightCm < 100 || referenceHeightCm > 220) {
    throw new Error('标定身高需在 100 至 220 厘米之间');
  }
  if (!Number.isFinite(bodyHeightNorm) || bodyHeightNorm < 0.30 || bodyHeightNorm > 1.75) {
    throw new Error('标定人像占比异常，请自然站在屏幕前 1.5 至 2.5 米处');
  }
  if (!Number.isFinite(headYNorm) || headYNorm < 0.005 || headYNorm > 0.50
    || !Number.isFinite(footYNorm) || footYNorm < 0.50 || footYNorm > 1.85) {
    throw new Error('标定站位超出有效区域，请自然正对屏幕站立');
  }
  return {
    version: 1,
    referenceHeightCm: Math.round(referenceHeightCm * 10) / 10,
    bodyHeightNorm: Math.round(bodyHeightNorm * 10000) / 10000,
    footYNorm: Math.round(footYNorm * 10000) / 10000,
    headYNorm: Math.round(headYNorm * 10000) / 10000,
    shoulderTiltDeg: Math.max(-15, Math.min(15, Math.round(shoulderTiltDeg * 10) / 10)),
    frameWidth: Math.round(frameWidth),
    frameHeight: Math.round(frameHeight),
    calibratedAt: Math.round(calibratedAt),
  };
}

/**
 * 基于单机标定参数估算顾客身高。
 * 顾客双脚若相对标定地贴前后微移，按脚部纵坐标偏移做保守透视修正，超限时降低置信度。
 */
export function estimateHeightFromCalibration(
  calibration: DeviceSizingCalibration,
  headYNorm: number,
  footYNorm: number,
): { heightCm: number; confidence: Exclude<SizingConfidence, 'none'>; footShift: number } {
  const bodyNorm = footYNorm - headYNorm;
  if (!Number.isFinite(bodyNorm) || bodyNorm < 0.25 || bodyNorm > 1.85) {
    throw new Error('站位距离超出标定范围，请自然站在屏幕前 1.5 至 2.5 米处');
  }
  const footShift = footYNorm - calibration.footYNorm;
  // 针孔相机俯视下，离镜头越近脚越靠下(footShift > 0)且成像越大；给温和一阶透视补偿
  const perspectiveFactor = Math.max(0.86, Math.min(1.16, 1 + footShift * 0.85));
  const rawHeight = calibration.referenceHeightCm * (bodyNorm / calibration.bodyHeightNorm) / perspectiveFactor;
  const heightCm = Math.max(120, Math.min(215, Math.round(rawHeight)));
  const absShift = Math.abs(footShift);
  const confidence: Exclude<SizingConfidence, 'none'> = absShift <= 0.035 ? 'high' : absShift <= 0.08 ? 'medium' : 'low';
  return { heightCm, confidence, footShift: Math.round(footShift * 1000) / 1000 };
}

/**
 * ANSUR II 公开人体测量数据集（US DoD Unlimited Public Release）的成人身高+体重线性统计先验。
 * 用于抑制单目轮廓在日常穿着或单视角下的系统性膨胀，不替代真实软尺量体。
 */
export function anthropometricPrior(
  heightCm: number,
  weightKg: number | null,
  gender: AdultGender,
): Record<'chest' | 'waist' | 'hip' | 'shoulder', { value: number; sigma: number }> {
  const h = heightCm;
  const hasWeight = typeof weightKg === 'number' && Number.isFinite(weightKg) && weightKg >= 30 && weightKg <= 180;
  // 缺体重时按性别中位 BMI（女 21.2 / 男 22.8）推算并显著放大先验不确定度
  const defaultBmi = gender === 'female' ? 21.2 : 22.8;
  const w = hasWeight ? weightKg! : defaultBmi * (h / 100) * (h / 100);
  const weightPenalty = hasWeight ? 1.0 : 2.1;

  if (gender === 'female') {
    return {
      chest: { value: clamp(39.0 + 0.14 * h + 0.45 * w, 72, 130), sigma: 3.6 * weightPenalty },
      waist: { value: clamp(27.5 + 0.06 * h + 0.56 * w, 54, 125), sigma: 4.2 * weightPenalty },
      hip: { value: clamp(46.0 + 0.13 * h + 0.46 * w, 78, 140), sigma: 3.5 * weightPenalty },
      shoulder: { value: clamp(14.0 + 0.125 * h + 0.085 * w, 32, 50), sigma: 1.9 * weightPenalty },
    };
  }
  return {
    chest: { value: clamp(32.5 + 0.16 * h + 0.50 * w, 78, 140), sigma: 3.4 * weightPenalty },
    waist: { value: clamp(19.0 + 0.08 * h + 0.65 * w, 60, 135), sigma: 4.1 * weightPenalty },
    hip: { value: clamp(44.0 + 0.14 * h + 0.42 * w, 80, 140), sigma: 3.4 * weightPenalty },
    shoulder: { value: clamp(14.5 + 0.145 * h + 0.095 * w, 36, 56), sigma: 2.0 * weightPenalty },
  };
}

function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v));
}

function ramanujanEllipse(widthCm: number, depthCm: number) {
  const a = widthCm / 2;
  const b = depthCm / 2;
  return Math.PI * (3 * (a + b) - Math.sqrt(Math.max(0, (3 * a + b) * (a + 3 * b))));
}

function fuseGaussian(
  priorVal: number,
  priorSigma: number,
  visualVal: number | null,
  visualSigma: number,
): DimEstimate {
  if (visualVal === null || !Number.isFinite(visualVal)) {
    return { value: Math.round(priorVal * 10) / 10, sigma: Math.round(priorSigma * 10) / 10, source: 'prior' };
  }
  const wp = 1 / (priorSigma * priorSigma);
  const wv = 1 / (visualSigma * visualSigma);
  const value = (priorVal * wp + visualVal * wv) / (wp + wv);
  const sigma = Math.sqrt(1 / (wp + wv));
  return { value: Math.round(value * 10) / 10, sigma: Math.round(sigma * 10) / 10, source: 'fused' };
}

/**
 * 融合视觉轮廓（正面 + 可选侧面）与 ANSUR II 统计先验。
 * 衣着越厚，视觉轮廓膨胀扣减越多、不确定度 σ 越大，融合权重自动向身高体重先验倾斜并下调置信度。
 */
export function estimateBodyMeasurements(input: {
  heightCm: number;
  weightKg?: number | null;
  gender: AdultGender;
  clothingThickness: ClothingThickness;
  front?: VisualProfile | null;
  side?: VisualProfile | null;
  manualOverrides?: Partial<Record<SizeDimKey, number>>;
  heightConfidence?: Exclude<SizingConfidence, 'none'>;
  locale?: LocaleCode;
}): BodyEstimateResult {
  const { heightCm, gender, clothingThickness, front, side, manualOverrides } = input;
  const en = input.locale === 'en';
  if (!Number.isFinite(heightCm) || heightCm < 120 || heightCm > 215) {
    throw new Error(en ? 'Adult height must be between 120 and 215 cm (3\'11" – 7\'1")' : '成人身高需在 120 至 215 厘米之间');
  }
  const weightKg = typeof input.weightKg === 'number' && Number.isFinite(input.weightKg) && input.weightKg >= 30 && input.weightKg <= 180
    ? Math.round(input.weightKg * 10) / 10
    : null;
  const priors = anthropometricPrior(heightCm, weightKg, gender);

  // 衣物厚度经验扣减（cm，作用于视觉周长）及视觉 σ 膨胀系数
  const clothCfg: Record<ClothingThickness, { chestDeduct: number; waistDeduct: number; hipDeduct: number; shoulderDeduct: number; sigmaMul: number }> = {
    thin: { chestDeduct: 1.5, waistDeduct: 1.5, hipDeduct: 1.5, shoulderDeduct: 0.6, sigmaMul: 1.0 },
    regular: { chestDeduct: 5.0, waistDeduct: 5.5, hipDeduct: 4.5, shoulderDeduct: 1.4, sigmaMul: 1.65 },
    heavy_coat: { chestDeduct: 11.0, waistDeduct: 12.0, hipDeduct: 9.0, shoulderDeduct: 2.8, sigmaMul: 3.1 },
  };
  const cloth = clothCfg[clothingThickness];
  const usedSideView = Boolean(front && side && front.shoulderRatio >= 0.12 && side.shoulderRatio <= front.shoulderRatio * 0.68);

  // 单正面视角下，使用性别典型躯干厚宽比近似截面椭圆（侧面补拍后使用真实侧面切片厚度）
  const aspect = gender === 'female'
    ? { chest: 0.72, waist: 0.74, hip: 0.68 }
    : { chest: 0.70, waist: 0.76, hip: 0.69 };

  let visualChest: number | null = null;
  let visualWaist: number | null = null;
  let visualHip: number | null = null;
  let visualShoulder: number | null = null;

  if (front && front.bodyPixels > 0) {
    const cmPerPx = heightCm / front.bodyPixels;
    const fChestW = front.chestPx * cmPerPx;
    const fWaistW = front.waistPx * cmPerPx;
    const fHipW = front.hipPx * cmPerPx;
    const sideScale = usedSideView && side && side.bodyPixels > 0 ? heightCm / side.bodyPixels : null;
    const dChest = sideScale && side ? side.chestPx * sideScale : fChestW * aspect.chest;
    const dWaist = sideScale && side ? side.waistPx * sideScale : fWaistW * aspect.waist;
    const dHip = sideScale && side ? side.hipPx * sideScale : fHipW * aspect.hip;

    visualChest = clamp(ramanujanEllipse(fChestW, dChest) - cloth.chestDeduct, 68, 150);
    visualWaist = clamp(ramanujanEllipse(fWaistW, dWaist) - cloth.waistDeduct, 52, 145);
    visualHip = clamp(ramanujanEllipse(fHipW, dHip) - cloth.hipDeduct, 74, 155);
    // 肩关节关键点位于肩峰内侧，乘以 1.13 外扩系数逼近肩峰宽
    visualShoulder = clamp(front.shoulderPx * cmPerPx * 1.13 - cloth.shoulderDeduct, 31, 60);
  }

  const viewMul = usedSideView ? 1.0 : 1.55;
  const measurements: Partial<Record<SizeDimKey, DimEstimate>> = {
    height: {
      value: Math.round(heightCm * 10) / 10,
      sigma: input.heightConfidence === 'high' ? 1.5 : input.heightConfidence === 'medium' ? 2.8 : 4.0,
      source: input.heightConfidence ? 'visual' : 'manual',
    },
    chest: fuseGaussian(priors.chest.value, priors.chest.sigma, visualChest, 4.2 * viewMul * cloth.sigmaMul),
    waist: fuseGaussian(priors.waist.value, priors.waist.sigma, visualWaist, 4.8 * viewMul * cloth.sigmaMul),
    hip: fuseGaussian(priors.hip.value, priors.hip.sigma, visualHip, 4.4 * viewMul * cloth.sigmaMul),
    shoulder: fuseGaussian(priors.shoulder.value, priors.shoulder.sigma, visualShoulder, 2.2 * cloth.sigmaMul),
  };
  if (weightKg !== null) {
    measurements.weight = { value: weightKg, sigma: 1.5, source: 'manual' };
  }
  if (manualOverrides) {
    for (const [k, v] of Object.entries(manualOverrides) as [SizeDimKey, number | undefined][]) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        measurements[k] = { value: Math.round(v * 10) / 10, sigma: 1.0, source: 'manual' };
      }
    }
  }

  const confidenceNotes: string[] = [];
  let overallConfidence: Exclude<SizingConfidence, 'none'> = 'medium';
  if (clothingThickness === 'heavy_coat') {
    overallConfidence = 'low';
    confidenceNotes.push(
      en
        ? 'Heavy outerwear adds bulk; measurements are blended with height/weight priors and marked reference-only.'
        : '当前衣着较厚，围度受外套影响较大，已结合身高体重先验修正并下调置信度',
    );
  } else if (usedSideView && weightKg !== null && (input.heightConfidence ?? 'high') !== 'low') {
    overallConfidence = 'high';
    confidenceNotes.push(
      en
        ? 'Combined front + side silhouette with height and weight for higher confidence.'
        : '已结合正侧面轮廓与身高体重信息，推荐参考度较高',
    );
  } else if (!front && weightKg === null) {
    overallConfidence = 'low';
    confidenceNotes.push(
      en
        ? 'Estimated from height only; add weight or stand in front of the camera for better accuracy.'
        : '仅依据身高推算，建议补充体重或正对摄像头采集',
    );
  } else {
    overallConfidence = 'medium';
    if (!usedSideView && front) {
      confidenceNotes.push(
        en
          ? 'Estimated from quick front scan; add a side scan for higher accuracy.'
          : '已基于正面快速采集估算，如需更高准确度可补拍侧面',
      );
    }
    if (weightKg === null) {
      confidenceNotes.push(
        en
          ? 'Selecting a weight tier further improves fit accuracy.'
          : '补充体重档位可进一步提升围度匹配准确度',
      );
    }
  }

  return {
    heightCm: Math.round(heightCm * 10) / 10,
    weightKg,
    gender,
    clothingThickness,
    usedSideView,
    measurements,
    overallConfidence,
    confidenceNotes,
  };
}

/**
 * 穿搭体型特征分析：只输出肩型、比例与 H/X/A/O/V 穿搭身形分类及选款建议，不做医疗体态诊断。
 */
export function classifyBodyShape(input: {
  front?: VisualProfile | null;
  estimate: BodyEstimateResult;
  locale?: LocaleCode;
}): BodyShapeResult {
  const { front, estimate } = input;
  const en = input.locale === 'en';
  const chest = estimate.measurements.chest?.value ?? null;
  const waist = estimate.measurements.waist?.value ?? null;
  const hip = estimate.measurements.hip?.value ?? null;
  const shoulder = estimate.measurements.shoulder?.value ?? null;

  const waistHipRatio = waist && hip ? Math.round((waist / hip) * 100) / 100 : null;
  const shoulderHipRatio = front && front.hipPx > 0
    ? Math.round(((front.shoulderPx * 1.13) / front.hipPx) * 100) / 100
    : shoulder && hip ? Math.round(((shoulder * 2.55) / hip) * 100) / 100 : null;
  const torsoLegRatio = front && front.legPixels > 0
    ? Math.round((front.torsoPixels / front.legPixels) * 100) / 100
    : null;

  let shoulderType: ShoulderType = 'level';
  if (front && front.bodyPixels > 0) {
    const shNorm = (front.shoulderPx * 1.13) / front.bodyPixels;
    if (shNorm >= (estimate.gender === 'male' ? 0.275 : 0.25)) shoulderType = 'broad';
    else if (Math.abs(front.shoulderSlopeDeg) >= 3.8 || shNorm <= (estimate.gender === 'male' ? 0.215 : 0.195)) shoulderType = 'sloped';
  }
  const shoulderLabel = en
    ? (shoulderType === 'broad' ? 'Broad Shoulders' : shoulderType === 'sloped' ? 'Soft Sloped Shoulders' : 'Balanced Shoulders')
    : (shoulderType === 'broad' ? '宽肩型' : shoulderType === 'sloped' ? '柔和溜肩型' : '标准平肩');

  let shape: BodyShapeCode = 'H';
  if (chest && waist && hip) {
    const waistToChest = waist / chest;
    const waistToHip = waist / hip;
    const hipOverChest = (hip - chest) / chest;
    const chestOverHip = (chest - hip) / hip;
    if (waistToChest >= 0.92 && waistToHip >= 0.88) {
      shape = 'O';
    } else if (waistToChest <= 0.78 && waistToHip <= 0.77 && Math.abs(chest - hip) <= 6.5) {
      shape = 'X';
    } else if (hipOverChest >= 0.055 || (shoulderHipRatio !== null && shoulderHipRatio < 0.94)) {
      shape = 'A';
    } else if (chestOverHip >= 0.06 || (shoulderHipRatio !== null && shoulderHipRatio > 1.09)) {
      shape = 'V';
    } else {
      shape = 'H';
    }
  } else {
    shape = 'unknown';
  }

  const catalogZh: Record<BodyShapeCode, {
    label: string; summary: string; advice: string[]; fits: GarmentFit[]; groups: GarmentGroup[];
  }> = {
    X: {
      label: 'X 型 · 沙漏身形',
      summary: '肩臀比例匀称、腰线清晰，适合突出腰身轮廓的利落剪裁。',
      advice: ['优选收腰连衣裙、合身针织衫与高腰直筒裤', '避免过分宽大的直筒麻袋廓形遮盖腰线'],
      fits: ['slim', 'regular'],
      groups: ['dress', 'top', 'bottom'],
    },
    A: {
      label: 'A 型 · 梨形身形',
      summary: '上半身相对纤细、下半身线条更丰满，适合把视觉重心上移。',
      advice: ['优选 A 字半身裙、阔腿/锥形裤与略带肩部结构的上衣外套', '挑选下装时重点留意臀围与裤型垂坠感'],
      fits: ['regular', 'loose'],
      groups: ['dress', 'bottom', 'outer'],
    },
    V: {
      label: 'V 型 · 倒三角身形',
      summary: '肩背线条舒展挺拔、下身利落，适合弱化肩线并增加下装分量。',
      advice: ['优选 V 领/插肩袖上衣与垂感直筒/微阔裤装', '慎选厚垫肩或泡泡袖等放大肩宽的设计'],
      fits: ['regular', 'loose'],
      groups: ['top', 'bottom', 'outer'],
    },
    O: {
      label: 'O 型 · 圆润身形',
      summary: '中段曲线偏柔和，适合纵向拉伸视觉线条的微宽松版型。',
      advice: ['优选挺括 H 版型风衣外套、V 领衬衫与高腰垂坠下装', '尺码临近跨码时优先选略宽松一码更舒适'],
      fits: ['regular', 'loose', 'oversize'],
      groups: ['outer', 'top', 'dress'],
    },
    H: {
      label: 'H 型 · 直筒匀称身形',
      summary: '肩、腰、臀线条过渡平滑匀称，绝大多数常规与廓形版型都容易驾驭。',
      advice: ['可通过高腰线、腰带或层次叠穿塑造更鲜明的上下身比例', '常规与微宽松版型均可自然贴合'],
      fits: ['regular', 'loose'],
      groups: ['top', 'outer', 'bottom', 'dress'],
    },
    unknown: {
      label: '均衡参考身形',
      summary: '信息尚不完整，建议正面完整入镜以生成更细致的穿搭版型建议。',
      advice: ['按目标款式的品牌尺码表优先试穿推荐码与备选码'],
      fits: ['regular'],
      groups: ['top', 'outer', 'dress', 'bottom'],
    },
  };

  const catalogEn: Record<BodyShapeCode, {
    label: string; summary: string; advice: string[]; fits: GarmentFit[]; groups: GarmentGroup[];
  }> = {
    X: {
      label: 'X-Shape · Hourglass',
      summary: 'Balanced shoulders and hips with a defined waist; tailored silhouettes highlight your natural lines.',
      advice: [
        'Great match for belted dresses, fitted knits, and high-waisted straight trousers.',
        'Avoid overly boxy cuts that obscure the waistline.',
      ],
      fits: ['slim', 'regular'],
      groups: ['dress', 'top', 'bottom'],
    },
    A: {
      label: 'A-Shape · Pear',
      summary: 'Lighter upper frame with fuller lower lines; drawing visual focus upward creates effortless balance.',
      advice: [
        'Great match for A-line skirts, wide-leg or tapered pants, and lightly structured tops or jackets.',
        'Check hip ease and clean fabric drape when choosing bottoms.',
      ],
      fits: ['regular', 'loose'],
      groups: ['dress', 'bottom', 'outer'],
    },
    V: {
      label: 'V-Shape · Inverted Triangle',
      summary: 'Broad athletic upper line with a streamlined lower frame; softer shoulders and fuller bottoms balance proportions.',
      advice: [
        'Great match for V-neck or raglan tops paired with draped straight or relaxed-leg pants.',
        'Go easy on heavy shoulder pads or puffed sleeves that widen the upper line.',
      ],
      fits: ['regular', 'loose'],
      groups: ['top', 'bottom', 'outer'],
    },
    O: {
      label: 'O-Shape · Round',
      summary: 'Soft midsection curves; clean vertical lines and relaxed structured layers elongate the silhouette.',
      advice: [
        'Great match for straight-cut trench coats, V-neck shirts, and high-rise fluid bottoms.',
        'When between sizes, sizing up gives a smoother and more comfortable drape.',
      ],
      fits: ['regular', 'loose', 'oversize'],
      groups: ['outer', 'top', 'dress'],
    },
    H: {
      label: 'H-Shape · Rectangle',
      summary: 'Even shoulder, waist, and hip proportions that wear most regular and architectural cuts effortlessly.',
      advice: [
        'Use high-rise waists, belts, or layered textures to build crisp proportion contrast.',
        'Regular and relaxed fits both drape cleanly.',
      ],
      fits: ['regular', 'loose'],
      groups: ['top', 'outer', 'bottom', 'dress'],
    },
    unknown: {
      label: 'Balanced Reference Profile',
      summary: 'Stand fully inside the guide frame for a more tailored body-shape and styling breakdown.',
      advice: ['Start by trying the primary and alternate sizes from the brand size chart.'],
      fits: ['regular'],
      groups: ['top', 'outer', 'dress', 'bottom'],
    },
  };

  const info = (en ? catalogEn : catalogZh)[shape];
  const stylingAdvice = [...info.advice];
  if (shoulderType === 'sloped') {
    stylingAdvice.push(en ? 'Structured set-in shoulders or lightly padded blazers sharpen the upper line.' : '肩线偏柔和，挺括正肩外套或微垫肩西装更能提精神');
  }
  if (shoulderType === 'broad') {
    stylingAdvice.push(en ? 'Check shoulder-seam ease when choosing drop-shoulder or raglan cuts.' : '肩部舒展，选落肩或插肩剪裁时注意肩宽余量');
  }
  if (torsoLegRatio !== null && torsoLegRatio > 0.68) {
    stylingAdvice.push(en ? 'High-rise bottoms or cropped tops visually lengthen the leg line.' : '选高腰下装或短款上衣可显著优化上下身比例');
  }

  return {
    shape,
    shapeLabel: info.label,
    shoulderType,
    shoulderLabel,
    waistHipRatio,
    shoulderHipRatio,
    torsoLegRatio,
    summary: info.summary,
    stylingAdvice,
    preferredFits: info.fits,
    preferredGroups: info.groups,
  };
}

function rowDimBounds(row: SizeRow, dim: SizeDimKey): Bounds | null {
  const fromMap = row.dims?.[dim];
  if (fromMap) return fromMap;
  if (dim === 'height') return row.height;
  if (dim === 'chest') return row.chest;
  if (dim === 'waist') return row.waist;
  if (dim === 'hip') return row.hip;
  return null;
}

const DIM_LABELS_ZH: Record<SizeDimKey, string> = {
  height: '身高',
  weight: '体重',
  chest: '胸围',
  waist: '腰围',
  hip: '臀围',
  shoulder: '肩宽',
  sleeve: '袖长',
  garment_length: '衣长',
  inseam: '内长',
  outseam: '裤长',
};

const DIM_LABELS_EN: Record<SizeDimKey, string> = {
  height: 'Height',
  weight: 'Weight',
  chest: 'Chest',
  waist: 'Waist',
  hip: 'Hip',
  shoulder: 'Shoulder',
  sleeve: 'Sleeve',
  garment_length: 'Length',
  inseam: 'Inseam',
  outseam: 'Outseam',
};

/**
 * 容差加权软打分尺码推荐引擎。
 * - 支持 body 与 garment（减版型松量 ease 换算为身体区间）
 * - 跨码或行间空隙给出首选码 + 备选码 + 偏紧/偏松原因，不再直接返回空
 * - 童装尺码表严格只按身高/体重查表，不采用成人视觉围度
 */
export function matchGarmentSize(
  chart: SizeChart | null | undefined,
  rule: CategoryRule | null | undefined,
  estimate: Pick<BodyEstimateResult, 'measurements' | 'overallConfidence'> & { isChildManual?: boolean },
  fitPreference: FitPreference = 'regular',
  locale: LocaleCode = 'zh',
): SizeMatchResult {
  const en = locale === 'en';
  if (!chart || !chart.enabled || !chart.rows.length) {
    return {
      primary: null,
      alternate: null,
      displayPrimary: null,
      displayAlternate: null,
      confidence: 'none',
      score: null,
      fitNotes: [],
      reason: en
        ? 'No active brand size chart is linked to this item, so no definitive size is suggested.'
        : '该服饰尚未关联启用的品牌尺码表，暂不给出确定衣码',
    };
  }

  const sizeSystem: SizeSystem = chart.sizeSystem ?? 'INTL';
  const activeRule = rule ?? defaultCategoryRule(chart.categoryId, 'top');
  const fit: GarmentFit = chart.fit ?? 'regular';
  const easeMap = chart.measurementKind === 'garment' ? (activeRule.ease[fit] ?? {}) : {};

  // 童装只允许手选身高（及可选体重）查表
  const allowedDims: readonly SizeDimKey[] = chart.audience === 'child'
    ? ['height', 'weight']
    : ['chest', 'waist', 'hip', 'shoulder', 'height', 'weight', 'sleeve', 'garment_length', 'inseam', 'outseam'];

  const chartDims = allowedDims.filter(dim => chart.rows.some(row => rowDimBounds(row, dim) !== null));
  if (!chartDims.length) {
    return {
      primary: null,
      alternate: null,
      displayPrimary: null,
      displayAlternate: null,
      sizeSystem,
      confidence: 'none',
      score: null,
      fitNotes: [],
      reason: en ? 'This size chart lacks matchable dimensions; please check with store staff.' : '尺码表缺少可匹配维度，请联系店员确认',
    };
  }

  const dimWeight = (dim: SizeDimKey) => {
    if (chart.audience === 'child') return dim === 'height' ? 1.0 : 0.4;
    const configured = activeRule.weights[dim];
    return typeof configured === 'number' && configured > 0 ? configured : 0.25;
  };
  const totalChartWeight = chartDims.reduce((sum, d) => sum + dimWeight(d), 0);

  interface ScoredRow {
    index: number;
    label: string;
    score: number;
    coveredRatio: number;
    allInside: boolean;
    worstDim: SizeDimKey | null;
    worstZ: number;
    worstTight: number; // +1 偏紧（人大于码）, -1 偏松
  }

  const scored: ScoredRow[] = [];
  for (const [index, row] of chart.rows.entries()) {
    let weightedSum = 0;
    let covered = 0;
    let allInside = true;
    let worstDim: SizeDimKey | null = null;
    let worstZ = -1;
    let worstTight = 0;

    for (const dim of chartDims) {
      const rawBound = rowDimBounds(row, dim);
      const est = estimate.measurements[dim];
      if (!rawBound || !est || !Number.isFinite(est.value) || est.value <= 0) continue;

      const ease = chart.measurementKind === 'garment' ? (easeMap[dim] ?? 0) : 0;
      const lo = Math.max(1, rawBound.min - ease);
      const hi = Math.max(lo, rawBound.max - ease);
      const center = (lo + hi) / 2;
      const half = (hi - lo) / 2;
      const delta = est.value - center;
      const outside = Math.max(0, Math.abs(delta) - half);
      if (outside > 0) allInside = false;

      const denom = Math.max(est.sigma, dim === 'height' ? 2.5 : 1.8);
      const z = outside / denom;
      // 区间内仍给极微小中心偏离项，用于同在区间内时分出最贴合的码
      const innerBias = (Math.abs(delta) / Math.max(half + 2, 4)) * 0.12;
      const w = dimWeight(dim);
      weightedSum += w * (z * z + innerBias * innerBias);
      covered += w;

      if (z > worstZ || (z === worstZ && Math.abs(delta) > 0 && worstDim === null)) {
        worstZ = z;
        worstDim = dim;
        worstTight = delta > 0 ? 1 : delta < 0 ? -1 : 0;
      }
    }

    const coveredRatio = totalChartWeight > 0 ? covered / totalChartWeight : 0;
    if (coveredRatio < 0.55) continue;
    scored.push({
      index,
      label: row.label,
      score: weightedSum / covered,
      coveredRatio,
      allInside,
      worstDim,
      worstZ: Math.max(0, worstZ),
      worstTight,
    });
  }

  if (!scored.length) {
    return {
      primary: null,
      alternate: null,
      displayPrimary: null,
      displayAlternate: null,
      sizeSystem,
      confidence: 'none',
      score: null,
      fitNotes: [],
      reason: chart.audience === 'child'
        ? (en ? 'Select a child height first to look up the brand size chart.' : '请先选择儿童身高后再查看尺码建议')
        : (en ? 'Missing key body dimensions for this category; rescan or select a weight tier.' : '缺少该品类关键围度信息，请重新采集或补充体重'),
    };
  }

  scored.sort((a, b) => a.score - b.score || a.index - b.index);
  let best = scored[0];
  let second: ScoredRow | null = scored[1] ?? null;

  // 穿衣偏好调整：宽松偏好在临近跨码时优先大一码；修身偏好优先小一码
  if (second && Math.abs(second.score - best.score) <= 0.45) {
    if (fitPreference === 'loose' && second.index > best.index) {
      [best, second] = [second, best];
    } else if (fitPreference === 'slim' && second.index < best.index) {
      [best, second] = [second, best];
    }
  }

  // 若最佳码仍严重超出（例如超出超过 3.5 倍 σ），只给低置信试穿提示
  const severeOut = best.score > 12.0;
  let confidence: SizingConfidence;
  if (severeOut) {
    confidence = 'low';
  } else if (best.allInside && estimate.overallConfidence === 'high' && (!second || second.score - best.score > 0.25)) {
    confidence = 'high';
  } else if (best.score <= 1.2 && estimate.overallConfidence !== 'low') {
    confidence = 'medium';
  } else {
    confidence = 'low';
  }

  const alternate = second && (second.score - best.score <= 1.6 || !best.allInside || confidence === 'low')
    ? second.label
    : null;

  const displayPrimary = formatSizeLabel(best.label, sizeSystem);
  const displayAlternate = alternate ? formatSizeLabel(alternate, sizeSystem) : null;

  const fitNotes: string[] = [];
  if (chart.measurementKind === 'garment') {
    const fitNameZh: Record<GarmentFit, string> = { slim: '修身', regular: '常规', loose: '宽松', oversize: '大廓形' };
    const fitNameEn: Record<GarmentFit, string> = { slim: 'slim', regular: 'regular', loose: 'relaxed', oversize: 'oversized' };
    fitNotes.push(en ? `Converted from flat garment measurements with ${fitNameEn[fit]}-fit ease.` : `按成衣平铺表与${fitNameZh[fit]}版型松量换算`);
  }
  const dimLabels = en ? DIM_LABELS_EN : DIM_LABELS_ZH;
  if (best.worstDim && best.worstZ > 0.25) {
    const dimName = dimLabels[best.worstDim];
    if (best.worstTight > 0) {
      fitNotes.push(
        en
          ? (displayAlternate ? `${dimName} may feel snug; try ${displayAlternate} for extra comfort.` : `${dimName} may feel snug; verify fit in person.`)
          : (displayAlternate ? `${dimName}略偏紧，偏好舒适可试 ${displayAlternate}` : `${dimName}偏紧，建议现场试穿确认`),
      );
    } else if (best.worstTight < 0) {
      fitNotes.push(
        en
          ? (displayAlternate ? `${dimName} may feel roomy; try ${displayAlternate} for a closer fit.` : `${dimName} may feel slightly roomy.`)
          : (displayAlternate ? `${dimName}略偏松，偏好贴身可试 ${displayAlternate}` : `${dimName}略偏宽松`),
      );
    }
  } else if (displayAlternate) {
    fitNotes.push(
      en
        ? `Between ${displayPrimary} and ${displayAlternate}; try both to pick your preferred drape.`
        : `处于 ${displayPrimary} / ${displayAlternate} 临界区间，建议两码对比试穿`,
    );
  }

  const reason = severeOut
    ? (en
      ? `Outside standard chart bounds; start with ${displayPrimary}${displayAlternate ? ` / ${displayAlternate}` : ''} and check with staff.`
      : `当前估算超出该表常规区间，建议优先试穿 ${displayPrimary}${displayAlternate ? ` / ${displayAlternate}` : ''} 并咨询店员`)
    : confidence === 'high'
      ? (en
        ? `Strong match on the ${chart.brand} size chart; recommended size ${displayPrimary}.`
        : `按${chart.brand}尺码表综合匹配，推荐试穿 ${displayPrimary}`)
      : displayAlternate
        ? (en
          ? `Try ${displayPrimary} first, with ${displayAlternate} as backup.`
          : `推荐优先试穿 ${displayPrimary}，备选 ${displayAlternate}`)
        : (en
          ? `Recommended size ${displayPrimary}; confirm final fit when trying on.`
          : `推荐试穿 ${displayPrimary}，实际松紧度以现场试穿为准`);

  return {
    primary: best.label,
    alternate,
    displayPrimary,
    displayAlternate,
    sizeSystem,
    confidence,
    score: Math.round(best.score * 100) / 100,
    fitNotes,
    reason,
  };
}

/**
 * 结合顾客性别、穿搭体型偏好与尺码匹配度，从店内服饰中筛选推荐试穿清单。
 */
export function recommendGarmentsForBody(
  garments: RecommendationCandidate[],
  chartsById: Map<number, SizeChart>,
  rulesByCategoryId: Map<number, CategoryRule>,
  estimate: BodyEstimateResult,
  bodyShape: BodyShapeResult,
  fitPreference: FitPreference = 'regular',
  limit = 6,
  locale: LocaleCode = 'zh',
): RankedGarmentRecommendation[] {
  const en = locale === 'en';
  const results: RankedGarmentRecommendation[] = [];
  for (const garment of garments) {
    if (garment.gender === 'kid') continue;
    if (garment.gender !== estimate.gender) continue;

    const chart = garment.sizeChartId !== null ? chartsById.get(garment.sizeChartId) : null;
    const rule = rulesByCategoryId.get(garment.categoryId);
    const sizeMatch = chart ? matchGarmentSize(chart, rule, estimate, fitPreference, locale) : null;

    let affinity = 0;
    if (rule && bodyShape.preferredGroups.includes(rule.garmentGroup)) affinity += 2.0;
    if (chart && chart.fit && bodyShape.preferredFits.includes(chart.fit)) affinity += 1.5;
    if (sizeMatch?.primary) {
      affinity += sizeMatch.confidence === 'high' ? 3.5 : sizeMatch.confidence === 'medium' ? 2.5 : 1.2;
      if (sizeMatch.score !== null) affinity -= Math.min(2.0, sizeMatch.score * 0.25);
    }

    const dispPrim = sizeMatch?.displayPrimary || sizeMatch?.primary || null;
    const dispAlt = sizeMatch?.displayAlternate || sizeMatch?.alternate || null;
    const badgeText = dispPrim
      ? (en ? `Rec. ${dispPrim}${dispAlt ? ` / ${dispAlt}` : ''}` : `推荐 ${dispPrim}${dispAlt ? ` / ${dispAlt}` : ''}`)
      : (en ? 'No Brand Size Chart' : '暂无品牌尺码表');
    const matchHint = sizeMatch?.fitNotes[0] ?? sizeMatch?.reason ?? (en ? `Matches ${bodyShape.shapeLabel} styling` : `契合${bodyShape.shapeLabel}穿搭建议`);

    results.push({ garment, sizeMatch, affinityScore: Math.round(affinity * 100) / 100, badgeText, matchHint });
  }
  results.sort((a, b) => b.affinityScore - a.affinityScore || a.garment.id - b.garment.id);
  return results.slice(0, limit);
}
