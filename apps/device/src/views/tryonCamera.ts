import { waitForVideoFrame } from './videoFrame.ts';
import { readCameraPreferences } from './cameraPreferences.ts';

// 原生采集请求不能取消；返回重进时须等旧请求完成并释放迟到流。
let opening: Promise<void> = Promise.resolve();
const CAMERA_OPEN_TIMEOUT_MS = 10_000;
const CAMERA_QUEUE_WAIT_MS = 12_000;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string, onLate?: (value: T) => void): Promise<T> {
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new Error(message));
    }, ms);
    promise.then(
      value => {
        clearTimeout(timer);
        if (timedOut) {
          onLate?.(value);
          return;
        }
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        if (!timedOut) reject(error);
      },
    );
  });
}

function stopTracks(s: MediaStream | null | undefined) {
  s?.getTracks().forEach(track => track.stop());
}

function cameraError(error: unknown, stage: 'camera_capture' | 'camera_preview') {
  const name = error instanceof DOMException && [
    'AbortError', 'NotReadableError', 'TrackStartError', 'NotAllowedError', 'PermissionDeniedError',
    'SecurityError', 'NotFoundError', 'DevicesNotFoundError', 'OverconstrainedError', 'ConstraintNotSatisfiedError',
  ].includes(error.name) ? error.name : 'Error';
  const message = error instanceof Error ? error.message : '';
  let code = stage === 'camera_preview' ? 'CAMERA_PREVIEW_FAILED' : 'CAMERA_START_FAILED';
  let text = stage === 'camera_preview' ? '摄像头未输出可显示画面，请返回后重试。'
    : '摄像头暂时无法启动，请返回后重试；若持续失败，请工作人员检查摄像头连接和占用情况。';
  if (/Timeout starting video source/i.test(message)) {
    code = 'CAMERA_START_TIMEOUT';
    text = '摄像头启动超时，请返回后重试；若持续失败，请工作人员检查摄像头连接和驱动。';
  } else if (['NotAllowedError', 'PermissionDeniedError', 'SecurityError'].includes(name)) {
    code = 'CAMERA_PERMISSION_DENIED';
    text = '摄像头已关闭或没有权限，请工作人员在“设置 → 摄像头”中开启。';
  } else if (['NotFoundError', 'DevicesNotFoundError'].includes(name)) {
    code = 'CAMERA_NOT_FOUND';
    text = '没有找到摄像头，请联系工作人员检查摄像头连接。';
  }
  return Object.assign(new Error(text, { cause: error }), { code, retryable: false,
    details: { failure_stage: stage, reason_code: name } });
}

export interface TryonStream {
  width: number;
  height: number;
  fps: number;
  maxKbps?: number;
  contentHint: 'detail';
}

/** 默认降低采集与传输负载；明确的设备规格仍可覆盖。 */
export function tryonStream(value: unknown): TryonStream {
  let width = 720, height = 1280;
  if (value !== null && typeof value === 'object') {
    if ('width' in value && typeof value.width === 'number' && Number.isInteger(value.width)
      && value.width >= 320 && value.width <= 4096
      && 'height' in value && typeof value.height === 'number' && Number.isInteger(value.height)
      && value.height >= 320 && value.height <= 7680) {
      width = value.width;
      height = value.height;
    }
    if ('maxKbps' in value && typeof value.maxKbps === 'number'
      && Number.isInteger(value.maxKbps) && value.maxKbps > 0 && value.maxKbps !== 1200) {
      return {
        width, height, fps: 24, maxKbps: value.maxKbps, contentHint: 'detail',
      };
    }
  }
  return { width, height, fps: 24, maxKbps: 3000, contentHint: 'detail' };
}

/** 本地流由页面持有，SDK 只持有复制轨道，结束生成不会关闭原始预览。 */
export function createTryonCamera(container: HTMLElement) {
  const video = document.createElement('video');
  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('aria-label', '原始摄像头');
  container.append(video);
  let stream: MediaStream | null = null;
  let pending: Promise<MediaStream> | null = null;
  let disposed = false;
  const lifetime = new AbortController();

  async function acquire(setting: TryonStream, requestZoom = false): Promise<MediaStream> {
    if (disposed) throw new Error('摄像头页面已关闭');
    if (typeof navigator.mediaDevices?.getUserMedia !== 'function') {
      throw Object.assign(new Error(window.isSecureContext
        ? '当前浏览器不支持摄像头采集，请使用设备客户端或更新浏览器。'
        : '当前HTTP网页无法使用摄像头，请使用HTTPS地址或设备客户端。'),
      { code: 'CAMERA_UNAVAILABLE', retryable: false });
    }
    if (pending) return pending;
    if (stream?.getVideoTracks().some(track => track.readyState === 'live')) {
      try {
        await withTimeout(video.play(), CAMERA_OPEN_TIMEOUT_MS, '摄像头预览启动超时');
      } catch (error) {
        if (disposed) throw new Error('摄像头页面已关闭');
        throw cameraError(error, 'camera_preview');
      }
      if (disposed) throw new Error('摄像头页面已关闭');
      return stream;
    }
    let failureStage: 'camera_capture' | 'camera_preview' = 'camera_capture';
    let queueTimer: ReturnType<typeof setTimeout> | null = null;
    const queueReady = Promise.race([
      opening,
      new Promise<void>(resolve => {
        queueTimer = setTimeout(resolve, CAMERA_QUEUE_WAIT_MS);
      }),
    ]).finally(() => {
      if (queueTimer !== null) {
        clearTimeout(queueTimer);
        queueTimer = null;
      }
    });
    const getUserMediaTimed = (c: MediaStreamConstraints) =>
      withTimeout(navigator.mediaDevices.getUserMedia(c), CAMERA_OPEN_TIMEOUT_MS, 'Timeout starting video source', stopTracks);
    pending = queueReady.then(async () => {
      if (disposed) throw new Error('摄像头页面已关闭');
      const preferences = readCameraPreferences();
      const videoConstraints: MediaTrackConstraints & { zoom?: boolean } = {
        facingMode: 'user', width: { ideal: setting.width },
        height: { ideal: setting.height }, frameRate: { ideal: setting.fps },
        advanced: [preferences],
      };
      if (requestZoom) videoConstraints.zoom = true;
      const constraints = { audio: false, video: videoConstraints };
      const retryableConstraintErrors = ['OverconstrainedError', 'ConstraintNotSatisfiedError', 'NotReadableError', 'TrackStartError', 'AbortError'];
      let acquired: MediaStream;
      try {
        acquired = await getUserMediaTimed(constraints);
      } catch (error) {
        let fallbackError: unknown = error;
        let triedZoomFallback = false;
        if (error instanceof DOMException && ['NotAllowedError', 'PermissionDeniedError'].includes(error.name)
          && (requestZoom || preferences.zoom !== undefined)) {
          if (disposed) throw error;
          // 变焦授权与普通相机授权不同；旧客户端拒绝变焦时仍保留普通镜像。
          console.warn('[camera] 变焦权限不可用，使用普通摄像头预览');
          const focus = { ...preferences };
          delete focus.zoom;
          const fallback = { ...videoConstraints, advanced: [focus] };
          delete fallback.zoom;
          triedZoomFallback = true;
          try {
            acquired = await getUserMediaTimed({ audio: false, video: fallback });
            fallbackError = null;
          } catch (secondError) {
            fallbackError = secondError;
          }
        }
        if (fallbackError !== null) {
          if (!(fallbackError instanceof DOMException) || !retryableConstraintErrors.includes(fallbackError.name)) {
            throw fallbackError;
          }
          if (disposed) throw fallbackError;
          console.warn(triedZoomFallback ? '[camera] 降级采集规格失败，尝试摄像头默认规格' : '[camera] 请求采集规格失败，尝试摄像头默认规格', fallbackError.name);
          // 采集启动错误后仅延后一次重试，给刚释放的设备留出恢复时间。
          await new Promise(resolve => setTimeout(resolve, 250));
          if (disposed) throw fallbackError;
          acquired = await getUserMediaTimed({ video: true, audio: false });
        }
      }
      if (disposed) {
        stopTracks(acquired!);
        throw new Error('摄像头页面已关闭');
      }
      failureStage = 'camera_preview';
      stream = acquired!;
      video.srcObject = acquired!;
      await withTimeout(video.play(), CAMERA_OPEN_TIMEOUT_MS, '摄像头预览启动超时');
      await waitForVideoFrame(video, lifetime.signal);
      if (disposed) throw new Error('摄像头页面已关闭');
      return acquired!;
    }).catch(error => {
      stopTracks(stream);
      video.srcObject = null;
      stream = null;
      if (disposed) throw error;
      throw cameraError(error, failureStage);
    });
    opening = pending.then(() => {}, () => {});
    try {
      return await pending;
    } finally {
      pending = null;
    }
  }

  return {
    video,
    hasLiveStream() {
      return Boolean(stream?.getVideoTracks().some(track => track.readyState === 'live'));
    },
    acquire,
    dispose() {
      disposed = true;
      lifetime.abort();
      stream?.getTracks().forEach(track => track.stop());
      video.srcObject = null;
      stream = null;
    },
  };
}

