import type { TryonStream } from './tryonCamera.ts';
import { waitForVideoFrame } from './videoFrame.ts';
import { createLocalDiagnostics } from './diagnostics.ts';
import { startDeviceRuntime } from '../devicePerformance.ts';
import { createCameraFrameSource } from './cameraFrameSource.ts';
import { decodeRtRef } from '../../../../packages/shared/src/rtCodec.ts';

const releasing = new Set<Promise<void>>();
const DISCONNECT_TIMEOUT_MS = 4000;

function bounded<T>(promise: Promise<T>, ms: number, label: string): Promise<T | void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.catch(error => { console.warn(`[rt] ${label}异常`, error); }),
    new Promise<void>(resolve => {
      timer = setTimeout(() => {
        console.warn(`[rt] ${label}超时（${ms}ms），继续释放`);
        resolve();
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
/** 预载实时渲染通道依赖代码，不创建客户端、摄像头、会话或生成任务。 */
export function preloadXmaxSdk() {
  void import('agora-rtc-sdk-ng').catch(() => console.warn('[rt] 实时通道代码预载失败，将按需加载'));
  return import('@xmaxai/web-sdk');
}
/** 离页后的RTC关闭也必须完成，才能再次占用摄像头。 */
export async function waitForXmaxCleanup() {
  await Promise.allSettled([...releasing]);
}

interface Conditions { prompt: string; refImageUrl: string }
type NetworkLevel = 'Unknown' | 'Excellent' | 'Good' | 'Poor' | 'Bad' | 'VeryBad' | 'Down';
interface TimingSample {
  cameraMs?: number; permissionMs?: number; sessionMs?: number; rtcJoinMs?: number;
  publishMs?: number; firstFrameMs?: number; renderWarmupMs?: number; totalMs?: number;
}
interface NetworkSample { uplink: NetworkLevel | null; downlink: NetworkLevel | null }
interface UplinkSample {
  width?: number; height?: number; bitrateKbps?: number; captureFrameRate?: number;
  encodeFrameRate?: number; sendFrameRate?: number; packetLossPercent?: number;
}
interface DownlinkSample {
  width?: number; height?: number; bitrateKbps?: number; decodeFrameRate?: number;
  renderFrameRate?: number; packetLossPercent?: number; endToEndDelayMs?: number;
}
interface RenderSample { frameRate?: number; originalFrameRate?: number }
export interface TryonDiagnosticSample {
  kind: keyof TryonDiagnostics;
  sample: TimingSample | NetworkSample | UplinkSample | DownlinkSample | RenderSample | null;
  count: number;
}
export interface TryonDiagnostics {
  timing: { sample: TimingSample | null; count: number };
  network: { sample: NetworkSample | null; count: number };
  uplink: { sample: UplinkSample | null; count: number };
  downlink: { sample: DownlinkSample | null; count: number };
  render: { sample: RenderSample | null; count: number };
}
interface SessionOptions {
  apiKey: string;
  model: string;
  input: MediaStream;
  preview: HTMLVideoElement;
  format: TryonStream;
  container: HTMLElement;
  faceRestoration: boolean;
  onReady(): void;
  onLost(error: Error): void;
  onDiagnostic?(sample: TryonDiagnosticSample): void;
  onResultTrack?(track: MediaStreamTrack | undefined): void;
  scene?: 'tryon' | 'character';
}

/** SDK接收独立帧源；真实摄像头及预览始终由页面持有。 */
export async function createXmaxSession(options: SessionOptions) {
  await waitForXmaxCleanup();
  const sdk = await preloadXmaxSdk();
  const client = new sdk.XmaxClient(new sdk.XmaxConfiguration({
    apiKey: options.apiKey, environment: sdk.XmaxEnvironment.china,
    loggerOptions: sdk.XmaxLoggerOption.none,
  }));
  const manager = client.createRealtimeManager(new sdk.RealtimeConfiguration({
    model: options.model, isAdaptiveQualityEnabled: true,
  }));
  const view = new sdk.XmaxRealtimeVideoView({
    videoContentMode: sdk.VideoContentMode.fill, isInteractionEnabled: false,
    fadeInDurationMs: 0,
  });
  // SDK 根节点默认没有高度，内部绝对定位的视频不能撑开它。
  Object.assign(view.element.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
  view.isMirrored = true;
  view.attach(options.container);
  let closed = false;
  let started = false;
  let accepting = false;
  let ready = false;
  let readyNotified = false;
  let waitingForReady = false;
  let viewAttached = false;
  let closing: Promise<void> | undefined;
  let local: Awaited<ReturnType<typeof manager.createExternalVideoStream>> | undefined;
  let sourceFrames: ReturnType<typeof createCameraFrameSource> | undefined;
  let preparing: Promise<void> | undefined;
  let frames = new AbortController();
  let diagnosticsEnabled = false;
  try {
    diagnosticsEnabled = sessionStorage.getItem('shanshang.tryon-diagnostics') === '1';
  } catch {
    console.warn('[rt] 会话存储不可用，本地诊断未开启');
  }
  let localDiagnostics: ReturnType<typeof createLocalDiagnostics> | undefined;
  let runtime: ReturnType<typeof startDeviceRuntime> | undefined;
  const diagnosticListener = (event: TryonDiagnosticSample) => {
    runtime?.onDiagnostic(event);
    (options.onDiagnostic ?? localDiagnostics?.onDiagnostic)?.(event);
  };
  const diagnostics: TryonDiagnostics = {
    timing: { sample: null, count: 0 },
    network: { sample: null, count: 0 },
    uplink: { sample: null, count: 0 },
    downlink: { sample: null, count: 0 },
    render: { sample: null, count: 0 },
  };
  const finite = (value: number | undefined) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
  function report<K extends keyof TryonDiagnostics>(kind: K, sample: TryonDiagnostics[K]['sample']) {
    if (closed) return;
    diagnostics[kind].sample = sample;
    diagnostics[kind].count += 1;
    diagnosticListener({ kind, sample, count: diagnostics[kind].count });
  }
  function timingSample(value: TimingSample | undefined): TimingSample | null {
    if (!value) return null;
    return {
      cameraMs: finite(value.cameraMs), permissionMs: finite(value.permissionMs), sessionMs: finite(value.sessionMs),
      rtcJoinMs: finite(value.rtcJoinMs), publishMs: finite(value.publishMs), firstFrameMs: finite(value.firstFrameMs),
      renderWarmupMs: finite(value.renderWarmupMs), totalMs: finite(value.totalMs),
    };
  }
  function uplinkSample(value: UplinkSample | undefined): UplinkSample | null {
    if (!value) return null;
    return {
      width: finite(value.width), height: finite(value.height), bitrateKbps: finite(value.bitrateKbps),
      captureFrameRate: finite(value.captureFrameRate), encodeFrameRate: finite(value.encodeFrameRate),
      sendFrameRate: finite(value.sendFrameRate), packetLossPercent: finite(value.packetLossPercent),
    };
  }
  function downlinkSample(value: DownlinkSample | undefined): DownlinkSample | null {
    if (!value) return null;
    return {
      width: finite(value.width), height: finite(value.height), bitrateKbps: finite(value.bitrateKbps),
      decodeFrameRate: finite(value.decodeFrameRate), renderFrameRate: finite(value.renderFrameRate),
      packetLossPercent: finite(value.packetLossPercent), endToEndDelayMs: finite(value.endToEndDelayMs),
    };
  }
  function renderSample(value: RenderSample | undefined): RenderSample | null {
    if (!value) return null;
    return { frameRate: finite(value.frameRate), originalFrameRate: finite(value.originalFrameRate) };
  }

  function ensureOpen() {
    if (closed) throw new Error('试穿会话已结束');
  }

  async function stopDiagnostics() {
    view.renderStatisticsHandler = undefined;
    await Promise.all([
      manager.setTimingListener(undefined),
      manager.setNetworkQualityListener(undefined),
      manager.setUplinkVideoStatisticsListener(undefined),
      manager.setDownlinkVideoStatisticsListener(undefined),
    ]);
  }

  async function notifyReadyWhenPossible() {
    if (!accepting || !ready || !viewAttached || readyNotified || waitingForReady) return;
    const signal = frames.signal;
    waitingForReady = true;
    try {
      await waitForVideoFrame(view.element, signal, (options.scene ?? 'tryon') === 'tryon');
    } catch (error) {
      if (!signal.aborted && !closed) {
        accepting = false;
        options.onLost(error instanceof Error ? error : new Error('视频帧等待失败'));
      }
      return;
    } finally {
      waitingForReady = false;
    }
    if (signal.aborted || closed || !accepting || !ready || readyNotified) return;
    readyNotified = true;
    runtime?.ready();
    options.onReady();
  }

  function prepare(): Promise<void> {
    ensureOpen();
    return preparing ??= (async () => {
        if (options.onResultTrack) manager.setRemoteMediaTracksListener(tracks => {
          if (!closed) options.onResultTrack?.(tracks?.videoTrack);
        });
        await manager.setStateListener(state => {
          if (closed) return;
          if (state.reason?.kind === 'failure') {
            accepting = false;
            runtime?.fail();
            options.onLost(state.reason.error);
          } else if (accepting && state.connectionState === sdk.RealtimeConnectionState.generating && !ready) {
            ready = true;
            view.isMirrored = true;
            void notifyReadyWhenPossible();
          }
        });
        ensureOpen();
        await manager.setTimingListener(value => report('timing', timingSample(value)));
        ensureOpen();
        await manager.setNetworkQualityListener(value => report('network', value ? {
          uplink: value.uplink, downlink: value.downlink,
        } : null));
        ensureOpen();
        await manager.setUplinkVideoStatisticsListener(value => report('uplink', uplinkSample(value)));
        ensureOpen();
        await manager.setDownlinkVideoStatisticsListener(value => report('downlink', downlinkSample(value)));
        ensureOpen();
        view.renderStatisticsHandler = value => report('render', renderSample(value));
        ensureOpen();
        await manager.setRemoteVideoBeauty(undefined);
        ensureOpen();
        await manager.setRemoteAudioVolume(0);
        ensureOpen();
        const source = options.input.getVideoTracks()[0];
        if (!source || source.readyState !== 'live') throw new Error('摄像头视频轨道已停止');
        const settings = source.getSettings();
        const sourceWidth = options.preview.videoWidth || settings.width || options.format.width;
        const sourceHeight = options.preview.videoHeight || settings.height || options.format.height;
        const ratio = Math.min(1, options.format.width / sourceWidth, options.format.height / sourceHeight);
        const videoFormat = new sdk.RealtimeVideoFormat({
          width: Math.max(2, Math.floor(sourceWidth * ratio / 2) * 2),
          height: Math.max(2, Math.floor(sourceHeight * ratio / 2) * 2),
          fps: Math.min(settings.frameRate || options.format.fps, options.format.fps),
          maximumBitrate: options.format.maxKbps,
          encoderPreference: sdk.RealtimeVideoEncoderPreference.maintainFramerate,
        });
        sourceFrames = createCameraFrameSource(options.preview, videoFormat);
        local = await manager.createExternalVideoStream({ source: sourceFrames });
        if (closed) {
          void sourceFrames.stop();
          ensureOpen();
        }
    })();
  }

  return {
    prepare,
    setCallbacks(onReady: SessionOptions['onReady'], onLost: SessionOptions['onLost']) {
      ensureOpen();
      options.onReady = onReady;
      options.onLost = onLost;
    },
    async uploadImage(file: File) {
      ensureOpen();
      return client.createStorageService().uploadImage({
        data: file, fileName: file.name, contentType: file.type,
      });
    },
    async start(conditions: Conditions) {
      ensureOpen();
      const updating = started;
      if (!updating) {
        frames.abort();
        frames = new AbortController();
        accepting = false;
        ready = false;
        readyNotified = false;
        viewAttached = false;
        runtime ??= startDeviceRuntime(options.scene ?? 'tryon');
        if (!localDiagnostics && diagnosticsEnabled && !options.onDiagnostic) {
          localDiagnostics = createLocalDiagnostics(true, window);
          for (const kind of ['timing', 'network', 'uplink', 'downlink', 'render'] as const) {
            if (diagnostics[kind].count > 0) {
              localDiagnostics?.onDiagnostic({ kind, sample: diagnostics[kind].sample, count: diagnostics[kind].count });
            }
          }
        }
      }
      await prepare();
      ensureOpen();
      accepting = true;
      const resolvedRef = decodeRtRef(conditions.refImageUrl) ?? conditions.refImageUrl;
      const result = await manager.startGeneration({
        localStream: local,
        context: new sdk.RealtimeContext({
          prompt: conditions.prompt, referencePath: resolvedRef,
        }),
        restart: false,
        faceRestoration: options.faceRestoration,
      }).catch(error => { runtime?.fail(); throw error; });
      ensureOpen();
      started = true;
      if (view.track !== result.videoTrack) view.track = result.videoTrack;
      view.isMirrored = true;
      viewAttached = true;
      if (updating) {
        // 条件更新不会重发Generating；保留播放，等待更新返回后的后续视频帧。
        await waitForVideoFrame(view.element, frames.signal);
        ensureOpen();
      } else {
        void notifyReadyWhenPossible();
      }
    },
    disconnect(): Promise<void> {
      if (closing) return closing;
      closed = true;
      accepting = false;
      frames.abort();
      try { void sourceFrames?.stop(); } catch (error) { console.warn('[rt] 停止帧源失败', error); }
      try { localDiagnostics?.dispose(); } catch (error) { console.warn('[rt] 清理诊断失败', error); }
      try { runtime?.dispose(); } catch (error) { console.warn('[rt] 清理运行时失败', error); }
      if (options.onResultTrack) {
        try { manager.setRemoteMediaTracksListener(undefined); } catch (error) { console.warn('[rt] 解绑远端轨监听失败', error); }
        try { options.onResultTrack(undefined); } catch (error) { console.warn('[rt] 通知轨道清理失败', error); }
      }
      try { view.detach(); } catch (error) { console.warn('[rt] 视图卸载失败', error); }
      closing = (async () => {
        try {
          await bounded(stopDiagnostics(), DISCONNECT_TIMEOUT_MS, '停止诊断监听');
        } finally {
          await bounded(manager.close(), DISCONNECT_TIMEOUT_MS, '关闭实时会话');
        }
      })();
      releasing.add(closing);
      void closing.then(() => releasing.delete(closing!), () => releasing.delete(closing!));
      return closing;
    },
    diagnostics(): TryonDiagnostics {
      return {
        timing: { ...diagnostics.timing },
        network: { ...diagnostics.network },
        uplink: { ...diagnostics.uplink },
        downlink: { ...diagnostics.downlink },
        render: { ...diagnostics.render },
      };
    },
  };
}
