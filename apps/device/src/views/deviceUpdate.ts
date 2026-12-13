import { Info, RefreshCw, createElement } from 'lucide';
import { button, h } from '../dom.js';
import { glassModal } from '../glass.js';
import { resetIdle } from '../idle.js';
import { L, isEn } from '../i18n.ts';
import {
  UPDATE_DELAY_OPTIONS,
  applyShellUpdateNow,
  applyWebHotUpdate,
  checkAllUpdates,
  getUpdateSnapshot,
  hasPendingUpdate,
  saveUpdatePreferences,
  subscribeUpdateSnapshot,
  syncNativeUpdateState,
  type UpdateDelayDays,
  type UpdateSnapshot,
} from '../updateManager.ts';
import './deviceUpdate.css';

function icon(node: Parameters<typeof createElement>[0]) {
  const el = createElement(node);
  el.setAttribute('aria-hidden', 'true');
  return el;
}

function delayLabel(days: UpdateDelayDays): string {
  if (days === 0) return L('无', 'Off');
  return isEn() ? `${days}d` : `${days}天`;
}

function formatDate(ms: number | null | undefined): string {
  if (!ms) return '';
  try {
    return new Date(ms).toISOString().slice(0, 10);
  } catch {
    return '';
  }
}

export function createDeviceUpdate(onBeforeOpen?: () => void) {
  let busy = false;
  let installing = false;

  const badgeDot = h('span', { class: 'update-badge-dot', hidden: true, 'aria-hidden': 'true' });
  const versionTitle = h('h3', { class: 'update-version' }, '');
  const versionSub = h('p', { class: 'update-sub' }, L('启动时会自动检查更新', 'Automatically checks for updates on startup'));
  const buildTag = h('p', { class: 'update-build-tag' }, '');

  const checkBtn = button(
    [icon(RefreshCw), h('span', {}, L('检查更新', 'Check Updates'))],
    () => { void runCheck(); },
    'btn update-check-btn',
  );

  const bannerText = h('p', { class: 'update-banner-text' }, '');
  const progressBar = h('div', { class: 'update-progress-bar' });
  const progressTrack = h('div', { class: 'update-progress-track', hidden: true }, progressBar);
  const webApplyBtn = button(L('立即热更新', 'Reload Now'), () => { applyWebHotUpdate(); }, 'btn btn-primary');
  webApplyBtn.hidden = true;
  const shellApplyBtn = button(L('立即更新客户端', 'Install Client Update'), () => { void runShellInstall(); }, 'btn btn-primary');
  shellApplyBtn.hidden = true;
  const bannerActions = h('div', { class: 'update-banner-actions', hidden: true }, webApplyBtn, shellApplyBtn);
  const banner = h('div', { class: 'update-banner', hidden: true, role: 'status' }, bannerText, progressTrack, bannerActions);

  const autoSwitch = document.createElement('input');
  autoSwitch.type = 'checkbox';
  autoSwitch.className = 'update-switch';
  autoSwitch.setAttribute('role', 'switch');
  autoSwitch.setAttribute('aria-label', L('自动更新', 'Auto Update'));
  autoSwitch.addEventListener('change', () => {
    void saveUpdatePreferences({ autoUpdate: autoSwitch.checked });
  });

  const delayButtons = new Map<UpdateDelayDays, HTMLButtonElement>();
  const delayGroup = h(
    'div',
    { class: 'update-delay-group', role: 'group', 'aria-label': L('更新延迟', 'Update Delay') },
    ...UPDATE_DELAY_OPTIONS.map((days) => {
      const btn = button(delayLabel(days), () => {
        void saveUpdatePreferences({ delayDays: days });
      }, 'update-delay-btn');
      btn.setAttribute('aria-pressed', 'false');
      delayButtons.set(days, btn);
      return btn;
    }),
  );

  const footerNote = h('p', { class: 'update-footer' }, '');

  const card = h(
    'div',
    { class: 'update-card' },
    h('div', { class: 'update-hero' }, h('div', { class: 'update-hero-info' }, versionTitle, versionSub, buildTag), checkBtn),
    banner,
    h('div', { class: 'update-divider' }),
    h(
      'label',
      { class: 'update-row' },
      h(
        'div',
        { class: 'update-row-title' },
        h('span', { class: 'update-label' }, L('自动更新', 'Auto Update')),
        h('span', { class: 'update-hint' }, L('设备空闲时自动热更新网页，并按延迟策略自动升级客户端', 'Automatically hot-reloads web updates and applies client updates when idle')),
      ),
      autoSwitch,
    ),
    h('div', { class: 'update-divider' }),
    h(
      'div',
      { class: 'update-row-stack' },
      h(
        'div',
        { class: 'update-row-title' },
        h('span', { class: 'update-label' }, L('更新延迟', 'Update Delay')),
        h('span', { class: 'update-hint' }, L('仅延迟自动更新等待天数，手动点击检查更新可随时立即更新', 'Delays automatic updates only; manual checks can update anytime')),
      ),
      delayGroup,
    ),
  );

  const modal = glassModal({
    variant: 'light',
    title: L('关于与更新', 'About & Updates'),
    class: 'device-settings device-update-modal',
    onClose: resetIdle,
    children: [card, footerNote],
  });

  function render(snap: UpdateSnapshot) {
    badgeDot.hidden = !hasPendingUpdate();

    versionTitle.textContent = snap.shellVersion
      ? `MagicMirrorDual ${snap.shellVersion}`
      : L('闪裳Live 网页端', 'ShanshangLive Web');
    buildTag.textContent = snap.web.currentBuildId
      ? `${L('网页构建', 'Web Build')} ${snap.web.currentBuildId}`
      : L('开发模式网页', 'Development Web Build');

    autoSwitch.checked = snap.prefs.autoUpdate;
    for (const [days, btn] of delayButtons) {
      btn.setAttribute('aria-pressed', snap.prefs.delayDays === days ? 'true' : 'false');
    }

    const isChecking = busy || snap.web.state === 'checking' || snap.shell.state === 'checking';
    const isDownloading = snap.shell.state === 'downloading';
    checkBtn.disabled = isChecking || isDownloading || installing;
    checkBtn.classList.toggle('is-spinning', isChecking || isDownloading);

    banner.classList.remove('is-ok', 'is-error');
    progressTrack.hidden = true;
    webApplyBtn.hidden = true;
    shellApplyBtn.hidden = true;
    bannerActions.hidden = true;

    const lines: string[] = [];
    if (isChecking) {
      lines.push(L('正在检查网页与客户端更新…', 'Checking web and client updates…'));
    } else if (snap.shell.state === 'installing') {
      lines.push(snap.shell.message || L('正在重启并安装客户端更新…', 'Restarting to install client update…'));
    } else if (isDownloading) {
      const pct = typeof snap.shell.progress === 'number' ? snap.shell.progress : 0;
      lines.push(L(`正在下载客户端 v${snap.shell.availableVersion || ''}（${pct}%）…`, `Downloading client v${snap.shell.availableVersion || ''} (${pct}%)…`));
      progressTrack.hidden = false;
      progressBar.style.width = `${Math.max(4, Math.min(100, pct))}%`;
    } else {
      if (snap.web.state === 'available') {
        lines.push(L('发现新版本网页，可点击下方按钮立即热更新。', 'A new web version is ready to reload.'));
        webApplyBtn.hidden = false;
      } else if (snap.web.state === 'deferred') {
        lines.push(L(`发现新版本网页，按延迟策略将于 ${formatDate(snap.web.deferUntil)} 自动更新。`, `New web build deferred until ${formatDate(snap.web.deferUntil)}.`));
        webApplyBtn.hidden = false;
      }
      if (snap.shell.state === 'downloaded') {
        lines.push(L(`客户端 v${snap.shell.availableVersion || ''} 已下载并校验通过，点击下方按钮立即安装重启。`, `Client v${snap.shell.availableVersion || ''} verified and ready to install.`));
        shellApplyBtn.hidden = false;
      } else if (snap.shell.state === 'available') {
        lines.push(L(`发现客户端新版本 v${snap.shell.availableVersion || ''}，点击检查更新可立即下载。`, `Client v${snap.shell.availableVersion || ''} is available.`));
      } else if (snap.shell.state === 'deferred') {
        lines.push(L(`发现客户端新版本 v${snap.shell.availableVersion || ''}，按延迟策略将于 ${formatDate(snap.shell.deferUntil)} 自动更新。`, `Client v${snap.shell.availableVersion || ''} deferred until ${formatDate(snap.shell.deferUntil)}.`));
      }
      if (snap.web.state === 'error' || snap.shell.state === 'error') {
        banner.classList.add('is-error');
        lines.push(snap.shell.state === 'error' ? snap.shell.message : snap.web.message);
      } else if (!lines.length && (snap.web.state === 'up-to-date' || snap.shell.state === 'up-to-date')) {
        banner.classList.add('is-ok');
        lines.push(L('网页与客户端均已是最新版本。', 'Web and client are up to date.'));
      }
    }

    if (lines.length) {
      banner.hidden = false;
      bannerText.textContent = lines.join(' ');
      bannerActions.hidden = webApplyBtn.hidden && shellApplyBtn.hidden;
    } else {
      banner.hidden = true;
    }

    const timePart = snap.web.checkedAt
      ? `${L('上次检查', 'Last checked')} ${new Date(snap.web.checkedAt).toLocaleTimeString(isEn() ? 'en-US' : 'zh-CN')}`
      : L('尚未手动检查', 'Not checked yet');
    let modePart: string;
    if (snap.shellSupported) {
      modePart = L('支持网页静默热更新与 Windows 客户端自托管自动更新', 'Web hot-reload + Windows self-hosted OTA enabled');
    } else if (snap.shellVersion) {
      modePart = L('网页支持热更新；当前客户端版本需到官网下载页覆盖安装 1.0.10 以开启客户端自动更新', 'Web hot-reload active; install 1.0.10 once to enable Windows shell auto-update');
    } else {
      modePart = L('当前为浏览器运行模式，仅支持网页热更新', 'Browser mode: web hot-reload only');
    }
    footerNote.textContent = `${modePart} · ${timePart}`;
  }

  async function runCheck() {
    if (busy || installing) return;
    busy = true;
    render(getUpdateSnapshot());
    try {
      await checkAllUpdates({ manual: true });
    } finally {
      busy = false;
      render(getUpdateSnapshot());
    }
  }

  async function runShellInstall() {
    if (installing) return;
    installing = true;
    shellApplyBtn.disabled = true;
    try {
      await applyShellUpdateNow();
    } catch (error) {
      installing = false;
      shellApplyBtn.disabled = false;
      banner.hidden = false;
      banner.classList.add('is-error');
      bannerText.textContent = error instanceof Error ? error.message : L('启动更新安装失败', 'Failed to launch installer');
    }
  }

  const unsubscribe = subscribeUpdateSnapshot(render);
  render(getUpdateSnapshot());

  const trigger = button(
    [icon(Info), h('span', {}, L('关于与更新', 'About & Updates')), badgeDot],
    () => {
      onBeforeOpen?.();
      void syncNativeUpdateState();
      render(getUpdateSnapshot());
      modal.open();
    },
    'btn device-settings-row',
  );

  return {
    button: trigger,
    layer: modal.el,
    open: () => {
      onBeforeOpen?.();
      void syncNativeUpdateState();
      render(getUpdateSnapshot());
      modal.open();
    },
    dispose() {
      unsubscribe();
      modal.close();
    },
  };
}
