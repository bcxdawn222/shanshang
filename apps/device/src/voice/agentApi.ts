import { notifyDeviceAccessDenied, prepareDeviceRequest } from '../api.js';
import type { Ack, Command, PageContext } from './controls.ts';

export interface DoneEvent {
  turnId: string; status: 'completed' | 'failed' | 'rejected';
  speech: boolean; budget: 'ok' | 'warn' | 'exhausted'; replay: boolean;
}
export type AgentEvent =
  | { type: 'transcript'; turnId: string; text: string }
  | { type: 'text'; turnId: string; delta: string }
  | { type: 'command'; command: Command }
  | { type: 'error'; turnId: string; code: string; message: string; retryable: boolean }
  | { type: 'done'; value: DoneEvent };

const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const turnIdValid = (v: unknown): v is string => typeof v === 'string' && /^at_[A-Za-z0-9_-]{22}$/.test(v);

export class AgentApiError extends Error {
  constructor(public code: string, message: string, public status = 0) { super(message); }
}

function parseEvent(name: string, value: unknown): AgentEvent {
  if (!object(value) || !turnIdValid(value.turnId)) throw new AgentApiError('AGENT_BAD_RESPONSE', '语音响应格式不正确');
  const turnId = value.turnId;
  if (name === 'transcript' && typeof value.text === 'string') return { type: name, turnId, text: value.text.slice(0, 200) };
  if (name === 'text' && typeof value.delta === 'string') return { type: name, turnId, delta: value.delta.slice(0, 200) };
  if (name === 'command' && typeof value.commandId === 'string' && /^ac_[A-Za-z0-9_-]{22}$/.test(value.commandId)
    && typeof value.generation === 'number' && Number.isInteger(value.generation) && value.generation >= 0
    && value.generation <= 2147483647
    && (value.tool === 'recommend_garments' || value.tool === 'try_on_garment' || value.tool === 'tryon_step' || value.tool === 'take_snapshot')) {
    return { type: name, command: { turnId, commandId: value.commandId, generation: value.generation, tool: value.tool, args: value.args } };
  }
  if (name === 'error' && typeof value.code === 'string' && typeof value.message === 'string' && typeof value.retryable === 'boolean') {
    return { type: name, turnId, code: value.code, message: value.message.slice(0, 200), retryable: value.retryable };
  }
  if (name === 'done' && (value.status === 'completed' || value.status === 'failed' || value.status === 'rejected')
    && (value.budget === 'ok' || value.budget === 'warn' || value.budget === 'exhausted')
    && typeof value.speech === 'boolean' && typeof value.replay === 'boolean') {
    return { type: name, value: { turnId, status: value.status, budget: value.budget, speech: value.speech, replay: value.replay } };
  }
  throw new AgentApiError('AGENT_BAD_RESPONSE', '语音响应格式不正确');
}

/** 逐行解析，保留半行和 UTF-8 半字符；注释心跳不形成事件。 */
export async function readAgentEvents(stream: ReadableStream<Uint8Array>, onEvent: (event: AgentEvent) => void): Promise<DoneEvent> {
  const reader = stream.getReader(), decoder = new TextDecoder();
  let pending = '', name = '', data: string[] = [], dataSize = 0, done: DoneEvent | undefined;
  let commandSeen = false, textSeen = false, transcriptSeen = false, errorSeen = false, turn = '';
  const frame = () => {
    if (!data.length) { name = ''; dataSize = 0; return; }
    if (done) throw new AgentApiError('AGENT_BAD_RESPONSE', '语音响应结束后仍有数据');
    const raw: unknown = JSON.parse(data.join('\n'));
    const event = parseEvent(name, raw);
    name = ''; data = []; dataSize = 0;
    const id = event.type === 'command' ? event.command.turnId : event.type === 'done' ? event.value.turnId : event.turnId;
    if (turn && turn !== id) throw new AgentApiError('AGENT_BAD_RESPONSE', '语音响应轮次不一致');
    turn = id;
    if (event.type === 'transcript') {
      if (textSeen || commandSeen || transcriptSeen || errorSeen) throw new AgentApiError('AGENT_BAD_RESPONSE', '语音响应顺序不正确');
      transcriptSeen = true;
    }
    if (event.type !== 'done' && errorSeen || event.type === 'text' && commandSeen) {
      throw new AgentApiError('AGENT_BAD_RESPONSE', '语音响应顺序不正确');
    }
    if (event.type === 'text') textSeen = true;
    if (event.type === 'error') errorSeen = true;
    if (event.type === 'command') {
      if (commandSeen) throw new AgentApiError('AGENT_BAD_RESPONSE', '语音响应包含重复指令');
      commandSeen = true;
    }
    if (event.type === 'done') done = event.value;
    onEvent(event);
  };
  const line = (value: string) => {
    if (!value) return frame();
    if (value.startsWith(':')) return;
    const colon = value.indexOf(':');
    const field = colon < 0 ? value : value.slice(0, colon);
    const content = colon < 0 ? '' : value.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') name = content;
    if (field === 'data') {
      dataSize += content.length + 1;
      if (dataSize > 65536) throw new AgentApiError('AGENT_BAD_RESPONSE', '语音响应过大');
      data.push(content);
    }
  };
  try {
    while (true) {
      const part = await reader.read();
      pending += part.done ? decoder.decode() : decoder.decode(part.value, { stream: true });
      if (pending.length + dataSize > 65536) throw new AgentApiError('AGENT_BAD_RESPONSE', '语音响应过大');
      let newline: number;
      while ((newline = pending.indexOf('\n')) !== -1) {
        line(pending.slice(0, newline).replace(/\r$/, ''));
        pending = pending.slice(newline + 1);
      }
      if (part.done) break;
    }
    if (pending) line(pending.replace(/\r$/, ''));
    frame();
    if (!done) throw new AgentApiError('AGENT_BAD_RESPONSE', '语音响应未完整结束');
    return done;
  } finally { reader.releaseLock(); }
}

async function checkResponse(response: Response, auth: string | null) {
  if (response.ok) return;
  const data: unknown = await response.json().catch(() => null);
  notifyDeviceAccessDenied(response.status, data, auth);
  const error = object(data) && object(data.error) ? data.error : undefined;
  const code = typeof error?.code === 'string' ? error.code : response.status === 503 ? 'ENGINE_BUSY' : 'AGENT_REQUEST_FAILED';
  const message = response.status === 503 ? '语音助手暂时不可用，请稍后再试'
    : typeof error?.message === 'string' ? error.message : '语音请求失败，请稍后再试';
  throw new AgentApiError(code, message, response.status);
}

export function createAgentApi(fetchImpl: typeof fetch = fetch) {
  async function withRequest<T>(path: string, init: RequestInit, signal: AbortSignal | undefined,
    consume: (response: Response) => Promise<T>): Promise<T> {
    const { url, headers, auth } = prepareDeviceRequest(path);
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 75000);
    try {
      const response = await fetchImpl(url, { ...init, headers: { ...headers, ...init.headers }, signal: controller.signal });
      await checkResponse(response, auth);
      return await consume(response);
    } catch (error) {
      if (signal?.aborted) throw new DOMException('语音已停止', 'AbortError');
      if (controller.signal.aborted) throw new AgentApiError('AGENT_TIMEOUT', '语音请求超时，请重试');
      throw error;
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); controller.abort(); }
  }
  return {
    turn(input: { clientTurnId: string; generation: number; pageContext: PageContext; audio?: Blob; text?: string },
      onEvent: (event: AgentEvent) => void, signal?: AbortSignal) {
      const form = new FormData();
      form.append('clientTurnId', input.clientTurnId);
      form.append('generation', String(input.generation));
      form.append('pageContext', JSON.stringify(input.pageContext));
      if (input.text !== undefined) form.append('text', input.text);
      if (input.audio !== undefined) form.append('audio', input.audio, 'voice.wav');
      return withRequest('device/agent/turns', { method: 'POST', body: form }, signal, async response => {
        if (!response.body) throw new AgentApiError('AGENT_BAD_RESPONSE', '语音响应为空');
        return readAgentEvents(response.body, onEvent);
      });
    },
    ack(command: Command, ack: Ack, signal?: AbortSignal) {
      return withRequest(`device/agent/turns/${encodeURIComponent(command.turnId)}/ack`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ commandId: command.commandId, ...ack }),
      }, signal, async response => { await response.json(); });
    },
    speech(turnId: string, signal?: AbortSignal) {
      return withRequest(`device/agent/turns/${encodeURIComponent(turnId)}/speech`, { method: 'POST' }, signal,
        async response => response.status === 204 ? null : response.blob());
    },
  };
}
