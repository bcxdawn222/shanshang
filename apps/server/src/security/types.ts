import type { FastifyRequest } from 'fastify';
import type { Db } from '../payments/types.ts';
import type { loadConfig } from '../config.js';

export type SecurityMode = 'off' | 'observe' | 'enforce';
export type PathGroup = 'C' | 'H' | 'E' | 'D' | 'M' | 'P';
export type Level = 'D' | 'S' | 'A';
export type Action = 'logged' | 'rejected' | 'limited' | 'degraded' | 'blocked' |
  'would_block' | 'skipped_allow' | 'skipped_protected';
export type Scope = 'tryon' | 'character' | 'test';
export interface SignalDef { level: Level; score: number }
export const SIGNALS = {
  'hp.path': { level: 'D', score: 100 }, 'hp.canary': { level: 'D', score: 100 },
  'rt.mismatch': { level: 'D', score: 100 }, 'rt.forged': { level: 'S', score: 40 },
  'rt.model': { level: 'S', score: 30 }, 'rt.ref': { level: 'S', score: 30 },
  'rt.cap': { level: 'S', score: 30 }, 'rt.session_bound': { level: 'S', score: 30 },
  'billing.tamper': { level: 'S', score: 40 },
  'rt.fields': { level: 'S', score: 20 }, 'rt.no_bearer': { level: 'A', score: 0 },
  'rt.epoch': { level: 'A', score: 0 }, 'scan.path': { level: 'S', score: 10 },
  'enum.c': { level: 'S', score: 5 }, 'auth.limited': { level: 'S', score: 20 },
  'dbg.fail': { level: 'S', score: 15 }, 'beacon.devtool': { level: 'A', score: 0 },
  'dev.multi_ip': { level: 'A', score: 0 }, 'usage.gap': { level: 'A', score: 0 },
  'reg.limited': { level: 'A', score: 0 }, 'hw.change': { level: 'A', score: 0 },
} satisfies Record<string, SignalDef>;
export type SignalId = keyof typeof SIGNALS;
export interface IpRule {
  id: number; cidr: string; kind: 'block' | 'allow'; source: 'auto' | 'manual';
  reason: string; signal: SignalId | null; hits: number; strikes: number;
  expires_at: number | null; created_by: number | null; created_at: number; updated_at: number;
}
export interface SecurityEventRow {
  id?: number; bucket_at: number; first_at: number; last_at: number; level: Level; signal: SignalId;
  score: number; ip: string; device_key: number; account_id: number | null;
  path_group: PathGroup; method: string; path: string; ua: string; action: Action; count: number; note: string;
}
export interface EventInput {
  signal: SignalId; ip: string; deviceId?: number; accountId?: number;
  pathGroup?: PathGroup; method?: string; path?: string; ua?: string; action?: Action;
  note?: string; level?: Level; score?: number;
}
export interface RtSessionUsage {
  device_id: number; session_id: string; scope: Scope; model: string;
  first_seen_at: number; last_heartbeat_at: number; heartbeats: number; closed_at: number | null;
}
export interface SecurityContext { db: Db; now(): number; config: ReturnType<typeof loadConfig> }
export type SignalRequest = Pick<FastifyRequest, 'ip' | 'url' | 'method' | 'headers' | 'account' | 'device'>;
declare module 'fastify' {
  interface FastifyRequest { securityExempt: 'allow' | null }
}
export function isSecurityMode(value: unknown): value is SecurityMode {
  return value === 'off' || value === 'observe' || value === 'enforce';
}
