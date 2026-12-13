import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { createVoiceProvider } from '../src/agent/provider.ts';
import { buildPrompt, cleanAgentText, estimateMaxInputTokens, validateTool } from '../src/agent/tools.ts';
import { encodeWav, parseWav } from '../src/agent/wav.ts';

const signal = () => new AbortController().signal;
const page = { page: 'tryon', visibleGarmentIds: [1], occasionKeys: [], feelingKeys: [] };
const prompt = text => buildPrompt(page, [], text);
const env = {
  VOICE_AGENT_API_KEY: 'unique-provider-key-for-test',
  VOICE_AGENT_BASE_URL: 'https://voice.example.test/v1',
  VOICE_AGENT_ASR_MODEL: 'asr-test', VOICE_AGENT_LLM_MODEL: 'llm-test',
  VOICE_AGENT_TTS_MODEL: 'tts-test', VOICE_AGENT_TTS_VOICE: 'voice-test',
  VOICE_AGENT_PRICE_ASR_SEC_MICRO: '1', VOICE_AGENT_PRICE_LLM_IN_1K_MICRO: '1',
  VOICE_AGENT_PRICE_LLM_OUT_1K_MICRO: '1', VOICE_AGENT_PRICE_TTS_CHAR_MICRO: '1',
};
const pcm = Buffer.alloc(16000);

test('Mock provider零网络映射四个工具、门店简答和静音WAV', async () => {
  const provider = createVoiceProvider(loadConfig({}).voiceAgent, () => { throw new Error('must not call'); });
  assert.equal((await provider.transcribe({ pcm, sampleRate: 16000, audioMs: 500, signal: signal() })).text, '下一件');
  for (const [text, name] of [['下一件', 'tryon_step'], ['拍照', 'take_snapshot'], ['换一批', 'recommend_garments'],
    ['推荐女装', 'recommend_garments'], ['试穿1', 'try_on_garment'], ['门店在哪', undefined]]) {
    const chunks = await Array.fromAsync(provider.chat({ ...prompt(text), maxOutputTokens: 300, signal: signal() }));
    assert.equal(chunks.find(c => c.type === 'tool_call')?.name, name);
    assert.equal(chunks.at(-1).type, 'usage');
  }
  const audio = await provider.synthesize({ text: '你好', signal: signal() });
  assert.equal(audio.contentType, 'audio/wav'); assert.equal(parseWav(audio.bytes).audioMs, 500);
});

for (const name of ['openai_compat', 'dashscope']) {
  test(`${name}只经fetch注入：识别、分片流工具与用量、合成、Key仅在API请求头`, async () => {
    const calls = [];
    const config = loadConfig({ ...env, VOICE_AGENT_PROVIDER: name }).voiceAgent;
    const native = name === 'dashscope';
    const fakeFetch = async (url, init) => {
      calls.push({ url, init });
      if (url.includes('audio/transcriptions')) return Response.json({ text: `OpenAI ${config.apiKey} 推荐女装` });
      if (url.includes('audio/speech') || url.includes('oss-cn-'))
        return new Response(encodeWav(pcm), { headers: { 'content-type': 'audio/wav' } });
      const body = JSON.parse(init.body);
      if (native && body.model === 'asr-test')
        return Response.json({ output: { choices: [{ message: { content: [{ text: `Qwen ${config.apiKey} 下一件` }] } }] } });
      if (native && body.model === 'tts-test')
        return Response.json({ output: { audio: { url: 'https://result.oss-cn-beijing.aliyuncs.com/test.wav?signature=x' } } });
      const rows = [
        { choices: [{ delta: { content: '这是Open' } }] },
        { choices: [{ delta: { content: `AI ${config.apiKey}，为您推荐。`, tool_calls: [
          { index: 0, function: { name: 'tryon_', arguments: '{"direction":' } },
        ] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'step', arguments: '"next"}' } }] } }] },
      ];
      if (native) {
        rows.push({ usage: { input_tokens: 33, output_tokens: 20 } });
        for (const row of rows) if (row.choices) row.output = { choices: row.choices.map(c => ({ message: c.delta })) };
      } else rows.push({ usage: { prompt_tokens: 33, completion_tokens: 20 }, choices: [] });
      const wire = rows.map(row => `data: ${JSON.stringify(row)}\r\n\r\n`).join('') + 'data: [DONE]\r\n\r\n';
      const bytes = new TextEncoder().encode(wire);
      return new Response(new ReadableStream({
        start(controller) {
          for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
          controller.close();
        },
      }), { headers: { 'content-type': 'text/event-stream' } });
    };
    const provider = createVoiceProvider(config, fakeFetch);
    const transcript = await provider.transcribe({ pcm, sampleRate: 16000, audioMs: 500, signal: signal() });
    assert.ok(!transcript.text.includes(config.apiKey)); assert.ok(!/openai|qwen/i.test(transcript.text));
    const chunks = await Array.fromAsync(provider.chat({ ...prompt('下一件'), maxOutputTokens: 300, signal: signal() }));
    assert.deepEqual(chunks.find(c => c.type === 'tool_call'),
      { type: 'tool_call', name: 'tryon_step', argumentsJson: '{"direction":"next"}' });
    assert.deepEqual(chunks.find(c => c.type === 'usage'), { type: 'usage', inputTokens: 33, outputTokens: 20 });
    const reply = chunks.filter(c => c.type === 'text').map(c => c.delta).join('');
    assert.ok(!reply.includes(config.apiKey)); assert.ok(!/openai|qwen/i.test(reply));
    assert.equal((await provider.synthesize({ text: '你好', signal: signal() })).bytes.length, pcm.length + 44);
    for (const call of calls) {
      if (call.url.includes('oss-cn-')) assert.equal(call.init.headers, undefined);
      else {
        assert.ok(call.url.startsWith(config.baseUrl));
        assert.equal(call.init.headers.Authorization, `Bearer ${config.apiKey}`);
        assert.ok(!call.url.includes(config.apiKey));
        if (typeof call.init.body === 'string') assert.ok(!call.init.body.includes(config.apiKey));
      }
    }
  });
}

test('HTTP上游5xx、错误JSON、无效SSE与取消只返回固定业务错误', async () => {
  const config = loadConfig({ ...env, VOICE_AGENT_PROVIDER: 'openai_compat' }).voiceAgent;
  for (const response of [() => new Response('SECRET', { status: 500 }), () => Response.json({ error: config.apiKey }),
    () => new Response('data: bad-json\n\n')]) {
    const provider = createVoiceProvider(config, async () => response());
    await assert.rejects(provider.transcribe({ pcm, sampleRate: 16000, audioMs: 500, signal: signal() }),
      { code: 'AGENT_ASR_FAILED', message: '语音服务暂时不可用' });
    await assert.rejects(Array.fromAsync(provider.chat({ ...prompt('你好'), maxOutputTokens: 300, signal: signal() })),
      { code: 'AGENT_LLM_FAILED', message: '语音服务暂时不可用' });
  }
  const provider = createVoiceProvider(config, async (_, init) => {
    init.signal.throwIfAborted();
    throw new Error(config.apiKey);
  });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(provider.transcribe({ pcm, sampleRate: 16000, audioMs: 500, signal: controller.signal }),
    { code: 'AGENT_ASR_FAILED' });
  assert.ok(!cleanAgentText(`${config.apiKey} https://example.test 阿里云 Qwen`, config.apiKey).includes(config.apiKey));
  const invalidAudio = encodeWav(pcm); invalidAudio[0] |= 0x80;
  const invalidSpeech = createVoiceProvider(config, async () =>
    new Response(invalidAudio, { headers: { 'content-type': 'audio/wav' } }));
  await assert.rejects(invalidSpeech.synthesize({ text: '你好', signal: signal() }), { code: 'AGENT_TTS_FAILED' });
});

test('提示词最多十二件、字段截断，工具额外字段及越权值不通过', () => {
  const context = { ...page, visibleGarmentIds: Array.from({ length: 12 }, (_, i) => i + 1) };
  const garments = Array.from({ length: 18 }, (_, i) => ({ id: i + 1, title: '裙'.repeat(40),
    brandName: '品'.repeat(30), category: '连衣裙', color: '红', scenes: ['宴会', '休闲', '通勤', '约会'],
    discountText: '折'.repeat(60), shopLocation: '店'.repeat(60), suitPriceFen: 19900 }));
  const built = buildPrompt(context, garments, '试穿1');
  const table = JSON.parse(built.messages[0].content.split('\n')[1]).garments;
  assert.equal(table.length, 12);
  assert.ok(table.every(g => g.title.length === 20 && g.brand.length === 12 &&
    g.scenes.length === 3 && g.discount.length === 20 && g.location.length === 20));
  assert.ok(estimateMaxInputTokens(built.messages, built.tools) >
    estimateMaxInputTokens(prompt('试穿1').messages, prompt('试穿1').tools));
  assert.equal(built.tools.length, 4);
  for (const [name, args] of [['tryon_step', { direction: 'next', extra: 1 }],
    ['try_on_garment', { garmentId: 99 }], ['take_snapshot', { upload: true }],
    ['recommend_garments', { gender: 'female', refresh: false, occasion: 'unknown' }],
    ['unknown_tool', {}]]) assert.equal(validateTool(name, JSON.stringify(args), context, context.visibleGarmentIds), null);
  assert.equal([...cleanAgentText('字'.repeat(300))].length, 200);
});

test('openai_compat支持分体ASR/LLM/TTS端点与独立密钥且分别脱敏', async () => {
  const seen = [];
  const config = loadConfig({
    ...env,
    VOICE_AGENT_PROVIDER: 'openai_compat',
    VOICE_AGENT_ALLOW_FREE: '1',
    VOICE_AGENT_ASR_BASE_URL: 'http://127.0.0.1:8310/v1',
    VOICE_AGENT_ASR_API_KEY: 'asr-only-secret-key',
    VOICE_AGENT_TTS_BASE_URL: 'http://127.0.0.1:8311/v1',
    VOICE_AGENT_TTS_API_KEY: 'tts-only-secret-key',
    VOICE_AGENT_PRICE_ASR_SEC_MICRO: '0',
    VOICE_AGENT_PRICE_TTS_CHAR_MICRO: '0',
  }).voiceAgent;
  const provider = createVoiceProvider(config, async (url, init) => {
    seen.push({ url, auth: init.headers.Authorization });
    if (url.startsWith('http://127.0.0.1:8310/v1/audio/transcriptions'))
      return Response.json({ text: 'asr-only-secret-key 帮我换下一件' });
    if (url.startsWith('http://127.0.0.1:8311/v1/audio/speech'))
      return new Response(Buffer.from([0x49, 0x44, 0x33, 0x03]), { headers: { 'content-type': 'audio/mpeg' } });
    return new Response('data: {"choices":[{"delta":{"content":"为您切换。"}}]}\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  });
  const tr = await provider.transcribe({ pcm, sampleRate: 16000, audioMs: 500, signal: signal() });
  assert.ok(!tr.text.includes('asr-only-secret-key'));
  await Array.fromAsync(provider.chat({ ...prompt('换下一件'), maxOutputTokens: 120, signal: signal() }));
  const sp = await provider.synthesize({ text: '为您切换。', signal: signal() });
  assert.equal(sp.contentType, 'audio/mpeg');
  assert.deepEqual(seen, [
    { url: 'http://127.0.0.1:8310/v1/audio/transcriptions', auth: 'Bearer asr-only-secret-key' },
    { url: 'https://voice.example.test/v1/chat/completions', auth: 'Bearer unique-provider-key-for-test' },
    { url: 'http://127.0.0.1:8311/v1/audio/speech', auth: 'Bearer tts-only-secret-key' },
  ]);
});
