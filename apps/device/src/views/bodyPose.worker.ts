/// <reference lib="webworker" />
import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import { extractVisualFrame } from './bodySizing.ts';
import type { VisualProfile } from '../../../../packages/shared/src/bodySizingEngine.ts';

type ModelTier = 'full' | 'lite';
const SLOW_FRAME_MS = 2500;
const SLOW_STREAK_LIMIT = 2;

let detectorPromise: Promise<{ model: PoseLandmarker; tier: ModelTier }> | null = null;
let preferredTier: ModelTier = 'full';
let slowStreak = 0;

async function createDetector(base: string, tier: ModelTier): Promise<{ model: PoseLandmarker; tier: ModelTier }> {
  const files = await FilesetResolver.forVisionTasks(base, true);
  const taskName = tier === 'full' ? 'pose_landmarker_full.task' : 'pose_landmarker_lite.task';
  const model = await PoseLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: `${base}/${taskName}`, delegate: 'CPU' },
    runningMode: 'IMAGE',
    numPoses: 2,
    outputSegmentationMasks: true,
  });
  return { model, tier };
}

async function getDetector(base: string): Promise<{ model: PoseLandmarker; tier: ModelTier }> {
  if (!detectorPromise) {
    detectorPromise = (async () => {
      if (preferredTier === 'full') {
        try {
          return await createDetector(base, 'full');
        } catch (err) {
          console.warn('[sizing-worker] pose_landmarker_full 初始化失败，自动回落 lite 模型', err);
          preferredTier = 'lite';
        }
      }
      return await createDetector(base, 'lite');
    })().catch(err => {
      detectorPromise = null;
      throw err;
    });
  }
  return detectorPromise;
}

self.onmessage = async (event: MessageEvent<{ bitmap: ImageBitmap; base: string; id: number; capture: boolean; allowTorsoFallback?: boolean }>) => {
  const { bitmap, base, id, capture, allowTorsoFallback } = event.data;
  let initFailed = false;
  try {
    let loaded: { model: PoseLandmarker; tier: ModelTier };
    try {
      loaded = await getDetector(base);
    } catch (err) {
      initFailed = true;
      throw err;
    }
    const t0 = performance.now();
    const result = loaded.model.detect(bitmap);
    const elapsedMs = Math.round(performance.now() - t0);

    // 若低配广告机 CPU 跑 full 持续超时，显式记录日志并切换至 lite 模型
    if (loaded.tier === 'full' && elapsedMs > SLOW_FRAME_MS) {
      slowStreak += 1;
      if (slowStreak >= SLOW_STREAK_LIMIT) {
        console.warn(`[sizing-worker] full 模型连续耗时 ${elapsedMs}ms，切换至 lite 模型保证流畅度`);
        preferredTier = 'lite';
        slowStreak = 0;
        const prev = loaded.model;
        detectorPromise = null;
        try { prev.close(); } catch { /* ignore */ }
      }
    } else {
      slowStreak = 0;
    }

    try {
      if (!result.landmarks.length || !result.segmentationMasks?.length) {
        throw new Error('请站在屏幕前 1.5 至 2.5 米，正对镜头');
      }
      // 店内背景可能偶有行人路过：自动锁定前景躯干占比最大的人像，仅当两人同处近景且尺寸接近时提示单人站立
      let bestIdx = 0;
      const spans = result.landmarks.map(pts => {
        if (pts.length < 25) return 0;
        const shY = (pts[11].y + pts[12].y) / 2;
        const hpY = (pts[23].y + pts[24].y) / 2;
        return Math.max(0, hpY - shY);
      });
      for (let i = 1; i < spans.length; i += 1) {
        if (spans[i] > spans[bestIdx]) bestIdx = i;
      }
      const primarySpan = spans[bestIdx];
      const secondSpan = spans.filter((_, idx) => idx !== bestIdx).reduce((m, v) => Math.max(m, v), 0);
      if (result.landmarks.length > 1 && primarySpan > 0 && secondSpan >= primarySpan * 0.72) {
        throw new Error('画面中有多位近景人员，请单人站到屏幕前');
      }
      const mask = result.segmentationMasks[bestIdx] ?? result.segmentationMasks[0];
      const points = result.landmarks[bestIdx];
      let visualFrame: VisualProfile | undefined;
      let frameError: string | undefined;
      if (capture && mask) {
        try {
          visualFrame = extractVisualFrame(mask.getAsFloat32Array(), mask.width, mask.height, points, {
            allowTorsoFallback: Boolean(allowTorsoFallback),
          });
        } catch (err) {
          frameError = err instanceof Error ? err.message : undefined;
        }
      }
      self.postMessage({ id, points, visualFrame, frameError, modelTier: loaded.tier, elapsedMs });
    } finally {
      result.close();
    }
  } catch (error) {
    self.postMessage({
      id,
      error: error instanceof Error ? error.message : '人体识别失败，请重拍',
      initFailed,
    });
  } finally {
    bitmap.close();
  }
};
