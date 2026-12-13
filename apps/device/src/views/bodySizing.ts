import type { SizeChart } from '../../../../packages/shared/src/consumer.ts';
import type { VisualProfile } from '../../../../packages/shared/src/bodySizingEngine.ts';

export interface Profile { bodyPixels: number; chest: number; waist: number; hip: number; shoulderRatio: number }
export interface Measurements { height: number; chest: number; waist: number; hip: number }
export interface Point { x: number; y: number; visibility?: number }
export interface SteadyPose {
  startedAt: number | null; lastAt: number; remaining: number; ready: boolean; anchors: Point[]; hint: string;
}
export type FramingMode = 'full' | 'knee_up' | 'hip_up';
export interface QuickPoseState {
  startedAt: number | null;
  lastAt: number;
  progress: number;
  ready: boolean;
  anchors: Point[];
  hint: string;
  aligned: boolean;
  framing: FramingMode | null;
}

const CORE_IDS = [0, 11, 12, 23, 24, 27, 28, 31, 32] as const;
const UPPER_CORE_IDS = [0, 11, 12, 23, 24] as const;

function pointVisible(p: Point | undefined, minVis = 0.5, maxY = 0.985): boolean {
  return Boolean(
    p
    && Number.isFinite(p.x) && Number.isFinite(p.y)
    && (p.visibility ?? 0) >= minVis
    && p.x >= 0.02 && p.x <= 0.98
    && p.y >= 0.01 && p.y <= maxY,
  );
}

/**
 * 识别当前人像构图层次：
 * full（全身至脚踝入镜）/ knee_up（头到膝盖入镜，适合竖屏广告机 1.5~2.5m 自然站位）/ hip_up（头到胯部入镜）。
 */
export function detectFramingMode(points: Point[], maskBottomNorm?: number): FramingMode | null {
  if (points.length < 33) return null;
  if (UPPER_CORE_IDS.some(id => !pointVisible(points[id], 0.5, 0.94))) return null;
  const anklesOk = pointVisible(points[27], 0.5, 0.985)
    && pointVisible(points[28], 0.5, 0.985)
    && (maskBottomNorm === undefined || maskBottomNorm <= 0.995);
  if (anklesOk) return 'full';
  const kneesOk = pointVisible(points[25], 0.5, 0.985) && pointVisible(points[26], 0.5, 0.985);
  if (kneesOk) return 'knee_up';
  if (Math.max(points[23].y, points[24].y) <= 0.88) return 'hip_up';
  return null;
}

export function steadyPose(previous: SteadyPose | null, points: Point[], now: number,
  view: 'front' | 'side', width: number, height: number, frontRatio?: number): SteadyPose {
  const reset = (hint: string): SteadyPose => ({ startedAt: null, lastAt: now, remaining: 5, ready: false, anchors: [], hint });
  if (points.length < 33 || CORE_IDS.some(id => {
    const p = points[id];
    return !Number.isFinite(p.x) || !Number.isFinite(p.y) || (p.visibility ?? 0) < .7 ||
      p.x < .03 || p.x > .97 || p.y < .02 || p.y > .98;
  })) return reset('请让头部和双脚完整入镜');
  const bodyHeight = (Math.max(points[31].y, points[32].y) - points[0].y) * height;
  if (bodyHeight < height * .55 || Math.abs(points[11].y - points[12].y) > .055)
    return reset('请站直，调整距离');
  const ratio = Math.abs(points[11].x - points[12].x) * width / bodyHeight;
  if (view === 'front' ? ratio < .12 : !frontRatio || ratio > frontRatio * .65)
    return reset(view === 'front' ? '请正对摄像头' : '请转身侧对摄像头');
  const anchors = CORE_IDS.map(id => ({ ...points[id] }));
  const moved = !previous?.anchors.length || now < previous.lastAt || now - previous.lastAt > 1000 || anchors.some((p, i) =>
    Math.hypot(p.x - previous.anchors[i].x, p.y - previous.anchors[i].y) > .025);
  const startedAt = moved || previous?.startedAt === null ? now : previous!.startedAt;
  const elapsed = Math.max(0, now - startedAt);
  return { startedAt, lastAt: now, remaining: Math.max(0, Math.ceil((5000 - elapsed) / 1000)), ready: elapsed >= 5000,
    anchors: moved ? anchors : previous!.anchors, hint: '保持站稳' };
}

/**
 * 1.5 秒多帧引导站稳检测：适配竖屏广告机自然站位，拍到头、肩、腰、臀/膝即可稳定识别，无需强退至 4 米露双脚。
 */
export function quickHoldPose(
  previous: QuickPoseState | null,
  points: Point[],
  now: number,
  view: 'front' | 'side',
  width: number,
  height: number,
  holdMs = 1500,
  frontRatio?: number,
): QuickPoseState {
  const reset = (hint: string, framing: FramingMode | null = null): QuickPoseState => ({
    startedAt: null, lastAt: now, progress: 0, ready: false, anchors: [], hint, aligned: false, framing,
  });
  const framing = detectFramingMode(points);
  if (!framing) return reset('请站在屏幕前 1.5 至 2.5 米，让头、肩、腰、臀完整入镜');

  const shouldersY = (points[11].y + points[12].y) / 2;
  const hipsY = (points[23].y + points[24].y) / 2;
  const torsoNorm = hipsY - shouldersY;
  if (torsoNorm < 0.11) return reset('请向前靠近一点，让上半身更清晰', framing);
  if (torsoNorm > 0.48) return reset('请向后退半步，让头到胯部完整入镜', framing);
  if (points[0].y < 0.04) return reset('请稍微后退半步，留出头顶边距', framing);
  if (Math.abs(points[11].y - points[12].y) > 0.08) return reset('请双肩自然放松站直', framing);

  let estBodyHeight: number;
  if (framing === 'full') {
    estBodyHeight = ((Math.max(points[27].y, points[28].y) - points[0].y) / 0.87) * height;
  } else if (framing === 'knee_up') {
    estBodyHeight = ((Math.max(points[25].y, points[26].y) - points[0].y) / 0.65) * height;
  } else {
    estBodyHeight = ((hipsY - points[0].y) / 0.42) * height;
  }
  if (!Number.isFinite(estBodyHeight) || estBodyHeight < height * 0.30) {
    return reset('请向前靠近一点，让身体在画面中更清晰', framing);
  }

  const ratio = Math.abs(points[11].x - points[12].x) * width / estBodyHeight;
  if (view === 'front' ? ratio < 0.095 : !frontRatio || ratio > frontRatio * 0.72) {
    return reset(view === 'front' ? '请正对屏幕站立，双臂自然垂放' : '请转身 90 度侧对屏幕站立', framing);
  }
  const anchors = UPPER_CORE_IDS.map(id => ({ ...points[id] }));
  const moved = !previous?.anchors.length || previous.anchors.length !== anchors.length
    || now < previous.lastAt || now - previous.lastAt > 1400 || anchors.some((p, i) =>
      Math.hypot(p.x - previous.anchors[i].x, p.y - previous.anchors[i].y) > 0.04);
  const startedAt = moved || previous?.startedAt === null ? now : previous!.startedAt;
  const elapsed = Math.max(0, now - startedAt);
  const progress = Math.min(1, elapsed / holdMs);
  return {
    startedAt,
    lastAt: now,
    progress,
    ready: elapsed >= holdMs,
    anchors: moved ? anchors : previous!.anchors,
    hint: progress >= 1 ? '采集完成' : '已识别到位，保持站稳…',
    aligned: true,
    framing,
  };
}

function median(values: number[]): number {
  if (!values.length) throw new Error('无有效采样帧');
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function rowSpanAt(mask: Float32Array, width: number, height: number, y: number, cx: number): number | null {
  if (y < 0 || y >= height) return null;
  if (mask[y * width + cx] < 0.5) return null;
  let left = cx, right = cx;
  while (left > 0 && mask[y * width + left - 1] > 0.5) left--;
  while (right < width - 1 && mask[y * width + right + 1] > 0.5) right++;
  if (left === 0 || right === width - 1) return null;
  return right - left;
}

/**
 * 局部极值躯干切片提取：支持全身（full）、膝上（knee_up）和胯上（hip_up）三种自然站位构图。
 * 胸/腰/臀宽全部来自上半身与髋部实测，未拍到脚时按人体标准比例（头至膝 0.715 / 头至髋 0.485）反推等效全身像素尺度。
 */
export function extractVisualFrame(
  mask: Float32Array,
  width: number,
  height: number,
  points: Point[],
  options: { allowTorsoFallback?: boolean } = {},
): VisualProfile {
  if (points.length < 33 || mask.length !== width * height) throw new Error('未识别到完整人体，请重拍');
  let top = height, bottom = 0;
  for (let y = 0; y < height; y++) {
    let count = 0;
    for (let x = 0; x < width; x++) if (mask[y * width + x] > 0.5) count++;
    if (count >= 4) { top = Math.min(top, y); bottom = y; }
  }
  if (bottom <= top) throw new Error('未检测到人像轮廓，请站到屏幕前');

  const framing = detectFramingMode(points, bottom / height);
  if (!framing) {
    throw new Error('请站在屏幕前 1.5 至 2.5 米，让头、肩、腰、臀完整入镜');
  }
  if (top < height * 0.005) {
    throw new Error('请稍微后退半步，留出头顶边距');
  }

  const shouldersY = (points[11].y + points[12].y) / 2;
  const hipsY = (points[23].y + points[24].y) / 2;
  const kneesY = (points[25].y + points[26].y) / 2;
  const anklesY = (points[27].y + points[28].y) / 2;
  if (hipsY - shouldersY < 0.11) throw new Error('请正对屏幕自然站直');

  let bodyPixels: number;
  let headYNorm: number;
  let footYNorm: number;
  let legPixels: number;
  if (framing === 'full') {
    bodyPixels = bottom - top;
    headYNorm = top / height;
    footYNorm = bottom / height;
    legPixels = Math.max(1, (anklesY - hipsY) * height);
  } else if (framing === 'knee_up') {
    const headToKneePx = Math.max(1, kneesY * height - top);
    bodyPixels = headToKneePx / 0.715;
    headYNorm = top / height;
    footYNorm = Math.min(1.85, (top + bodyPixels) / height);
    legPixels = Math.max(1, ((kneesY - hipsY) * height) / 0.52);
  } else {
    const headToHipPx = Math.max(1, hipsY * height - top);
    bodyPixels = headToHipPx / 0.485;
    headYNorm = top / height;
    footYNorm = Math.min(1.85, (top + bodyPixels) / height);
    legPixels = Math.max(1, bodyPixels * 0.46);
  }

  if (!Number.isFinite(bodyPixels) || bodyPixels < height * 0.30 || bodyPixels > height * 1.75) {
    throw new Error('人体过小或过近，请调整站位至 1.5 至 2.5 米后重试');
  }

  const centerX = Math.max(1, Math.min(width - 2, Math.round(((points[23].x + points[24].x) / 2) * width)));
  const torsoSpan = (hipsY - shouldersY) * height;
  const shoulderPx = Math.hypot((points[11].x - points[12].x) * width, (points[11].y - points[12].y) * height);
  const shoulderSlopeDeg = Math.atan2((points[12].y - points[11].y) * height, Math.abs(points[12].x - points[11].x) * width) * (180 / Math.PI);

  function sampleZone(fromFrac: number, toFrac: number, mode: 'median' | 'min' | 'max', fallbackPx: number): number {
    const yStart = Math.max(top + 2, Math.round(shouldersY * height + torsoSpan * fromFrac));
    const yEnd = Math.min(height - 2, bottom - 1, Math.round(shouldersY * height + torsoSpan * toFrac));
    const values: number[] = [];
    for (let y = yStart; y <= yEnd; y += 2) {
      const s = rowSpanAt(mask, width, height, y, centerX);
      if (s !== null && s >= bodyPixels * 0.045 && s <= bodyPixels * 0.48) values.push(s);
    }
    if (!values.length) {
      if (options.allowTorsoFallback && fallbackPx > 0) return fallbackPx;
      throw new Error('轮廓不够清晰，请自然分开双臂后重试');
    }
    values.sort((a, b) => a - b);
    if (mode === 'min') return values[Math.min(values.length - 1, Math.floor(values.length * 0.2))];
    if (mode === 'max') return values[Math.max(0, Math.floor(values.length * 0.85))];
    return values[Math.floor(values.length / 2)];
  }

  const chestPx = sampleZone(0.26, 0.42, 'median', shoulderPx * 0.88);
  const waistPx = sampleZone(0.60, 0.82, 'min', shoulderPx * 0.74);
  const hipPx = sampleZone(0.92, 1.14, 'max', shoulderPx * 0.92);

  return {
    bodyPixels,
    chestPx,
    waistPx,
    hipPx,
    shoulderPx,
    shoulderRatio: Math.abs(points[11].x - points[12].x) * width / bodyPixels,
    headYNorm,
    footYNorm,
    torsoPixels: Math.max(1, torsoSpan),
    legPixels,
    shoulderSlopeDeg: Math.round(shoulderSlopeDeg * 10) / 10,
    frameCount: 1,
  };
}

/**
 * 聚合多帧视觉采样（中位数），滤除单帧分割掩码边缘抖动。
 */
export function aggregateVisualFrames(frames: VisualProfile[]): VisualProfile {
  if (!frames.length) throw new Error('尚未采集到有效姿态帧');
  return {
    bodyPixels: median(frames.map(f => f.bodyPixels)),
    chestPx: median(frames.map(f => f.chestPx)),
    waistPx: median(frames.map(f => f.waistPx)),
    hipPx: median(frames.map(f => f.hipPx)),
    shoulderPx: median(frames.map(f => f.shoulderPx)),
    shoulderRatio: median(frames.map(f => f.shoulderRatio)),
    headYNorm: median(frames.map(f => f.headYNorm)),
    footYNorm: median(frames.map(f => f.footYNorm)),
    torsoPixels: median(frames.map(f => f.torsoPixels)),
    legPixels: median(frames.map(f => f.legPixels)),
    shoulderSlopeDeg: median(frames.map(f => f.shoulderSlopeDeg)),
    frameCount: frames.length,
  };
}

export function profileFromMask(mask: Float32Array, width: number, height: number, points: Point[]): Profile {
  if (points.length < 33 || mask.length !== width * height) throw new Error('未识别到完整人体，请重拍');
  for (const id of CORE_IDS) {
    const p = points[id];
    if ((p.visibility ?? 0) < .7 || p.x < .03 || p.x > .97 || p.y < .02 || p.y > .98)
      throw new Error('请让头部和双脚完整入镜，保持身体无遮挡');
  }
  let top = height, bottom = 0;
  for (let y = 0; y < height; y++) {
    let count = 0;
    for (let x = 0; x < width; x++) if (mask[y * width + x] > .7) count++;
    if (count >= 4) { top = Math.min(top, y); bottom = y; }
  }
  const bodyPixels = bottom - top;
  if (bodyPixels < height * .55 || top < height * .015 || bottom > height * .985)
    throw new Error('人体过小或超出画面，请调整距离后重拍');
  const shoulders = (points[11].y + points[12].y) / 2;
  const hips = (points[23].y + points[24].y) / 2;
  if (hips - shoulders < .12 || Math.abs(points[11].y - points[12].y) > .055)
    throw new Error('请保持站直，摄像头与地面垂直');
  const center = (points[23].x + points[24].x) / 2;
  function span(fraction: number) {
    const y = Math.round((shoulders + (hips - shoulders) * fraction) * height);
    const cx = Math.max(1, Math.min(width - 2, Math.round(center * width)));
    const spans: number[] = [];
    for (let yy = Math.max(0, y - 2); yy <= Math.min(height - 1, y + 2); yy++) {
      if (mask[yy * width + cx] < .7) throw new Error('躯干被遮挡，请重拍');
      let left = cx, right = cx;
      while (left > 0 && mask[yy * width + left - 1] > .7) left--;
      while (right < width - 1 && mask[yy * width + right + 1] > .7) right++;
      if (left === 0 || right === width - 1) throw new Error('人体轮廓超出画面，请重拍');
      spans.push(right - left);
    }
    spans.sort((a, b) => a - b);
    const value = spans[Math.floor(spans.length / 2)];
    if (value < bodyPixels * .06 || value > bodyPixels * .4) throw new Error('轮廓质量不足，请分开手臂并重拍');
    return value;
  }
  return { bodyPixels, chest: span(.35), waist: span(.75), hip: span(1),
    shoulderRatio: Math.abs(points[11].x - points[12].x) * width / bodyPixels };
}

export function estimateBody(front: Profile, side: Profile, height: number): Measurements {
  if (!Number.isFinite(height) || height < 80 || height > 220) throw new Error('请填写80至220厘米的身高');
  if (front.shoulderRatio < .12 || side.shoulderRatio > front.shoulderRatio * .65)
    throw new Error('正侧面角度不足，请分别正对和侧对摄像头重拍');
  const circumference = (key: 'chest' | 'waist' | 'hip') => {
    const a = front[key] * height / front.bodyPixels / 2;
    const b = side[key] * height / side.bodyPixels / 2;
    return Math.round(Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b))));
  };
  return { height, chest: circumference('chest'), waist: circumference('waist'), hip: circumference('hip') };
}

export function matchSize(chart: SizeChart, input: Partial<Measurements>) {
  const keys = ['height', 'chest', 'waist', 'hip'] as const;
  if (!chart.enabled || !chart.rows.length) return { labels: [], reason: '暂无启用的品牌尺码表' };
  const required = keys.filter(key => chart.rows.some(row => row[key] !== null));
  if (required.some(key => !Number.isFinite(input[key]) || (input[key] ?? 0) <= 0))
    return { labels: [], reason: '围度资料不完整，请补充该尺码表需要的测量值' };
  const labels = chart.rows.filter(row => required.every(key => {
    const bound = row[key], value = input[key];
    return bound !== null && value !== undefined && value >= bound.min && value <= bound.max;
  })).map(row => row.label);
  return { labels, reason: labels.length === 1 ? '按该品牌身体尺码表匹配，实际松量请试穿确认' :
    labels.length > 1 ? '处于跨码区间，请结合版型试穿确认' : '各围度未同时落入一个尺码，请联系店员确认' };
}
