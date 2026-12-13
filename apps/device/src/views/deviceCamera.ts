import { Camera, CameraOff, RefreshCw, createElement } from 'lucide';
import { button, h } from '../dom.js';
import { glassModal } from '../glass.js';
import './deviceCamera.css';

export interface CameraBridge {
  getCameraStatus?: () => Promise<unknown>;
  setCameraEnabled?: (enabled: boolean) => Promise<unknown>;
}
interface CameraApi {
  getCameraStatus: () => Promise<unknown>;
  setCameraEnabled: (enabled: boolean) => Promise<unknown>;
}
interface CameraStatus {
  enabled: boolean;
  userDenied: boolean;
  desktopDenied: boolean;
  systemDenied: boolean;
  devices: { name: string; disabled: boolean }[];
}

function parseStatus(value: unknown): CameraStatus {
  if (typeof value !== 'object' || value === null || !('enabled' in value) || typeof value.enabled !== 'boolean'
    || !('userDenied' in value) || typeof value.userDenied !== 'boolean'
    || !('desktopDenied' in value) || typeof value.desktopDenied !== 'boolean'
    || !('systemDenied' in value) || typeof value.systemDenied !== 'boolean'
    || !('devices' in value) || !Array.isArray(value.devices)) {
    throw new Error('客户端返回的摄像头状态无效，请更新客户端后重试');
  }
  const devices = value.devices.map((item: unknown) => {
    if (typeof item !== 'object' || item === null || !('name' in item) || typeof item.name !== 'string'
      || !('disabled' in item) || typeof item.disabled !== 'boolean') throw new Error('客户端返回的摄像头设备无效');
    return { name: item.name, disabled: item.disabled };
  });
  return { enabled: value.enabled, userDenied: value.userDenied, desktopDenied: value.desktopDenied,
    systemDenied: value.systemDenied, devices };
}

const STATUS_TIMEOUT_MS = 8000;
const TOGGLE_TIMEOUT_MS = 30_000;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function describe(status: CameraStatus) {
  if (!status.devices.length) return '没有检测到摄像头，请检查连接线';
  if (status.enabled) return '摄像头已开启';
  const reasons: string[] = [];
  if (status.userDenied || status.desktopDenied) reasons.push('Windows 摄像头开关已关闭');
  if (status.systemDenied) reasons.push('系统级摄像头开关已关闭');
  const disabled = status.devices.filter(item => item.disabled).map(item => item.name);
  if (disabled.length) reasons.push(`设备已被禁用：${disabled.join('、')}`);
  return reasons.length ? `摄像头已关闭（${reasons.join('；')}）` : '摄像头已关闭';
}

/** 设置里的摄像头开关：读取 Windows 摄像头状态，开启或关闭。 */
export function createCameraSettings(onOpen?: () => void, onClose?: () => void) {
  const icon = (node: Parameters<typeof createElement>[0]) => {
    const element = createElement(node);
    element.setAttribute('aria-hidden', 'true');
    return element;
  };
  const current = h('p', { class: 'device-camera-current', role: 'status', 'aria-live': 'polite' });
  const devices = h('p', { class: 'device-camera-devices' });
  const message = h('p', { class: 'device-camera-message', role: 'alert' });
  const enable = button([icon(Camera), '开启摄像头'], () => { void apply(true); }, 'btn btn-primary');
  const disable = button([icon(CameraOff), '关闭摄像头'], () => { void apply(false); }, 'btn btn-danger');
  const refresh = button([icon(RefreshCw), '重新检测'], () => { void load(); }, 'btn');
  let busy = false, disposed = false, generation = 0;
  const modal = glassModal({
    variant: 'light', title: '摄像头', class: 'device-camera', onClose: () => {
      generation += 1; busy = false; onClose?.();
    },
    children: [current, devices, message, h('div', { class: 'device-camera-actions' }, enable, disable, refresh)],
  });
  function controls(status?: CameraStatus) {
    // 只显示当前可做的操作；状态未知时两个都显示
    enable.hidden = status?.enabled === true;
    disable.hidden = status?.enabled === false;
    enable.disabled = disable.disabled = refresh.disabled = busy;
  }
  function show(status: CameraStatus) {
    current.textContent = describe(status);
    current.dataset.state = status.enabled ? 'on' : 'off';
    devices.textContent = status.devices.length ? `已识别：${status.devices.map(item => item.name).join('、')}` : '';
    controls(status);
  }
  async function run(task: (api: CameraApi) => Promise<unknown>, pending: string, timeoutMs: number) {
    const bridge = window.MagicMirrorKiosk;
    if (typeof bridge?.getCameraStatus !== 'function' || typeof bridge.setCameraEnabled !== 'function') {
      current.textContent = '摄像头开关需要 1.0.7 及以上的 Windows 广告机客户端';
      enable.disabled = disable.disabled = refresh.disabled = true;
      return;
    }
    const api: CameraApi = { getCameraStatus: bridge.getCameraStatus.bind(bridge),
      setCameraEnabled: bridge.setCameraEnabled.bind(bridge) };
    const token = ++generation;
    busy = true;
    controls();
    message.textContent = pending;
    try {
      const status = parseStatus(await withTimeout(task(api), timeoutMs, '操作超时，请重试'));
      if (disposed || token !== generation) return;
      message.textContent = '';
      busy = false;
      show(status);
    } catch (error) {
      if (disposed || token !== generation) return;
      busy = false;
      controls();
      message.textContent = error instanceof Error ? error.message : '操作失败，请重试';
    }
  }
  const load = () => run(api => api.getCameraStatus(), '正在检测摄像头…', STATUS_TIMEOUT_MS);
  const apply = (enabled: boolean) => run(api => api.setCameraEnabled(enabled),
    enabled ? '正在开启摄像头；如 Windows 弹出管理员确认，请点“是”…' : '正在关闭摄像头…', TOGGLE_TIMEOUT_MS);
  const trigger = button([icon(Camera), h('span', {}, '摄像头')], () => {
    onOpen?.();
    current.textContent = '';
    devices.textContent = '';
    modal.open();
    void load();
  }, 'btn device-settings-row');
  return {
    button: trigger,
    el: modal.el,
    dispose() {
      disposed = true;
      modal.close();
    },
  };
}
