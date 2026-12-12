import type { FastifyInstance, FastifyRequest } from 'fastify';
import '@fastify/multipart';
import type { Db } from '../payments/types.ts';
import type { createLocalStorage } from '../lib/storage.js';
import { assetUrl } from '../lib/ads.js';
import { readMediaUpload } from '../lib/adUpload.js';
import { writeAudit } from '../lib/audit.js';
import { requireAccount } from '../lib/guards.js';
import { HttpError } from '../lib/http.js';

const DEFAULT_SECONDS = 8;
const bad = (message: string) => new HttpError(400, 'BAD_REQUEST', message);

export interface CharacterFloatingAdRow {
  id: number;
  type: 'image' | 'video';
  name: string;
  storage_key: string;
  size_bytes: number;
  seconds: number;
  sort: number;
  enabled: number;
  created_by: number | null;
  created_at: number;
  updated_at: number;
}

interface UploadLimits {
  image: number;
  video: number;
}

interface CharacterAdsCtx {
  db: Db;
  now(): number;
  storage: ReturnType<typeof createLocalStorage>;
  uploadLimits: UploadLimits;
}

interface UpdateBody {
  name?: string;
  seconds?: number;
  sort?: number;
  enabled?: boolean;
}

interface BatchDeleteBody {
  ids: number[];
}

export function characterAdView(row: CharacterFloatingAdRow, admin = false) {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    url: assetUrl(row.storage_key),
    seconds: row.seconds,
    sort: row.sort,
    ...(admin
      ? {
          sizeBytes: row.size_bytes,
          enabled: Boolean(row.enabled),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }
      : {}),
  };
}

async function readUpload(
  request: FastifyRequest,
  storage: ReturnType<typeof createLocalStorage>,
  limits: UploadLimits,
): Promise<{
  fields: Record<string, string>;
  saved: { key: string; type: 'image' | 'video'; size: number; filename: string } | null;
}> {
  return readMediaUpload(request, storage, limits, {
    emptyMessage: '请选择广告素材文件',
    unsupportedMessage: '只支持 JPG、PNG、WebP 图片和 MP4、WebM 视频',
  }) as Promise<{
    fields: Record<string, string>;
    saved: { key: string; type: 'image' | 'video'; size: number; filename: string } | null;
  }>;
}

function parseIntField(raw: string | undefined, fallback: number, min: number, max: number, message: string) {
  if (raw === undefined || raw.trim() === '') return fallback;
  if (!/^-?\d+$/.test(raw.trim())) throw bad(message);
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < min || value > max) throw bad(message);
  return value;
}

const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'integer', minimum: 1 } },
};

const updateBody = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 60 },
    seconds: { type: 'integer', minimum: 1, maximum: 120 },
    sort: { type: 'integer', minimum: -9999, maximum: 9999 },
    enabled: { type: 'boolean' },
  },
};

const batchDeleteBody = {
  type: 'object',
  required: ['ids'],
  additionalProperties: false,
  properties: {
    ids: {
      type: 'array',
      minItems: 1,
      maxItems: 100,
      uniqueItems: true,
      items: { type: 'integer', minimum: 1 },
    },
  },
};

export default async function adminCharacterAdsRoutes(app: FastifyInstance, { ctx }: { ctx: CharacterAdsCtx }) {
  const { db, now, storage, uploadLimits } = ctx;
  app.addHook('preValidation', requireAccount('admin'));

  const audit = (request: FastifyRequest, action: string, targetId: number | string, detail?: Record<string, unknown>) =>
    writeAudit(db, {
      actorId: request.account!.id,
      action,
      targetType: 'character_floating_ad',
      targetId,
      detail,
      ip: request.ip,
      now: now(),
    });

  app.get('/admin/character-ads', async () => ({
    uploadLimits,
    items: db
      .prepare<CharacterFloatingAdRow>('SELECT * FROM character_floating_ad ORDER BY sort ASC, id DESC LIMIT 200')
      .all()
      .map(row => characterAdView(row, true)),
  }));

  app.post('/admin/character-ads', async (request, reply) => {
    const { fields, saved } = await readUpload(request, storage, uploadLimits);
    if (!saved) throw bad('请选择广告素材文件');
    const cleanupAndThrow = async (error: Error): Promise<never> => {
      await storage.remove(saved.key).catch(() => {});
      throw error;
    };
    const fallbackName = saved.filename.replace(/\.[^.]+$/, '').trim().slice(0, 60);
    const name = (fields.name !== undefined ? fields.name : fallbackName).trim();
    if (!name || name.length > 60) return cleanupAndThrow(bad('请填写广告名称（60 字以内）'));
    let seconds: number;
    let sort: number;
    let enabled: number;
    try {
      seconds = saved.type === 'video'
        ? DEFAULT_SECONDS
        : parseIntField(fields.seconds, DEFAULT_SECONDS, 1, 120, '图片停留时长需为 1~120 秒');
      sort = parseIntField(fields.sort, 0, -9999, 9999, '排序需为 -9999~9999 的整数');
      const rawEnabled = fields.enabled ?? 'true';
      if (rawEnabled !== 'true' && rawEnabled !== 'false') throw bad('启用状态不正确');
      enabled = rawEnabled === 'true' ? 1 : 0;
    } catch (error) {
      return cleanupAndThrow(error instanceof Error ? error : bad('参数不正确'));
    }
    let id: number;
    try {
      id = db.transaction(() => {
        const t = now();
        const result = db
          .prepare(
            `INSERT INTO character_floating_ad
              (type, name, storage_key, size_bytes, seconds, sort, enabled, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(saved.type, name, saved.key, saved.size, seconds, sort, enabled, request.account!.id, t, t);
        const newId = Number(result.lastInsertRowid);
        audit(request, 'character_ad.upload', newId, {
          name, type: saved.type, sizeBytes: saved.size, seconds, sort, enabled: Boolean(enabled),
        });
        return newId;
      })();
    } catch (error) {
      await storage.remove(saved.key).catch(() => {});
      throw error;
    }
    const row = db.prepare<CharacterFloatingAdRow>('SELECT * FROM character_floating_ad WHERE id = ?').get(id)!;
    return reply.code(201).send({ item: characterAdView(row, true) });
  });

  app.patch<{ Params: { id: number }; Body: UpdateBody }>(
    '/admin/character-ads/:id',
    { schema: { params: idParams, body: updateBody } },
    async (request) => {
      const current = db
        .prepare<CharacterFloatingAdRow>('SELECT * FROM character_floating_ad WHERE id = ?')
        .get(request.params.id);
      if (!current) throw new HttpError(404, 'AD_NOT_FOUND', '广告浮窗素材不存在');
      const nextName = request.body.name !== undefined ? request.body.name.trim() : current.name;
      if (!nextName || nextName.length > 60) throw bad('请填写广告名称（60 字以内）');
      const nextSeconds = current.type === 'video' ? current.seconds : (request.body.seconds ?? current.seconds);
      const nextSort = request.body.sort ?? current.sort;
      const nextEnabled = request.body.enabled === undefined ? current.enabled : request.body.enabled ? 1 : 0;
      db.transaction(() => {
        db.prepare(
          'UPDATE character_floating_ad SET name = ?, seconds = ?, sort = ?, enabled = ?, updated_at = ? WHERE id = ?',
        ).run(nextName, nextSeconds, nextSort, nextEnabled, now(), current.id);
        audit(request, 'character_ad.update', current.id, {
          name: nextName, seconds: nextSeconds, sort: nextSort, enabled: Boolean(nextEnabled),
        });
      })();
      const updated = db.prepare<CharacterFloatingAdRow>('SELECT * FROM character_floating_ad WHERE id = ?').get(current.id)!;
      return { item: characterAdView(updated, true) };
    },
  );

  app.delete<{ Params: { id: number } }>(
    '/admin/character-ads/:id',
    { schema: { params: idParams } },
    async (request) => {
      const current = db
        .prepare<CharacterFloatingAdRow>('SELECT * FROM character_floating_ad WHERE id = ?')
        .get(request.params.id);
      if (!current) throw new HttpError(404, 'AD_NOT_FOUND', '广告浮窗素材不存在');
      db.transaction(() => {
        db.prepare('DELETE FROM character_floating_ad WHERE id = ?').run(current.id);
        audit(request, 'character_ad.delete', current.id, { name: current.name, type: current.type });
      })();
      await storage.remove(current.storage_key).catch(() => {});
      return { ok: true };
    },
  );

  app.post<{ Body: BatchDeleteBody }>(
    '/admin/character-ads/batch-delete',
    { schema: { body: batchDeleteBody } },
    async (request) => {
      const ids = request.body.ids;
      const placeholders = ids.map(() => '?').join(',');
      const rows = db.transaction(() => {
        const found = db
          .prepare<CharacterFloatingAdRow>(`SELECT * FROM character_floating_ad WHERE id IN (${placeholders})`)
          .all(...ids);
        if (found.length) {
          db.prepare(`DELETE FROM character_floating_ad WHERE id IN (${placeholders})`).run(...ids);
          audit(request, 'character_ad.batch_delete', found.map(r => r.id).join(','), {
            count: found.length, ids: found.map(r => r.id),
          });
        }
        return found;
      })();
      for (const row of rows) {
        await storage.remove(row.storage_key).catch(() => {});
      }
      return { ok: true, deletedCount: rows.length };
    },
  );
}
