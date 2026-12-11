import { Wifi, LockKeyhole, RefreshCw, createElement } from 'lucide';
import { button, h } from '../dom.js';
import { glassModal } from '../glass.js';
import './deviceWifi.css';
import type { CellularConnectOptions } from '../cellularBridge';
export { getCellularStatus, connectCellular, parseCellularStatus, parseCellularResult } from '../cellularBridge';
export type { CellularState, CellularResultCode, CellularStatus, CellularConnectOptions, CellularConnectResult } from '../cellularBridge';

export interface NetworkBridge {
  getCellularStatus?: () => Promise<unknown>;
  connectCellular?: (options?: CellularConnectOptions) => Promise<unknown>;
  getNetworkStatus?: () => Promise<unknown>;
  listWifiNetworks?: () => Promise<unknown>;
  connectWifi?: (network: WifiNetwork & { password: string }) => Promise<unknown>;
}
interface WifiNetwork { ssid: string; security: string; encryption: string }
interface Connection { type: string; name: string }

function parseNetworks(value: unknown): { networks: WifiNetwork[]; message: string } {
  if (typeof value !== 'object' || value === null || !('networks' in value) || !Array.isArray(value.networks)) {
    throw new Error('客户端返回的 Wi-Fi 列表无效，请更新客户端后重试');
  }
  const networks: WifiNetwork[] = [];
  for (const item of value.networks) {
    if (typeof item !== 'object' || item === null || !('ssid' in item) || typeof item.ssid !== 'string'
      || !('security' in item) || typeof item.security !== 'string'
      || !('encryption' in item) || typeof item.encryption !== 'string') {
      throw new Error('客户端返回的 Wi-Fi 信息无效，请重新搜索');
    }
    if (item.ssid && !networks.some(network => network.ssid === item.ssid)) networks.push(item);
  }
  return { networks, message: 'message' in value && typeof value.message === 'string' ? value.message : '' };
}

async function readConnections(bridge: NetworkBridge): Promise<Connection[]> {
  const value: unknown = await bridge.getNetworkStatus?.();
  if (typeof value !== 'object' || value === null || !('connections' in value) || !Array.isArray(value.connections)) {
    throw new Error('无法读取本机连接状态，请重试');
  }
  return value.connections.map((item: unknown) => {
    if (typeof item !== 'object' || item === null || !('name' in item) || typeof item.name !== 'string'
      || !('type' in item) || typeof item.type !== 'string') throw new Error('本机连接状态无效，请重试');
    return { name: item.name, type: item.type };
  });
}

export function createWifiSettings(onOpen?: () => void) {
  const icon = (node: Parameters<typeof createElement>[0]) => {
    const element = createElement(node);
    element.setAttribute('aria-hidden', 'true');
    return element;
  };
  const current = h('p', { class: 'device-wifi-current' });
  const status = h('p', { class: 'device-wifi-status', role: 'status', 'aria-live': 'polite' });
  const list = h('div', { class: 'device-wifi-list', 'aria-label': '附近的 Wi-Fi' });
  const password = document.createElement('input');
  password.type = 'password';
  password.id = 'device-wifi-password';
  password.autocomplete = 'off';
  password.maxLength = 63;
  password.required = true;
  const showPassword = document.createElement('input');
  showPassword.type = 'checkbox';
  showPassword.addEventListener('change', () => { password.type = showPassword.checked ? 'text' : 'password'; });
  const passwordFields = h('div', { class: 'device-wifi-password' },
    h('label', { for: password.id }, 'Wi-Fi 密码'), password,
    h('label', { class: 'device-wifi-reveal' }, showPassword, '显示密码'));
  const selectedName = h('h3');
  const submit = button('连接', () => { void connect(); }, 'btn btn-primary');
  const form = h('form', { class: 'device-wifi-form', hidden: true }, selectedName, passwordFields, submit);
  form.addEventListener('submit', (event: SubmitEvent) => { event.preventDefault(); void connect(); });
  const refresh = button([icon(RefreshCw), '重新搜索'], () => { void scan(); }, 'btn');
  let selected: WifiNetwork | undefined;
  let connections: Connection[] = [];
  let lastNetworks: WifiNetwork[] = [];
  let scanning = false, connecting = false, disposed = false, generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clearPassword() {
    password.value = '';
    password.type = 'password';
    showPassword.checked = false;
  }
  function stop() {
    generation += 1;
    clearTimeout(timer);
    timer = undefined;
    scanning = false;
    connecting = false;
    selected = undefined;
    clearPassword();
    form.hidden = true;
  }
  const modal = glassModal({
    variant: 'light', title: 'Wi-Fi 网络', class: 'device-wifi', onClose: stop,
    children: [current, refresh, status, list, form],
  });
  function active(token: number) { return !disposed && modal.isOpen() && token === generation; }
  function controls() {
    refresh.disabled = scanning || connecting;
    submit.disabled = scanning || connecting || !selected;
    password.disabled = connecting;
    showPassword.disabled = connecting;
    for (const row of list.querySelectorAll('button')) row.disabled = scanning || connecting;
  }
  function showConnections() {
    current.textContent = connections.length
      ? connections.map(item => item.type === 'wifi' ? `已连接 Wi-Fi · ${item.name}` : `已连接有线网络 · ${item.name}`).join('；')
      : '当前未连接网络';
  }
  function renderNetworks(networks: WifiNetwork[]) {
    list.replaceChildren();
    for (const network of networks) {
      const connected = connections.some(item => item.type === 'wifi' && item.name === network.ssid);
      const supported = ['open', 'wpa', 'wpa2', 'wpa3'].includes(network.security);
      const row = button([
        icon(network.security === 'open' ? Wifi : LockKeyhole),
        h('span', { class: 'device-wifi-name' }, network.ssid),
        h('span', { class: 'device-wifi-badge' }, connected ? '已连接' : supported ? network.security === 'open' ? '开放' : '需密码' : '暂不支持'),
      ], () => {
        if (connecting || scanning) return;
        selected = supported ? network : undefined;
        clearPassword();
        form.hidden = !supported;
        status.textContent = supported ? '' : '此网络的认证方式暂不支持，请选择其他网络';
        for (const other of list.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === row));
        selectedName.textContent = network.ssid;
        passwordFields.hidden = network.security === 'open';
        password.required = network.security !== 'open';
        controls();
        if (supported && network.security !== 'open') password.focus();
      }, 'btn device-wifi-network');
      row.setAttribute('aria-pressed', 'false');
      list.append(row);
    }
  }
  async function scan() {
    if (disposed || scanning || connecting) return;
    const bridge = window.MagicMirrorKiosk;
    if (!bridge?.listWifiNetworks || !bridge.getNetworkStatus || !bridge.connectWifi) {
      status.textContent = '请使用支持 Wi-Fi 管理的 Windows 广告机客户端';
      refresh.disabled = true;
      return;
    }
    const token = ++generation;
    scanning = true;
    selected = undefined;
    clearPassword();
    form.hidden = true;
    status.textContent = '正在搜索附近的 Wi-Fi…';
    controls();
    try {
      const [result, latest] = await Promise.all([bridge.listWifiNetworks(), readConnections(bridge)]);
      if (!active(token)) return;
      const parsed = parseNetworks(result);
      connections = latest;
      lastNetworks = parsed.networks;
      showConnections();
      renderNetworks(parsed.networks);
      status.textContent = parsed.message || (parsed.networks.length ? '' : '未发现 Wi-Fi，请确认无线网卡已启用后重新搜索');
    } catch (error: unknown) {
      if (active(token)) status.textContent = error instanceof Error ? error.message : '搜索失败，请重试';
    } finally {
      if (active(token)) { scanning = false; controls(); }
    }
  }
  async function connect() {
    const bridge = window.MagicMirrorKiosk;
    if (connecting || scanning || !selected || !bridge?.connectWifi) return;
    const network = selected;
    if (network.security !== 'open' && (password.value.length < 8 || password.value.length > 63)) {
      status.textContent = 'Wi-Fi 密码应为 8 至 63 个字符';
      password.focus();
      return;
    }
    const token = ++generation;
    connecting = true;
    controls();
    status.textContent = `正在连接“${network.ssid}”…`;
    try {
      const pending = bridge.connectWifi({ ...network, password: network.security === 'open' ? '' : password.value });
      clearPassword();
      const result: unknown = await pending;
      if (!active(token)) return;
      if (typeof result !== 'object' || result === null || !('started' in result) || result.started !== true) {
        throw new Error(typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
          ? result.message : '客户端未能发起连接，请重试');
      }
      const deadline = Date.now() + 30_000;
      const check = async () => {
        try {
          const latest = await readConnections(bridge);
          if (!active(token)) return;
          connections = latest;
          showConnections();
          if (connections.some(item => item.type === 'wifi' && item.name === network.ssid)) {
            status.textContent = `已连接“${network.ssid}”`;
            connecting = false;
            renderNetworks(lastNetworks);
            controls();
            window.dispatchEvent(new Event('shanshang:sync-request'));
          } else if (Date.now() >= deadline) {
            status.textContent = '尚未连接到所选 Wi-Fi，请检查密码和信号后重试';
            connecting = false;
            controls();
          } else timer = setTimeout(() => { void check(); }, 2000);
        } catch (error: unknown) {
          if (!active(token)) return;
          connecting = false;
          controls();
          status.textContent = error instanceof Error ? error.message : '无法确认连接状态，请重新搜索';
        }
      };
      void check();
    } catch (error: unknown) {
      if (!active(token)) return;
      connecting = false;
      clearPassword();
      controls();
      status.textContent = error instanceof Error ? error.message : '连接失败，请重试';
    }
  }
  const trigger = button([icon(Wifi), h('span', {}, 'Wi-Fi 网络')], () => {
    onOpen?.();
    stop();
    current.textContent = '';
    list.replaceChildren();
    modal.open();
    void scan();
  }, 'btn device-wifi-open');
  return { button: trigger, el: modal.el, dispose() { disposed = true; stop(); modal.close(); } };
}
