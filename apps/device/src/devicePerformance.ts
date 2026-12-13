import { isNetworkLevel, type DeviceRuntime } from '../../../packages/shared/src/devicePerformance.ts';
import type { TryonDiagnosticSample } from './views/xmaxSession.ts';

const empty = (): DeviceRuntime => ({ state: 'idle', scene: null, visible: true, sampleAgeMs: null,
  uiDelayMs: 0, errorCode: null, captureFps: null, encodeFps: null, sendFps: null, decodeFps: null,
  renderFps: null, bitrateKbps: null, packetLossPercent: null, uplink: null, downlink: null });
let current = empty(), owner: object | null = null;
const samples = new Map<TryonDiagnosticSample['kind'], { event: TryonDiagnosticSample; at: number }>();
const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
export function startDeviceRuntime(scene: 'tryon' | 'character') {
  const token = {};
  owner = token; current = { ...empty(), state: 'connecting', scene };
  samples.clear();
  return {
    onDiagnostic(event: TryonDiagnosticSample) {
      if (owner === token) samples.set(event.kind, { event, at: performance.now() });
    },
    ready() { if (owner === token) current.state = 'running'; },
    fail() { if (owner === token) { current.state = 'error'; current.errorCode = 'sdk'; } },
    dispose() {
      if (owner !== token) return;
      owner = null;
      if (current.state !== 'error') { current = empty(); samples.clear(); }
    },
  };
}
export function runtimeFailure(code: DeviceRuntime['errorCode']) {
  current.state = 'error'; current.errorCode = code;
}
export function collectDeviceRuntime(uiDelayMs: number): DeviceRuntime {
  const output = { ...current, visible: document.visibilityState === 'visible',
    uiDelayMs: Math.min(86_400_000, Math.max(0, Math.round(uiDelayMs))) };
  const now = performance.now();
  let latest: number | null = null;
  for (const { event, at } of samples.values()) {
    const age = now - at;
    if (age > 15_000 || !event.sample) continue;
    latest = latest === null ? age : Math.min(latest, age);
    const value = event.sample;
    if (event.kind === 'uplink') {
      output.captureFps = 'captureFrameRate' in value ? numeric(value.captureFrameRate) : null;
      output.encodeFps = 'encodeFrameRate' in value ? numeric(value.encodeFrameRate) : null;
      output.sendFps = 'sendFrameRate' in value ? numeric(value.sendFrameRate) : null;
      output.bitrateKbps = 'bitrateKbps' in value ? numeric(value.bitrateKbps) : null;
      const loss = 'packetLossPercent' in value ? numeric(value.packetLossPercent) : null;
      if (loss !== null) output.packetLossPercent = Math.max(loss, output.packetLossPercent ?? loss);
    } else if (event.kind === 'downlink') {
      output.decodeFps = 'decodeFrameRate' in value ? numeric(value.decodeFrameRate) : null;
      const loss = 'packetLossPercent' in value ? numeric(value.packetLossPercent) : null;
      if (loss !== null) output.packetLossPercent = Math.max(loss, output.packetLossPercent ?? loss);
    } else if (event.kind === 'render') {
      output.renderFps = 'frameRate' in value ? numeric(value.frameRate) : null;
    } else if (event.kind === 'network') {
      output.uplink = 'uplink' in value && isNetworkLevel(value.uplink) ? value.uplink : null;
      output.downlink = 'downlink' in value && isNetworkLevel(value.downlink) ? value.downlink : null;
    }
  }
  output.sampleAgeMs = latest === null ? null : Math.round(latest);
  if (owner === null && current.state === 'error') {
    current = empty();
    samples.clear();
  }
  return output;
}
