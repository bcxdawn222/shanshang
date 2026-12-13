import type { RealtimeExternalFrameSink, RealtimeExternalVideoSource, RealtimeVideoFormat } from '@xmaxai/web-sdk';

const MAX_CONSECUTIVE_ERRORS = 10;

/** 把已显示的原始帧交给SDK；不把真实摄像头轨道交给RTC重新设置采集参数。 */
export function createCameraFrameSource(video: HTMLVideoElement, videoFormat: RealtimeVideoFormat): RealtimeExternalVideoSource {
  let sink: RealtimeExternalFrameSink | undefined;
  let callback: number | undefined;
  let lastSent = -Infinity;
  let timestamp = 0;
  let consecutiveErrors = 0;

  function stop() {
    if (callback !== undefined) video.cancelVideoFrameCallback(callback);
    callback = undefined;
    sink = undefined;
  }

  function send(now: number) {
    callback = undefined;
    const target = sink;
    if (!target?.isRequestingFrames) return;
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      callback = video.requestVideoFrameCallback(send);
      return;
    }
    if (now - lastSent >= 1000 / videoFormat.fps - 1) {
      let frame: VideoFrame | undefined;
      try {
        timestamp = Math.max(timestamp + 1, Math.round(now * 1000));
        frame = new VideoFrame(video, { timestamp, displayWidth: videoFormat.width, displayHeight: videoFormat.height });
        target.pushVideo(frame);
        lastSent = now;
        consecutiveErrors = 0;
      } catch (error) {
        consecutiveErrors += 1;
        if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
          stop();
          target.reportError(error instanceof Error ? error : new Error('摄像头帧提交失败'));
          return;
        }
      } finally { frame?.close(); }
    }
    callback = video.requestVideoFrameCallback(send);
  }

  return {
    videoFormat,
    async start(target) {
      if (typeof VideoFrame === 'undefined' || typeof video.requestVideoFrameCallback !== 'function')
        throw new Error('客户端不支持摄像头帧传输，请更新客户端');
      if (sink) throw new Error('摄像头帧传输已启动');
      sink = target;
      lastSent = -Infinity;
      consecutiveErrors = 0;
      callback = video.requestVideoFrameCallback(send);
    },
    async stop() { stop(); },
  };
}
