import { writeAudit } from '../lib/audit.js';
import { garmentView, loadDicts, promoteDue, retryXmaxUpload, slotUsage } from '../lib/garments.js';
import { requireAccount } from '../lib/guards.js';
import { HttpError, isUniqueViolation } from '../lib/http.js';

const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'integer', minimum: 1 } },
};

const noteBody = (required) => ({
  type: 'object',
  additionalProperties: false,
  ...(required ? { required: ['note'] } : {}),
  properties: { note: { type: 'string', minLength: required ? 1 : 0, maxLength: 200 } },
});

const SLOT_STEP = 5;

// 管理员：服饰审核、加格、标签字典（GAR-03、GAR-05、GAR-07、ADM-02、ADM-03）
export default async function adminGarmentRoutes(app, { ctx }) {
  const { db, now } = ctx;
  app.addHook('preValidation', requireAccount('admin'));

  const audit = (request, action, targetType, targetId, detail) =>
    writeAudit(db, { actorId: request.account.id, action, targetType, targetId, detail, ip: request.ip, now: now() });

  // ---------- 服饰审核 ----------

  app.get(
    '/admin/garments',
    {
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', enum: ['reviewing', 'ready', 'rejected', 'offline'] },
            merchantId: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
    async (request) => {
      promoteDue(db, now());
      const { status = null, merchantId = null } = request.query;
      const dicts = loadDicts(db);
      const rows = db
        .prepare(
          `SELECT g.*, m.brand_name FROM garment g JOIN merchant m ON m.account_id = g.merchant_id
            WHERE g.deleted_at IS NULL AND (? IS NULL OR g.status = ?) AND (? IS NULL OR g.merchant_id = ?)
            ORDER BY g.created_at DESC, g.id DESC LIMIT 500`,
        )
        .all(status, status, merchantId, merchantId);
      return { items: rows.map((g) => ({ ...garmentView(g, dicts), brandName: g.brand_name })) };
    },
  );

  function loadGarment(id) {
    const g = db.prepare('SELECT * FROM garment WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!g) throw new HttpError(404, 'GARMENT_NOT_FOUND', '服饰不存在');
    return g;
  }
  const view = (id) => garmentView(loadGarment(id), loadDicts(db));

  // 单条与批量共用的审核动作：校验状态、写库、写审计；不合规时抛 HttpError
  // 提前通过：立即上架。也用于恢复被驳回、被平台下架的服饰
  async function approveOne(request, id, rawNote) {
    const g = loadGarment(id);
    const allowed = g.status === 'reviewing' || g.status === 'rejected' || (g.status === 'offline' && g.offline_by === 'admin');
    if (!allowed) throw new HttpError(409, 'INVALID_STATUS', '当前状态不能通过');
    const t = now();
    const note = (rawNote ?? '').trim();
    db.transaction(() => {
      db.prepare(
        `UPDATE garment SET status = 'ready', available_at = MIN(available_at, ?), offline_by = NULL,
                review_note = ?, reviewed_at = ?, updated_at = ? WHERE id = ?`,
      ).run(t, note, t, t, g.id);
      audit(request, 'garment.approve', 'garment', g.id, { from: g.status });
    })();
    await retryXmaxUpload(ctx, g, request.log);
  }

  function rejectOne(request, id, rawNote) {
    const g = loadGarment(id);
    if (!['reviewing', 'ready'].includes(g.status)) throw new HttpError(409, 'INVALID_STATUS', '当前状态不能驳回');
    const note = (rawNote ?? '').trim();
    if (!note) throw new HttpError(400, 'BAD_REQUEST', '请填写驳回原因');
    const t = now();
    db.transaction(() => {
      db.prepare(
        "UPDATE garment SET status = 'rejected', offline_by = NULL, review_note = ?, reviewed_at = ?, updated_at = ? WHERE id = ?",
      ).run(note, t, t, g.id);
      audit(request, 'garment.reject', 'garment', g.id, { from: g.status, note });
    })();
  }

  function offlineOne(request, id) {
    const g = loadGarment(id);
    if (!['reviewing', 'ready'].includes(g.status)) throw new HttpError(409, 'INVALID_STATUS', '当前状态不能下架');
    db.transaction(() => {
      db.prepare("UPDATE garment SET status = 'offline', offline_by = 'admin', updated_at = ? WHERE id = ?").run(now(), g.id);
      audit(request, 'garment.offline', 'garment', g.id, { from: g.status });
    })();
  }

  const ACTIONS = {
    approve: (request, id, note) => approveOne(request, id, note),
    reject: (request, id, note) => rejectOne(request, id, note),
    offline: (request, id) => offlineOne(request, id),
  };

  app.post('/admin/garments/:id/approve', { schema: { params: idParams, body: noteBody(false) } }, async (request) => {
    await approveOne(request, request.params.id, request.body?.note);
    return { garment: view(request.params.id) };
  });

  app.post('/admin/garments/:id/reject', { schema: { params: idParams, body: noteBody(true) } }, async (request) => {
    rejectOne(request, request.params.id, request.body.note);
    return { garment: view(request.params.id) };
  });

  app.post('/admin/garments/:id/offline', { schema: { params: idParams } }, async (request) => {
    offlineOne(request, request.params.id);
    return { garment: view(request.params.id) };
  });

  // 批量审核：逐条复用单条逻辑，每条独立成败（各自事务、各自审计），不整体回滚
  app.post(
    '/admin/garments/batch',
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['ids', 'action'],
          properties: {
            ids: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'integer', minimum: 1 } },
            action: { type: 'string', enum: ['approve', 'reject', 'offline'] },
            note: { type: 'string', maxLength: 200 },
          },
        },
      },
    },
    async (request) => {
      const { action, note } = request.body;
      // 驳回原因与单条一致：必填，整批共用
      if (action === 'reject' && !(note ?? '').trim()) throw new HttpError(400, 'BAD_REQUEST', '请填写驳回原因');
      const ids = [...new Set(request.body.ids)];
      const ok = [];
      const failed = [];
      for (const id of ids) {
        try {
          await ACTIONS[action](request, id, note);
          ok.push(id);
        } catch (error) {
          if (!(error instanceof HttpError)) request.log.error(error);
          failed.push({ id, message: error instanceof HttpError ? error.message : '服务器错误' });
        }
      }
      // skipped 与商家批量接口同格式；failed 保留给已有调用方
      return { ok, failed, skipped: failed.map(({ id, message }) => ({ id, reason: message })) };
    },
  );

  // ---------- 加格（GAR-03：每次 +5） ----------

  app.post('/admin/merchants/:id/add-slots', { schema: { params: idParams } }, async (request) => {
    const id = request.params.id;
    const quota = db
      .prepare("SELECT m.slot_quota FROM merchant m JOIN account a ON a.id = m.account_id WHERE a.id = ? AND a.role = 'merchant'")
      .pluck()
      .get(id);
    if (quota === undefined) throw new HttpError(404, 'MERCHANT_NOT_FOUND', '商家不存在');
    db.transaction(() => {
      db.prepare('UPDATE merchant SET slot_quota = slot_quota + ? WHERE account_id = ?').run(SLOT_STEP, id);
      audit(request, 'merchant.add_slots', 'merchant', id, { from: quota, to: quota + SLOT_STEP });
    })();
    return { slots: slotUsage(db, id) };
  });

  // ---------- 标签字典 ----------

  app.get('/admin/dicts', async () => ({
    items: [...loadDicts(db).values()].map((d) => ({ id: d.id, kind: d.kind, name: d.name, enabled: Boolean(d.enabled), sort: d.sort })),
  }));

  app.post(
    '/admin/dicts',
    {
      schema: {
        body: {
          type: 'object',
          required: ['kind', 'name'],
          additionalProperties: false,
          properties: {
            kind: { type: 'string', enum: ['category', 'scene', 'color'] },
            name: { type: 'string', minLength: 1, maxLength: 20 },
          },
        },
      },
    },
    async (request, reply) => {
      const { kind } = request.body;
      const name = request.body.name.trim();
      if (!name) throw new HttpError(400, 'BAD_REQUEST', '名称不能为空');
      const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 FROM dict_item WHERE kind = ?').pluck().get(kind);
      let id;
      try {
        id = db.transaction(() => {
          const r = db.prepare('INSERT INTO dict_item (kind, name, sort) VALUES (?, ?, ?)').run(kind, name, sort);
          audit(request, 'dict.create', 'dict', r.lastInsertRowid, { kind, name });
          return Number(r.lastInsertRowid);
        })();
      } catch (error) {
        if (isUniqueViolation(error)) throw new HttpError(409, 'DICT_EXISTS', '已有同名标签');
        throw error;
      }
      reply.code(201);
      return { item: { id, kind, name, enabled: true, sort } };
    },
  );

  app.patch(
    '/admin/dicts/:id',
    {
      schema: {
        params: idParams,
        body: {
          type: 'object',
          additionalProperties: false,
          minProperties: 1,
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 20 },
            enabled: { type: 'boolean' },
          },
        },
      },
    },
    async (request) => {
      const item = db.prepare('SELECT * FROM dict_item WHERE id = ?').get(request.params.id);
      if (!item) throw new HttpError(404, 'DICT_NOT_FOUND', '标签不存在');
      const name = request.body.name?.trim() ?? item.name;
      if (!name) throw new HttpError(400, 'BAD_REQUEST', '名称不能为空');
      const enabled = request.body.enabled ?? Boolean(item.enabled);
      try {
        db.transaction(() => {
          db.prepare('UPDATE dict_item SET name = ?, enabled = ? WHERE id = ?').run(name, enabled ? 1 : 0, item.id);
          audit(request, 'dict.update', 'dict', item.id, { name, enabled });
        })();
      } catch (error) {
        if (isUniqueViolation(error)) throw new HttpError(409, 'DICT_EXISTS', '已有同名标签');
        throw error;
      }
      return { item: { id: item.id, kind: item.kind, name, enabled, sort: item.sort } };
    },
  );
}
