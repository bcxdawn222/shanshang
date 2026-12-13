import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyMultipartBaseOptions } from '@fastify/multipart';
import { deviceAuthFor, requireBound } from '../lib/deviceGuard.js';
import { deviceGarments } from '../lib/garments.js';
import { HttpError } from '../lib/http.js';
import { AgentBudget } from '../agent/budget.ts';
import { buildPrompt, cleanAgentText, estimateMaxInputTokens, isRecord, matchFastIntent, parsePageContext, validateTool } from '../agent/tools.ts';
import { MAX_AUDIO_BYTES, parseWav } from '../agent/wav.ts';
import type { AckBody, AckReason, AckStatus, AgentContext, AgentStreamError, CommandEvent, DoneEvent, PageContext, TurnRow } from '../agent/types.ts';

const bad = () => new HttpError(400, 'AGENT_BAD_REQUEST', '语音请求参数不正确');
interface TurnInput {
  clientTurnId: string; generation: number; page: PageContext; text?: string;
  pcm?: Buffer; audioMs: number; inputSha256: string; inputKind: 'audio' | 'text';
}
async function parseTurn(request: FastifyRequest, devText: boolean): Promise<TurnInput> {
  if (!request.isMultipart()) throw bad();
  const fields = new Map<string, string>();
  let audio: ReturnType<typeof parseWav> | undefined, seenFile = false;
  try {
    const options: FastifyMultipartBaseOptions = { throwFileSizeLimit: false,
      limits: { files: 1, fileSize: MAX_AUDIO_BYTES, fields: 4, fieldSize: 4096, parts: 5 } };
    for await (const part of request.parts(options)) {
      if (part.type === 'file') {
        if (seenFile || part.fieldname !== 'audio' || part.mimetype !== 'audio/wav' ||
            !fields.has('clientTurnId') || !fields.has('generation') || !fields.has('pageContext')) {
          part.file.resume();
          throw bad();
        }
        seenFile = true;
        const buffer = await part.toBuffer();
        if (part.file.truncated) throw new HttpError(413, 'AGENT_AUDIO_TOO_LARGE', '录音文件不能超过512KiB');
        audio = parseWav(buffer);
      } else {
        if (seenFile || fields.has(part.fieldname) || part.valueTruncated ||
            !['clientTurnId', 'generation', 'pageContext', 'text'].includes(part.fieldname) ||
            typeof part.value !== 'string') throw bad();
        fields.set(part.fieldname, part.value);
      }
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (isRecord(error) && error.code === 'FST_REQ_FILE_TOO_LARGE')
      throw new HttpError(413, 'AGENT_AUDIO_TOO_LARGE', '录音文件不能超过512KiB');
    throw bad();
  }
  const clientTurnId = fields.get('clientTurnId'), generation = fields.get('generation'), context = fields.get('pageContext');
  if (!clientTurnId || !/^[A-Za-z0-9_-]{8,64}$/.test(clientTurnId) || !generation ||
      !/^(0|[1-9]\d*)$/.test(generation) || Number(generation) > 2147483647 || !context) throw bad();
  const page = parsePageContext(context), rawText = fields.get('text');
  if ((rawText !== undefined) === Boolean(audio)) throw bad();
  if (rawText !== undefined) {
    if (!devText) throw new HttpError(400, 'AGENT_TEXT_NOT_ALLOWED', '未开放文字测试');
    const text = rawText.trim();
    if (!text || [...text].length > 200) throw bad();
    return { clientTurnId, generation: Number(generation), page, text, audioMs: 0,
      inputSha256: createHash('sha256').update(text).digest('hex'), inputKind: 'text' };
  }
  if (!audio) throw bad();
  return { clientTurnId, generation: Number(generation), page, pcm: audio.pcm, audioMs: audio.audioMs,
    inputSha256: audio.inputSha256, inputKind: 'audio' };
}
function startStream(reply: FastifyReply): (name: string, value: object) => void {
  reply.hijack();
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff', 'X-Download-Options': 'noopen',
    'X-Permitted-Cross-Domain-Policies': 'none', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  });
  reply.raw.flushHeaders();
  return (name, value) => {
    if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.write(`event: ${name}\ndata: ${JSON.stringify(value)}\n\n`);
  };
}
function doneEvent(row: TurnRow, budget: AgentBudget, replay: boolean): DoneEvent {
  return { turnId: row.turn_id, status: row.state === 'done' ? 'completed' : row.state === 'rejected' ? 'rejected' : 'failed',
    speech: row.state === 'done' && !!row.reply_text && row.tts_state === 'reserved',
    budget: budget.status(row.device_id, row.usage_date), replay };
}
function replayTurn(reply: FastifyReply, row: TurnRow, budget: AgentBudget): void {
  const send = startStream(reply);
  if (row.transcript) send('transcript', { turnId: row.turn_id, text: row.transcript });
  if (row.reply_text) send('text', { turnId: row.turn_id, delta: row.reply_text });
  if (row.command_id && row.command_tool && row.command_args) {
    const args: unknown = JSON.parse(row.command_args);
    send('command', { turnId: row.turn_id, commandId: row.command_id, generation: row.generation, tool: row.command_tool, args });
  }
  send('done', doneEvent(row, budget, true));
  reply.raw.end();
}

async function runTurn(ctx: AgentContext, budget: AgentBudget, input: TurnInput, row: TurnRow,
  garments: ReturnType<typeof deviceGarments>, request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const controller = new AbortController();
  let abortCode = '', transcript = '', text = '', command: CommandEvent | undefined;
  let inputTokens: number | undefined, outputTokens: number | undefined, chatStarted = false, asrStarted = false;
  const abort = (code: string) => { if (!controller.signal.aborted) { abortCode = code; controller.abort(); } };
  const disconnect = () => { if (!reply.raw.writableEnded) abort('CLIENT_ABORT'); };
  const shutdown = () => abort('APP_CLOSE');
  reply.raw.on('close', disconnect);
  ctx.closeSignal.addEventListener('abort', shutdown, { once: true });
  if (ctx.closeSignal.aborted) shutdown();
  const timeout = setTimeout(() => abort('AGENT_TIMEOUT'), 60000);
  const send = startStream(reply);
  const ping = setInterval(() => {
    if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.write(': ping\n\n');
  }, 10000);
  const aborted = new Promise<never>((_, reject) => {
    const rejectAbort = () => reject(new HttpError(499, abortCode, '语音请求已终止'));
    if (controller.signal.aborted) rejectAbort();
    else controller.signal.addEventListener('abort', rejectAbort, { once: true });
  });
  const signal = controller.signal;
  let state: 'done' | 'failed' | 'rejected' = 'done', errorCode: string | undefined;
  try {
    if (input.text !== undefined) transcript = input.text;
    else {
      asrStarted = true;
      const result = await Promise.race([ctx.voiceProvider.transcribe({ pcm: input.pcm!, sampleRate: 16000,
        audioMs: input.audioMs, signal }), aborted]);
      transcript = cleanAgentText(result.text, ctx.config.voiceAgent.apiKey).trim();
    }
    if (!transcript) throw new HttpError(502, 'AGENT_ASR_EMPTY', '没有听清，请再试一次');
    send('transcript', { turnId: row.turn_id, text: cleanAgentText(transcript, ctx.config.voiceAgent.apiKey) });
    const fast = ctx.config.voiceAgent.fastIntent ? matchFastIntent(transcript, input.page) : null;
    if (fast) {
      text = fast.reply;
      send('text', { turnId: row.turn_id, delta: fast.reply });
      command = { turnId: row.turn_id, commandId: `ac_${randomBytes(16).toString('base64url')}`,
        generation: input.generation, tool: fast.tool, args: fast.args };
      send('command', command);
    } else {
      const prompt = buildPrompt(input.page, garments, transcript);
      if (estimateMaxInputTokens(prompt.messages, prompt.tools) > row.res_in_tokens) throw new Error('Voice input reservation invariant');
      chatStarted = true;
      let firstTool: { name: string; argumentsJson: string } | undefined;
      const iterator = ctx.voiceProvider.chat({ ...prompt, maxOutputTokens: 300, signal })[Symbol.asyncIterator]();
      while (true) {
        const chunk = await Promise.race([iterator.next(), aborted]);
        if (chunk.done) break;
        const value = chunk.value;
        if (value.type === 'text') {
          const next = cleanAgentText(text + value.delta, ctx.config.voiceAgent.apiKey);
          if (next.startsWith(text) && next.length > text.length) send('text', { turnId: row.turn_id, delta: next.slice(text.length) });
          text = next;
        } else if (value.type === 'usage') { inputTokens = value.inputTokens; outputTokens = value.outputTokens; }
        else if (!firstTool) firstTool = value;
      }
      if (firstTool) {
        const freshGarments: { id: number }[] = deviceGarments(ctx.db, ctx.now(), request.device!.merchant_id);
        const valid = validateTool(firstTool.name, firstTool.argumentsJson, input.page, freshGarments.map(g => g.id));
        if (!valid) {
          state = 'rejected'; errorCode = 'AGENT_TOOL_REJECTED';
          const fallback = '请在当前页面选择可用的服饰操作。';
          const next = cleanAgentText(text + fallback, ctx.config.voiceAgent.apiKey);
          if (next.length > text.length) send('text', { turnId: row.turn_id, delta: next.slice(text.length) });
          text = next;
          send('error', { turnId: row.turn_id, code: errorCode, message: '当前操作不可用', retryable: false });
        } else {
          command = { turnId: row.turn_id, commandId: `ac_${randomBytes(16).toString('base64url')}`,
            generation: input.generation, ...valid };
          if (!text.trim()) {
            const fallbackReply = valid.tool === 'recommend_garments' ? '为您推荐六件服饰。' :
              valid.tool === 'tryon_step' ? '为您切换服饰。' :
              valid.tool === 'take_snapshot' ? '请在屏幕上确认拍留念。' : '请在屏幕上确认试穿。';
            text = fallbackReply;
            send('text', { turnId: row.turn_id, delta: fallbackReply });
          }
          send('command', command);
        }
      }
    }
  } catch (error) {
    state = 'failed';
    errorCode = abortCode || (error instanceof HttpError ? error.code : 'AGENT_LLM_FAILED');
    const streamCode: AgentStreamError = abortCode ? 'AGENT_TIMEOUT' :
      errorCode === 'AGENT_ASR_EMPTY' || errorCode === 'AGENT_ASR_FAILED' ? errorCode : 'AGENT_LLM_FAILED';
    request.log.warn({ turnId: row.turn_id, code: errorCode }, 'voice agent turn failed');
    send('error', { turnId: row.turn_id, code: streamCode, message: '语音暂时不可用，请稍后再试', retryable: true });
  } finally {
    try {
      const settled = budget.settleChat(row.turn_id, { state, transcript: cleanAgentText(transcript, ctx.config.voiceAgent.apiKey),
        replyText: text, command, errorCode, inputTokens: chatStarted ? inputTokens : 0,
        outputTokens: chatStarted ? outputTokens : 0, asrMs: asrStarted ? input.audioMs : 0 });
      send('done', doneEvent(settled, budget, false));
    } catch (settleErr) {
      request.log.error({ err: settleErr, turnId: row.turn_id }, 'voice agent turn settle failed');
    } finally {
      clearTimeout(timeout); clearInterval(ping);
      ctx.closeSignal.removeEventListener('abort', shutdown);
      reply.raw.removeListener('close', disconnect);
      reply.raw.end();
    }
  }
}

const STATUSES: AckStatus[] = ['accepted', 'completed', 'confirmed_pending', 'busy', 'rejected', 'failed'];
const REASONS: AckReason[] = ['STALE_GENERATION', 'NOT_VISIBLE', 'INVALID_ARGS', 'THROTTLED', 'SWITCHING',
  'USER_CANCELLED', 'CONFIRM_TIMEOUT', 'SNAPSHOT_UNAVAILABLE', 'PAGE_MISMATCH', 'EXEC_ERROR'];
function parseAck(value: unknown): AckBody {
  if (!isRecord(value) || Object.keys(value).some(key => !['commandId', 'status', 'reason'].includes(key)) ||
      typeof value.commandId !== 'string' || !/^ac_[A-Za-z0-9_-]{22}$/.test(value.commandId)) throw bad();
  const status = STATUSES.find(v => v === value.status), reason = REASONS.find(v => v === value.reason);
  if (!status || value.reason !== undefined && !reason) throw bad();
  return { commandId: value.commandId, status, ...(reason ? { reason } : {}) };
}
export default async function deviceAgent(app: FastifyInstance, { ctx }: { ctx: AgentContext }): Promise<void> {
  const budget = new AgentBudget(ctx.db, ctx.config.voiceAgent, ctx.now, app.log);
  const speechInFlight = new Set<string>();
  const auth = [deviceAuthFor(ctx), async (request: FastifyRequest) => { requireBound(request); }];
  app.post('/device/agent/turns', { preValidation: auth }, async (request, reply) => {
    const deviceId = request.device!.id, config = ctx.config.voiceAgent;
    if (!config.deviceIds.includes(deviceId)) throw new HttpError(403, 'AGENT_NOT_ENABLED', '未开放语音试点');
    const input = await parseTurn(request, config.devText);
    const existing = budget.existing(deviceId, input.clientTurnId, input.inputSha256);
    if (existing) { replayTurn(reply, existing, budget); return; }
    const garments = deviceGarments(ctx.db, ctx.now(), request.device!.merchant_id);
    // ASR can return any permitted 200-character transcript; reserve that upper bound before ASR.
    const reservedPrompt = buildPrompt(input.page, garments, input.text ?? '字'.repeat(200));
    const row = budget.reserve({ deviceId, ...input,
      inputUpperBound: estimateMaxInputTokens(reservedPrompt.messages, reservedPrompt.tools) }, speechInFlight);
    await runTurn(ctx, budget, input, row, garments, request, reply);
  });
  app.post<{ Params: { turnId: string }; Body: unknown }>('/device/agent/turns/:turnId/ack', {
    preValidation: auth,
  }, async request => {
    const body = parseAck(request.body);
    return ctx.db.transaction(() => {
      const row = budget.findForDevice(request.params.turnId, request.device!.id);
      if (ctx.now() - row.created_at > 600000) throw new HttpError(410, 'AGENT_TURN_EXPIRED', '对话已过期');
      if (!row.command_id || row.command_id !== body.commandId) throw new HttpError(409, 'AGENT_ACK_CONFLICT', '指令不匹配');
      if (row.command_state === body.status) return { ok: true, replay: true };
      const valid = row.command_state === null ?
        body.status !== 'completed' || row.command_tool === 'recommend_garments' :
        row.command_state === 'accepted' ? ['completed', 'failed'].includes(body.status) :
        row.command_state === 'confirmed_pending' && (['completed', 'failed'].includes(body.status) ||
          body.status === 'rejected' && ['USER_CANCELLED', 'CONFIRM_TIMEOUT'].includes(body.reason ?? ''));
      if (!valid) throw new HttpError(409, 'AGENT_ACK_CONFLICT', '指令状态不允许这样变更');
      ctx.db.prepare('UPDATE agent_turn SET command_state=?,command_reason=?,ack_at=? WHERE turn_id=?')
        .run(body.status, body.reason ?? null, ctx.now(), row.turn_id);
      return { ok: true, replay: false };
    })();
  });
  app.post<{ Params: { turnId: string } }>('/device/agent/turns/:turnId/speech', { preValidation: auth }, async (request, reply) => {
    const row = budget.findForDevice(request.params.turnId, request.device!.id);
    if (ctx.now() - row.created_at > 120000) {
      budget.releaseSpeech(row.turn_id);
      throw new HttpError(410, 'AGENT_TURN_EXPIRED', '播报已过期');
    }
    if (!row.reply_text) { budget.releaseSpeech(row.turn_id); return reply.code(204).send(); }
    if (row.state !== 'done' || row.tts_state !== 'reserved' || speechInFlight.has(row.turn_id))
      throw new HttpError(409, 'AGENT_SPEECH_CONSUMED', '播报已使用');
    speechInFlight.add(row.turn_id);
    const controller = new AbortController(), shutdown = () => controller.abort();
    const disconnect = () => { if (!reply.raw.writableEnded) shutdown(); };
    reply.raw.on('close', disconnect);
    ctx.closeSignal.addEventListener('abort', shutdown, { once: true });
    const timeout = setTimeout(shutdown, 60000);
    try {
      if (ctx.closeSignal.aborted) shutdown();
      const text = [...row.reply_text].slice(0, 100).join('');
      const aborted = new Promise<never>((_, reject) => {
        if (controller.signal.aborted) reject(new Error('Speech aborted'));
        else controller.signal.addEventListener('abort', () => reject(new Error('Speech aborted')), { once: true });
      });
      const audio = await Promise.race([ctx.voiceProvider.synthesize({ text, signal: controller.signal }), aborted]);
      controller.signal.throwIfAborted();
      budget.settleSpeech(row.turn_id, [...text].length);
      return reply.header('Content-Type', audio.contentType).header('Content-Length', audio.bytes.length)
        .header('Cache-Control', 'no-store').send(audio.bytes);
    } catch {
      budget.releaseSpeech(row.turn_id);
      request.log.warn({ turnId: row.turn_id, code: 'AGENT_TTS_FAILED' }, 'voice agent speech failed');
      throw new HttpError(502, 'AGENT_TTS_FAILED', '播报暂时不可用');
    } finally {
      speechInFlight.delete(row.turn_id); clearTimeout(timeout);
      ctx.closeSignal.removeEventListener('abort', shutdown); reply.raw.removeListener('close', disconnect);
    }
  });
}
