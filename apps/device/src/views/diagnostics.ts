import type { TryonDiagnosticSample } from './xmaxSession.ts';

type DiagnosticSnapshot = Partial<Record<TryonDiagnosticSample['kind'], {
  sample: TryonDiagnosticSample['sample'];
  count: number;
}>>;
interface DiagnosticTarget {
  shanshangDiagnostics?: () => DiagnosticSnapshot;
}
declare global {
  interface Window {
    shanshangDiagnostics?: () => DiagnosticSnapshot;
  }
}

export function createLocalDiagnostics(enabled: boolean, target: DiagnosticTarget) {
  if (!enabled) return undefined;
  let active = true;
  const snapshot: DiagnosticSnapshot = {};
  const read = () => structuredClone(snapshot);
  target.shanshangDiagnostics = read;
  return {
    onDiagnostic(event: TryonDiagnosticSample) {
      if (active) snapshot[event.kind] = { sample: event.sample, count: event.count };
    },
    dispose() {
      active = false;
      if (target.shanshangDiagnostics === read) delete target.shanshangDiagnostics;
    },
  };
}

export type PlaybackPhase = 'camera' | 'credential' | 'sdk_prepare' | 'reference'
  | 'generation' | 'result' | 'switching' | 'preview' | 'recording_prepare';
export interface PlaybackIssue {
  errorCode: string;
  reasonCode: string;
  failureStage: string;
}
interface PlaybackSample {
  now: number;
  visible: boolean;
  phase: PlaybackPhase;
  localFrames: number;
  resultFrames: number;
  resultVisible: boolean;
  trackState: 'pending' | 'live' | 'muted' | 'ended';
}
interface FrameProgress {
  frames: number;
  changedAt: number;
  seenFrame: boolean;
  reported: boolean;
  phase: PlaybackPhase;
}
const gapCode = (ms: number) => ms >= 10_000 ? 'GAP_OVER_10S'
  : ms >= 6000 ? 'GAP_6_TO_10S' : ms >= 3000 ? 'GAP_3_TO_6S' : 'GAP_1_TO_3S';

/** 保留短于心跳间隔的停帧事件，不根据单次SDK平均帧率推断摄像头状态。 */
export function createPlaybackTracker(scene: 'tryon' | 'character', report: (issue: PlaybackIssue) => void) {
  let lastAt: number | undefined, phase: PlaybackPhase | undefined, phaseAt = 0;
  let local: FrameProgress | undefined, result: FrameProgress | undefined;
  let phaseReported = false, phaseInterrupted = false;
  const emit = (code: string, reason: string, current: PlaybackPhase) => report({
    errorCode: code, reasonCode: reason, failureStage: `${scene}_${current}`,
  });
  function progress(previous: FrameProgress | undefined, frames: number, sample: PlaybackSample, remote: boolean) {
    if (!previous) return { frames, changedAt: sample.now, seenFrame: frames > 0,
      reported: false, phase: sample.phase };
    const gap = sample.now - previous.changedAt;
    if (frames !== previous.frames) {
      if (previous.reported) emit(remote ? 'RESULT_VIDEO_RECOVERED' : 'CAMERA_PREVIEW_RECOVERED',
        gapCode(gap), previous.phase);
      return { frames, changedAt: sample.now, seenFrame: frames > 0, reported: false, phase: sample.phase };
    }
    if (gap >= 1500 && !previous.reported) {
      emit(remote ? 'RESULT_VIDEO_STALLED'
        : previous.seenFrame ? 'CAMERA_PREVIEW_STALLED' : 'CAMERA_FIRST_FRAME_SLOW',
      remote ? 'NO_NEW_FRAMES' : `TRACK_${sample.trackState.toUpperCase()}`, sample.phase);
      previous.reported = true;
      previous.phase = sample.phase;
      phaseInterrupted = true;
    }
    return previous;
  }
  return {
    sample(sample: PlaybackSample) {
      if (!sample.visible) {
        lastAt = undefined; phase = undefined; local = result = undefined;
        return;
      }
      if (phase !== sample.phase) {
        phase = sample.phase; phaseAt = sample.now; phaseReported = phaseInterrupted = false;
      }
      const blocked = lastAt !== undefined && sample.now - lastAt - 250 >= 1000;
      const delay = lastAt === undefined ? 0 : sample.now - lastAt - 250;
      lastAt = sample.now;
      if (blocked) {
        emit('UI_THREAD_STALLED', gapCode(delay), sample.phase);
        local = result = undefined;
        phaseInterrupted = true;
        return;
      }
      local = sample.resultVisible ? undefined : progress(local, sample.localFrames, sample, false);
      result = sample.resultVisible ? progress(result, sample.resultFrames, sample, true) : undefined;
      if (!phaseReported && !phaseInterrupted && sample.now - phaseAt >= 5000
        && !['result', 'preview', 'camera'].includes(sample.phase)) {
        emit('VIDEO_STAGE_SLOW', 'WAIT_OVER_5S', sample.phase);
        phaseReported = true;
      }
    },
  };
}

/** 只读取已有video帧计数，不复制画面、不改变摄像头参数。 */
export function observePlayback(options: {
  scene: 'tryon' | 'character';
  local: HTMLVideoElement;
  output: HTMLElement;
  resultVisible(): boolean;
}, report: (issue: PlaybackIssue) => void) {
  const tracker = createPlaybackTracker(options.scene, report);
  let phase: PlaybackPhase = 'camera', closed = false;
  const frameCount = (video: HTMLVideoElement | null) => {
    if (!video) return 0;
    const quality = video.getVideoPlaybackQuality();
    return quality.totalVideoFrames - quality.droppedVideoFrames;
  };
  function sample() {
    if (closed) return;
    const track = options.local.srcObject instanceof MediaStream
      ? options.local.srcObject.getVideoTracks()[0] : undefined;
    tracker.sample({
      now: performance.now(), visible: document.visibilityState === 'visible', phase,
      localFrames: frameCount(options.local),
      resultFrames: frameCount(options.output.querySelector('video')),
      resultVisible: options.resultVisible(),
      trackState: !track ? 'pending' : track.readyState === 'ended' ? 'ended' : track.muted ? 'muted' : 'live',
    });
  }
  const timer = window.setInterval(sample, 250);
  document.addEventListener('visibilitychange', sample);
  sample();
  return {
    phase(value: PlaybackPhase) { phase = value; },
    dispose() {
      closed = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', sample);
    },
  };
}
