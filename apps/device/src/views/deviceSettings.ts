import { Power, LayoutDashboard, CloudDownload, RefreshCw, RotateCw, Presentation, Ruler, createElement } from 'lucide';
import { errorMessage, loadIdentity, request } from '../api.js';
import {
  getDeviceConfig,
  getIdleAdSettings,
  isHomeSizingVisible,
  saveHomeSizingPreference,
  saveIdleAdSettings,
  MAX_IDLE_AD_SECONDS,
} from '../config.js';
import { saveVoicePreference, voicePreferenceEnabled } from '../voice/controls.ts';
import { resetIdle } from '../idle.js';
import { getSyncStatus } from '../deviceSync.ts';
import { pendingDiagnostics } from '../diagnosticQueue.ts';
import { button, h } from '../dom.js';
import { glassModal } from '../glass.js';
import { deviceAdminEntry } from './admin.js';
import type { Navigation } from './consumerCatalog.ts';
import './deviceSettings.css';
import { requestPointsDashboard } from './pointsDashboard';
import { createWifiSettings, type NetworkBridge } from './deviceWifi.ts';
import { createCameraSettings, type CameraBridge } from './deviceCamera.ts';
import { createTryonSettings } from './tryonLimit.ts';
import { createTryonFraming } from './tryonFraming.ts';
import { createSizingCalibration } from './sizingCalibration.ts';
import { createDeviceUpdate } from './deviceUpdate.ts';
import { L } from '../i18n.ts';

interface PowerBridge extends NetworkBridge, CameraBridge {
  shutdownWindowsComputer?: () => Promise<unknown>;
  restartWindowsComputer?: () => Promise<unknown>;
}
declare global {
  interface Window { MagicMirrorKiosk?: PowerBridge }
}

const PIN_RE = /^\d{6}$/;
const MAINTENANCE_WINDOW_MS = 10 * 60_000;
const OFFLINE_LOCK_MS = 60_000;
const OFFLINE_MAX_FAILS = 5;

let maintenanceUnlockedUntil = 0;
let maintenanceSessionPin: string | null = null;
let offlineFailCount = 0;
let offlineLockedUntil = 0;

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => { maintenanceSessionPin = null; });
}

function pinVerifierKey(): string {
  const identity = loadIdentity();
  const code = identity?.shellCode || identity?.code || 'default';
  return `shanshang.maint-pin-verifier.v1.${code}`;
}

function saveOfflinePinVerifier(verifier: string): void {
  if (!verifier.startsWith('pbkdf2$')) return;
  try {
    localStorage.setItem(pinVerifierKey(), verifier);
  } catch (error) {
    console.warn('[settings] 无法保存离线维护 PIN 校验摘要', error);
  }
}

function loadOfflinePinVerifier(): string | null {
  try {
    const raw = localStorage.getItem(pinVerifierKey());
    return raw && raw.startsWith('pbkdf2$') ? raw : null;
  } catch (error) {
    console.warn('[settings] 无法读取离线维护 PIN 校验摘要', error);
    return null;
  }
}

function decodeBase64Bytes(text: string): Uint8Array | null {
  try {
    const bin = atob(text);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function verifyOfflinePin(pin: string, stored: string): Promise<boolean> {
  if (!PIN_RE.test(pin) || !window.crypto?.subtle) return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'pbkdf2') return false;
  const salt = decodeBase64Bytes(parts[1]);
  const expected = decodeBase64Bytes(parts[2]);
  if (!salt || !expected || salt.length < 8 || expected.length !== 32) return false;
  const keyMaterial = await window.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const derived = new Uint8Array(
    await window.crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: salt as BufferSource, iterations: 100_000, hash: 'SHA-256' },
      keyMaterial,
      256,
    ),
  );
  if (derived.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < derived.length; i += 1) diff |= derived[i] ^ expected[i];
  return diff === 0;
}

/** 网页通过客户端的固定指令操作电源。 */
export function createDeviceSettings(nav: Navigation, preview?: { pause(): void; resume(): void }) {
  const icon = (node: Parameters<typeof createElement>[0]) => {
    const element = createElement(node);
    element.setAttribute('aria-hidden', 'true');
    return element;
  };
  let pending = false, disposed = false;
  function powerAction(kind: 'restart' | 'shutdown', label: string, verb: string, description: string) {
    const method = kind === 'restart' ? 'restartWindowsComputer' : 'shutdownWindowsComputer';
    const supported = () => typeof window.MagicMirrorKiosk?.[method] === 'function';
    const status = h('p', { class: 'device-power-status', role: 'alert' });
    const cancel = button('取消', () => confirmation.close(), 'btn btn-ghost');
    const confirm = button(`确认${verb}`, async () => {
      if (pending || disposed) return;
      const bridge = window.MagicMirrorKiosk;
      const execute = bridge?.[method];
      if (typeof execute !== 'function') {
        status.textContent = `${verb}需要支持此功能的 Windows 广告机客户端`;
        return;
      }
      pending = true;
      confirm.disabled = true;
      cancel.disabled = true;
      status.textContent = `正在发送${verb}指令…`;
      try {
        const result = await execute.call(bridge);
        if (disposed) return;
        if (typeof result !== 'object' || result === null
          || (kind === 'restart' && (!('restart' in result) || result.restart !== true))
          || (kind === 'shutdown' && (!('shutdown' in result) || result.shutdown !== true))) {
          throw new Error(`客户端未确认${verb}指令，请更新客户端后重试`);
        }
        status.textContent = `${verb}指令已发送`;
        cancel.disabled = false;
        cancel.textContent = '关闭提示';
      } catch (error) {
        if (disposed) return;
        pending = false;
        confirm.disabled = false;
        cancel.disabled = false;
        status.textContent = error instanceof Error ? error.message : `${verb}失败，请重试`;
      }
    }, 'btn btn-danger');
    const confirmation = glassModal({
      variant: 'light', title: `${label}确认`, class: 'device-settings device-power-confirm',
      children: [h('p', {}, description), status,
        h('div', { class: 'device-settings-actions' }, cancel, confirm)],
    });
    const trigger = button([icon(kind === 'restart' ? RotateCw : Power), h('span', {}, label)], () => {
      if (pending || !supported()) return;
      status.textContent = '';
      confirm.disabled = false;
      confirmation.open();
    }, 'btn btn-danger device-settings-row');
    return { trigger, confirmation, supported };
  }
  const shutdown = powerAction('shutdown', '关闭设备', '关机', '确认关闭这台广告机？关闭后需要按设备电源键重新开机。');
  const restart = powerAction('restart', '重启设备', '重启', '确认重启这台广告机？当前操作会中断。');
  const note = h('p', { class: 'device-settings-note' });
  const syncStatus = h('p', { class: 'device-settings-note', role: 'status' });
  const updateSync = () => {
    const value = getSyncStatus();
    const labels = { idle: '资料同步完成', syncing: '正在同步', deferred: '使用中，资料更新已延后', offline: '离线，等待恢复后补传', error: '同步未完成，稍后重试' };
    syncStatus.textContent = `${value.lastSuccessAt ? labels[value.state] : value.state === 'idle' ? '等待首次同步' : labels[value.state]}${value.lastSuccessAt ? ` · ${new Date(value.lastSuccessAt).toLocaleTimeString('zh-CN')}` : ''} · 待传诊断${pendingDiagnostics()}条`;
  };
  window.addEventListener('shanshang:sync-status', updateSync);
  const wifi = createWifiSettings(() => settings.close());
  const camera = createCameraSettings(() => { preview?.pause(); settings.close(); }, () => preview?.resume());
  const timing = createTryonSettings();
  const framing = createTryonFraming(() => preview?.pause(), () => preview?.resume());
  const sizingCalibration = createSizingCalibration(
    () => (Date.now() < maintenanceUnlockedUntil ? maintenanceSessionPin : null),
    () => { preview?.pause(); settings.close(); sizingHomeModal.close(); },
    () => preview?.resume(),
  );
  const currentDeviceCode = () => {
    const id = loadIdentity();
    return id?.shellCode || id?.code || '';
  };
  const sizingSwitch = document.createElement('input');
  sizingSwitch.type = 'checkbox';
  sizingSwitch.className = 'sizing-home-switch';
  sizingSwitch.setAttribute('role', 'switch');
  sizingSwitch.setAttribute('aria-label', L('首页显示体型尺码', 'Show Body & Size on Home'));
  const sizingTriggerText = h('span', {}, '');
  let sizingVisibilityDirty = false;
  const syncSizingSwitchUi = () => {
    const visible = isHomeSizingVisible(currentDeviceCode());
    sizingSwitch.checked = visible;
    sizingTriggerText.textContent = L(
      `体型尺码（${visible ? '首页已显示' : '首页已隐藏'}）`,
      `Body & Size (${visible ? 'Visible' : 'Hidden'})`,
    );
  };
  sizingSwitch.addEventListener('change', () => {
    saveHomeSizingPreference(currentDeviceCode(), sizingSwitch.checked);
    sizingVisibilityDirty = true;
    syncSizingSwitchUi();
  });
  const flushSizingToggle = () => {
    resetIdle();
    if (sizingVisibilityDirty) {
      sizingVisibilityDirty = false;
      window.dispatchEvent(new Event('shanshang:sizing-toggle'));
    }
  };
  const sizingHomeModal = glassModal({
    variant: 'light',
    title: L('体型尺码设置', 'Body & Size Settings'),
    class: 'device-settings sizing-home-modal',
    onClose: flushSizingToggle,
    children: [
      h('label', { class: 'sizing-home-toggle-row' },
        h('span', { class: 'sizing-home-toggle-copy' },
          h('span', { class: 'sizing-home-toggle-title' }, L('首页显示体型尺码', 'Show Body & Size on Home')),
          h('span', { class: 'sizing-home-toggle-desc' }, L('只控制首页是否显示 Coming Soon 卡片，顾客暂不能使用。', 'Controls the Coming Soon card on the home screen. Body & Size is not open to visitors yet.')),
        ),
        sizingSwitch,
      ),
      h('p', { class: 'device-settings-note' }, L(
        '可选功能：如需让机器在顾客站定后自动估算身高（免点选身高档位），可点下方进入大屏机位标定，拍到头到膝盖即可。',
        'Optional: calibrate once if you want automatic height estimation without tapping height chips.',
      )),
      sizingCalibration.button,
      h('div', { class: 'device-settings-actions' },
        button(L('关闭', 'Close'), () => { sizingHomeModal.close(); flushSizingToggle(); }, 'btn btn-ghost'),
      ),
    ],
  });
  const sizingSettingsBtn = button([icon(Ruler), sizingTriggerText], () => {
    syncSizingSwitchUi();
    settings.close();
    sizingHomeModal.open();
  }, 'btn device-settings-row');
  syncSizingSwitchUi();
  const appUpdate = createDeviceUpdate(() => settings.close());
  let voiceToggle: HTMLInputElement | undefined;
  let voiceRow: HTMLElement | undefined;
  if (import.meta.env.VITE_PRODUCT_EDITION !== 'buyout') {
    voiceToggle = document.createElement('input');
    voiceToggle.type = 'checkbox';
    voiceToggle.setAttribute('role', 'switch');
    voiceToggle.setAttribute('aria-label', '语音助手（实验）');
    voiceRow = h('label', { class: 'idle-ad-toggle', hidden: true }, voiceToggle, '语音助手（实验）');
    voiceToggle.addEventListener('change', () => {
      try { saveVoicePreference(voiceToggle.checked); }
      catch { voiceToggle.checked = !voiceToggle.checked; note.textContent = '语音设置未能保存'; note.hidden = false; }
    });
  }
  const updateVoiceSettings = () => {
    if (import.meta.env.VITE_PRODUCT_EDITION !== 'buyout' && voiceRow && voiceToggle) {
      voiceRow.hidden = getDeviceConfig().voiceAgent.enabled !== true;
      if (!voiceRow.hidden) voiceToggle.checked = voicePreferenceEnabled();
    }
  };
  window.addEventListener('shanshang:data-sync', updateVoiceSettings);
  const idleEnabled = document.createElement('input');
  idleEnabled.type = 'checkbox';
  const idleSeconds = document.createElement('input');
  idleSeconds.type = 'text';
  idleSeconds.id = 'idle-ad-seconds';
  idleSeconds.inputMode = 'numeric';
  idleSeconds.autocomplete = 'off';
  const idleError = h('p', { class: 'device-power-status', role: 'alert' });
  const adVolume = document.createElement('input');
  adVolume.type = 'range';
  adVolume.id = 'idle-ad-volume';
  adVolume.min = '0';
  adVolume.max = '100';
  const adVolumeValue = h('output', { for: adVolume.id, 'aria-live': 'off' });
  const soundError = h('p', { class: 'device-power-status', role: 'alert' });
  let testingSound = false;
  const testSound = button(L('试听', 'Test Sound'), async () => {
    testingSound = testSound.disabled = true;
    soundError.textContent = '';
    let audio: AudioContext | undefined;
    try {
      audio = new AudioContext();
      await audio.resume();
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      const now = audio.currentTime;
      tone.frequency.value = 660;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(0.18 * adVolume.valueAsNumber / 100, now + 0.03);
      gain.gain.linearRampToValueAtTime(0, now + 0.4);
      tone.connect(gain).connect(audio.destination);
      await new Promise<void>(resolve => {
        tone.onended = () => resolve();
        tone.start();
        tone.stop(now + 0.4);
      });
    } catch {
      soundError.textContent = L('无法播放测试音', 'Could not play the test sound');
    } finally {
      void audio?.close();
      testingSound = false;
      testSound.disabled = adVolume.valueAsNumber === 0;
    }
  }, 'btn btn-ghost');
  const updateAdVolume = () => {
    adVolumeValue.textContent = `${adVolume.value}%`;
    testSound.disabled = testingSound || adVolume.valueAsNumber === 0;
  };
  adVolume.addEventListener('input', updateAdVolume);
  const idleAds = glassModal({
    variant: 'light', title: '广告轮播设置', class: 'device-settings idle-ad-settings',
    onClose: resetIdle,
    children: [
      h('label', { class: 'idle-ad-toggle' }, idleEnabled, '开启空闲自动轮播'),
      h('label', { for: idleSeconds.id }, '无操作等待时长（秒）'),
      idleSeconds,
      h('label', { for: adVolume.id }, L('广告音量', 'Ad Volume')),
      h('div', { class: 'idle-ad-volume' }, adVolume, adVolumeValue),
      h('p', { class: 'device-settings-note' }, L('0% 为静音。调高后可试听；此设置不改变系统音量。', '0% is muted. Raise the volume to test sound. This does not change system volume.')),
      testSound, soundError, idleError,
      h('div', { class: 'device-settings-actions' },
        button('取消', () => { idleAds.close(); resetIdle(); }, 'btn btn-ghost'),
        button('保存', () => {
          const identity = loadIdentity();
          const text = idleSeconds.value.trim();
          const seconds = /^\d+$/.test(text) ? Number(text) : NaN;
          if (idleEnabled.checked && (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_IDLE_AD_SECONDS)) {
            idleError.textContent = `请输入 1～${MAX_IDLE_AD_SECONDS} 之间的整数`;
            return;
          }
          const code = identity?.shellCode || identity?.code || '';
          try {
            saveIdleAdSettings(code, { enabled: idleEnabled.checked,
              seconds: idleEnabled.checked ? seconds : getIdleAdSettings(code).seconds, volume: adVolume.valueAsNumber });
          } catch (error) {
            idleError.textContent = error instanceof Error ? error.message : '未能保存轮播设置';
            return;
          }
          idleAds.close();
          resetIdle();
        }, 'btn btn-primary')),
    ],
  });
  idleEnabled.addEventListener('change', () => {
    idleSeconds.disabled = !idleEnabled.checked;
    idleError.textContent = '';
  });
  wifi.button.classList.add('device-settings-row');
  timing.button.classList.add('device-settings-row');
  const settings = glassModal({
    variant: 'light', title: L('设备设置', 'Device Settings'), class: 'device-settings',
    children: [
      button([icon(LayoutDashboard), h('span', {}, L('积分查看', 'View Points'))], () => { settings.close(); requestPointsDashboard(); }, 'btn device-settings-row'),
      wifi.button,
      camera.button,
      timing.button,
      framing.button,
      sizingSettingsBtn,
      voiceRow,
      button([icon(Presentation), h('span', {}, L('广告轮播设置', 'Standby Ads'))], () => {
        const identity = loadIdentity();
        const saved = getIdleAdSettings(identity?.shellCode || identity?.code || '');
        idleEnabled.checked = saved.enabled;
        idleSeconds.disabled = !saved.enabled;
        idleSeconds.value = String(saved.seconds);
        adVolume.value = String(saved.volume);
        updateAdVolume();
        soundError.textContent = '';
        idleError.textContent = '';
        settings.close();
        idleAds.open();
      }, 'btn device-settings-row'),
      button([icon(LayoutDashboard), h('span', {}, L('后台管理', 'Admin Panel'))], () => {
        settings.close();
        nav.push(deviceAdminEntry);
      }, 'btn device-settings-row'),
      button([icon(CloudDownload), h('span', {}, L('立即同步', 'Sync Now'))], () => {
        window.dispatchEvent(new Event('shanshang:sync-request')); updateSync();
      }, 'btn device-settings-row'), syncStatus,
      button([icon(RefreshCw), h('span', {}, L('刷新页面', 'Reload Page'))], () => window.location.reload(), 'btn device-settings-row'),
      appUpdate.button,
      restart.trigger, shutdown.trigger, note,
    ],
  });
  const openSettingsModal = () => {
    updateSync();
    updateVoiceSettings();
    syncSizingSwitchUi();
    shutdown.trigger.disabled = !shutdown.supported();
    restart.trigger.disabled = !restart.supported();
    note.textContent = shutdown.trigger.disabled ? '关机需要使用 Windows 广告机客户端'
      : restart.trigger.disabled ? '重启需要更新 Windows 广告机客户端' : '';
    note.hidden = !note.textContent;
    settings.open();
  };

  let verifyingPin = false;
  const pinInput = document.createElement('input');
  pinInput.type = 'password';
  pinInput.inputMode = 'numeric';
  pinInput.maxLength = 6;
  pinInput.autocomplete = 'off';
  pinInput.placeholder = L('请输入 6 位维护 PIN 码', 'Enter 6-digit Maintenance PIN');
  pinInput.setAttribute('aria-label', L('维护 PIN 码', 'Maintenance PIN'));
  const pinError = h('p', { class: 'device-power-status', role: 'alert' });
  const pinSubmit = button(L('确认进入', 'Unlock'), () => { void submitMaintenancePin(); }, 'btn btn-primary');
  const pinCancel = button(L('取消', 'Cancel'), () => {
    pinGate.close();
    resetIdle();
  }, 'btn btn-ghost');
  const pinGate = glassModal({
    variant: 'light',
    title: L('设备维护验证', 'Maintenance PIN'),
    class: 'device-settings device-pin-gate',
    onClose: resetIdle,
    children: [
      h('p', { class: 'device-settings-note' }, L('仅限门店运维人员操作，请输入 6 位维护 PIN 码解锁设置面板。', 'Store staff only. Enter the 6-digit PIN to open device settings.')),
      pinInput,
      pinError,
      h('div', { class: 'device-settings-actions' }, pinCancel, pinSubmit),
    ],
  });
  pinInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void submitMaintenancePin();
    }
  });

  async function submitMaintenancePin() {
    if (verifyingPin || disposed) return;
    const pin = pinInput.value.trim();
    if (!PIN_RE.test(pin)) {
      pinError.textContent = '请输入 6 位数字维护 PIN 码';
      return;
    }
    verifyingPin = true;
    pinSubmit.disabled = true;
    pinError.textContent = '';
    try {
      const { status, data } = await request('device/maintenance/verify', {
        method: 'POST',
        body: { pin },
        timeoutMs: 8000,
      });
      if (disposed) return;
      if (status === 200 && data?.ok === true) {
        if (typeof data.verifier === 'string') saveOfflinePinVerifier(data.verifier);
        const nowMs = Date.now();
        maintenanceUnlockedUntil = Math.min(
          nowMs + MAINTENANCE_WINDOW_MS,
          typeof data.validUntil === 'number' && data.validUntil > nowMs ? data.validUntil : nowMs + MAINTENANCE_WINDOW_MS,
        );
        maintenanceSessionPin = pin;
        offlineFailCount = 0;
        offlineLockedUntil = 0;
        pinInput.value = '';
        pinGate.close();
        openSettingsModal();
        return;
      }
      pinError.textContent = errorMessage(data, status === 429 ? 'PIN 连续错误过多，请稍后重试' : '维护 PIN 码不正确');
    } catch {
      if (disposed) return;
      const nowMs = Date.now();
      if (offlineLockedUntil > nowMs) {
        const left = Math.ceil((offlineLockedUntil - nowMs) / 1000);
        pinError.textContent = `离线验证失败过多，请 ${left} 秒后重试`;
        return;
      }
      const cached = loadOfflinePinVerifier();
      if (!cached) {
        pinError.textContent = '当前离线且本机尚未缓存维护校验凭证，请联网后验证';
        return;
      }
      const ok = await verifyOfflinePin(pin, cached).catch(() => false);
      if (disposed) return;
      if (ok) {
        offlineFailCount = 0;
        offlineLockedUntil = 0;
        maintenanceUnlockedUntil = Date.now() + MAINTENANCE_WINDOW_MS;
        pinInput.value = '';
        pinGate.close();
        openSettingsModal();
      } else {
        offlineFailCount += 1;
        if (offlineFailCount >= OFFLINE_MAX_FAILS) {
          offlineFailCount = 0;
          offlineLockedUntil = Date.now() + OFFLINE_LOCK_MS;
          pinError.textContent = '离线验证失败过多，请 60 秒后重试';
        } else {
          pinError.textContent = '维护 PIN 码不正确（离线验证）';
        }
      }
    } finally {
      verifyingPin = false;
      if (!disposed) pinSubmit.disabled = false;
    }
  }

  const openWithGate = () => {
    if (Date.now() < maintenanceUnlockedUntil) {
      openSettingsModal();
      return;
    }
    pinInput.value = '';
    pinError.textContent = '';
    pinGate.open();
    pinInput.focus();
  };

  return {
    openWithGate,
    layers: [pinGate.el, settings.el, appUpdate.layer, shutdown.confirmation.el, restart.confirmation.el, wifi.el, camera.el, timing.layer, framing.layer, sizingHomeModal.el, sizingCalibration.layer, idleAds.el],
    dispose() {
      disposed = true;
      window.removeEventListener('shanshang:sync-status', updateSync);
      window.removeEventListener('shanshang:data-sync', updateVoiceSettings);
      pinGate.close();
      settings.close();
      appUpdate.dispose();
      shutdown.confirmation.close();
      restart.confirmation.close();
      wifi.dispose();
      camera.dispose();
      timing.dispose();
      framing.dispose();
      sizingHomeModal.close();
      sizingCalibration.dispose();
      idleAds.close();
    },
  };
}
