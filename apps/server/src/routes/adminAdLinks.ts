import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../payments/types.ts';
import { assetView } from '../lib/ads.js';
import { writeAudit } from '../lib/audit.js';
import { HttpError } from '../lib/http.js';

interface LinkBody { urls: string[]; playlistId: string }
interface LinkAsset {
  id: number; type: 'video'; name: string; source_url: string;
  storage_key: string; size_bytes: number; created_at: number;
}

function videoUrl(value: string, index: number) {
  let url: URL;
  try { url = new URL(value.trim()); }
  catch { throw new HttpError(400, 'INVALID_VIDEO_URL', `第 ${index + 1} 条链接格式不正确`); }
  const host = url.hostname.toLowerCase();
  if (host === 'douyin.com' || host.endsWith('.douyin.com') ||
      host === 'iesdouyin.com' || host.endsWith('.iesdouyin.com')) {
    throw new HttpError(400, 'VIDEO_PAGE_NOT_PLAYABLE',
      `第 ${index + 1} 条是抖音分享页面，无法自动轮播，请上传原视频或填写 MP4 / WebM 视频直链`);
  }
  if (url.protocol !== 'https:' || url.username || url.password ||
      !host.includes('.') || isIP(host) || host.includes(':') ||
      /(^|\.)(localhost|local|internal|lan)$/.test(host) || !/\.(mp4|webm)$/i.test(url.pathname)) {
    throw new HttpError(400, 'INVALID_VIDEO_URL', `第 ${index + 1} 条需要公开的 HTTPS MP4 / WebM 视频直链`);
  }
  url.hash = '';
  return url;
}

export default async function adminAdLinks(app: FastifyInstance, { ctx }: { ctx: { db: Db; now(): number } }) {
  const { db, now } = ctx;
  app.post<{ Body: LinkBody }>('/admin/ads/links', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['urls', 'playlistId'],
    properties: {
      urls: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 4096 } },
      playlistId: { type: 'string', pattern: '^(default|[1-9][0-9]{0,9})$' },
    },
  } } }, async (request, reply) => {
    const urls = request.body.urls.map(videoUrl);
    const deviceId = request.body.playlistId === 'default' ? null : Number(request.body.playlistId);
    if (deviceId !== null && !db.prepare('SELECT id FROM device WHERE id = ?').get(deviceId)) {
      throw new HttpError(404, 'DEVICE_NOT_FOUND', '设备不存在');
    }
    const items = db.transaction(() => {
      const list = db.prepare<{ count: number; next: number }>(
        'SELECT COUNT(*) count, COALESCE(MAX(position), -1) + 1 next FROM playlist_item WHERE device_id IS ?',
      ).get(deviceId)!;
      if (list.count + urls.length > 100) {
        throw new HttpError(409, 'PLAYLIST_FULL', `播放列表还可添加 ${100 - list.count} 条，请先移除不需要的素材`);
      }
      const add = db.prepare(`INSERT INTO ad_asset
        (type, name, storage_key, size_bytes, created_by, created_at, source_url)
        VALUES ('video', ?, ?, 0, ?, ?, ?)`);
      const append = db.prepare('INSERT INTO playlist_item (device_id, position, asset_id, seconds) VALUES (?, ?, ?, 8)');
      const saved = urls.map((url, index) => {
        const name = url.pathname.split('/').at(-1)!.slice(0, 60);
        const id = Number(add.run(name, `links/${randomUUID()}`, request.account!.id, now(), url.href).lastInsertRowid);
        append.run(deviceId, list.next + index, id);
        return assetView(db.prepare<LinkAsset>('SELECT * FROM ad_asset WHERE id = ?').get(id)!);
      });
      writeAudit(db, { actorId: request.account!.id, action: 'ad.link', targetType: 'playlist',
        targetId: deviceId ?? 'default', detail: { count: saved.length, assetIds: saved.map(item => item.id) },
        ip: request.ip, now: now() });
      return saved;
    })();
    return reply.code(201).send({ items, playlistId: request.body.playlistId });
  });
}
