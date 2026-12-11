import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const TOKEN_PREFIX = 'rt1.';
const IV_BYTES = 12;
const TAG_BYTES = 16;

function deriveSealKey(config) {
  const secret = config?.xmax?.apiKey || 'shanshang-rt-local-dev-seal';
  return createHash('sha256').update(`shanshang-rt-seal:v1:${secret}`).digest();
}

/**
 * 将上游实时引擎临时密钥封装为无状态 AES-256-GCM 站内不透明票据：
 * - 浏览器与网络抓包不可见原始临时密钥；
 * - 绑定 deviceId 与到期时间，服务端重启后依然有效，且可实时校验设备是否被管理员停用。
 */
/**
 * @param {object} config
 * @param {{key: string, deviceId: number, exp: number|null, epoch: number, model: string,
 * scope: 'tryon'|'character'|'test', refHash: string|null, tokenId?: string|null, nowMs: number}} payload
 */
export function sealRtToken(config, { key, deviceId, exp, epoch, model, scope, refHash, tokenId = null, nowMs }) {
  const hardExpiry = nowMs + config.xmax.keyExpireSeconds * 1000;
  const expiresAt = Math.min(exp ?? Infinity, hardExpiry);
  if (!key || !Number.isSafeInteger(deviceId) || deviceId < 1 || !Number.isFinite(expiresAt) ||
    !Number.isSafeInteger(epoch) || epoch < 0 || typeof model !== 'string' || !model.length || model.length > 64 ||
    !['tryon', 'character', 'test'].includes(scope) ||
    (scope === 'tryon' ? refHash !== null : typeof refHash !== 'string' || !/^[a-f0-9]{64}$/.test(refHash)) ||
    (tokenId !== null && (typeof tokenId !== 'string' || !/^[A-Za-z0-9_-]{12,64}$/.test(tokenId))))
    throw new Error('Invalid render token payload');
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', deriveSealKey(config), iv);
  const rawPayload = { k: key, d: deviceId, e: expiresAt, p: epoch, m: model, s: scope, r: refHash };
  if (tokenId !== null) rawPayload.t = tokenId;
  const plain = Buffer.from(JSON.stringify(rawPayload), 'utf8');
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${TOKEN_PREFIX}${Buffer.concat([iv, tag, ct]).toString('base64url')}`;
}

export function unsealRtToken(config, token, nowMs = Date.now()) {
  const result = unsealRtTokenResult(config, token, nowMs);
  return result.reason === null ? result.payload : null;
}

export function unsealRtTokenResult(config, token, nowMs = Date.now(), graceMs = 0) {
  const invalid = { reason: 'forged', payload: null };
  if (typeof token !== 'string' || !/^rt1\.[A-Za-z0-9_-]+$/.test(token) || token.length > 8192) return invalid;
  const encoded = token.slice(TOKEN_PREFIX.length);
  const raw = Buffer.from(encoded, 'base64url');
  if (raw.length <= IV_BYTES + TAG_BYTES || raw.toString('base64url') !== encoded) return invalid;
  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ct = raw.subarray(IV_BYTES + TAG_BYTES);
  try {
    const decipher = createDecipheriv('aes-256-gcm', deriveSealKey(config), iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plain);
    if (!parsed || typeof parsed.k !== 'string' || !parsed.k || !Number.isInteger(parsed.d) || parsed.d < 1) {
      return invalid;
    }
    if (typeof parsed.e !== 'number' || !Number.isFinite(parsed.e)) return invalid;
    const legacy = !Object.hasOwn(parsed, 'p') && !Object.hasOwn(parsed, 'm') && !Object.hasOwn(parsed, 's');
    if (!legacy && (!Number.isSafeInteger(parsed.p) || parsed.p < 0 ||
      typeof parsed.m !== 'string' || !parsed.m.length || parsed.m.length > 64 ||
      !['tryon', 'character', 'test'].includes(parsed.s) ||
      (parsed.s === 'tryon' ? parsed.r !== null : typeof parsed.r !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.r))))
      return invalid;
    if (Object.hasOwn(parsed, 't') && (typeof parsed.t !== 'string' || !/^[A-Za-z0-9_-]{12,64}$/.test(parsed.t))) {
      return invalid;
    }
    if (nowMs > parsed.e + (legacy ? 0 : graceMs)) return { reason: 'expired', payload: null };
    return { reason: null, payload: { key: parsed.k, deviceId: parsed.d, exp: parsed.e,
      epoch: legacy ? 0 : parsed.p, model: legacy ? null : parsed.m,
      scope: legacy ? 'tryon' : parsed.s, refHash: legacy ? null : parsed.r,
      tokenId: typeof parsed.t === 'string' ? parsed.t : null, legacy } };
  } catch {
    return invalid;
  }
}
