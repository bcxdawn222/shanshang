import { isIP } from 'node:net';
import { redact } from './events.ts';
import type { Db } from '../payments/types.ts';
import type { IpRule } from './types.ts';

const DAY = 86_400_000;
export function normalizeIp(value: string): string {
  const ip = value.trim().toLowerCase();
  if (ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4) return ip.slice(7);
  if (isIP(ip) === 6) {
    const canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
    return canonical.startsWith('::ffff:') ? normalizeIp(
      canonical.slice(7).includes('.') ? canonical : mappedIpv4(canonical)) : canonical;
  }
  return ip;
}
function mappedIpv4(ip: string): string {
  const words = ip.slice(7).split(':').map(v => Number.parseInt(v, 16));
  return `${words[0] >> 8}.${words[0] & 255}.${words[1] >> 8}.${words[1] & 255}`;
}
const ipv4Number = (ip: string) => ip.split('.').reduce((n, v) => ((n << 8) | Number(v)) >>> 0, 0);
export function parseCidr(value: string) {
  const parts = value.trim().split('/');
  if (parts.length > 2) throw new Error('Invalid CIDR');
  const ip = normalizeIp(parts[0]), version = isIP(ip);
  const prefix = parts[1] === undefined ? (version === 4 ? 32 : 128) : Number(parts[1]);
  if (!version || (parts[1] !== undefined && !/^\d+$/.test(parts[1])) || !Number.isInteger(prefix) ||
    (version === 4 ? prefix < 0 || prefix > 32 : prefix !== 128)) throw new Error('Invalid CIDR');
  if (version === 6) {
    const [left, right] = ip.split('::');
    const head = left ? left.split(':') : [], tail = right ? right.split(':') : [];
    const words = right === undefined ? head : [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
    return { cidr: `${words.map(v => v.padStart(4, '0')).join(':')}/128`, version, network: 0, mask: 0, ip };
  }
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const network = (ipv4Number(ip) & mask) >>> 0;
  const canonical = [24, 16, 8, 0].map(shift => (network >>> shift) & 255).join('.');
  return { cidr: `${canonical}/${prefix}`, version, network, mask, ip: canonical };
}
export function matchesCidr(value: string, ip: string): boolean {
  const rule = parseCidr(value), target = normalizeIp(ip);
  return rule.version === 6 ? rule.ip === target :
    isIP(target) === 4 && ((ipv4Number(target) & rule.mask) >>> 0) === rule.network;
}
export interface ProtectedDevice { id: number; code: string; name: string; lastSeenAt: number }
export function createIpRules(db: Db, now: () => number) {
  const cache = new Map<number, { rule: IpRule; parsed: ReturnType<typeof parseCidr> }>();
  const protectedIps = new Map<string, Map<number, ProtectedDevice>>();
  const adminIps = new Map<string, number>();
  const pendingHits = new Map<number, number>();
  const active = (rule: IpRule) => rule.expires_at === null || rule.expires_at > now();
  function load() {
    cache.clear();
    for (const rule of db.prepare<IpRule>('SELECT * FROM ip_rule').all())
      cache.set(rule.id, { rule, parsed: parseCidr(rule.cidr) });
  }
  function matching(ip: string) {
    const target = normalizeIp(ip), version = isIP(target), n = version === 4 ? ipv4Number(target) : 0;
    return [...cache.values()].filter(({ parsed }) => parsed.version === version &&
      (version === 6 ? target === parsed.ip : ((n & parsed.mask) >>> 0) === parsed.network)).map(v => v.rule);
  }
  function protectedDevices(ip: string) {
    return [...(protectedIps.get(normalizeIp(ip))?.values() ?? [])].filter(d => d.lastSeenAt >= now() - DAY);
  }
  function touchDevice(ip: string, device: { id: number; code: string; name: string }, time = now()) {
    const normalized = normalizeIp(ip);
    let devices = protectedIps.get(normalized);
    if (!devices) { devices = new Map(); protectedIps.set(normalized, devices); }
    devices.set(device.id, { id: device.id, code: device.code, name: device.name, lastSeenAt: time });
  }
  function refreshProtected() {
    protectedIps.clear();
    const rows = db.prepare<ProtectedDevice & { ip: string }>(`SELECT id,code,name,last_seen_at AS lastSeenAt,
      last_seen_ip AS ip FROM device WHERE status='bound' AND last_seen_at>=? AND last_seen_ip IS NOT NULL`).all(now() - DAY);
    for (const d of rows) touchDevice(d.ip, d, d.lastSeenAt);
    for (const [ip, t] of adminIps) if (now() - t >= 2 * 3600_000) adminIps.delete(ip);
  }
  function isAdmin(ip: string) { const t = adminIps.get(normalizeIp(ip)); return t !== undefined && now() - t < 2 * 3600_000; }
  function save(rule: Omit<IpRule, 'id' | 'hits' | 'created_at' | 'updated_at'>) {
    const cidr = parseCidr(rule.cidr).cidr;
    db.prepare(`INSERT INTO ip_rule(cidr,kind,source,reason,signal,strikes,expires_at,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(cidr,kind) DO UPDATE SET source=excluded.source,
      reason=excluded.reason,signal=excluded.signal,strikes=excluded.strikes,expires_at=excluded.expires_at,
      created_by=excluded.created_by,updated_at=excluded.updated_at`)
      .run(cidr, rule.kind, rule.source, redact(rule.reason), rule.signal, rule.strikes,
        rule.expires_at, rule.created_by, now(), now());
    const saved = db.prepare<IpRule>('SELECT * FROM ip_rule WHERE cidr=? AND kind=?').get(cidr, rule.kind)!;
    saved.hits += pendingHits.get(saved.id) ?? 0;
    cache.set(saved.id, { rule: saved, parsed: parseCidr(cidr) });
    return saved;
  }
  function remove(id: number) { const n = db.prepare('DELETE FROM ip_rule WHERE id=?').run(id).changes; cache.delete(id); pendingHits.delete(id); return n; }
  function clearAuto() {
    const ids = [...cache.values()].filter(v => v.rule.source === 'auto' && v.rule.kind === 'block').map(v => v.rule.id);
    db.transaction(() => { for (const id of ids) db.prepare('DELETE FROM ip_rule WHERE id=?').run(id); })();
    for (const id of ids) { cache.delete(id); pendingHits.delete(id); }
    return ids.length;
  }
  function flushHits() {
    db.transaction(() => {
      for (const [id, hits] of pendingHits) db.prepare('UPDATE ip_rule SET hits=hits+? WHERE id=?').run(hits, id);
    })();
    pendingHits.clear();
  }
  function purge() {
    flushHits();
    for (const { rule } of cache.values()) if (rule.source === 'auto' && !active(rule)) remove(rule.id);
  }
  load(); refreshProtected();
  return { load, save, remove, clearAuto, matching, active, protectedDevices, touchDevice, refreshProtected,
    touchAdmin: (ip: string) => adminIps.set(normalizeIp(ip), now()), isAdmin,
    isProtected: (ip: string) => protectedDevices(ip).length > 0 || isAdmin(ip),
    isAllowed: (ip: string) => matching(ip).some(r => r.kind === 'allow' && active(r)),
    activeBlock: (ip: string) => {
      const candidates = matching(ip).filter(r => r.kind === 'block' && active(r));
      return candidates.find(r => r.source === 'manual') ?? candidates[0];
    },
    hit: (rule: IpRule) => { rule.hits += 1; pendingHits.set(rule.id, (pendingHits.get(rule.id) ?? 0) + 1); },
    list: () => [...cache.values()].map(v => v.rule),
    protectedList: () => [...new Set([...protectedIps.keys(), ...adminIps.keys()])]
      .map(ip => ({ ip, devices: protectedDevices(ip), adminSession: isAdmin(ip) }))
      .filter(v => v.devices.length > 0 || v.adminSession),
    flushHits, purge };
}
