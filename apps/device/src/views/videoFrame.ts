const PREVIEW_PAINT_TIMEOUT_MS = 1000;

/** 先留出一轮真实绘制，避免在首帧的微任务里启动较重的RTC初始化。 */
export function waitForPreviewPaint(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let callback = 0;
    let settled = false;
    let timer = 0;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (callback) cancelAnimationFrame(callback);
      callback = 0;
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(new DOMException('画面绘制已取消', 'AbortError'));
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    timer = window.setTimeout(() => finish(), PREVIEW_PAINT_TIMEOUT_MS);
    callback = requestAnimationFrame(() => {
      callback = requestAnimationFrame(() => finish());
    });
  });
}

/** 相机就绪只需一帧，换装切换需等视频连续提交新画面。 */
export function waitForVideoFrame(container: HTMLElement, signal: AbortSignal, continuous = false): Promise<void> {
  return new Promise((resolve, reject) => {
    let video: HTMLVideoElement | null = null;
    let callback = 0;
    let paint = 0;
    let settled = false;
    let first = 0;
    let last = 0;
    let frames = 0;
    let lastFrame = -1;
    const observer = new MutationObserver(observe);
    const timer = window.setTimeout(() => finish(new Error('未收到可显示的视频帧')), 10000);

    function finish(error?: Error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      observer.disconnect();
      signal.removeEventListener('abort', abort);
      video?.removeEventListener('loadeddata', check);
      video?.removeEventListener('playing', check);
      video?.removeEventListener('resize', check);
      if (callback) video?.cancelVideoFrameCallback(callback);
      if (paint) cancelAnimationFrame(paint);
      if (error) reject(error);
      else resolve();
    }
    function abort() { finish(new DOMException('视频等待已取消', 'AbortError')); }
    function frame(timestamp: number) {
      if (!continuous) { finish(); return; }
      if (!first || timestamp - last > 1000) {
        first = timestamp;
        frames = 1;
      } else {
        frames += 1;
      }
      last = timestamp;
      if (frames >= 2 && timestamp - first >= 300) finish();
    }
    function check() {
      if (settled || !video || callback || paint) return;
      if (typeof video.requestVideoFrameCallback === 'function') {
        callback = video.requestVideoFrameCallback(timestamp => {
          callback = 0;
          if (video && video.readyState >= 2 && video.videoWidth > 0) frame(timestamp);
          check();
        });
      } else if (video.readyState >= 2 && video.videoWidth > 0) {
        paint = requestAnimationFrame(timestamp => {
          paint = 0;
          const total = video?.getVideoPlaybackQuality?.().totalVideoFrames;
          if (!continuous || (total !== undefined && total > lastFrame)) {
            lastFrame = total ?? lastFrame;
            frame(timestamp);
          }
          check();
        });
      }
    }
    function observe() {
      const next = container instanceof HTMLVideoElement ? container : container.querySelector('video');
      if (next !== video) {
        video?.removeEventListener('loadeddata', check);
        video?.removeEventListener('playing', check);
        video?.removeEventListener('resize', check);
        if (callback) video?.cancelVideoFrameCallback(callback);
        callback = 0;
        if (paint) cancelAnimationFrame(paint);
        paint = 0;
        first = last = frames = 0;
        lastFrame = -1;
        video = next;
        video?.addEventListener('loadeddata', check);
        video?.addEventListener('playing', check);
        video?.addEventListener('resize', check);
      }
      check();
    }
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    observer.observe(container, { childList: true, subtree: true });
    observe();
  });
}
