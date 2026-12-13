import { button, h } from '../dom.js';
import { uploadCharacterRecording } from '../consumerApi.ts';
import { mediaUrl } from '../api.js';
import { reportDiagnostic } from '../diagnosticQueue.ts';
import { Maximize, Minimize, Pause, Play, RotateCcw, createElement } from 'lucide';

const STOP_TIMEOUT_MS = 5000;

/** 仅借用SDK远端轨道，录制持有克隆，释放时不会停止SDK原轨道。 */
export function createCharacterRecording(root: HTMLElement,
  upload: { id(): number; free: boolean; seconds(): number; onActivity?(): void; onDeliveryState?(busy: boolean): void },
  onFailure: (error: Error) => void) {
  if (typeof MediaRecorder === 'undefined') throw new Error('此设备浏览器不支持录像，请更新客户端');
  const type = ['video/webm;codecs=vp8', 'video/mp4;codecs=avc1.42E01E', 'video/webm']
    .find(value => MediaRecorder.isTypeSupported(value));
  if (!type) throw new Error('此设备没有可用的视频编码器，请更新客户端');
  let source: MediaStreamTrack | undefined, clone: MediaStreamTrack | undefined, recorder: MediaRecorder | undefined;
  let disposed = false, blob: Blob | undefined, failure: Error | undefined, stopping: Promise<Blob> | undefined;
  let rejectStop: ((error: Error) => void) | undefined;
  let previewUrl: string | undefined, qrUrl: string | undefined;
  let delivered = false;
  let started: Promise<void> | undefined, acceptStart: (() => void) | undefined,
    rejectStart: ((error: Error) => void) | undefined;
  let sourceTimer: number | undefined, sourceFormat = '', startedAt = 0;
  const chunks: Blob[] = [];
  const result = h('section', { class: 'character-recording-result', hidden: true });
  root.append(result);
  function inspectSource() {
    if (!clone || !recorder) return;
    const { width, height } = clone.getSettings();
    const codec = recorder.mimeType.startsWith('video/mp4') ? 'MP4'
      : recorder.mimeType.includes('vp8') ? 'WEBM_VP8' : 'WEBM';
    const format = `${codec}_${width ?? 0}x${height ?? 0}`;
    if (format === sourceFormat) return;
    const code = sourceFormat ? 'RECORDING_SOURCE_CHANGED' : 'RECORDING_SOURCE_FORMAT';
    sourceFormat = format;
    void reportDiagnostic(Object.assign(new Error(code), { code,
      details: { reason_code: format } }), 'client', 'character_recording');
  }
  function stopSourceMonitor() { window.clearInterval(sourceTimer); sourceTimer = undefined; }
  return {
    get hasUnsavedVideo() { return !disposed && Boolean(recorder) && !delivered; },
    setSource(track: MediaStreamTrack | undefined) { source = track; },
    start(): Promise<void> {
      if (started) return started;
      if (!source || source.readyState !== 'live') throw new Error('未收到可录制的角色视频轨道');
      clone = source.clone();
      recorder = new MediaRecorder(new MediaStream([clone]), { mimeType: type, videoBitsPerSecond: 2500000 });
      recorder.addEventListener('dataavailable', event => {
        if (disposed || !event.data.size) return;
        chunks.push(event.data);
        if (chunks.length === 1) void reportDiagnostic(Object.assign(new Error('RECORDING_FIRST_CHUNK'), {
          code: 'RECORDING_FIRST_CHUNK', details: { reason_code: `WAIT_${Math.round(performance.now() - startedAt)}MS` },
        }), 'client', 'character_recording');
        acceptStart?.();
        acceptStart = undefined; rejectStart = undefined;
      });
      recorder.addEventListener('error', () => {
        stopSourceMonitor();
        failure = Object.assign(new Error('设备录像失败，未生成完整视频'), { code: 'RECORDING_ENCODER_FAILED' });
        rejectStart?.(failure);
        if (!disposed) onFailure(failure);
      });
      recorder.addEventListener('stop', () => {
        stopSourceMonitor();
        if (disposed || stopping || failure) return;
        failure = Object.assign(new Error(`角色视频提前中断，未录满${upload.seconds()}秒，请重新体验`), { code: 'RECORDING_INTERRUPTED' });
        rejectStart?.(failure);
        onFailure(failure);
      }, { once: true });
      const current = recorder;
      started = new Promise<void>((resolve, reject) => {
        acceptStart = resolve; rejectStart = reject;
        startedAt = performance.now();
        current.start(1000);
        inspectSource();
        sourceTimer = window.setInterval(inspectSource, 1000);
      });
      return started;
    },
    stop(): Promise<Blob> {
      if (stopping) return stopping;
      if (!recorder) return Promise.reject(new Error('录像尚未开始'));
      stopSourceMonitor();
      const current = recorder;
      stopping = new Promise<Blob>((resolve, reject) => {
        let settled = false;
        let stopTimer: number | undefined;
        const cleanupStop = () => {
          window.clearTimeout(stopTimer);
          stopTimer = undefined;
          rejectStop = undefined;
        };
        const failStop = (error: Error) => {
          if (settled) return;
          settled = true;
          cleanupStop();
          clone?.stop();
          reject(error);
        };
        rejectStop = failStop;
        const finish = () => {
          if (settled) return;
          settled = true;
          cleanupStop();
          clone?.stop();
          if (failure) { reject(failure); return; }
          const mime = (current.mimeType || type).split(';')[0] || 'video/webm';
          blob = new Blob(chunks, { type: mime });
          chunks.length = 0;
          if (!blob.size) reject(new Error('未录到角色画面'));
          else resolve(blob);
        };
        if (current.state === 'inactive') finish();
        else {
          current.addEventListener('stop', finish, { once: true });
          stopTimer = window.setTimeout(() => {
            if (chunks.length) finish();
            else failStop(new Error('停止录像超时，未生成完整视频'));
          }, STOP_TIMEOUT_MS);
          try {
            current.stop();
          } catch (error) {
            failStop(error instanceof Error ? error : new Error('停止录像失败'));
          }
        }
      });
      return stopping;
    },
    async show() {
      if (disposed || !blob) return;
      result.hidden = false;
      const status = h('p', { role: 'status' }, '录像完成，正在生成领取码…');
      const preview = h('video', { class: 'character-recording-preview', playsinline: true, muted: true });
      const playbackError = h('p', { class: 'character-playback-error', role: 'alert', hidden: true });
      async function play() {
        try { await preview.play(); playbackError.hidden = true; }
        catch { if (!disposed) { playbackError.hidden = false; playbackError.textContent = '视频暂时无法播放，请稍后重试'; } }
      }
      const toggle = button(createElement(Play), () => {
        if (preview.paused || preview.ended) { if (preview.ended) preview.currentTime = 0; void play(); }
        else preview.pause();
      });
      const replay = button(createElement(RotateCcw), () => { preview.currentTime = 0; void play(); });
      const fullscreen = button(createElement(Maximize), () => expand(!media.classList.contains('is-expanded')));
      for (const [control, label] of [[replay, '重新播放'], [fullscreen, '放大视频']] as const) {
        control.setAttribute('aria-label', label); control.title = label;
      }
      const seconds = upload.seconds();
      const seek = h('input', { type: 'range', min: 0, max: seconds, step: .1, value: 0, 'aria-label': '视频播放进度' });
      const time = h('output', { class: 'character-playback-time' });
      const stamp = (value: number) => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`;
      function sync() {
        const label = preview.paused || preview.ended ? '播放视频' : '暂停视频';
        toggle.setAttribute('aria-label', label); toggle.title = label;
        toggle.replaceChildren(createElement(preview.paused || preview.ended ? Play : Pause));
        const total = Number.isFinite(preview.duration) && preview.duration > 0 ? Math.min(seconds, preview.duration) : seconds;
        const current = Math.min(total, preview.currentTime);
        seek.max = String(total); seek.value = String(current);
        seek.disabled = toggle.disabled = replay.disabled = preview.readyState < 1;
        time.textContent = `${stamp(current)} / ${stamp(total)}`;
      }
      seek.addEventListener('input', () => { preview.currentTime = Number(seek.value); sync(); });
      for (const event of ['loadedmetadata', 'timeupdate', 'play', 'pause', 'ended', 'emptied']) preview.addEventListener(event, sync);
      const controls = h('div', { class: 'character-playback-controls', role: 'group', 'aria-label': '视频播放控制' },
        toggle, replay, seek, time, fullscreen);
      const media = h('div', { class: 'character-recording-media' }, controls, playbackError, preview);
      function expand(full: boolean) {
        media.classList.toggle('is-expanded', full);
        const label = full ? '还原视频' : '放大视频';
        fullscreen.replaceChildren(createElement(full ? Minimize : Maximize));
        fullscreen.setAttribute('aria-label', label); fullscreen.title = label;
        fullscreen.setAttribute('aria-pressed', String(full));
        fullscreen.focus();
      }
      media.addEventListener('keydown', event => { if (event.key === 'Escape') expand(false); });
      sync();
      previewUrl = URL.createObjectURL(blob);
      preview.src = previewUrl;
      const retry = button('重试上传', () => void send());
      retry.hidden = true;
      const panel = h('div', { class: 'character-recording-delivery' }, h('h2', {}, `${seconds}秒角色视频`), status, retry);
      result.replaceChildren(media, panel);
      async function send() {
        if (disposed || !blob) return;
        upload.onActivity?.();
        upload.onDeliveryState?.(true);
        retry.disabled = true; retry.hidden = true;
        status.textContent = '正在上传并处理视频…';
        try {
          const data = await uploadCharacterRecording(upload.id(), upload.free, blob);
          if (disposed) return;
          qrUrl = URL.createObjectURL(new Blob([data.qrSvg], { type: 'image/svg+xml' }));
          panel.append(h('img', { class: 'character-recording-qr', alt: '视频领取二维码', src: qrUrl }),
            h('p', {}, `有效至 ${new Date(data.expiresAt).toLocaleString('zh-CN', { hour12: false })}`));
          const token = new URL(data.url).pathname.split('/').at(-1)!;
          preview.src = mediaUrl(`consumer/recordings/${encodeURIComponent(token)}/file`);
          preview.load();
          if (previewUrl) URL.revokeObjectURL(previewUrl);
          previewUrl = undefined;
          status.textContent = '手机扫码保存视频';
          delivered = true;
          blob = undefined;
          upload.onActivity?.();
        } catch (error) {
          if (!disposed) {
            void reportDiagnostic(error, 'error', 'recording_upload', 'RECORDING_UPLOAD_FAILED');
            status.textContent = `视频未上传：${error instanceof Error ? error.message : '网络异常'}。离开此页会丢失未上传录像。`;
            retry.hidden = false;
            upload.onActivity?.();
          }
        } finally {
          if (!disposed) {
            retry.disabled = false;
            upload.onDeliveryState?.(false);
          }
        }
      }
      await send();
    },
    dispose() {
      disposed = true;
      stopSourceMonitor();
      rejectStart?.(new DOMException('录像页面已关闭', 'AbortError'));
      acceptStart = undefined; rejectStart = undefined;
      rejectStop?.(new DOMException('录像页面已关闭', 'AbortError'));
      rejectStop = undefined;
      if (recorder && recorder.state !== 'inactive') {
        try { recorder.stop(); } catch { /* ignore */ }
      }
      clone?.stop();
      source = undefined; blob = undefined; chunks.length = 0;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      if (qrUrl) URL.revokeObjectURL(qrUrl);
      result.remove();
    },
  };
}
