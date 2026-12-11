import { HttpError } from '../lib/http.js';
import { cleanAgentText, isRecord } from './tools.ts';
import { encodeWav } from './wav.ts';
import type { ChatChunk, VoiceAgentServerConfig, VoiceProvider } from './types.ts';

const MULTIMODAL = '/services/aigc/multimodal-generation/generation';
const fail = (code: string) => new HttpError(502, code, '语音服务暂时不可用');
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function firstChoice(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value) || !Array.isArray(value.choices)) return undefined;
  const first: unknown = value.choices[0];
  return isRecord(first) ? first : undefined;
}
function firstMessage(value: unknown): Record<string, unknown> | undefined {
  const first = firstChoice(value);
  if (!first) return undefined;
  const message = first.delta ?? first.message;
  return isRecord(message) ? message : undefined;
}
function textOf(message: Record<string, unknown> | undefined): string | undefined {
  if (!message) return undefined;
  if (typeof message.content === 'string') return message.content;
  if (Array.isArray(message.content)) {
    return message.content.flatMap((part: unknown) => isRecord(part) && typeof part.text === 'string' ? [part.text] : []).join('');
  }
  return undefined;
}
async function *sse(response: Response, signal: AbortSignal): AsyncIterable<unknown> {
  if (!response.body) throw fail('AGENT_LLM_FAILED');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let pending = '';
  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      pending += decoder.decode(chunk.value, { stream: !chunk.done });
      if (pending.length > 131072) throw fail('AGENT_LLM_FAILED');
      let end;
      while ((end = pending.search(/\r?\n\r?\n/)) >= 0) {
        const frame = pending.slice(0, end), separator = /^\r?\n\r?\n/.exec(pending.slice(end))![0].length;
        pending = pending.slice(end + separator);
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (!data) continue;
        if (data === '[DONE]') return;
        const value: unknown = JSON.parse(data);
        yield value;
      }
      if (chunk.done) {
        if (pending.trim()) throw fail('AGENT_LLM_FAILED');
        return;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** HTTP references checked 2026-11-28:
 * https://help.aliyun.com/zh/model-studio/qwen-asr-api-reference
 * https://help.aliyun.com/zh/model-studio/qwen-tts-api
 * https://help.aliyun.com/zh/model-studio/dashscope-api-reference
 * https://platform.openai.com/docs/api-reference/audio
 * DashScope's synchronous HTTP ASR/TTS use Qwen models, not the WebSocket-only CosyVoice transport.
 */
export function createHttpProvider(config: VoiceAgentServerConfig, fetchImpl: typeof fetch): VoiceProvider {
  const native = config.provider === 'dashscope';
  const nativeAsr = native && !config.asrBaseUrl;
  const nativeTts = native && !config.ttsBaseUrl;
  const base = config.baseUrl.replace(/\/+$/, '');
  const asrBase = (config.asrBaseUrl || base).replace(/\/+$/, '');
  const ttsBase = (config.ttsBaseUrl || base).replace(/\/+$/, '');
  const asrKey = config.asrApiKey || config.apiKey;
  const ttsKey = config.ttsApiKey || config.apiKey;
  const clean = (text: string) => {
    let out = cleanAgentText(text, config.apiKey);
    if (asrKey !== config.apiKey) out = cleanAgentText(out, asrKey);
    if (ttsKey !== config.apiKey) out = cleanAgentText(out, ttsKey);
    return out;
  };
  async function request(endpointBase: string, key: string, path: string, body: FormData | object, signal: AbortSignal, code: string): Promise<Response> {
    try {
      signal.throwIfAborted();
      const auth = { Authorization: `Bearer ${key}` };
      const response = await fetchImpl(`${endpointBase}${path}`, {
        method: 'POST', signal, redirect: 'error',
        headers: body instanceof FormData ? auth : { ...auth, 'Content-Type': 'application/json' },
        body: body instanceof FormData ? body : JSON.stringify(body),
      });
      if (!response.ok) { await response.body?.cancel(); throw fail(code); }
      return response;
    } catch { throw fail(code); }
  }
  return {
    name: config.provider,
    async transcribe({ pcm, signal }) {
      try {
        const wav = encodeWav(pcm);
        let response: Response;
        if (nativeAsr) {
          response = await request(asrBase, asrKey, MULTIMODAL, { model: config.asrModel,
            input: { messages: [{ role: 'user', content: [{ audio: `data:audio/wav;base64,${wav.toString('base64')}` }] }] },
            parameters: { asr_options: { enable_itn: false } } }, signal, 'AGENT_ASR_FAILED');
        } else {
          const form = new FormData();
          form.set('model', config.asrModel);
          form.set('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'audio.wav');
          form.set('response_format', 'json');
          response = await request(asrBase, asrKey, '/audio/transcriptions', form, signal, 'AGENT_ASR_FAILED');
        }
        const data: unknown = await response.json();
        if (!isRecord(data) || data.error || data.code) throw fail('AGENT_ASR_FAILED');
        const text = nativeAsr ? textOf(firstMessage(data.output)) : data.text;
        if (typeof text !== 'string') throw fail('AGENT_ASR_FAILED');
        return { text: clean(text) };
      } catch { throw fail('AGENT_ASR_FAILED'); }
    },
    async *chat({ messages, tools, maxOutputTokens, signal }): AsyncIterable<ChatChunk> {
      try {
        const functions = tools.map(tool => ({ type: 'function', function: tool }));
        const body = native ? { model: config.llmModel, input: { messages }, parameters: {
          tools: functions, result_format: 'message', incremental_output: true, max_tokens: maxOutputTokens, enable_thinking: false,
        } } : { model: config.llmModel, messages, tools: functions, max_tokens: maxOutputTokens,
          ...(config.reasoningEffort ? { reasoning_effort: config.reasoningEffort } : {}),
          stream: true, stream_options: { include_usage: true } };
        let response: Response;
        if (native) {
          response = await fetchImpl(`${base}/services/aigc/text-generation/generation`, {
            method: 'POST', signal, redirect: 'error',
            headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json', 'X-DashScope-SSE': 'enable' },
            body: JSON.stringify(body),
          });
          if (!response.ok) { await response.body?.cancel(); throw fail('AGENT_LLM_FAILED'); }
        } else response = await request(base, config.apiKey, '/chat/completions', body, signal, 'AGENT_LLM_FAILED');
        let name = '', argumentsJson = '', emittedText = '', rawText = '', finishReason = '';
        for await (const data of sse(response, signal)) {
          if (!isRecord(data) || data.error || data.code) throw fail('AGENT_LLM_FAILED');
          const choice = firstChoice(native ? data.output : data);
          if (choice && typeof choice.finish_reason === 'string' && choice.finish_reason) {
            finishReason = choice.finish_reason;
          }
          const message = firstMessage(native ? data.output : data);
          const text = textOf(message);
          if (text) {
            rawText += text;
            if (rawText.length > 16384) throw fail('AGENT_LLM_FAILED');
            // Retain a tail so a key or provider name split across chunks cannot leak.
            const stableLength = Math.max(0, rawText.length - Math.max(config.apiKey.length, asrKey.length, ttsKey.length, 96));
            const prefix = rawText.slice(0, stableLength);
            const boundaries = [...prefix.matchAll(/\s|[。！？]/g)];
            const boundary = boundaries.at(-1);
            const safe = clean(prefix.slice(0, boundary ? boundary.index + boundary[0].length : 0));
            if (safe.startsWith(emittedText) && safe.length > emittedText.length) {
              yield { type: 'text', delta: safe.slice(emittedText.length) };
              emittedText = safe;
            }
          }
          if (message && Array.isArray(message.tool_calls)) {
            for (const call of message.tool_calls) {
              if (!isRecord(call) || (call.index !== undefined && call.index !== 0) || !isRecord(call.function)) continue;
              if (typeof call.function.name === 'string') name += call.function.name;
              if (typeof call.function.arguments === 'string') argumentsJson += call.function.arguments;
              if (name.length > 128 || argumentsJson.length > 4096) throw fail('AGENT_LLM_FAILED');
            }
          }
          if (isRecord(data.usage)) {
            const input = data.usage.prompt_tokens ?? data.usage.input_tokens;
            const output = data.usage.completion_tokens ?? data.usage.output_tokens;
            if (!count(input) || !count(output)) throw fail('AGENT_LLM_FAILED');
            yield { type: 'usage', inputTokens: input, outputTokens: output };
          }
        }
        if (finishReason === 'content_filter' || (finishReason === 'length' && name)) {
          throw fail('AGENT_LLM_FAILED');
        }
        const safe = clean(rawText);
        if (safe.startsWith(emittedText) && safe.length > emittedText.length)
          yield { type: 'text', delta: safe.slice(emittedText.length) };
        if (name) yield { type: 'tool_call', name, argumentsJson };
      } catch { throw fail('AGENT_LLM_FAILED'); }
    },
    async synthesize({ text, signal }) {
      try {
        const response = await request(ttsBase, ttsKey, nativeTts ? MULTIMODAL : '/audio/speech', nativeTts ?
          { model: config.ttsModel, input: { text, voice: config.ttsVoice, language_type: 'Chinese' } } :
          { model: config.ttsModel, input: text, voice: config.ttsVoice, response_format: 'wav' }, signal, 'AGENT_TTS_FAILED');
        let audio = response;
        if (nativeTts) {
          const data: unknown = await response.json();
          if (!isRecord(data) || data.code || !isRecord(data.output) || !isRecord(data.output.audio) ||
              typeof data.output.audio.url !== 'string') throw fail('AGENT_TTS_FAILED');
          const url = new URL(data.output.audio.url);
          if (!/^https?:$/.test(url.protocol) || !url.hostname.endsWith('.aliyuncs.com') ||
              url.username || url.password || url.href.includes(ttsKey)) throw fail('AGENT_TTS_FAILED');
          url.protocol = 'https:';
          // The signed audio download is not an API call and must never carry the API key.
          audio = await fetchImpl(url.href, { signal, redirect: 'error' });
          if (!audio.ok) { await audio.body?.cancel(); throw fail('AGENT_TTS_FAILED'); }
        }
        const bytes = Buffer.from(await audio.arrayBuffer());
        if (!bytes.length || bytes.length > 8 * 1024 * 1024) throw fail('AGENT_TTS_FAILED');
        const contentType = audio.headers.get('content-type')?.split(';')[0];
        if (contentType === 'audio/mpeg') return { contentType, bytes };
        if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WAVE')
          throw fail('AGENT_TTS_FAILED');
        return { contentType: 'audio/wav', bytes };
      } catch { throw fail('AGENT_TTS_FAILED'); }
    },
  };
}
