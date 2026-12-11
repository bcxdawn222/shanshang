export type SecurityMode = 'observe' | 'enforce' | 'off';
export type Level = 'D' | 'S' | 'A';
export type RuleKind = 'block' | 'allow';
export type RuleSource = 'auto' | 'manual';
export type PathGroup = 'C' | 'H' | 'E' | 'D' | 'M' | 'P';
export type EventAction = 'logged' | 'rejected' | 'limited' | 'degraded' | 'blocked'
  | 'would_block' | 'skipped_allow' | 'skipped_protected';
export interface Page<T> { items: T[]; total: number }
export interface SecurityEvent {
  id: number; firstAt: number; lastAt: number; level: Level; signal: string; score: number;
  ip: string; deviceId: number | null; deviceCode: string | null; pathGroup: PathGroup;
  method: string; path: string; ua: string; action: EventAction; count: number; note: string;
}
export interface IpRule {
  id: number; cidr: string; kind: RuleKind; source: RuleSource; reason: string; signal: string | null;
  hits: number; strikes: number; expiresAt: number | null; createdBy: number | null;
  createdAt: number; updatedAt: number; active: boolean;
}
export interface DeviceReference { id: number; code: string; name: string; lastSeenAt: number | null }
export interface ProtectedIp { ip: string; devices: DeviceReference[]; adminSession: boolean }
export interface DeviceRisk {
  id: number; code: string; name: string; merchantId: number | null;
  status: 'pending' | 'bound' | 'disabled'; lastSeenIp: string | null; lastSeenAt: number | null;
  rtEpoch: number; hwObserved: boolean; score7d: number; signals7d: { signal: string; count: number }[];
  ips7d: string[]; proxyMs7d: number; reportedMs7d: number;
}
export interface Honeypot {
  signal: string; label: string; hits24h: number; hits30d: number; lastAt: number | null; lastIp: string | null;
}
export interface UsageGap {
  deviceId: number; code: string; name: string; day: string; proxyMs: number; reportedMs: number; gapMs: number;
}
export interface SecurityOverview {
  mode: SecurityMode; modeSource: 'env' | 'setting'; bearerPolicy: 'warn' | 'require'; engineConfigured: boolean;
  last24h: { total: number; byLevel: { D: number; S: number; A: number }; honeypotHits: number;
    forgedTokens: number; blocked: number; wouldBlock: number; noBearer: number };
  activeBlocks: { auto: number; manual: number }; allowRules: number; protectedIps: number;
  topIps: { ip: string; score: number; events: number; lastAt: number; blocked: boolean; protected: boolean }[];
  usageGaps: UsageGap[]; trend: { hourAt: number; D: number; S: number; A: number }[];
}
export interface TimelineIp { ip: string; lastSeenAt: number | null }
export interface Timeline { items: SecurityEvent[]; rules: IpRule[]; devices: (DeviceReference | TimelineIp)[] }
export type TimelineTarget = { ip: string; deviceId?: never } | { deviceId: number; ip?: never };
export interface EventQuery {
  page: number; pageSize: number; level?: Level; signal?: string; ip?: string;
  deviceId?: number; from?: number; to?: number;
}
export interface RuleQuery { kind: RuleKind; source?: RuleSource; active?: 1; page: number; pageSize: number }
export interface CreateRule { cidr: string; kind: RuleKind; reason: string; expiresInMinutes?: number | null }
export interface UpdateRule { expiresInMinutes?: number | null; reason?: string }
export interface RevokeDevice { confirm: true }

function invalid(): never { throw new Error('返回的数据格式不正确，请刷新后重试'); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return Object.fromEntries(Object.entries(value));
}
function string(value: unknown): string { return typeof value === 'string' ? value : invalid(); }
function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : invalid();
}
function integer(value: unknown): number {
  const result = number(value);
  return Number.isSafeInteger(result) && result >= 0 ? result : invalid();
}
function boolean(value: unknown): boolean { return typeof value === 'boolean' ? value : invalid(); }
function nullable<T>(value: unknown, parse: (value: unknown) => T): T | null {
  return value === null ? null : parse(value);
}
function list<T>(value: unknown, parse: (value: unknown) => T): T[] {
  if (!Array.isArray(value)) return invalid();
  return value.map((item: unknown) => parse(item));
}
function choice<T extends string>(value: unknown, options: readonly T[]): T {
  for (const option of options) if (value === option) return option;
  return invalid();
}
export const parseMode = (value: unknown): SecurityMode => choice(value, ['observe', 'enforce', 'off']);
export const parseLevel = (value: unknown): Level => choice(value, ['D', 'S', 'A']);

export function parseEvent(value: unknown): SecurityEvent {
  const v = object(value);
  return {
    id: integer(v.id), firstAt: integer(v.firstAt), lastAt: integer(v.lastAt), level: parseLevel(v.level),
    signal: string(v.signal), score: integer(v.score), ip: string(v.ip),
    deviceId: nullable(v.deviceId, integer), deviceCode: nullable(v.deviceCode, string),
    pathGroup: choice(v.pathGroup, ['C', 'H', 'E', 'D', 'M', 'P']),
    method: string(v.method), path: string(v.path), ua: string(v.ua),
    action: choice(v.action, ['logged', 'rejected', 'limited', 'degraded', 'blocked',
      'would_block', 'skipped_allow', 'skipped_protected']),
    count: integer(v.count), note: string(v.note),
  };
}
export function parseRule(value: unknown): IpRule {
  const v = object(value);
  return {
    id: integer(v.id), cidr: string(v.cidr), kind: choice(v.kind, ['block', 'allow']),
    source: choice(v.source, ['auto', 'manual']), reason: string(v.reason), signal: nullable(v.signal, string),
    hits: integer(v.hits), strikes: integer(v.strikes), expiresAt: nullable(v.expiresAt, integer),
    createdBy: nullable(v.createdBy, integer), createdAt: integer(v.createdAt), updatedAt: integer(v.updatedAt),
    active: boolean(v.active),
  };
}
function parseDeviceReference(value: unknown): DeviceReference {
  const v = object(value);
  return { id: integer(v.id), code: string(v.code), name: string(v.name), lastSeenAt: nullable(v.lastSeenAt, integer) };
}
function parseProtectedIp(value: unknown): ProtectedIp {
  const v = object(value);
  return { ip: string(v.ip), devices: list(v.devices, parseDeviceReference), adminSession: boolean(v.adminSession) };
}
export function parseDeviceRisk(value: unknown): DeviceRisk {
  const v = object(value);
  return {
    id: integer(v.id), code: string(v.code), name: string(v.name), merchantId: nullable(v.merchantId, integer),
    status: choice(v.status, ['pending', 'bound', 'disabled']), lastSeenIp: nullable(v.lastSeenIp, string),
    lastSeenAt: nullable(v.lastSeenAt, integer), rtEpoch: integer(v.rtEpoch), hwObserved: boolean(v.hwObserved),
    score7d: integer(v.score7d), signals7d: list(v.signals7d, item => {
      const row = object(item); return { signal: string(row.signal), count: integer(row.count) };
    }), ips7d: list(v.ips7d, string), proxyMs7d: integer(v.proxyMs7d), reportedMs7d: integer(v.reportedMs7d),
  };
}
function parseHoneypot(value: unknown): Honeypot {
  const v = object(value);
  return { signal: string(v.signal), label: string(v.label), hits24h: integer(v.hits24h),
    hits30d: integer(v.hits30d), lastAt: nullable(v.lastAt, integer), lastIp: nullable(v.lastIp, string) };
}
function parseUsageGap(value: unknown): UsageGap {
  const v = object(value);
  return { deviceId: integer(v.deviceId), code: string(v.code), name: string(v.name), day: string(v.day),
    proxyMs: integer(v.proxyMs), reportedMs: integer(v.reportedMs), gapMs: number(v.gapMs) };
}
export function parseOverview(value: unknown): SecurityOverview {
  const v = object(value), recent = object(v.last24h), levels = object(recent.byLevel), blocks = object(v.activeBlocks);
  return {
    mode: parseMode(v.mode), modeSource: choice(v.modeSource, ['env', 'setting']),
    bearerPolicy: choice(v.bearerPolicy, ['warn', 'require']), engineConfigured: boolean(v.engineConfigured),
    last24h: { total: integer(recent.total), byLevel: { D: integer(levels.D), S: integer(levels.S), A: integer(levels.A) },
      honeypotHits: integer(recent.honeypotHits), forgedTokens: integer(recent.forgedTokens),
      blocked: integer(recent.blocked), wouldBlock: integer(recent.wouldBlock), noBearer: integer(recent.noBearer) },
    activeBlocks: { auto: integer(blocks.auto), manual: integer(blocks.manual) },
    allowRules: integer(v.allowRules), protectedIps: integer(v.protectedIps),
    topIps: list(v.topIps, item => {
      const row = object(item);
      return { ip: string(row.ip), score: integer(row.score), events: integer(row.events),
        lastAt: integer(row.lastAt), blocked: boolean(row.blocked), protected: boolean(row.protected) };
    }),
    usageGaps: list(v.usageGaps, parseUsageGap), trend: list(v.trend, item => {
      const row = object(item);
      return { hourAt: integer(row.hourAt), D: integer(row.D), S: integer(row.S), A: integer(row.A) };
    }),
  };
}
function page<T>(value: unknown, parse: (value: unknown) => T): Page<T> {
  const v = object(value);
  return { items: list(v.items, parse), total: integer(v.total) };
}
export const parseEvents = (value: unknown): Page<SecurityEvent> => page(value, parseEvent);
export const parseRules = (value: unknown): Page<IpRule> => page(value, parseRule);
export const parseDevices = (value: unknown): Page<DeviceRisk> => page(value, parseDeviceRisk);
export const parseProtectedIps = (value: unknown): { items: ProtectedIp[] } =>
  ({ items: list(object(value).items, parseProtectedIp) });
export const parseHoneypots = (value: unknown): { items: Honeypot[] } =>
  ({ items: list(object(value).items, parseHoneypot) });
export function parseTimeline(value: unknown): Timeline {
  const v = object(value);
  return { items: list(v.items, parseEvent), rules: list(v.rules, parseRule), devices: list(v.devices, item => {
    const row = object(item);
    return 'id' in row ? parseDeviceReference(row) : { ip: string(row.ip), lastSeenAt: nullable(row.lastSeenAt, integer) };
  }) };
}
export const parseModeResponse = (value: unknown): { mode: SecurityMode } => ({ mode: parseMode(object(value).mode) });
export const parseRuleResponse = (value: unknown): { rule: IpRule } => ({ rule: parseRule(object(value).rule) });
export const parseClearResponse = (value: unknown): { removed: number } => ({ removed: integer(object(value).removed) });
export const parseEpochResponse = (value: unknown): { rtEpoch: number } => ({ rtEpoch: integer(object(value).rtEpoch) });
export function parseRevokeResponse(value: unknown): { ok: true } {
  if (object(value).ok !== true) return invalid();
  return { ok: true };
}
export function parseDeleteResponse(value: unknown): void {
  if (value !== null) invalid();
}
