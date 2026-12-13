import type { Db } from '../payments/types.ts';
import type { Security } from '../security/index.ts';

export type ProviderName = 'mock' | 'dashscope' | 'openai_compat';
export interface VoiceAgentServerConfig {
  deviceIds: number[];
  provider: ProviderName;
  apiKey: string;
  baseUrl: string;
  asrApiKey: string;
  asrBaseUrl: string;
  ttsApiKey: string;
  ttsBaseUrl: string;
  asrModel: string;
  llmModel: string;
  ttsModel: string;
  ttsVoice: string;
  devText: boolean;
  allowFree: boolean;
  fastIntent: boolean;
  reasoningEffort: string;
  deviceDailyMicro: number;
  globalDailyMicro: number;
  priceAsrSecMicro: number;
  priceLlmIn1kMicro: number;
  priceLlmOut1kMicro: number;
  priceTtsCharMicro: number;
}
export interface VoiceAgentConfig {
  enabled: boolean;
  maxAudioSeconds: 15;
  maxTextLength: 200;
  devTextInput: boolean;
}
export type PageName = 'home' | 'recommend' | 'recommend_result' | 'tryon' | 'other';
export type Gender = 'female' | 'male' | 'kid';
export interface PageContext {
  page: PageName;
  visibleGarmentIds: number[];
  tryon?: { currentGarmentId: number; canSnapshot: boolean };
  recommend?: { gender?: Gender; occasion?: string; feeling?: string };
  occasionKeys: string[];
  feelingKeys: string[];
}
export type ToolName = 'recommend_garments' | 'try_on_garment' | 'tryon_step' | 'take_snapshot';
export type ToolArgs =
  | { gender: Gender; occasion?: string; feeling?: string; refresh: boolean }
  | { garmentId: number }
  | { direction: 'next' | 'prev' }
  | Record<string, never>;
export interface AgentMessage { role: 'system' | 'user' | 'assistant'; content: string }
export interface ParameterSchema {
  type: string;
  additionalProperties?: false;
  required?: string[];
  properties?: Record<string, ParameterSchema>;
  enum?: (string | number)[];
}
export interface ToolSpec { name: ToolName; description: string; parameters: ParameterSchema }
export type ChatChunk =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; name: string; argumentsJson: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number };
export interface VoiceProvider {
  readonly name: ProviderName;
  transcribe(input: { pcm: Buffer; sampleRate: 16000; audioMs: number; signal: AbortSignal }): Promise<{ text: string }>;
  chat(input: { messages: AgentMessage[]; tools: ToolSpec[]; maxOutputTokens: number; signal: AbortSignal }): AsyncIterable<ChatChunk>;
  synthesize(input: { text: string; signal: AbortSignal }): Promise<{ contentType: 'audio/mpeg' | 'audio/wav'; bytes: Buffer }>;
}
export interface CommandEvent { turnId: string; commandId: string; generation: number; tool: ToolName; args: ToolArgs }
export interface TranscriptEvent { turnId: string; text: string }
export interface TextEvent { turnId: string; delta: string }
export type AgentStreamError = 'AGENT_ASR_EMPTY' | 'AGENT_ASR_FAILED' | 'AGENT_LLM_FAILED' | 'AGENT_TIMEOUT' | 'AGENT_TOOL_REJECTED';
export interface ErrorEvent { turnId: string; code: AgentStreamError; message: string; retryable: boolean }
export type BudgetStatus = 'ok' | 'warn' | 'exhausted';
export interface DoneEvent {
  turnId: string; status: 'completed' | 'failed' | 'rejected'; speech: boolean; budget: BudgetStatus; replay: boolean;
}
export type AckStatus = 'accepted' | 'completed' | 'confirmed_pending' | 'busy' | 'rejected' | 'failed';
export type AckReason = 'STALE_GENERATION' | 'NOT_VISIBLE' | 'INVALID_ARGS' | 'THROTTLED' | 'SWITCHING'
  | 'USER_CANCELLED' | 'CONFIRM_TIMEOUT' | 'SNAPSHOT_UNAVAILABLE' | 'PAGE_MISMATCH' | 'EXEC_ERROR';
export interface AckBody { commandId: string; status: AckStatus; reason?: AckReason }
export interface Usage {
  turns: number; asr_ms: number; in_tokens: number; out_tokens: number; tts_chars: number; cost_micro: number;
}
export interface UsageRow extends Usage {
  usage_date: string; device_id: number; warn_at: number | null; exhausted_at: number | null; updated_at: number;
}
export interface TurnRow {
  id: number; turn_id: string; device_id: number; client_turn_id: string; input_kind: 'audio' | 'text';
  input_sha256: string; usage_date: string; state: 'running' | 'done' | 'failed' | 'rejected';
  page: PageName; generation: number; provider: ProviderName; transcript: string | null; reply_text: string | null;
  command_id: string | null; command_tool: ToolName | null; command_args: string | null;
  command_state: AckStatus | null; command_reason: AckReason | null; ack_at: number | null;
  res_asr_ms: number; res_in_tokens: number; res_out_tokens: number; res_tts_chars: number; res_cost_micro: number;
  asr_ms: number; in_tokens: number; out_tokens: number; tts_chars: number; cost_micro: number;
  tts_state: 'none' | 'reserved' | 'done' | 'released'; error_code: string | null;
  created_at: number; finished_at: number | null; settled_at: number | null;
}
export interface AgentContext {
  db: Db; now(): number; config: { voiceAgent: VoiceAgentServerConfig };
  fetchImpl: typeof fetch; closeSignal: AbortSignal; security?: Security;
  voiceProvider: VoiceProvider;
}
