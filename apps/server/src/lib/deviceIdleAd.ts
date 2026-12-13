// 待机视频（没人操作时自动轮播）的后台设置与设备上报（迁移 038）
import type { Db } from '../payments/types.ts';

/** 与设备端 config.js 的 MAX_IDLE_AD_SECONDS 一致 */
export const MAX_IDLE_AD_SECONDS = 3600;
export interface IdleAd { enabled: boolean; seconds: number; volume: number }

export const idleAdSchema = {
  type: 'object', additionalProperties: false, required: ['enabled', 'seconds', 'volume'],
  properties: {
    enabled: { type: 'boolean' },
    seconds: { type: 'integer', minimum: 1, maximum: MAX_IDLE_AD_SECONDS },
    volume: { type: 'integer', minimum: 0, maximum: 100 },
  },
} as const;

export interface IdleAdRow {
  idle_ad_enabled?: number | null; idle_ad_seconds?: number | null; idle_ad_volume?: number | null;
  idle_ad_updated_at?: number | null; idle_ad_reported?: string | null; idle_ad_reported_at?: number | null;
}

const isIdleAd = (v: unknown): v is IdleAd => {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.enabled === 'boolean' && Number.isInteger(o.seconds) && Number.isInteger(o.volume);
};

/** 后台设置；没设过为 null（设备用本机设置）。心跳原样下发 */
export function idleAdSetting(row: IdleAdRow): (IdleAd & { updatedAt: number }) | null {
  if (row.idle_ad_enabled == null || row.idle_ad_seconds == null || row.idle_ad_volume == null || row.idle_ad_updated_at == null) {
    return null;
  }
  return { enabled: row.idle_ad_enabled === 1, seconds: row.idle_ad_seconds, volume: row.idle_ad_volume, updatedAt: row.idle_ad_updated_at };
}

/** 后台弹窗用：后台设置 + 设备上报的当前实际值 */
export function idleAdView(row: IdleAdRow) {
  let reported: (IdleAd & { at: number }) | null = null;
  try {
    const v: unknown = row.idle_ad_reported ? JSON.parse(row.idle_ad_reported) : null;
    if (isIdleAd(v) && row.idle_ad_reported_at != null) {
      reported = { enabled: v.enabled, seconds: v.seconds, volume: v.volume, at: row.idle_ad_reported_at };
    }
  } catch { /* 坏数据当作没上报 */ }
  return { setting: idleAdSetting(row), reported };
}

export function saveIdleAd(db: Db, deviceId: number, v: IdleAd, now: number): void {
  db.prepare('UPDATE device SET idle_ad_enabled = ?, idle_ad_seconds = ?, idle_ad_volume = ?, idle_ad_updated_at = ? WHERE id = ?')
    .run(v.enabled ? 1 : 0, v.seconds, v.volume, now, deviceId);
}

/** 设备心跳上报当前设置；没变化不写库 */
export function saveIdleAdReport(db: Db, row: { id: number } & IdleAdRow, v: IdleAd, now: number): void {
  const json = JSON.stringify({ enabled: v.enabled, seconds: v.seconds, volume: v.volume });
  if (json === row.idle_ad_reported) return;
  db.prepare('UPDATE device SET idle_ad_reported = ?, idle_ad_reported_at = ? WHERE id = ?').run(json, now, row.id);
}
