import { randomBytes } from 'node:crypto';
import { HttpError } from '../lib/http.js';
import { shanghaiDay } from '../lib/stats.js';
import type { Db } from '../payments/types.ts';
import type { BudgetStatus, CommandEvent, PageContext, TurnRow, Usage, UsageRow, VoiceAgentConfig, VoiceAgentServerConfig } from './types.ts';

const METRICS: (keyof Usage)[] = ['turns', 'asr_ms', 'in_tokens', 'out_tokens', 'tts_chars', 'cost_micro'];
const DAY = 86_400_000;
const EMPTY: Usage = { turns: 0, asr_ms: 0, in_tokens: 0, out_tokens: 0, tts_chars: 0, cost_micro: 0 };
interface BudgetLogger { warn(data: { deviceId: number; usageDate: string; metric: string }, message: string): void }
interface ReserveInput {
  deviceId: number; clientTurnId: string; inputKind: 'text' | 'audio'; inputSha256: string;
  page: PageContext; generation: number; audioMs: number; inputUpperBound: number;
}
interface ChatSettlement {
  state: 'done' | 'failed' | 'rejected'; transcript: string; replyText: string;
  command?: CommandEvent; errorCode?: string; inputTokens?: number; outputTokens?: number; asrMs?: number;
}

export class AgentBudget {
  private db: Db;
  private config: VoiceAgentServerConfig;
  private now: () => number;
  private log: BudgetLogger;
  constructor(db: Db, config: VoiceAgentServerConfig, now: () => number, log: BudgetLogger) {
    this.db = db; this.config = config; this.now = now; this.log = log;
  }
  cost(asrMs: number, inputTokens: number, outputTokens: number, ttsChars: number): number {
    return Math.ceil(asrMs * this.config.priceAsrSecMicro / 1000) +
      Math.ceil(inputTokens * this.config.priceLlmIn1kMicro / 1000) +
      Math.ceil(outputTokens * this.config.priceLlmOut1kMicro / 1000) + ttsChars * this.config.priceTtsCharMicro;
  }
  private limits(deviceId: number): Usage {
    return { turns: 120, asr_ms: 1800000, in_tokens: 60000, out_tokens: 12000, tts_chars: 12000,
      cost_micro: deviceId === 0 ? this.config.globalDailyMicro : this.config.deviceDailyMicro };
  }
  private usage(date: string, id: number): UsageRow | undefined {
    return this.db.prepare<UsageRow>('SELECT * FROM agent_daily_usage WHERE usage_date=? AND device_id=?').get(date, id);
  }
  private ensure(date: string, id: number): void {
    this.db.prepare('INSERT OR IGNORE INTO agent_daily_usage(usage_date,device_id,updated_at) VALUES(?,?,?)')
      .run(date, id, this.now());
  }
  private mark(date: string, id: number, forcedMetric?: string): void {
    const row = this.usage(date, id);
    if (!row) throw new Error('Missing voice usage row');
    const limits = this.limits(id);
    const metric = forcedMetric ?? METRICS.find(key => row[key] >= limits[key] * 0.9);
    if (!metric) return;
    if (row.warn_at === null) {
      this.db.prepare('UPDATE agent_daily_usage SET warn_at=? WHERE usage_date=? AND device_id=? AND warn_at IS NULL')
        .run(this.now(), date, id);
      this.log.warn({ deviceId: id, usageDate: date, metric }, 'voice agent budget warn');
    }
    if (forcedMetric || METRICS.some(key => row[key] >= limits[key])) {
      this.db.prepare('UPDATE agent_daily_usage SET exhausted_at=COALESCE(exhausted_at,?) WHERE usage_date=? AND device_id=?')
        .run(this.now(), date, id);
    }
  }
  status(deviceId: number, date = shanghaiDay(this.now())): BudgetStatus {
    const rows = [this.usage(date, deviceId), this.usage(date, 0)];
    if (rows.some(row => row && (row.exhausted_at !== null ||
        METRICS.some(key => row[key] >= this.limits(row.device_id)[key])))) return 'exhausted';
    return rows.some(row => row && (row.warn_at !== null ||
      METRICS.some(key => row[key] >= this.limits(row.device_id)[key] * 0.9))) ? 'warn' : 'ok';
  }
  deviceConfig(deviceId: number): VoiceAgentConfig {
    const enabled = this.config.deviceIds.includes(deviceId) && this.status(deviceId) !== 'exhausted';
    return { enabled, maxAudioSeconds: 15, maxTextLength: 200, devTextInput: enabled && this.config.devText };
  }
  find(turnId: string): TurnRow {
    const row = this.db.prepare<TurnRow>('SELECT * FROM agent_turn WHERE turn_id=?').get(turnId);
    if (!row) throw new HttpError(404, 'AGENT_TURN_NOT_FOUND', '对话不存在');
    return row;
  }
  findForDevice(turnId: string, deviceId: number): TurnRow {
    const row = this.find(turnId);
    if (row.device_id !== deviceId) throw new HttpError(404, 'AGENT_TURN_NOT_FOUND', '对话不存在');
    return row;
  }
  existing(deviceId: number, clientTurnId: string, hash: string): TurnRow | undefined {
    const row = this.db.prepare<TurnRow>('SELECT * FROM agent_turn WHERE device_id=? AND client_turn_id=?')
      .get(deviceId, clientTurnId);
    if (!row) return undefined;
    if (row.input_sha256 !== hash) throw new HttpError(409, 'AGENT_TURN_CONFLICT', '同一对话编号的内容不一致');
    if (row.state === 'running') throw new HttpError(409, 'AGENT_TURN_BUSY', '对话正在处理中');
    return row;
  }
  reserve(input: ReserveInput, skipSpeechTurnIds?: ReadonlySet<string>): TurnRow {
    const date = shanghaiDay(this.now()), at = this.now();
    const amount: Usage = { turns: 1, asr_ms: input.audioMs,
      in_tokens: Math.max(1500, input.inputUpperBound), out_tokens: 300, tts_chars: 100, cost_micro: 0 };
    amount.cost_micro = this.cost(amount.asr_ms, amount.in_tokens, amount.out_tokens, amount.tts_chars);
    let failed: { id: number; metric: string } | undefined;
    try {
      return this.db.transaction(() => {
        this.sweep(input.deviceId, skipSpeechTurnIds);
        const replay = this.existing(input.deviceId, input.clientTurnId, input.inputSha256);
        if (replay) return replay;
        if (this.db.prepare('SELECT 1 FROM agent_turn WHERE device_id=? AND state=? AND created_at>?')
          .get(input.deviceId, 'running', at - 90000)) throw new HttpError(409, 'AGENT_TURN_BUSY', '请等待当前对话结束');
        const recent = this.db.prepare<{ n: number }>('SELECT count(*) n FROM agent_turn WHERE device_id=? AND created_at>?')
          .get(input.deviceId, at - 60000)!;
        if (recent.n >= 6) throw new HttpError(429, 'AGENT_RATE_LIMITED', '对话过于频繁，请稍后再试');
        for (const id of [input.deviceId, 0]) {
          this.ensure(date, id);
          const limits = this.limits(id), row = this.usage(date, id)!;
          const metric = METRICS.find(key => row[key] >= limits[key] || row[key] + amount[key] > limits[key]);
          if (row.exhausted_at !== null || metric) {
            failed = { id, metric: metric ?? 'exhausted' };
            throw new HttpError(429, 'AGENT_BUDGET_EXHAUSTED', '今日语音额度已用完');
          }
          const params = { ...amount, date, id, at, ...Object.fromEntries(METRICS.map(key => [`max_${key}`, limits[key]])) };
          const updated = this.db.prepare(`UPDATE agent_daily_usage SET
            ${METRICS.map(key => `${key}=${key}+@${key}`).join(',')},updated_at=@at
            WHERE usage_date=@date AND device_id=@id AND exhausted_at IS NULL AND
            ${METRICS.map(key => `${key}+@${key}<=@max_${key}`).join(' AND ')}`).run(params);
          if (updated.changes !== 1) throw new Error('Voice budget reservation lost its transaction');
        }
        const turnId = `at_${randomBytes(16).toString('base64url')}`;
        this.db.prepare(`INSERT INTO agent_turn(turn_id,device_id,client_turn_id,input_kind,input_sha256,usage_date,state,
          page,generation,provider,res_asr_ms,res_in_tokens,res_out_tokens,res_tts_chars,res_cost_micro,tts_state,created_at)
          VALUES(?,?,?,?,?,?,'running',?,?,?,?,?,?,?,?,'reserved',?)`)
          .run(turnId, input.deviceId, input.clientTurnId, input.inputKind, input.inputSha256, date,
            input.page.page, input.generation, this.config.provider, amount.asr_ms, amount.in_tokens,
            amount.out_tokens, amount.tts_chars, amount.cost_micro, at);
        for (const id of [input.deviceId, 0]) this.mark(date, id);
        return this.find(turnId);
      })();
    } catch (error) {
      if (failed) {
        const failure = failed;
        this.db.transaction(() => { this.ensure(date, failure.id); this.mark(date, failure.id, failure.metric); })();
      }
      throw error;
    }
  }
  private delta(row: TurnRow, delta: Usage, exceeded?: string): void {
    for (const id of [row.device_id, 0]) {
      this.db.prepare(`UPDATE agent_daily_usage SET ${METRICS.map(key => `${key}=${key}+@${key}`).join(',')},updated_at=@at
        WHERE usage_date=@date AND device_id=@id`).run({ ...delta, at: this.now(), date: row.usage_date, id });
      this.mark(row.usage_date, id, exceeded);
    }
  }
  settleChat(turnId: string, result: ChatSettlement): TurnRow {
    return this.db.transaction(() => {
      const row = this.find(turnId);
      if (row.settled_at !== null) return row;
      const asr = result.asrMs ?? row.res_asr_ms;
      const input = result.inputTokens ?? row.res_in_tokens, output = result.outputTokens ?? row.res_out_tokens;
      const cost = this.cost(asr, input, output, 0);
      const reserved = row.res_cost_micro - this.cost(0, 0, 0, row.res_tts_chars);
      this.delta(row, { ...EMPTY, asr_ms: asr - row.res_asr_ms, in_tokens: input - row.res_in_tokens,
        out_tokens: output - row.res_out_tokens, cost_micro: cost - reserved },
      input > row.res_in_tokens || output > row.res_out_tokens ? 'reservation_exceeded' : undefined);
      this.db.prepare(`UPDATE agent_turn SET state=?,transcript=?,reply_text=?,command_id=?,command_tool=?,command_args=?,
        error_code=?,asr_ms=?,in_tokens=?,out_tokens=?,cost_micro=?,finished_at=?,settled_at=? WHERE turn_id=?`)
        .run(result.state, result.transcript, result.replyText, result.command?.commandId ?? null, result.command?.tool ?? null,
          result.command ? JSON.stringify(result.command.args) : null, result.errorCode ?? null,
          asr, input, output, cost, this.now(), this.now(), turnId);
      if (result.state !== 'done' || !result.replyText) this.releaseSpeech(turnId);
      return this.find(turnId);
    })();
  }
  settleSpeech(turnId: string, chars: number): void {
    this.db.transaction(() => {
      const row = this.find(turnId);
      if (row.tts_state !== 'reserved') throw new HttpError(409, 'AGENT_SPEECH_CONSUMED', '播报已使用');
      const cost = this.cost(0, 0, 0, chars);
      this.delta(row, { ...EMPTY, tts_chars: chars - row.res_tts_chars,
        cost_micro: cost - this.cost(0, 0, 0, row.res_tts_chars) }, chars > row.res_tts_chars ? 'tts_chars' : undefined);
      this.db.prepare("UPDATE agent_turn SET tts_state='done',tts_chars=?,cost_micro=cost_micro+? WHERE turn_id=?")
        .run(chars, cost, turnId);
    })();
  }
  releaseSpeech(turnId: string): void {
    this.db.transaction(() => {
      const row = this.find(turnId);
      if (row.tts_state !== 'reserved') return;
      this.delta(row, { ...EMPTY, tts_chars: -row.res_tts_chars, cost_micro: -this.cost(0, 0, 0, row.res_tts_chars) });
      this.db.prepare("UPDATE agent_turn SET tts_state='released' WHERE turn_id=?").run(turnId);
    })();
  }
  sweep(deviceId: number, skipSpeechTurnIds?: ReadonlySet<string>): void {
    const rows = this.db.prepare<TurnRow>(`SELECT * FROM agent_turn WHERE device_id=? AND
      ((state='running' AND created_at<=?) OR (tts_state='reserved' AND created_at<?))`).all(deviceId, this.now() - 90000, this.now() - 120000);
    for (const row of rows) {
      if (row.state === 'running') this.settleChat(row.turn_id, { state: 'failed', transcript: '', replyText: '', errorCode: 'AGENT_TIMEOUT' });
      if (!skipSpeechTurnIds?.has(row.turn_id)) this.releaseSpeech(row.turn_id);
    }
    this.db.prepare(`UPDATE agent_turn SET transcript=NULL,reply_text=NULL WHERE id IN (
      SELECT id FROM agent_turn WHERE created_at<? AND (transcript IS NOT NULL OR reply_text IS NOT NULL) LIMIT 200)`)
      .run(this.now() - 7 * DAY);
    this.db.prepare('DELETE FROM agent_turn WHERE id IN (SELECT id FROM agent_turn WHERE created_at<? LIMIT 200)')
      .run(this.now() - 30 * DAY);
  }
  recover(): void {
    this.db.transaction(() => {
      for (const row of this.db.prepare<TurnRow>("SELECT * FROM agent_turn WHERE state='running' OR tts_state='reserved'").all()) {
        if (row.state === 'running') this.settleChat(row.turn_id, { state: 'failed', transcript: '', replyText: '', errorCode: 'RESTART' });
        this.releaseSpeech(row.turn_id);
      }
    })();
  }
}
