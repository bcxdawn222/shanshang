import { timingSafeEqual } from 'node:crypto';
import { HttpError } from '../lib/http.js';
import { sha256 } from '../lib/tokens.js';
import type { Context } from './types.ts';

export const inviteCodeField = { type: 'string', maxLength: 64 } as const;

export function requireCharacterInvite(ctx: Context, deviceId: number, code?: string): void {
  const expected = ctx.config.consumer.characterInviteHash;
  if (!expected) throw new HttpError(403, 'CHARACTER_INVITE_UNAVAILABLE', '角色体验暂未开放');
  const limiter = ctx.limiters.characterInvite;
  const key = String(deviceId);
  if (limiter.lockedFor(key) > 0)
    throw new HttpError(429, 'CHARACTER_INVITE_LOCKED', '邀请码错误次数过多，请稍后重试');
  if (!code) throw new HttpError(403, 'CHARACTER_INVITE_REQUIRED', '请输入角色体验邀请码');
  if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(sha256(code), 'hex'))) {
    limiter.fail(key);
    throw new HttpError(403, 'CHARACTER_INVITE_INVALID', '邀请码不正确');
  }
  limiter.reset(key);
}
