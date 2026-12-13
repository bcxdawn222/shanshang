import { createTryonCamera, type TryonStream } from './tryonCamera.ts';
import { TRYON_MODEL, fetchTemporaryKey, streamSettings } from './tryon.js';
import { createXmaxSession, waitForXmaxCleanup } from './xmaxSession.ts';
import { isDegraded } from '../../../../packages/shared/src/antiDevtool.ts';
import { reportDiagnostic } from '../diagnosticQueue.ts';
import { AFTER_HOURS_EVENT, isAfterHours } from '../afterHours.ts';

interface CameraResources {
  local: HTMLElement;
  camera: ReturnType<typeof createTryonCamera>;
  format: Promise<TryonStream>;
}
export interface CameraHandoff extends CameraResources {
  preparation?: ReturnType<typeof prepareVideo>;
  release(): void;
}
let nextCamera: CameraResources | undefined;

/** 路由同步切页时交接原流；下一页不用摄像头则立即释放。 */
function releaseForNavigation(resources: CameraResources) {
  nextCamera = resources;
  queueMicrotask(() => {
    if (nextCamera !== resources) return;
    nextCamera = undefined;
    resources.camera.dispose();
    resources.local.remove();
  });
}

function prepareVideo(camera: ReturnType<typeof createTryonCamera>, format: Promise<TryonStream>) {
  let cancelled = false;
  let lost = false;
  let adopted = false;
  let session: Awaited<ReturnType<typeof createXmaxSession>> | undefined;
  const dispose = () => {
    cancelled = true;
    void session?.disconnect().catch(error => console.warn('[camera] 释放预备视频失败', error));
  };
  const ready = (async () => {
    try {
      if (isDegraded()) throw new Error('连接失败，请稍后重试');
      await waitForXmaxCleanup();
      const value = await format;
      if (cancelled) return;
      const input = await camera.acquire(value);
      if (cancelled) return;
      const credential = await fetchTemporaryKey(null);
      if (cancelled) return;
      const output = document.createElement('div');
      output.className = 'tryon-output';
      session = await createXmaxSession({
        apiKey: credential.apiKey, model: TRYON_MODEL, input, preview: camera.video, format: value,
        container: output, faceRestoration: true, onReady() {},
        onLost() {
          lost = true;
          if (!adopted) void session?.disconnect().catch(() => {});
        },
      });
      if (cancelled || lost) { dispose(); return; }
      await session.prepare();
      if (cancelled || lost) { dispose(); return; }
      return {
        credential,
        session,
        output,
        isLost: () => lost,
        markAdopted: () => { adopted = true; },
      };
    } catch (error) {
      await session?.disconnect().catch(cleanupError => console.warn('[camera] 释放预备视频失败', cleanupError));
      if (!cancelled) {
        void reportDiagnostic(error, 'connect_failed');
        console.warn('[camera] 提前准备未完成，点击试穿时重试', error);
      }
    }
  })();
  return { ready, dispose };
}

/** 首页仅预热相机，选衣时再准备本地RTC；两者都不启动生成。 */
export function createCameraWarmup(root: HTMLElement, prepareSession = true) {
  const previous = nextCamera;
  nextCamera = undefined;
  const local = previous?.local ?? document.createElement('div');
  local.className = 'tryon-local camera-warmup';
  local.setAttribute('aria-hidden', 'true');
  root.append(local);
  let camera = previous?.camera ?? createTryonCamera(local);
  const format: Promise<TryonStream> = previous?.format ?? streamSettings();
  let preparation: ReturnType<typeof prepareVideo> | undefined;
  let transferred = false, closed = false, paused = false;
  let suspended = false;

  function prepare() {
    if (prepareSession) {
      preparation = prepareVideo(camera, format);
      return;
    }
    const current = camera;
    void Promise.resolve().then(() => {
      if (isDegraded()) throw new Error('连接失败，请稍后重试');
      return waitForXmaxCleanup();
    }).then(() => format).then(value => {
      if (!closed && !paused && current === camera) return current.acquire(value);
    }).catch(error => {
      if (!closed && !paused) {
        void reportDiagnostic(error, 'connect_failed');
        console.warn('[camera] 首页预热未完成，进入选衣时重试', error);
      }
    });
  }
  function visibility(event?: Event) {
    if (closed || transferred) return;
    // 每日休眠时同样释放摄像头，醒来后重新预热
    if (suspended || isAfterHours() || document.visibilityState === 'hidden' || event?.type === 'pagehide') {
      if (paused) return;
      paused = true;
      preparation?.dispose();
      camera.dispose();
    } else if (paused) {
      paused = false;
      local.replaceChildren();
      camera = createTryonCamera(local);
      prepare();
    }
  }
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', visibility);
  window.addEventListener('pageshow', visibility);
  window.addEventListener(AFTER_HOURS_EVENT, visibility);
  if (document.visibilityState === 'hidden' || isAfterHours()) visibility();
  else prepare();

  return {
    take(): CameraHandoff {
      if (closed || transferred) throw new Error('相机已释放或交接，不能重复进入');
      if (paused) {
        paused = false;
        suspended = false;
        preparation?.dispose();
        preparation = undefined;
        local.replaceChildren();
        camera = createTryonCamera(local);
      }
      transferred = true;
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', visibility);
      window.removeEventListener('pageshow', visibility);
      window.removeEventListener(AFTER_HOURS_EVENT, visibility);
      local.classList.remove('camera-warmup');
      local.removeAttribute('aria-hidden');
      let released = false;
      return { local, camera, format, preparation, release() {
        if (released) return;
        released = true;
        preparation?.dispose();
        releaseForNavigation({ local, camera, format });
      } };
    },
    pause() {
      suspended = true;
      visibility();
    },
    resume() {
      suspended = false;
      visibility();
    },
    dispose() {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', visibility);
      window.removeEventListener('pageshow', visibility);
      window.removeEventListener(AFTER_HOURS_EVENT, visibility);
      if (transferred || closed) return;
      closed = true;
      preparation?.dispose();
      if (!paused) releaseForNavigation({ local, camera, format });
      else local.remove();
    },
  };
}
