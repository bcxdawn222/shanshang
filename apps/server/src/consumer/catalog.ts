import { HttpError } from '../lib/http.js';
import { tableFor, type Asset, type Context, type Kind } from './types.ts';
import { CHARACTER_CATEGORIES, type Category } from '../../../../packages/shared/src/consumer.ts';

const categories = CHARACTER_CATEGORIES.map(c => c.value);

export interface ContentInput {
  title: string; enabled: boolean; sort: number; deviceIds: number[];
  targetUrl?: string; category?: Category; sourceNote?: string;
}
export const idParams = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } };
export const pageQuery = { type: 'object', additionalProperties: false, properties: {
  page: { type: 'integer', minimum: 1, default: 1 }, pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
  category: { type: 'string', enum: categories },
} };
export function contentSchema(kind: Kind) {
  return { type: 'object', additionalProperties: false,
    required: ['title', 'enabled', 'sort', 'deviceIds', ...(kind === 'online' ? ['targetUrl'] : ['category', 'sourceNote'])],
    properties: { title: { type: 'string', minLength: 1, maxLength: 80 }, enabled: { type: 'boolean' },
      sort: { type: 'integer', minimum: -100000, maximum: 100000 },
      deviceIds: { type: 'array', maxItems: 1000, uniqueItems: true, items: { type: 'integer', minimum: 1 } },
      ...(kind === 'online' ? { targetUrl: { type: 'string', maxLength: 2048, minLength: 1 } } :
        { category: { type: 'string', enum: categories }, sourceNote: { type: 'string', minLength: 1, maxLength: 500 } }),
    } };
}
export function checkTarget(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new HttpError(400, 'INVALID_URL', '请填写HTTPS购买网页地址'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || host === 'localhost' || host.endsWith('.local') ||
      !host.includes('.') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':'))
    throw new HttpError(400, 'INVALID_URL', '只支持公开HTTPS购买网页，不支持本机或IP地址');
  return url.href;
}
export function assetView(ctx: Context, kind: Kind, row: Asset, admin = false) {
  return { id: row.id, title: row.title, imageUrl: row.image_path ? `media/${row.image_path}` : '',
    sort: row.sort, ...(kind === 'character' ? { category: row.category } : {}),
    ...(admin ? { enabled: Boolean(row.enabled), createdAt: row.created_at, updatedAt: row.updated_at,
      targetUrl: row.target_url, sourceNote: row.source_note,
      deviceIds: ctx.db.prepare<{ device_id: number }>('SELECT device_id FROM device_content WHERE kind=? AND content_id=?')
        .all(kind, row.id).map(d => d.device_id) } : {}) };
}
export function saveAsset(ctx: Context, kind: Kind, input: ContentInput, id?: number) {
  const title = input.title.trim();
  if (!title || (kind === 'character' && !input.sourceNote?.trim())) throw new HttpError(400, 'BAD_REQUEST', '名称和素材来源不能为空');
  const target = kind === 'online' ? checkTarget(input.targetUrl ?? '') : null;
  for (const deviceId of input.deviceIds)
    if (!ctx.db.prepare<{ id: number }>('SELECT id FROM device WHERE id=?').get(deviceId)) throw new HttpError(400, 'BAD_REQUEST', '分配设备不存在');
  return ctx.db.transaction(() => {
    const table = tableFor(kind), now = ctx.now();
    if (id !== undefined && !ctx.db.prepare<Asset>(`SELECT * FROM ${table} WHERE id=?`).get(id)) throw new HttpError(404, 'NOT_FOUND', '内容不存在');
    if (kind === 'online') {
      if (id === undefined) id = Number(ctx.db.prepare(`INSERT INTO online_style(title,target_url,enabled,sort,created_at,updated_at) VALUES(?,?,?,?,?,?)`)
        .run(title, target, Number(input.enabled), input.sort, now, now).lastInsertRowid);
      else ctx.db.prepare('UPDATE online_style SET title=?,target_url=?,enabled=?,sort=?,updated_at=? WHERE id=?')
        .run(title, target, Number(input.enabled), input.sort, now, id);
    } else {
      if (id === undefined) id = Number(ctx.db.prepare(`INSERT INTO character_asset(title,category,source_note,enabled,sort,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`)
        .run(title, input.category, input.sourceNote, Number(input.enabled), input.sort, now, now).lastInsertRowid);
      else ctx.db.prepare('UPDATE character_asset SET title=?,category=?,source_note=?,enabled=?,sort=?,updated_at=? WHERE id=?')
        .run(title, input.category, input.sourceNote, Number(input.enabled), input.sort, now, id);
    }
    ctx.db.prepare('DELETE FROM device_content WHERE kind=? AND content_id=?').run(kind, id);
    for (const deviceId of input.deviceIds) ctx.db.prepare('INSERT INTO device_content(device_id,kind,content_id) VALUES(?,?,?)').run(deviceId, kind, id);
    const row = ctx.db.prepare<Asset>(`SELECT * FROM ${table} WHERE id=?`).get(id);
    if (!row) throw new Error('Content insert missing');
    return assetView(ctx, kind, row, true);
  })();
}
