import { button, h } from '../dom.js';
import { glassModal } from '../glass.js';
import { createTryonCamera, tryonStream } from './tryonCamera.ts';
import { saveCameraPreferences, type CameraPreferences } from './cameraPreferences.ts';

interface Range { min: number; max: number; step: number }
const APPLY_TIMEOUT_MS = 5000;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function numberRange(value: unknown): Range | null {
  if (!value || typeof value !== 'object' || !('min' in value) || !('max' in value)
    || typeof value.min !== 'number' || typeof value.max !== 'number'
    || !Number.isFinite(value.min) || !Number.isFinite(value.max) || value.max <= value.min) return null;
  return { min: value.min, max: value.max,
    step: 'step' in value && typeof value.step === 'number' && value.step > 0 ? value.step : (value.max - value.min) / 100 };
}

export function createTryonFraming(onOpen?: () => void, onClose?: () => void) {
  const preview = h('div', { class: 'camera-settings-preview' });
  const status = h('p', { role: 'status', class: 'device-settings-note' });
  const controls = h('div', { class: 'camera-settings-controls' });
  let camera: ReturnType<typeof createTryonCamera> | null = null;
  let track: MediaStreamTrack | null = null;
  let generation = 0;
  let pending = false;
  let fields: (() => CameraPreferences)[] = [];
  let numericRanges: Partial<Record<'zoom' | 'focusDistance', Range>> = {};

  function closeCamera() {
    generation++;
    camera?.dispose();
    camera = null;
    track = null;
    pending = false;
    preview.replaceChildren();
    save.disabled = true;
  }
  const save = button('保存', async () => {
    if (!track || pending) return;
    const current = track, token = generation;
    const value: CameraPreferences = Object.assign({}, ...fields.map(read => read()));
    pending = true;
    save.disabled = true;
    status.textContent = '正在应用…';
    try {
      await withTimeout(current.applyConstraints({ advanced: [value] }), APPLY_TIMEOUT_MS, '应用摄像头设置超时，请重试');
      if (token !== generation) return;
      const actual = current.getSettings();
      const accepted: CameraPreferences = { ...value };
      for (const key of ['zoom', 'focusMode', 'focusDistance'] as const) {
        if (!(key in value)) continue;
        if (!(key in actual)) throw new Error('摄像头未接受此设置，请重新调整');
        const got = Reflect.get(actual, key);
        const want = Reflect.get(value, key);
        if (key === 'zoom' || key === 'focusDistance') {
          const tol = Math.max((numericRanges[key]?.step ?? 0) / 2, 1e-3);
          if (typeof got !== 'number' || typeof want !== 'number' || Math.abs(got - want) > tol) {
            throw new Error('摄像头未接受此设置，请重新调整');
          }
          accepted[key] = got;
        } else if (got !== want) {
          throw new Error('摄像头未接受此设置，请重新调整');
        }
      }
      saveCameraPreferences(accepted);
      status.textContent = '已保存';
    } catch (error) {
      if (token === generation) status.textContent = error instanceof Error ? error.message : '摄像头设置失败';
    } finally {
      if (token === generation) {
        pending = false;
        save.disabled = false;
      }
    }
  }, 'btn btn-primary');
  save.disabled = true;
  const modal = glassModal({
    variant: 'light', title: '取景设置', class: 'device-settings tryon-framing',
    onClose: () => { closeCamera(); onClose?.(); },
    children: [preview, controls, status, save],
  });
  const onHidden = () => {
    if (document.hidden && modal.isOpen()) {
      modal.close();
      closeCamera();
      onClose?.();
    }
  };
  document.addEventListener('visibilitychange', onHidden);
  window.addEventListener('pagehide', closeCamera);

  async function open() {
    onOpen?.();
    closeCamera();
    controls.replaceChildren();
    fields = [];
    numericRanges = {};
    modal.open();
    status.textContent = '正在读取摄像头…';
    const token = generation;
    camera = createTryonCamera(preview);
    try {
      const stream = await camera.acquire(tryonStream(null), true);
      if (token !== generation) return;
      track = stream.getVideoTracks()[0];
      const caps = track.getCapabilities?.(), settings = track.getSettings();
      function rangeControl(label: string, id: string, limits: Range, current: unknown) {
        const input = document.createElement('input');
        input.id = id; input.type = 'range';
        input.min = String(limits.min); input.max = String(limits.max); input.step = String(limits.step);
        input.value = String(typeof current === 'number' ? current : limits.min);
        const output = h('output', { for: id });
        const update = () => { output.textContent = String(Number(input.value)); };
        input.addEventListener('input', update); update();
        const row = h('div', {}, h('label', { for: id }, label),
          h('div', { class: 'tryon-framing-range' }, input, output));
        controls.append(row);
        return { input, row };
      }
      const zoom = caps && 'zoom' in caps ? numberRange(caps.zoom) : null;
      if (zoom) {
        numericRanges.zoom = zoom;
        const control = rangeControl('摄像头变焦', 'camera-zoom', zoom, 'zoom' in settings ? settings.zoom : null);
        fields.push(() => ({ zoom: Number(control.input.value) }));
      }
      const modes = caps && 'focusMode' in caps && Array.isArray(caps.focusMode) ? caps.focusMode : [];
      const distance = caps && 'focusDistance' in caps ? numberRange(caps.focusDistance) : null;
      if (modes.includes('continuous') && modes.includes('manual') && distance) {
        numericRanges.focusDistance = distance;
        const auto = document.createElement('input');
        auto.type = 'checkbox'; auto.checked = !('focusMode' in settings) || settings.focusMode !== 'manual';
        controls.append(h('label', { class: 'camera-autofocus' }, auto, '自动对焦'));
        const control = rangeControl('对焦距离', 'camera-focus', distance,
          'focusDistance' in settings ? settings.focusDistance : null);
        const update = () => { control.input.disabled = auto.checked; };
        auto.addEventListener('change', update); update();
        fields.push(() => auto.checked ? { focusMode: 'continuous' }
          : { focusMode: 'manual', focusDistance: Number(control.input.value) });
      } else if (modes.includes('continuous')) {
        const auto = document.createElement('input');
        auto.type = 'checkbox'; auto.checked = 'focusMode' in settings && settings.focusMode === 'continuous';
        controls.append(h('label', { class: 'camera-autofocus' }, auto, '自动对焦'));
        const toggleable = modes.includes('manual');
        auto.disabled = !toggleable;
        if (toggleable) fields.push(() => ({ focusMode: auto.checked ? 'continuous' : 'manual' }));
      } else if (modes.includes('manual') && distance) {
        numericRanges.focusDistance = distance;
        const control = rangeControl('对焦距离', 'camera-focus', distance,
          'focusDistance' in settings ? settings.focusDistance : null);
        fields.push(() => ({ focusMode: 'manual', focusDistance: Number(control.input.value) }));
      }
      save.disabled = fields.length === 0;
      status.textContent = fields.length ? '摄像头已连接' : '此摄像头未提供变焦或对焦调节';
    } catch (error) {
      if (token !== generation) return;
      status.textContent = error instanceof Error ? error.message : '摄像头不可用';
      camera?.dispose();
    }
  }
  return {
    button: button('取景设置', () => { void open(); }, 'btn device-settings-row'),
    layer: modal.el,
    dispose() {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', closeCamera);
      closeCamera(); modal.close();
    },
  };
}
