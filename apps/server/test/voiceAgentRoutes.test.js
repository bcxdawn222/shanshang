import assert from 'node:assert/strict';
import { test } from 'node:test';
import { request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { makeApp } from './helpers.js';
import { encodeWav } from '../src/agent/wav.ts';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { buildPrompt, estimateMaxInputTokens, parsePageContext } from '../src/agent/tools.ts';

const page = { page: 'tryon', visibleGarmentIds: [], occasionKeys: [], feelingKeys: [],
  tryon: { currentGarmentId: 1, canSnapshot: true } };
const env = { VOICE_AGENT_DEVICE_IDS: '1,2', VOICE_AGENT_DEV_TEXT: '1' };
const providerEnv = { ...env, VOICE_AGENT_PROVIDER: 'openai_compat', VOICE_AGENT_API_KEY: 'ultra-private-key',
  VOICE_AGENT_BASE_URL: 'https://voice.example.test/v1', VOICE_AGENT_ASR_MODEL: 'test-asr',
  VOICE_AGENT_LLM_MODEL: 'test-llm', VOICE_AGENT_TTS_MODEL: 'test-tts', VOICE_AGENT_TTS_VOICE: 'test-voice',
  VOICE_AGENT_PRICE_ASR_SEC_MICRO: '1', VOICE_AGENT_PRICE_LLM_IN_1K_MICRO: '1',
  VOICE_AGENT_PRICE_LLM_OUT_1K_MICRO: '1', VOICE_AGENT_PRICE_TTS_CHAR_MICRO: '1' };
async function setup(t, extra = {}) {
  const h = await makeApp({ env: { ...env, ...extra.env }, ...extra });
  t.after(() => h.close());
  for (let id = 1; id <= 3; id++) {
    const token = `test-device-${id}`;
    const { sha256 } = await import('../src/lib/tokens.js');
    h.db.prepare("INSERT INTO device(id,code,secret_hash,status,created_at) VALUES(?,?,?,'bound',?)")
      .run(id, `VOICE${id}`, sha256(token), h.now());
  }
  return h;
}
function multipart({ text = '下一件', audio, context = page, client = 'turn_test_01', generation = '3', afterFile = false } = {}) {
  const boundary = 'voice-agent-boundary';
  const fields = [['clientTurnId', client], ['generation', generation], ['pageContext', JSON.stringify(context)]];
  if (text !== undefined && audio === undefined) fields.push(['text', text]);
  const parts = fields.map(([name, value]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  const file = audio === undefined ? [] : [Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="clip.wav"\r\nContent-Type: audio/wav\r\n\r\n`), audio, Buffer.from('\r\n')];
  return { payload: Buffer.concat([...(afterFile ? file : parts), ...(afterFile ? parts : file), Buffer.from(`--${boundary}--\r\n`)]),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
function turn(h, options = {}, id = 1) {
  const form = multipart(options);
  return h.app.inject({ method: 'POST', url: '/api/device/agent/turns', ...form,
    headers: { ...form.headers, authorization: `Bearer test-device-${id}` } });
}
const events = response => response.body.trim().split('\n\n').map(frame => {
  const lines = frame.split('\n');
  return { event: lines[0].slice(7), data: JSON.parse(lines[1].slice(6)) };
});
const post = (h, id, path, payload) => h.app.inject({ method: 'POST', url: path,
  headers: { authorization: `Bearer test-device-${id}` }, ...(payload ? { payload } : {}) });
const stream = chunks => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
  { headers: { 'content-type': 'text/event-stream' } });

test('语音SSE顺序、安全头、幂等重放、冲突与独立白名单', async t => {
  const h = await setup(t);
  const result = await turn(h);
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.headers['x-accel-buffering'], 'no');
  for (const [key, value] of [['cache-control', 'no-store'], ['x-content-type-options', 'nosniff'],
    ['x-frame-options', 'DENY'], ['referrer-policy', 'no-referrer']]) assert.equal(result.headers[key], value);
  const list = events(result);
  assert.deepEqual(list.map(e => e.event), ['transcript', 'text', 'command', 'done']);
  assert.equal(list[2].data.tool, 'tryon_step');
  assert.match(list[2].data.commandId, /^ac_[A-Za-z0-9_-]{22}$/);
  assert.match(list[3].data.turnId, /^at_[A-Za-z0-9_-]{22}$/);
  assert.equal(list[2].data.generation, 3);
  const before = h.db.prepare('SELECT * FROM agent_daily_usage').all();
  const replay = await turn(h);
  assert.equal(events(replay).at(-1).data.replay, true);
  assert.deepEqual(h.db.prepare('SELECT * FROM agent_daily_usage').all(), before);
  assert.equal((await turn(h, { text: '拍照' })).json().error.code, 'AGENT_TURN_CONFLICT');
  assert.equal((await turn(h, {}, 3)).json().error.code, 'AGENT_NOT_ENABLED');
  const unauth = await h.app.inject({ method: 'POST', url: '/api/device/agent/turns', ...multipart() });
  assert.equal(unauth.statusCode, 401);
  h.db.prepare("UPDATE device SET status='disabled' WHERE id=1").run();
  assert.equal((await turn(h, { client: 'disabled_turn' })).json().error.code, 'DEVICE_NOT_BOUND');
});

test('语音WAV上传超过64KiB仍可用，512KiB上限、时长及字段顺序受检', async t => {
  const h = await setup(t);
  assert.equal((await turn(h, { audio: encodeWav(Buffer.alloc(480000)) })).statusCode, 200);
  for (const [options, status, code] of [
    [{ audio: Buffer.alloc(513 * 1024) }, 413, 'AGENT_AUDIO_TOO_LARGE'],
    [{ audio: encodeWav(Buffer.alloc(483200)) }, 400, 'AGENT_AUDIO_TOO_LONG'],
    [{ audio: encodeWav(Buffer.alloc(16000)), afterFile: true }, 400, 'AGENT_BAD_REQUEST'],
    [{ generation: '2147483648' }, 400, 'AGENT_BAD_REQUEST'],
    [{ context: { ...page, occasionKeys: ['A'] } }, 400, 'AGENT_BAD_REQUEST'],
    [{ text: ' ' }, 400, 'AGENT_BAD_REQUEST'],
  ]) {
    const response = await turn(h, { client: `case_${code}`, ...options });
    assert.equal(response.statusCode, status, response.body);
    assert.equal(response.json().error.code, code);
  }
});

test('语音场合键支持25/32字符；同步推荐null直接completed且重放不改状态', async t => {
  const h = await setup(t);
  const context = { ...page, page: 'home', tryon: undefined, occasionKeys: ['a'.repeat(25), 'b'.repeat(32)], feelingKeys: ['c'.repeat(32)] };
  assert.deepEqual(parsePageContext(JSON.stringify(context)).occasionKeys, context.occasionKeys);
  const response = await turn(h, { context, text: '推荐女装' });
  const command = events(response).find(e => e.event === 'command').data;
  const path = `/api/device/agent/turns/${command.turnId}/ack`;
  const ack = await post(h, 1, path, { commandId: command.commandId, status: 'completed' });
  assert.deepEqual(ack.json(), { ok: true, replay: false });
  assert.equal(h.db.prepare('SELECT command_state FROM agent_turn').get().command_state, 'completed');
  assert.deepEqual((await post(h, 1, path, { commandId: command.commandId, status: 'completed' })).json(), { ok: true, replay: true });
  assert.equal((await post(h, 1, path, { commandId: command.commandId, status: 'accepted' })).statusCode, 409);
  assert.equal((await post(h, 2, path, { commandId: command.commandId, status: 'completed' })).statusCode, 404);
  assert.equal((await post(h, 1, path, { commandId: command.commandId, status: 'completed', extra: true })).statusCode, 400);
  h.advance(600001);
  assert.equal((await post(h, 1, path, { commandId: command.commandId, status: 'completed' })).statusCode, 410);
});

test('语音ACK接受、确认、取消与终态迁移规则', async t => {
  const h = await setup(t);
  const command = events(await turn(h)).find(e => e.event === 'command').data;
  const path = `/api/device/agent/turns/${command.turnId}/ack`;
  assert.equal((await post(h, 1, path, { commandId: command.commandId, status: 'completed' })).statusCode, 409);
  assert.equal((await post(h, 1, path, { commandId: command.commandId, status: 'accepted' })).statusCode, 200);
  assert.equal((await post(h, 1, path, { commandId: command.commandId, status: 'completed' })).statusCode, 200);
  const photo = events(await turn(h, { text: '拍照', client: 'photo_test_1' })).find(e => e.event === 'command').data;
  const photoPath = `/api/device/agent/turns/${photo.turnId}/ack`;
  await post(h, 1, photoPath, { commandId: photo.commandId, status: 'confirmed_pending' });
  assert.equal((await post(h, 1, photoPath, { commandId: photo.commandId, status: 'rejected', reason: 'NOT_VISIBLE' })).statusCode, 409);
  assert.equal((await post(h, 1, photoPath, { commandId: photo.commandId, status: 'rejected', reason: 'USER_CANCELLED' })).statusCode, 200);
});

test('语音工具拒绝越权服饰、错页、不可用快照和非结果页换一批', async t => {
  const h = await setup(t);
  const cases = [{ text: '试穿99' }, { text: '下一件', context: { ...page, page: 'home', tryon: undefined } },
    { text: '拍照', context: { ...page, tryon: { currentGarmentId: 1, canSnapshot: false } } }, { text: '换一批' }];
  for (let i = 0; i < cases.length; i++) {
    const list = events(await turn(h, { client: `reject_case_${i}`, ...cases[i] }));
    assert.equal(list.some(e => e.event === 'command'), false);
    assert.equal(list.at(-1).data.status, 'rejected');
    assert.equal(list.at(-1).event, 'done');
  }
});

test('语音服饰指令仅允许当前商家可见在架商品，发出前重查下架状态', async t => {
  let target = 101, retire = false;
  const prompts = [];
  const h = await setup(t, { env: providerEnv, fetchImpl: async (_, init) => {
    prompts.push(JSON.parse(init.body).messages[0].content);
    if (retire) h.db.prepare("UPDATE garment SET status='offline' WHERE id=101").run();
    return stream([{ choices: [{ delta: { content: '为您选择。',
      tool_calls: [{ index: 0, function: { name: 'try_on_garment', arguments: JSON.stringify({ garmentId: target }) } }] } }] },
    { choices: [], usage: { prompt_tokens: 20, completion_tokens: 10 } }]);
  } });
  for (const id of [20, 21]) {
    h.db.prepare(`INSERT INTO account(id,role,username,password_hash,status,created_at,updated_at)
      VALUES(?,'merchant',?,'test','approved',0,0)`).run(id, `merchant-${id}`);
    h.db.prepare("INSERT INTO merchant(account_id,brand_name,balance_milli) VALUES(?,'测试品牌',100000)").run(id);
  }
  h.db.prepare('UPDATE device SET merchant_id=20 WHERE id=1').run();
  for (const [id, merchant, title, status] of [[101, 20, '当前商品', 'ready'], [102, 21, '其他商家商品', 'ready'],
    [103, 20, '下架商品', 'offline']]) {
    h.db.prepare(`INSERT INTO garment(id,merchant_id,title,gender,image_key,status,available_at,created_at,updated_at)
      VALUES(?,?,?,'female','test.jpg',?,0,0,0)`).run(id, merchant, title, status);
  }
  const context = { ...page, visibleGarmentIds: [101, 102, 103] };
  const first = events(await turn(h, { context, client: 'catalog_101' }));
  assert.equal(first.find(e => e.event === 'command').data.args.garmentId, 101);
  assert.ok(prompts[0].includes('当前商品'));
  assert.ok(!prompts[0].includes('其他商家商品') && !prompts[0].includes('下架商品'));
  for (target of [999, 102, 103, 101]) {
    retire = target === 101;
    const list = events(await turn(h, { context, client: `catalog_reject_${target}` }));
    assert.equal(list.some(e => e.event === 'command'), false);
    assert.equal(list.at(-1).data.status, 'rejected');
  }
});

test('语音播报归属、只合成一次、空文本204与120秒过期', async t => {
  const h = await setup(t);
  const id = events(await turn(h)).at(-1).data.turnId;
  const path = `/api/device/agent/turns/${id}/speech`;
  assert.equal((await post(h, 2, path)).statusCode, 404);
  const audio = await post(h, 1, path);
  assert.equal(audio.statusCode, 200); assert.equal(audio.headers['content-type'], 'audio/wav');
  assert.equal(Number(audio.headers['content-length']), audio.rawPayload.length);
  assert.equal((await post(h, 1, path)).statusCode, 409);
  h.db.prepare("UPDATE agent_turn SET reply_text='' WHERE turn_id=?").run(id);
  assert.equal((await post(h, 1, path)).statusCode, 204);
  const next = events(await turn(h, { client: 'expire_speech' })).at(-1).data.turnId;
  h.advance(120001);
  assert.equal((await post(h, 1, `/api/device/agent/turns/${next}/speech`)).statusCode, 410);
  assert.equal(h.db.prepare('SELECT tts_state FROM agent_turn WHERE turn_id=?').get(next).tts_state, 'released');
});

test('语音输入额度1500但构造上界1501时上游调用为零', async t => {
  let calls = 0;
  const h = await setup(t, { env: providerEnv, fetchImpl: async () => { calls++; throw new Error('must not call'); } });
  const context = { ...page, occasionKeys: Array.from({ length: 8 }, (_, i) => String.fromCharCode(97 + i).repeat(32)) };
  let text;
  for (let n = 0; n <= 200 && text === undefined; n++) {
    for (let ascii = 0; ascii <= 200 - n; ascii++) {
      const candidate = '字'.repeat(n) + 'a'.repeat(ascii);
      const prompt = buildPrompt(context, [], candidate);
      if (estimateMaxInputTokens(prompt.messages, prompt.tools) === 1501) { text = candidate; break; }
    }
  }
  assert.equal(typeof text, 'string', '构造输入上界恰好1501的真实提示词');
  h.db.prepare('INSERT INTO agent_daily_usage(usage_date,device_id,in_tokens,updated_at) VALUES(?,?,?,?)')
    .run('2026-10-30', 1, 58500, h.now());
  const response = await turn(h, { text, context });
  assert.equal(response.statusCode, 429); assert.equal(response.json().error.code, 'AGENT_BUDGET_EXHAUSTED');
  assert.equal(calls, 0);
});

test('语音上游分片密钥与供应商品牌不进入响应、日志或账本', async t => {
  const logs = [], config = providerEnv;
  const h = await setup(t, { env: config, logger: { stream: { write: line => logs.push(line) } },
    fetchImpl: async () => stream([
      { choices: [{ delta: { content: 'OpenAI ' } }] },
      { choices: [{ delta: { content: 'ultra-private-' } }] },
      { choices: [{ delta: { content: 'key 为您推荐', tool_calls: [
        { index: 0, function: { name: 'tryon_step', arguments: '{"direction":"next"}' } },
        { index: 1, function: { name: 'take_snapshot', arguments: '{}' } },
      ] } }] },
      { choices: [], usage: { prompt_tokens: 20, completion_tokens: 5 } },
    ]) });
  const response = await turn(h);
  assert.equal(response.statusCode, 200);
  const list = events(response);
  assert.equal(list.filter(e => e.event === 'command').length, 1);
  assert.equal(list.find(e => e.event === 'command').data.tool, 'tryon_step');
  assert.ok(!JSON.stringify(h.db.prepare('SELECT * FROM agent_turn').all()).includes(config.VOICE_AGENT_API_KEY));
  for (const text of [response.body, JSON.stringify(h.db.prepare('SELECT transcript,reply_text,command_args FROM agent_turn').all()), logs.join('')]) {
    assert.ok(!text.includes(config.VOICE_AGENT_API_KEY)); assert.ok(!/openai/i.test(text));
  }
});

test('语音关闭应用中止Provider并持久结算，重启不清零', async t => {
  let resolveStarted, providerSignal;
  const started = new Promise(resolve => { resolveStarted = resolve; });
  const h = await setup(t, { env: providerEnv, fetchImpl: async (_, init) => {
    providerSignal = init.signal; resolveStarted();
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  } });
  const result = turn(h);
  await started;
  const closing = h.app.close();
  const response = await result;
  await closing;
  assert.equal(providerSignal.aborted, true);
  assert.equal(events(response).at(-1).data.status, 'failed');
  assert.equal(h.db.prepare('SELECT error_code FROM agent_turn').get().error_code, 'APP_CLOSE');
  const before = h.db.prepare('SELECT * FROM agent_daily_usage').all();
  const restored = await buildApp({ config: loadConfig(env), db: h.db, storage: h.storage, now: h.now });
  await restored.close();
  assert.deepEqual(h.db.prepare('SELECT * FROM agent_daily_usage').all(), before);
});

test('语音客户端断开立即中止Provider并标记CLIENT_ABORT', async t => {
  let resolveStarted, providerSignal;
  const started = new Promise(resolve => { resolveStarted = resolve; });
  const h = await setup(t, { env: providerEnv, fetchImpl: async (_, init) => {
    providerSignal = init.signal; resolveStarted();
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  } });
  await h.app.listen({ host: '127.0.0.1', port: 0 });
  const address = h.app.server.address(), form = multipart();
  const req = httpRequest({ hostname: '127.0.0.1', port: address.port, path: '/api/device/agent/turns', method: 'POST',
    headers: { ...form.headers, authorization: 'Bearer test-device-1', 'content-length': form.payload.length } });
  req.on('error', () => {});
  req.end(form.payload);
  await started;
  const aborted = once(providerSignal, 'abort');
  req.destroy();
  await aborted;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.db.prepare('SELECT error_code FROM agent_turn').get().error_code, 'CLIENT_ABORT');
});

test('语音每10秒ping，60秒总超时只发一次末尾done', async t => {
  let startedResolve, upstreamSignal;
  const started = new Promise(resolve => { startedResolve = resolve; });
  const h = await setup(t, { env: providerEnv, fetchImpl: async (_, init) => {
    upstreamSignal = init.signal; startedResolve();
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('stop')), { once: true }));
  } });
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const pending = turn(h);
  await started;
  t.mock.timers.tick(10000);
  t.mock.timers.tick(50000);
  const response = await pending;
  assert.ok(response.body.includes(': ping\n\n'));
  const frames = response.body.split('\n\n').filter(part => part.startsWith('event:'));
  assert.equal(frames.filter(part => part.startsWith('event: done')).length, 1);
  assert.ok(frames.at(-1).includes('"status":"failed"'));
  assert.ok(response.body.includes('AGENT_TIMEOUT'));
  assert.equal(upstreamSignal.aborted, true);
  t.mock.timers.reset();
});

test('语音未完成相同轮次及第二轮均返回busy，供应商不重复调用', async t => {
  let startedResolve, calls = 0;
  const started = new Promise(resolve => { startedResolve = resolve; });
  const h = await setup(t, { env: providerEnv, fetchImpl: async (_, init) => {
    calls++; startedResolve();
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('stop')), { once: true }));
  } });
  const first = turn(h);
  await started;
  assert.equal((await turn(h)).json().error.code, 'AGENT_TURN_BUSY');
  assert.equal((await turn(h, { client: 'parallel_turn' })).json().error.code, 'AGENT_TURN_BUSY');
  assert.equal(calls, 1);
  const closing = h.app.close();
  await first; await closing;
});

test('语音播报在途防并发重复，失败后释放额度并不再次调用', async t => {
  let ttsResolve, ttsStarted, speechCalls = 0;
  const started = new Promise(resolve => { ttsStarted = resolve; });
  const h = await setup(t, { env: providerEnv, fetchImpl: async url => {
    if (url.endsWith('/chat/completions'))
      return stream([{ choices: [{ delta: { content: '您好' } }] },
        { usage: { prompt_tokens: 20, completion_tokens: 2 }, choices: [] }]);
    speechCalls++; ttsStarted();
    return new Promise(resolve => { ttsResolve = resolve; });
  } });
  const id = events(await turn(h)).at(-1).data.turnId;
  const path = `/api/device/agent/turns/${id}/speech`;
  const first = post(h, 1, path);
  await started;
  assert.equal((await post(h, 1, path)).statusCode, 409);
  ttsResolve(new Response('upstream error', { status: 500 }));
  assert.equal((await first).statusCode, 502);
  assert.equal((await post(h, 1, path)).statusCode, 409);
  assert.equal(speechCalls, 1);
  assert.equal(h.db.prepare('SELECT tts_chars FROM agent_daily_usage WHERE device_id=1').get().tts_chars, 0);
});

test('语音不开开发文字入口；空ASR、上游错误和空回复产生契约结果', async t => {
  const disabled = await setup(t, { env: { ...env, VOICE_AGENT_DEV_TEXT: '0' } });
  assert.equal((await turn(disabled)).json().error.code, 'AGENT_TEXT_NOT_ALLOWED');
  const malformed = await disabled.app.inject({ method: 'POST', url: '/api/device/agent/turns',
    headers: { authorization: 'Bearer test-device-1' }, payload: {} });
  assert.equal(malformed.json().error.code, 'AGENT_BAD_REQUEST');
  for (const [kind, code] of [['empty', 'AGENT_ASR_EMPTY'], ['failed', 'AGENT_ASR_FAILED']]) {
    const h = await setup(t, { env: providerEnv, fetchImpl: async () =>
      kind === 'empty' ? Response.json({ text: '' }) : new Response('private upstream error', { status: 500 }) });
    const list = events(await turn(h, { audio: encodeWav(Buffer.alloc(16000)) }));
    assert.equal(list.find(e => e.event === 'error').data.code, code);
    assert.equal(list.at(-1).data.status, 'failed');
    assert.equal(list.at(-1).data.speech, false);
  }
  const empty = await setup(t, { env: providerEnv, fetchImpl: async () =>
    stream([{ choices: [], usage: { prompt_tokens: 5, completion_tokens: 0 } }]) });
  const list = events(await turn(empty));
  assert.equal(list.at(-1).data.speech, false);
  assert.equal((await post(empty, 1, `/api/device/agent/turns/${list.at(-1).data.turnId}/speech`)).statusCode, 204);
});

test('VOICE_AGENT_FAST_INTENT=1 时高频短指令零LLM直通，复杂语义仍走模型', async t => {
  let chatCalls = 0;
  const h = await setup(t, {
    env: { ...providerEnv, VOICE_AGENT_FAST_INTENT: '1', VOICE_AGENT_REASONING_EFFORT: 'low' },
    fetchImpl: async (_, init) => {
      chatCalls++;
      const body = JSON.parse(init.body);
      assert.equal(body.reasoning_effort, 'low');
      return stream([
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'recommend_garments', arguments: '{"gender":"female","refresh":false}' } }] } }] },
        { choices: [], usage: { prompt_tokens: 40, completion_tokens: 12 } },
      ]);
    },
  });
  const fastRes = events(await turn(h, { text: '换下一件。', client: 'fast_next_0001' }));
  assert.equal(chatCalls, 0);
  assert.equal(fastRes.find(e => e.event === 'command').data.tool, 'tryon_step');
  assert.equal(fastRes.find(e => e.event === 'text').data.delta, '为您切换服饰。');
  assert.equal(fastRes.at(-1).data.speech, true);

  const llmRes = events(await turn(h, {
    text: '帮我推荐适合约会的女装', client: 'fast_llm_0002',
    context: { page: 'home', visibleGarmentIds: [], occasionKeys: ['date'], feelingKeys: [] },
  }));
  assert.equal(chatCalls, 1);
  assert.equal(llmRes.find(e => e.event === 'command').data.tool, 'recommend_garments');
  assert.equal(llmRes.find(e => e.event === 'text').data.delta, '为您推荐六件服饰。');
});
