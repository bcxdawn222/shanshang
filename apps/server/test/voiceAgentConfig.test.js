import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';

const HTTP_ENV = {
  VOICE_AGENT_PROVIDER: 'openai_compat', VOICE_AGENT_API_KEY: 'test-agent-secret-key',
  VOICE_AGENT_BASE_URL: 'https://voice.example.test/v1',
  VOICE_AGENT_ASR_MODEL: 'asr-test', VOICE_AGENT_LLM_MODEL: 'chat-test',
  VOICE_AGENT_TTS_MODEL: 'tts-test', VOICE_AGENT_TTS_VOICE: 'voice-test',
  VOICE_AGENT_PRICE_ASR_SEC_MICRO: '10', VOICE_AGENT_PRICE_LLM_IN_1K_MICRO: '20',
  VOICE_AGENT_PRICE_LLM_OUT_1K_MICRO: '30', VOICE_AGENT_PRICE_TTS_CHAR_MICRO: '2',
};

test('语音配置默认mock关闭，独立于消费者测试名单', () => {
  const config = loadConfig({ CONSUMER_TEST_DEVICE_IDS: '6,14,15' });
  assert.equal(config.voiceAgent.provider, 'mock');
  assert.deepEqual(config.voiceAgent.deviceIds, []);
  assert.equal(config.voiceAgent.devText, false);
  assert.equal(config.voiceAgent.deviceDailyMicro, 5000000);
  assert.equal(config.voiceAgent.globalDailyMicro, 20000000);
  const independent = loadConfig({ CONSUMER_TEST_DEVICE_IDS: '6,14', VOICE_AGENT_DEVICE_IDS: '1, 2,1', VOICE_AGENT_DEV_TEXT: '1' });
  assert.deepEqual(independent.voiceAgent.deviceIds, [1, 2]);
  assert.deepEqual(independent.consumer.testDeviceIds, [6, 14]);
  assert.equal(independent.voiceAgent.devText, true);
});

test('语音名单、供应商、金额及单价非法时启动报错', () => {
  for (const ids of ['0', '-1', '1,', '1,x', '9007199254740992'])
    assert.throws(() => loadConfig({ VOICE_AGENT_DEVICE_IDS: ids }));
  assert.throws(() => loadConfig({ VOICE_AGENT_PROVIDER: 'other' }));
  for (const amount of ['0', '-1', 'x', '0.0000001'])
    assert.throws(() => loadConfig({ VOICE_AGENT_DEVICE_DAILY_YUAN: amount }));
  for (const price of ['-1', '1.5', 'NaN'])
    assert.throws(() => loadConfig({ VOICE_AGENT_PRICE_ASR_SEC_MICRO: price }));
  for (const [amount, expected] of [['0.000249', 249], ['5.123456', 5123456], ['20', 20000000]]) {
    assert.equal(loadConfig({ VOICE_AGENT_DEVICE_DAILY_YUAN: amount }).voiceAgent.deviceDailyMicro, expected);
    assert.equal(loadConfig({ VOICE_AGENT_GLOBAL_DAILY_YUAN: amount }).voiceAgent.globalDailyMicro, expected);
  }
});

test('非mock缺任一密钥、地址、模型、音色或单价均启动报错', () => {
  for (const provider of ['dashscope', 'openai_compat']) {
    assert.throws(() => loadConfig({ VOICE_AGENT_PROVIDER: provider }));
    assert.equal(loadConfig({ ...HTTP_ENV, VOICE_AGENT_PROVIDER: provider }).voiceAgent.provider, provider);
    for (const key of Object.keys(HTTP_ENV).filter(key => key !== 'VOICE_AGENT_PROVIDER'))
      assert.throws(() => loadConfig({ ...HTTP_ENV, VOICE_AGENT_PROVIDER: provider, [key]: '' }), key);
  }
  for (const url of ['ftp://example.test', 'https://secret@example.test', 'https://example.test?key=secret']) {
    assert.throws(() => loadConfig({ ...HTTP_ENV, VOICE_AGENT_BASE_URL: url }));
    assert.throws(() => loadConfig({ ...HTTP_ENV, VOICE_AGENT_ASR_BASE_URL: url }));
    assert.throws(() => loadConfig({ ...HTTP_ENV, VOICE_AGENT_TTS_BASE_URL: url }));
  }
});

test('支持ASR/LLM/TTS分体地址密钥与免费单价开关', () => {
  const split = loadConfig({
    ...HTTP_ENV,
    VOICE_AGENT_ALLOW_FREE: '1',
    VOICE_AGENT_FAST_INTENT: '1',
    VOICE_AGENT_REASONING_EFFORT: 'low',
    VOICE_AGENT_ASR_BASE_URL: 'http://127.0.0.1:8310/v1/',
    VOICE_AGENT_ASR_API_KEY: 'local-asr-key',
    VOICE_AGENT_TTS_BASE_URL: 'http://127.0.0.1:8310/v1',
    VOICE_AGENT_TTS_API_KEY: 'local-tts-key',
    VOICE_AGENT_PRICE_ASR_SEC_MICRO: '0',
    VOICE_AGENT_PRICE_LLM_IN_1K_MICRO: '0',
    VOICE_AGENT_PRICE_LLM_OUT_1K_MICRO: '0',
    VOICE_AGENT_PRICE_TTS_CHAR_MICRO: '0',
  }).voiceAgent;
  assert.equal(split.allowFree, true);
  assert.equal(split.fastIntent, true);
  assert.equal(split.reasoningEffort, 'low');
  assert.throws(() => loadConfig({ ...HTTP_ENV, VOICE_AGENT_REASONING_EFFORT: 'ultra' }));
  assert.equal(split.asrBaseUrl, 'http://127.0.0.1:8310/v1');
  assert.equal(split.asrApiKey, 'local-asr-key');
  assert.equal(split.ttsBaseUrl, 'http://127.0.0.1:8310/v1');
  assert.equal(split.ttsApiKey, 'local-tts-key');
  assert.equal(split.priceAsrSecMicro, 0);
});
