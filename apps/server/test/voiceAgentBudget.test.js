import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { AgentBudget } from '../src/agent/budget.ts';
import { shanghaiDay } from '../src/lib/stats.js';

function fixture(t, env = {}) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.exec(`INSERT INTO device(id,code,secret_hash,status,created_at) VALUES
    (1,'A','a','bound',1),(2,'B','b','bound',1)`);
  let clock = Date.parse('2026-11-28T12:00:00+08:00');
  const now = () => clock, warnings = [];
  const config = loadConfig({ VOICE_AGENT_DEVICE_IDS: '1,2', ...env }).voiceAgent;
  const budget = new AgentBudget(db, config, now, { warn: (...args) => warnings.push(args) });
  const input = (i, extra = {}) => ({ deviceId: 1, clientTurnId: `client_${i}`, inputKind: 'text', inputSha256: 'a'.repeat(64),
    page: { page: 'home', visibleGarmentIds: [], occasionKeys: [], feelingKeys: [] }, generation: 0,
    audioMs: 0, inputUpperBound: 1000, ...extra });
  const settle = row => budget.settleChat(row.turn_id, { state: 'done', transcript: 'test', replyText: '', inputTokens: 0, outputTokens: 0 });
  const usage = (id = 1, date = shanghaiDay(clock)) => db.prepare('SELECT * FROM agent_daily_usage WHERE usage_date=? AND device_id=?').get(date, id);
  return { db, budget, now, input, settle, usage, warnings, config, advance: ms => { clock += ms; } };
}

test('账本：1并发与6轮/60秒，拒绝不增加预留', t => {
  const h = fixture(t);
  const row = h.budget.reserve(h.input(0));
  assert.throws(() => h.budget.reserve(h.input(1)), { code: 'AGENT_TURN_BUSY' });
  assert.equal(h.usage().turns, 1);
  h.settle(row);
  for (let i = 1; i < 6; i++) h.settle(h.budget.reserve(h.input(i)));
  assert.throws(() => h.budget.reserve(h.input(6)), { code: 'AGENT_RATE_LIMITED' });
  assert.equal(h.usage().turns, 6);
  h.advance(60000);
  h.settle(h.budget.reserve(h.input(6)));
  assert.equal(h.usage().turns, 7);
});

test('账本：第121轮拒绝，90%告警只写一次，次日恢复', t => {
  const h = fixture(t);
  for (let i = 0; i < 120; i++) {
    h.advance(11000); h.settle(h.budget.reserve(h.input(i)));
    if (i === 107) assert.ok(h.usage().warn_at);
  }
  const warningAt = h.usage().warn_at;
  assert.equal(h.budget.deviceConfig(1).enabled, false);
  h.advance(11000);
  assert.throws(() => h.budget.reserve(h.input(120)), { code: 'AGENT_BUDGET_EXHAUSTED' });
  assert.equal(h.usage().turns, 120);
  assert.equal(h.usage().warn_at, warningAt);
  assert.equal(h.warnings.filter(args => args[0].deviceId === 1).length, 1);
  h.advance(86400000);
  assert.equal(h.budget.deviceConfig(1).enabled, true);
});

test('账本：输入上界1501不能用剩余1500，设备与全局条件更新整体回滚', t => {
  const h = fixture(t);
  h.settle(h.budget.reserve(h.input(0)));
  h.db.prepare('UPDATE agent_daily_usage SET in_tokens=58500 WHERE device_id=0').run();
  const before = h.usage();
  assert.throws(() => h.budget.reserve(h.input(1, { inputUpperBound: 1501 })), { code: 'AGENT_BUDGET_EXHAUSTED' });
  assert.deepEqual(h.usage(), before);
  assert.equal(h.db.prepare('SELECT count(*) n FROM agent_turn').get().n, 1);
  assert.ok(h.usage(0).exhausted_at);
});

test('账本：设备单独耗尽不连带另一设备或全局', t => {
  const h = fixture(t);
  h.settle(h.budget.reserve(h.input(0)));
  h.db.prepare('UPDATE agent_daily_usage SET cost_micro=5000000 WHERE device_id=1').run();
  assert.equal(h.budget.deviceConfig(1).enabled, false);
  assert.throws(() => h.budget.reserve(h.input(1)), { code: 'AGENT_BUDGET_EXHAUSTED' });
  h.settle(h.budget.reserve(h.input(2, { deviceId: 2 })));
  assert.equal(h.budget.deviceConfig(2).enabled, true);
  assert.equal(h.usage(0).cost_micro, 0);
});

test('账本：全局20元耗尽阻断尚未使用的另一设备', t => {
  const h = fixture(t);
  h.settle(h.budget.reserve(h.input(0)));
  h.db.prepare('UPDATE agent_daily_usage SET cost_micro=20000000 WHERE device_id=0').run();
  assert.throws(() => h.budget.reserve(h.input(1, { deviceId: 2 })), { code: 'AGENT_BUDGET_EXHAUSTED' });
  assert.equal(h.usage(2), undefined);
  assert.equal(h.budget.deviceConfig(2).enabled, false);
});

test('账本：设备或全局任一计量不足都不创建轮次与上游预留', t => {
  for (const id of [0, 1]) {
    for (const [metric, amount] of [['asr_ms', 1799501], ['in_tokens', 58501],
      ['out_tokens', 11701], ['tts_chars', 11901], ['cost_micro', id === 0 ? 19999999 : 4999999]]) {
      const h = fixture(t, { VOICE_AGENT_PRICE_ASR_SEC_MICRO: '2' });
      h.settle(h.budget.reserve(h.input(0)));
      h.db.prepare(`UPDATE agent_daily_usage SET ${metric}=? WHERE device_id=?`).run(amount, id);
      const beforeOther = h.usage(id === 0 ? 1 : 0);
      assert.throws(() => h.budget.reserve(h.input(1, { audioMs: 1000 })), { code: 'AGENT_BUDGET_EXHAUSTED' });
      assert.equal(h.db.prepare('SELECT count(*) n FROM agent_turn').get().n, 1);
      assert.deepEqual(h.usage(id === 0 ? 1 : 0), beforeOther);
      assert.ok(h.usage(id).exhausted_at);
    }
  }
});

test('账本：价格按实际ASR、输入输出和TTS分别取整结算到设备及全局', t => {
  const h = fixture(t, { VOICE_AGENT_PRICE_ASR_SEC_MICRO: '7', VOICE_AGENT_PRICE_LLM_IN_1K_MICRO: '11',
    VOICE_AGENT_PRICE_LLM_OUT_1K_MICRO: '13', VOICE_AGENT_PRICE_TTS_CHAR_MICRO: '3' });
  const row = h.budget.reserve(h.input(0, { audioMs: 1250 }));
  const reserve = 9 + 17 + 4 + 300;
  assert.equal(h.usage().cost_micro, reserve);
  h.budget.settleChat(row.turn_id, { state: 'done', transcript: '你好', replyText: '你好', inputTokens: 101, outputTokens: 31 });
  assert.equal(h.usage().cost_micro, 9 + 2 + 1 + 300);
  h.budget.settleSpeech(row.turn_id, 2);
  assert.equal(h.usage().cost_micro, 18);
  assert.equal(h.usage(0).cost_micro, 18);
  assert.equal(h.budget.find(row.turn_id).cost_micro, 18);
});
test('账本：跨上海午夜按创建日结算，TTS实际计费与120秒释放', t => {
  const h = fixture(t, { VOICE_AGENT_PRICE_TTS_CHAR_MICRO: '3' });
  h.advance(Date.parse('2026-11-28T23:59:59+08:00') - h.now());
  const row = h.budget.reserve(h.input(0, { audioMs: 1000, inputKind: 'audio', inputUpperBound: 1600 }));
  h.advance(2000);
  h.budget.settleChat(row.turn_id, { state: 'done', transcript: '你好', replyText: '你好', inputTokens: 20, outputTokens: 2 });
  h.budget.settleSpeech(row.turn_id, 2);
  const previous = h.usage(1, '2026-11-28');
  assert.equal(previous.cost_micro, 6); assert.equal(previous.tts_chars, 2); assert.equal(previous.in_tokens, 20);
  assert.equal(h.usage(1), undefined);
  const next = h.budget.reserve(h.input(1));
  h.budget.settleChat(next.turn_id, { state: 'done', transcript: '你好', replyText: '你好', inputTokens: 20, outputTokens: 2 });
  h.advance(120001); h.budget.sweep(1);
  assert.equal(h.budget.find(next.turn_id).tts_state, 'released');
  assert.equal(h.usage().tts_chars, 0);
});

test('账本：重启按预留保守结算未完成轮次并释放全部TTS', t => {
  const h = fixture(t);
  const row = h.budget.reserve(h.input(0, { audioMs: 1000, inputUpperBound: 1800 }));
  const restored = new AgentBudget(h.db, h.config, h.now, { warn() {} });
  restored.recover();
  const result = restored.find(row.turn_id);
  assert.equal(result.state, 'failed'); assert.equal(result.error_code, 'RESTART');
  assert.equal(result.in_tokens, 1800); assert.equal(result.out_tokens, 300);
  assert.equal(result.tts_state, 'released');
  assert.equal(h.usage().turns, 1); assert.equal(h.usage().tts_chars, 0);
  restored.recover();
  assert.equal(h.usage().in_tokens, 1800);
});

test('账本：供应商实际超过预留立即耗尽，幂等重放不动账本', t => {
  const h = fixture(t), input = h.input(0), row = h.budget.reserve(input);
  h.budget.settleChat(row.turn_id, { state: 'done', transcript: '你好', replyText: '你好', inputTokens: 1501, outputTokens: 1 });
  assert.equal(h.budget.status(1), 'exhausted');
  assert.ok(h.usage().exhausted_at);
  const before = h.usage();
  assert.equal(h.budget.existing(1, input.clientTurnId, input.inputSha256).turn_id, row.turn_id);
  assert.deepEqual(h.usage(), before);
  assert.throws(() => h.budget.existing(1, input.clientTurnId, 'b'.repeat(64)), { code: 'AGENT_TURN_CONFLICT' });
});

test('账本：90秒在途清扫与7天文本清理、30天删除', t => {
  const h = fixture(t), row = h.budget.reserve(h.input(0));
  h.advance(90001); h.budget.sweep(1);
  assert.equal(h.budget.find(row.turn_id).error_code, 'AGENT_TIMEOUT');
  h.advance(7 * 86400000); h.budget.sweep(1);
  assert.equal(h.budget.find(row.turn_id).transcript, null);
  h.advance(24 * 86400000); h.budget.sweep(1);
  assert.throws(() => h.budget.find(row.turn_id), { code: 'AGENT_TURN_NOT_FOUND' });
});
