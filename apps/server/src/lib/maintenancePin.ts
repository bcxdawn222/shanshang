import { pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from '../payments/types.ts';

const SETTING_KEY = 'device_maintenance_pin_hash';
const DEFAULT_INITIAL_PIN = '886629';
const PIN_RE = /^\d{6}$/;
const PBKDF2_ITERATIONS = 100_000;
const KEY_LEN = 32;
const DIGEST = 'sha256';

export function hashMaintenancePin(pin: string): string {
  if (!PIN_RE.test(pin)) {
    throw new Error('维护 PIN 必须为 6 位数字');
  }
  const salt = randomBytes(16);
  const derived = pbkdf2Sync(pin, salt, PBKDF2_ITERATIONS, KEY_LEN, DIGEST);
  return `pbkdf2$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export function verifyMaintenancePinHash(pin: string, stored: string): boolean {
  if (!PIN_RE.test(pin) || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'pbkdf2') return false;
  let salt: Buffer;
  let expected: Buffer;
  try {
    salt = Buffer.from(parts[1], 'base64');
    expected = Buffer.from(parts[2], 'base64');
  } catch {
    return false;
  }
  if (salt.length < 8 || expected.length !== KEY_LEN) return false;
  const actual = pbkdf2Sync(pin, salt, PBKDF2_ITERATIONS, KEY_LEN, DIGEST);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function getStoredMaintenancePinHash(db: Db): string | null {
  const row = db.prepare<{ value: string }>('SELECT value FROM setting WHERE key = ?').get(SETTING_KEY);
  return row?.value?.startsWith('pbkdf2$') ? row.value : null;
}

export function isMaintenancePinConfigured(db: Db, defaultPin = ''): boolean {
  return Boolean(getStoredMaintenancePinHash(db) || (defaultPin && PIN_RE.test(defaultPin)));
}

export function setMaintenancePin(db: Db, pin: string, now: number): string {
  const hash = hashMaintenancePin(pin);
  db.prepare(
    `INSERT INTO setting (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(SETTING_KEY, hash, now);
  return hash;
}

export function verifyMaintenancePin(
  db: Db,
  pin: string,
  defaultPin = '',
): { ok: boolean; verifier: string | null } {
  if (!PIN_RE.test(pin)) return { ok: false, verifier: null };
  const stored = getStoredMaintenancePinHash(db);
  if (stored) {
    const ok = verifyMaintenancePinHash(pin, stored);
    return { ok, verifier: ok ? stored : null };
  }
  const fallback = defaultPin && PIN_RE.test(defaultPin) ? defaultPin : DEFAULT_INITIAL_PIN;
  const ok = timingSafeEqual(Buffer.from(pin, 'utf8'), Buffer.from(fallback, 'utf8'));
  return { ok, verifier: ok ? hashMaintenancePin(fallback) : null };
}
