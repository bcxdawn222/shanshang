import { Mic, Square, Send, createElement } from 'lucide';
import { h, button } from '../dom.js';
import { resetIdle } from '../idle.js';
import { randomUuid } from '../randomId.ts';
import { AgentApiError, createAgentApi } from './agentApi.ts';
import { createAgentTools, currentPageContext } from './agentTools.ts';
import { getGeneration, isVoiceActive, setVoiceActive, type Command } from './controls.ts';
import { VoiceSession } from './voiceSession.ts';
import type { Navigation } from '../views/consumerCatalog.ts';
import './voice.css';

export { isVoiceActive, advanceGeneration } from './controls.ts';
export interface WidgetConfig { maxAudioSeconds: number; maxTextLength: number; devTextInput: boolean }

export function createVoiceAgentWidget({ nav, config, onExhausted }: {
  nav: Navigation; config: WidgetConfig; onExhausted(): void;
}) {
  let disposed = false, waiting = false;
  let controller: AbortController | undefined;
  let activeTimer: ReturnType<typeof setInterval> | undefined;
  let pressedAt = 0, pointerHeld = false;
  let epoch = 0;
  const api = createAgentApi();
  const tools = createAgentTools({ nav });
  const subtitle = h('p', { class: 'voice-subtitle', role: 'status', 'aria-live': 'polite' });
  const mic = document.createElement('button');
  mic.type = 'button'; mic.className = 'voice-mic'; mic.title = '语音助手'; mic.setAttribute('aria-label', '语音助手');
  const stop = button(createElement(Square), cancel, 'voice-stop');
  stop.title = '停止'; stop.setAttribute('aria-label', '停止语音');
  const text = document.createElement('input');
  text.type = 'text'; text.maxLength = config.maxTextLength; text.setAttribute('aria-label', '语音测试文字');
  const send = button(createElement(Send), () => void submitText(), 'voice-send');
  send.title = '发送'; send.setAttribute('aria-label', '发送语音测试文字');
  const input = h('div', { class: 'voice-text', hidden: !config.devTextInput || new URLSearchParams(location.search).get('home') !== 'demo' }, text, send);
  const root = h('aside', { class: 'voice-agent', 'aria-label': '语音助手' },
    subtitle, input, h('div', { class: 'voice-buttons' }, stop, mic));
  const session = new VoiceSession({
    maxSeconds: config.maxAudioSeconds,
    onState() { update(); },
    onAudio(audio) { void submit({ audio }); },
  });
  function update() {
    const active = waiting || session.busy;
    setVoiceActive(active);
    if (active && !activeTimer) {
      resetIdle();
      activeTimer = setInterval(resetIdle, 4000);
    } else if (!active && activeTimer) {
      clearInterval(activeTimer); activeTimer = undefined; resetIdle();
    }
    root.dataset.state = session.recording ? 'recording' : waiting ? 'thinking' : session.busy ? 'speaking' : 'idle';
    mic.replaceChildren(createElement(session.recording ? Square : Mic));
    mic.setAttribute('aria-label', session.recording ? '结束录音' : '语音助手');
    mic.title = session.recording ? '结束录音' : '语音助手';
    mic.disabled = waiting || session.busy && !session.recording;
    stop.hidden = !active;
    send.disabled = active;
    text.disabled = active;
    if (session.recording) subtitle.textContent = '正在聆听';
    else if (waiting && !subtitle.textContent) subtitle.textContent = '正在思考';
  }
  async function start() {
    if (waiting || disposed || document.visibilityState === 'hidden') return;
    if (session.recording) { session.stop(); return; }
    waiting = true; subtitle.textContent = ''; update();
    try {
      waiting = false;
      await session.start();
    } catch (error) {
      subtitle.textContent = '麦克风不可用';
      console.warn('[voice] 麦克风打开失败', error);
    } finally { waiting = false; update(); }
  }
  mic.addEventListener('pointerdown', event => {
    if (event.button !== 0 || mic.disabled) return;
    event.preventDefault();
    mic.setPointerCapture(event.pointerId);
    pointerHeld = true; pressedAt = performance.now();
    void start().then(() => { if (!pointerHeld && performance.now() - pressedAt >= 250) session.stop(); });
  });
  mic.addEventListener('pointerup', event => {
    if (!pointerHeld) return;
    pointerHeld = false;
    if (mic.hasPointerCapture(event.pointerId)) mic.releasePointerCapture(event.pointerId);
    if (performance.now() - pressedAt >= 250) session.stop();
  });
  mic.addEventListener('pointercancel', () => { pointerHeld = false; session.cancel(); });
  mic.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (!event.repeat) void start(); }
  });
  text.addEventListener('keydown', event => { if (event.key === 'Enter') void submitText(); });
  async function submitText() {
    const value = text.value.trim();
    if (!value || isVoiceActive() || disposed) return;
    text.value = '';
    await submit({ text: value });
  }
  async function submit(value: { audio?: Blob; text?: string }) {
    if (disposed) return;
    const currentEpoch = ++epoch, generation = getGeneration();
    waiting = true; subtitle.textContent = '正在思考'; update();
    const abort = new AbortController();
    controller = abort;
    let reply = '', command: Command | undefined;
    try {
      const pageContext = await currentPageContext();
      if (generation !== getGeneration() || abort.signal.aborted) return;
      const done = await api.turn({ ...value, pageContext, generation, clientTurnId: randomUuid() }, event => {
        if (event.type === 'transcript') subtitle.textContent = event.text;
        if (event.type === 'text') { reply = (reply + event.delta).slice(0, 200); subtitle.textContent = reply; }
        if (event.type === 'error') subtitle.textContent = event.message;
        if (event.type === 'command') command = event.command;
      }, abort.signal);
      if (abort.signal.aborted || currentEpoch !== epoch) return;
      const tasks: Promise<void>[] = [];
      if (command && !done.replay && done.status === 'completed') {
        const currentCommand = command;
        tasks.push(tools.execute(currentCommand, ack => {
          const ackSignal = abort.signal.aborted && ack.status === 'rejected' && ack.reason === 'USER_CANCELLED'
            ? AbortSignal.timeout(3000) : abort.signal;
          return api.ack(currentCommand, ack, ackSignal);
        }));
      }
      if (done.speech) {
        tasks.push((async () => {
          let speech: Blob | null = null;
          try { speech = await api.speech(done.turnId, abort.signal); } catch { speech = null; }
          if (!abort.signal.aborted && currentEpoch === epoch) {
            waiting = false;
            if (speech) await session.play(speech);
            else if (reply) await session.speakLocal(reply);
          }
        })());
      }
      if (tasks.length) await Promise.all(tasks);
      if (abort.signal.aborted || currentEpoch !== epoch) return;
      if (done.budget === 'exhausted') onExhausted();
    } catch (error) {
      if (abort.signal.aborted || disposed || currentEpoch !== epoch) return;
      subtitle.textContent = error instanceof Error ? error.message : '语音暂时不可用';
      if (error instanceof AgentApiError && ['AGENT_BUDGET_EXHAUSTED', 'AGENT_NOT_ENABLED'].includes(error.code)) onExhausted();
    } finally {
      if (currentEpoch === epoch) { controller = undefined; waiting = false; update(); }
    }
  }
  function cancel() {
    epoch++; controller?.abort(); controller = undefined;
    tools.cancel(); waiting = false; session.cancel(); subtitle.textContent = ''; update();
  }
  document.body.append(root);
  update();
  return {
    update(next: WidgetConfig) { text.maxLength = next.maxTextLength; input.hidden = !next.devTextInput || new URLSearchParams(location.search).get('home') !== 'demo'; },
    destroy() {
      if (disposed) return;
      disposed = true; cancel(); tools.destroy(); session.destroy();
      clearInterval(activeTimer); activeTimer = undefined; setVoiceActive(false); root.remove();
    },
  };
}
