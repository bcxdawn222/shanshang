import { loadIdentity } from '../api.js';
import { getTryonSeconds, MAX_TRYON_SECONDS, saveTryonSeconds, getCharacterSeconds, saveCharacterSeconds } from '../config.js';
import { isCharacterSeconds, MAX_CHARACTER_SECONDS } from '../../../../packages/shared/src/consumer.ts';
import { button, h } from '../dom.js';
import { glassModal } from '../glass.js';
import { L } from '../i18n.ts';
interface Actions {
  onEnd: () => void;
  onBack: () => void;
  onExpire?: () => void;
  list?: boolean;
}

function deviceCode() {
  const identity = loadIdentity();
  return identity?.shellCode || identity?.code || '';
}

export function createTryonSettings() {
  const input: HTMLInputElement = document.createElement('input');
  input.id = 'tryon-seconds';
  input.type = 'text';
  input.inputMode = 'numeric';
  input.autocomplete = 'off';
  const listInput = document.createElement('input');
  listInput.id = 'flash-seconds';
  listInput.type = 'number';
  listInput.min = '1';
  listInput.max = String(MAX_TRYON_SECONDS);
  listInput.step = '1';
  const characterInput = document.createElement('input');
  characterInput.id = 'character-seconds';
  characterInput.type = 'number';
  characterInput.min = '1';
  characterInput.max = String(MAX_CHARACTER_SECONDS);
  characterInput.step = '1';
  const errorText = h('p', { class: 'error', role: 'alert' });
  function save() {
    try {
      const text = input.value.trim();
      const listText = listInput.value.trim();
      const values = [text, listText].map(value => /^\d+$/.test(value) ? Number(value) : NaN);
      if (values.some(value => !Number.isInteger(value) || value < 1 || value > MAX_TRYON_SECONDS)) {
        throw new Error(`请输入 1～${MAX_TRYON_SECONDS} 之间的整数`);
      }
      const characterText = characterInput.value.trim();
      const seconds = /^\d+$/.test(characterText) ? Number(characterText) : NaN;
      if (!isCharacterSeconds(seconds)) throw new Error(`角色体验请输入 1～${MAX_CHARACTER_SECONDS} 之间的整数`);
      saveTryonSeconds(deviceCode(), values[0]);
      saveTryonSeconds(deviceCode(), values[1], true);
      saveCharacterSeconds(deviceCode(), seconds);
      modal.close();
    } catch (error) {
      errorText.textContent = error instanceof Error ? error.message : '未能保存时长';
    }
  }
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') save();
  });
  listInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') save();
  });
  characterInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') save();
  });
  const modal = glassModal({
    variant: 'light', title: '试穿时长', class: 'tryon-settings',
    children: [
      h('label', { for: input.id }, '每次试穿（秒）'), input,
      h('label', { for: listInput.id }, '闪裳列表每件（秒）'), listInput,
      h('p', { class: 'tryon-settings-effective' }, `最长 ${MAX_TRYON_SECONDS} 秒`),
      h('label', { for: characterInput.id }, '角色体验（秒）'), characterInput,
      h('p', { class: 'tryon-settings-effective' }, `最长 ${MAX_CHARACTER_SECONDS} 秒`),
      errorText,
      button('保存', save, 'btn btn-primary'),
    ],
  });

  const settings = button('时长设置', () => {
    input.value = String(getTryonSeconds(deviceCode()));
    listInput.value = String(getTryonSeconds(deviceCode(), true));
    characterInput.value = String(getCharacterSeconds(deviceCode()));
    errorText.textContent = '';
    modal.open();
  }, 'btn btn-ghost tryon-settings-open');
  return { button: settings, layer: modal.el, dispose: modal.close };
}

/** 首帧后开始一轮计时；换衣、重连和设置操作都不延长这一轮。 */
export function createTryonLimit({ onEnd, onBack, onExpire = onEnd, list = false }: Actions) {
  let deadline = 0;
  let pausedRemainingMs = 0;
  let disposed = false;
  const remaining = h('span', { class: 'tryon-remaining', role: 'timer', 'aria-label': L('本轮剩余时间', 'Time Remaining') });
  const end = button(L('结束试穿', 'End Try-On'), onEnd, 'btn btn-danger tryon-end');
  end.disabled = true;
  const controls = h('div', { class: 'tryon-controls' },
    h('div', { class: 'tryon-time' }, h('span', {}, L('本轮剩余', 'Time Left')), remaining),
    h('div', { class: 'tryon-commands' }, end,
      button(L('返回', 'Back'), onBack, 'btn btn-ghost tryon-back')));

  function show(seconds: number) {
    remaining.textContent = `00:${String(seconds).padStart(2, '0')}`;
  }

  function stop() {
    deadline = 0;
    pausedRemainingMs = 0;
    end.disabled = true;
    show(0);
  }
  stop();

  function tick() {
    if (disposed || !deadline) return;
    const seconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
    show(seconds);
    if (seconds === 0) {
      stop();
      onExpire();
    }
  }
  const timer = setInterval(tick, 250);
  return {
    controls, layers: [],
    prepare() {
      if (!deadline && !pausedRemainingMs) show(getTryonSeconds(deviceCode(), list));
      end.disabled = false;
    },
    start() {
      if (!deadline) {
        const ms = pausedRemainingMs > 0 ? pausedRemainingMs : getTryonSeconds(deviceCode(), list) * 1000;
        pausedRemainingMs = 0;
        deadline = performance.now() + ms;
      }
      end.disabled = false;
      tick();
    },
    pause() {
      if (!deadline) return;
      pausedRemainingMs = Math.max(1000, deadline - performance.now());
      deadline = 0;
      show(Math.ceil(pausedRemainingMs / 1000));
    },
    resetForNext() {
      deadline = 0;
      pausedRemainingMs = 0;
      show(getTryonSeconds(deviceCode(), list));
      end.disabled = false;
    },
    stop,
    dispose() {
      disposed = true;
      clearInterval(timer);
      stop();
    },
  };
}
