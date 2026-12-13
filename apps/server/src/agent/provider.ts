import { createHttpProvider } from './providerHttp.ts';
import { cleanAgentText, estimateMaxInputTokens } from './tools.ts';
import { encodeWav } from './wav.ts';
import type { ChatChunk, VoiceAgentServerConfig, VoiceProvider } from './types.ts';

/** Production transports are injected; the default provider never performs I/O. */
export function createVoiceProvider(config: VoiceAgentServerConfig, fetchImpl: typeof fetch): VoiceProvider {
  if (config.provider !== 'mock') return createHttpProvider(config, fetchImpl);
  return {
    name: 'mock',
    async transcribe({ signal }) {
      signal.throwIfAborted();
      return { text: '下一件' };
    },
    async *chat({ messages, tools, signal }): AsyncIterable<ChatChunk> {
      signal.throwIfAborted();
      const text = messages.at(-1)?.content ?? '';
      let name = '', args: object = {}, reply = '欢迎光临，请在屏幕上选择喜欢的服饰。';
      if (/下一件|换一件|上一件/.test(text)) {
        name = 'tryon_step'; args = { direction: text.includes('上一件') ? 'prev' : 'next' };
        reply = '为您切换服饰。';
      } else if (/拍照|留念/.test(text)) {
        name = 'take_snapshot'; reply = '请在屏幕上确认拍留念。';
      } else if (/推荐|换一批/.test(text)) {
        name = 'recommend_garments';
        args = { gender: /童/.test(text) ? 'kid' : /男/.test(text) ? 'male' : 'female', refresh: /换一批/.test(text) };
        reply = '为您推荐六件服饰。';
      } else if (/试穿/.test(text)) {
        const match = /\d+/.exec(text);
        const spec = tools.find(tool => tool.name === 'try_on_garment');
        name = 'try_on_garment';
        args = { garmentId: match ? Number(match[0]) : spec?.parameters.properties?.garmentId.enum?.[0] ?? 0 };
        reply = '请在屏幕上确认试穿。';
      } else if (/在哪|位置/.test(text)) {
        reply = '请查看服饰卡片上的门店位置。';
      }
      yield { type: 'text', delta: cleanAgentText(reply) };
      if (name) yield { type: 'tool_call', name, argumentsJson: JSON.stringify(args) };
      yield { type: 'usage', inputTokens: estimateMaxInputTokens(messages, tools), outputTokens: [...reply].length };
    },
    async synthesize({ signal }) {
      signal.throwIfAborted();
      return { contentType: 'audio/wav', bytes: encodeWav(Buffer.alloc(16000)) };
    },
  };
}
