// 轻量对称引用编解码（Node 与浏览器零依赖通用），避免上游存储域名明文出现在接口或本地存储中。
const PREFIX = 'rtref1:';
const MASK = [0x53, 0x68, 0x61, 0x6e, 0x39, 0x7a, 0x2d, 0x4c, 0x69, 0x76, 0x65, 0x21, 0x91, 0x47, 0xc3, 0x2a];
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i += 1) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

function toBase64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64_ALPHABET[(n >> 18) & 63];
    out += B64_ALPHABET[(n >> 12) & 63];
    if (i + 1 < bytes.length) out += B64_ALPHABET[(n >> 6) & 63];
    if (i + 2 < bytes.length) out += B64_ALPHABET[n & 63];
  }
  return out;
}

function fromBase64Url(text: string): Uint8Array | null {
  const clean = text.replace(/=+$/, '');
  if (!clean || clean.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let pos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = i + 2 < clean.length ? clean.charCodeAt(i + 2) : 65;
    const c3 = i + 3 < clean.length ? clean.charCodeAt(i + 3) : 65;
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) return null;
    const v0 = B64_LOOKUP[c0];
    const v1 = B64_LOOKUP[c1];
    const v2 = i + 2 < clean.length ? B64_LOOKUP[c2] : 0;
    const v3 = i + 3 < clean.length ? B64_LOOKUP[c3] : 0;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null;
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[pos++] = (n >> 16) & 0xff;
    if (i + 2 < clean.length) out[pos++] = (n >> 8) & 0xff;
    if (i + 3 < clean.length) out[pos++] = n & 0xff;
  }
  return out;
}

function xorBytes(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    out[i] = bytes[i] ^ MASK[i % MASK.length] ^ ((i * 31) & 0xff);
  }
  return out;
}

export function encodeRtRef(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(PREFIX)) return trimmed;
  const bytes = new TextEncoder().encode(trimmed);
  return PREFIX + toBase64Url(xorBytes(bytes));
}

export function decodeRtRef(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  if (!trimmed.startsWith(PREFIX)) return trimmed;
  const raw = fromBase64Url(trimmed.slice(PREFIX.length));
  if (!raw) return null;
  try {
    return new TextDecoder().decode(xorBytes(raw));
  } catch {
    return null;
  }
}

export function isEncodedRtRef(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

export function decodeRtRefStrict(value: unknown): string | null {
  if (typeof value !== 'string' || !value.startsWith(PREFIX)) return null;
  const encoded = value.slice(PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  const raw = fromBase64Url(encoded);
  if (!raw || toBase64Url(raw) !== encoded) return null;
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(xorBytes(raw));
    const url = new URL(decoded);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? decoded : null;
  } catch {
    return null;
  }
}
