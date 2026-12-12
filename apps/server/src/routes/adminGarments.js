import { closeInvalidBoostOrders } from '../payments/boostInvalidation.ts';
import { writeAudit } from '../lib/audit.js';
import { ADMIN_GARMENT_SCOPE, deleteGarment } from '../lib/garmentDeletion.js';
import { garmentView, loadDicts, parseGarmentFields, promoteDue, retryXmaxUpload, slotUsage } from '../lib/garments.js';
import { createGarment, readUpload } from '../lib/garmentUpload.js';
import { fittingCharts, linkGarmentSizeChart } from '../sizing/charts.ts';
import { requireAccount } from '../lib/guards.js';
import { HttpError, isUniqueViolation } from '../lib/http.js';
import { effectiveSlotQuota } from '../lib/merchantFeatures.ts';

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
            advanceRequested: { type: 'boolean' },
          },
        },
      },
    },
    async (request) => {
      promoteDue(db, now());
      const { status = null, merchantId = null, advanceRequested = false } = request.query;
      const dicts = loadDicts(db);
      const rows = db
        .prepare(
          `SELECT g.*, m.brand_name FROM garment g JOIN merchant m ON m.account_id = g.merchant_id
            WHERE g.deleted_at IS NULL AND (? IS NULL OR g.status = ?) AND (? IS NULL OR g.merchant_id = ?)
              AND (? = 0 OR (g.status = 'reviewing' AND g.advance_review_requested_at IS NOT NULL))
            ORDER BY g.advance_review_requested_at DESC, g.created_at DESC, g.id DESC LIMIT 500`,
        )
        .all(status, status, merchantId, merchantId, Number(advanceRequested));
      return { items: rows.map((g) => ({ ...garmentView(g, dicts, now(), db), brandName: g.brand_name })) };
    },
  );

  function loadGarment(id) {
    const g = db.prepare('SELECT * FROM garment WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!g) throw new HttpError(404, 'GARMENT_NOT_FOUND', '服饰不存在');
    return g;
  }
  const view = (id) => garmentView(loadGarment(id), loadDicts(db), now(), db);

  // 单条与批量共用的审核动作：校验状态、写库、写审计；不合规时抛 HttpError
  // 提前通过：立即上架。也用于恢复被驳回、被平台下架的服饰
  async function approveOne(request, id, rawNote, { backgroundUpload = false } = {}) {
    const g = loadGarment(id);
    const allowed = g.status === 'reviewing' || g.status === 'rejected' || (g.status === 'offline' && g.offline_by === 'admin');
    if (!allowed) throw new HttpError(409, 'INVALID_STATUS', '当前状态不能通过');
    const t = now();
    const note = (rawNote ?? '').trim();
    db.transaction(() => {
      db.prepare(
        `UPDATE garment SET status = 'ready', available_at = MIN(available_at, ?), offline_by = NULL,
                review_note = ?, reviewed_at = ?, confirmed_at = ?, advance_review_requested_at = NULL, updated_at = ? WHERE id = ?`,
      ).run(t, note, t, t, t, g.id);
      closeInvalidBoostOrders(db);
      audit(request, 'garment.approve', 'garment', g.id,
        { from: g.status, advanceRequestedAt: g.advance_review_requested_at });
    })();
    if (backgroundUpload && !g.xmax_url && ctx.runBackground) {
      return g;
    }
    await retryXmaxUpload(ctx, g, request.log);
    return g;
  }

  function scheduleXmaxRetries(garments, log) {
    if (!garments.length || !ctx.runBackground) return;
    ctx.runBackground(async () => {
      const concurrency = 4;
      let cursor = 0;
      const worker = async () => {
        while (cursor < garments.length && !ctx.closeSignal?.aborted && db.open) {
          const g = garments[cursor++];
          await retryXmaxUpload(ctx, g, log);
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, garments.length) }, worker));
    });
  }

  function rejectOne(request, id, rawNote) {
    const g = loadGarment(id);
    if (!['reviewing', 'ready'].includes(g.status)) throw new HttpError(409, 'INVALID_STATUS', '当前状态不能驳回');
    const note = (rawNote ?? '').trim();
    if (!note) throw new HttpError(400, 'BAD_REQUEST', '请填写驳回原因');
    const t = now();
    db.transaction(() => {
      db.prepare(
        "UPDATE garment SET status = 'rejected', offline_by = NULL, review_note = ?, reviewed_at = ?, advance_review_requested_at = NULL, updated_at = ? WHERE id = ?",
      ).run(note, t, t, g.id);
      closeInvalidBoostOrders(db);
      audit(request, 'garment.reject', 'garment', g.id, { from: g.status, note });
    })();
  }

  function offlineOne(request, id) {
    const g = loadGarment(id);
    if (!['reviewing', 'ready'].includes(g.status)) throw new HttpError(409, 'INVALID_STATUS', '当前状态不能下架');
    db.transaction(() => {
      db.prepare("UPDATE garment SET status = 'offline', offline_by = 'admin', advance_review_requested_at = NULL, updated_at = ? WHERE id = ?").run(now(), g.id);
      closeInvalidBoostOrders(db);
      audit(request, 'garment.offline', 'garment', g.id, { from: g.status });
    })();
  }

  const ACTIONS = {
    approve: (request, id, note) => approveOne(request, id, note),
    reject: (request, id, note) => rejectOne(request, id, note),
    offline: (request, id) => offlineOne(request, id),
    delete: (request, id) => deleteGarment(ctx, request, id, ADMIN_GARMENT_SCOPE),
  };

  app.delete('/admin/garments/:id', { schema: { params: idParams } }, async request => {
    await deleteGarment(ctx, request, request.params.id, ADMIN_GARMENT_SCOPE);
    return { ok: true };
  });

  // ---------- 服饰增改（总后台替商家上传、编辑信息） ----------

  const brandView = (id) => {
    const g = loadGarment(id);
    const brandName = db.prepare('SELECT brand_name FROM merchant WHERE account_id = ?').pluck().get(g.merchant_id) ?? null;
    return { ...garmentView(g, loadDicts(db), now(), db), brandName };
  };

  // 新增：表单同商家上传，另带 merchantId；格位、训练等待、自动上架全部沿用商家上传流程
  app.post('/admin/garments', async (request, reply) => {
    const upload = await readUpload(request, true);
    const merchantId = Number(upload.fields.merchantId);
    const merchant = Number.isInteger(merchantId) && merchantId > 0
      ? db.prepare("SELECT a.status FROM account a JOIN merchant m ON m.account_id = a.id WHERE a.id = ? AND a.role = 'merchant'").get(merchantId)
      : null;
    if (!merchant) throw new HttpError(400, 'BAD_REQUEST', '请选择商家');
    if (merchant.status !== 'approved') {
      throw new HttpError(409, 'MERCHANT_NOT_APPROVED', '该商家未审核通过或已停用，不能上传服饰');
    }
    const id = await createGarment(ctx, request, merchantId, upload, { merchantId, byAdmin: true });
    reply.code(201);
    return { garment: brandView(id), slots: slotUsage(db, merchantId) };
  });

  // 编辑：字段与上传表单同名、同校验（价格为元的字符串，场景为逗号分隔的 id）
  const EDITABLE = ['title', 'gender', 'setType', 'categoryId', 'colorId', 'sceneIds', 'discountText', 'shopLocation',
    'suitPrice', 'topPrice', 'bottomPrice'];
  // 编辑弹窗的「尺码表」下拉：按商家、品类、性别列出能挂的尺码表（规则与挂表校验同一个 chartFits）
  app.get('/admin/size-chart-options', { schema: { querystring: {
    type: 'object', additionalProperties: false, required: ['merchantId', 'gender'],
    properties: {
      merchantId: { type: 'integer', minimum: 1 },
      categoryId: { type: 'integer', minimum: 1 },
      gender: { type: 'string', minLength: 1, maxLength: 20 },
    },
  } } }, async (request) => {
    const { merchantId, categoryId = null, gender } = request.query;
    const brandName = db.prepare('SELECT brand_name FROM merchant WHERE account_id = ?').pluck().get(merchantId);
    if (brandName === undefined) throw new HttpError(404, 'MERCHANT_NOT_FOUND', '商家不存在');
    const items = fittingCharts(db, { merchantId, brandName, categoryId, gender }).map((c) => ({
      id: c.id,
      brand: c.brand,
      sizeSystem: c.sizeSystem ?? '',
      measurementKind: c.measurementKind ?? 'body',
      own: (c.merchantId ?? null) === merchantId,
      labels: c.rows.map((r) => r.label),
    }));
    return { items };
  });

  app.patch('/admin/garments/:id', { schema: { params: idParams, body: {
    type: 'object', additionalProperties: false, required: ['title', 'gender'],
    properties: {
      ...Object.fromEntries(EDITABLE.map((k) => [k, { type: 'string', maxLength: 400 }])),
      sizeChartId: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 1 }] },
    },
  } } }, async (request) => {
    const g = loadGarment(request.params.id);
    const { sizeChartId, ...fields } = request.body;
    const input = parseGarmentFields(loadDicts(db), fields);
    const next = {
      title: input.title, gender: input.gender, set_type: input.setType, category_id: input.categoryId,
      color_id: input.colorId, scene_ids: JSON.stringify(input.sceneIds), discount_text: input.discountText,
      shop_location: input.shopLocation, suit_price_fen: input.suitPriceFen, top_price_fen: input.topPriceFen,
      bottom_price_fen: input.bottomPriceFen,
    };
    const fieldChanges = Object.keys(next).filter((col) => (g[col] ?? null) !== next[col]);
    // 不传 sizeChartId 表示尺码表不动
    const chartBefore = g.size_chart_id ?? null;
    const chartAfter = sizeChartId === undefined ? chartBefore : sizeChartId;
    const chartChanged = chartAfter !== chartBefore;
    const fitChanged = fieldChanges.includes('category_id') || fieldChanges.includes('gender');
    const changed = chartChanged ? [...fieldChanges, 'size_chart_id'] : fieldChanges;
    if (changed.length) {
      db.transaction(() => {
        const cols = Object.keys(next);
        db.prepare(`UPDATE garment SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ? AND deleted_at IS NULL`)
          .run(...cols.map((c) => next[c]), now(), g.id);
        // 按改后的品类、性别校验尺码表；改了品类或性别、原尺码表对不上时整笔回滚
        if (chartChanged || (fitChanged && chartAfter !== null)) linkGarmentSizeChart(db, g.id, chartAfter);
        audit(request, 'garment.update', 'garment', g.id, {
          merchantId: g.merchant_id, changed,
          ...(chartChanged ? { sizeChart: { from: chartBefore, to: chartAfter } } : {}),
        });
      })();
    }
    return { garment: brandView(g.id), changed };
  });

  app.post('/admin/garments/:id/approve', { schema: { params: idParams, body: noteBody(false) } }, async (request) => {
    const approved = await approveOne(request, request.params.id, request.body?.note);
    const fresh = db.prepare('SELECT * FROM garment WHERE id = ?').get(approved.id) ?? approved;
    return { garment: garmentView(fresh, loadDicts(db), now(), db) };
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
            action: { type: 'string', enum: ['approve', 'reject', 'offline', 'delete'] },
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
      const pendingUploads = [];
      for (const id of ids) {
        try {
          if (action === 'approve') {
            const g = await approveOne(request, id, note, { backgroundUpload: true });
            if (g && !g.xmax_url) pendingUploads.push(g);
          } else {
            await ACTIONS[action](request, id, note);
          }
          ok.push(id);
        } catch (error) {
          if (!(error instanceof HttpError)) request.log.error(error);
          failed.push({ id, message: error instanceof HttpError ? error.message : '服务器错误' });
        }
      }
      scheduleXmaxRetries(pendingUploads, request.log);
      // skipped 与商家批量接口同格式；failed 保留给已有调用方
      return { ok, failed, skipped: failed.map(({ id, message }) => ({ id, reason: message })) };
    },
  );

  // ---------- 加格（GAR-03：每次 +5） ----------

  app.put('/admin/merchants/:id/slots', { schema: {
    params: idParams,
    body: { type: 'object', additionalProperties: false, required: ['quota'],
      properties: { quota: { type: 'integer', minimum: 0, maximum: 1000000 } } },
  } }, async request => {
    const id = request.params.id;
    const { quota } = request.body;
    db.transaction(() => {
      const previous = db.prepare(`SELECT m.slot_quota FROM merchant m JOIN account a ON a.id=m.account_id
        WHERE a.id=? AND a.role='merchant'`).pluck().get(id);
      if (previous === undefined) throw new HttpError(404, 'MERCHANT_NOT_FOUND', '商家不存在');
      // 按改完以后的实际格位判断（开了训练包时手动格位可以调低）
      const { used } = slotUsage(db, id);
      const next = effectiveSlotQuota(db, id, Date.now(), quota).quota;
      if (next !== 0 && next < used) throw new HttpError(409, 'SLOT_IN_USE', `已有 ${used} 件展示服饰，不能设置更少的格位`);
      db.prepare('UPDATE merchant SET slot_quota=? WHERE account_id=?').run(quota, id);
      audit(request, 'merchant.set_slots', 'merchant', id, { from: previous, to: quota });
    })();
    return { slots: slotUsage(db, id) };
  });

  app.post('/admin/merchants/:id/add-slots', { schema: { params: idParams } }, async (request) => {
    const id = request.params.id;
    const quota = db
      .prepare("SELECT m.slot_quota FROM merchant m JOIN account a ON a.id = m.account_id WHERE a.id = ? AND a.role = 'merchant'")
      .pluck()
      .get(id);
    if (quota === undefined) throw new HttpError(404, 'MERCHANT_NOT_FOUND', '商家不存在');
    db.transaction(() => {
      const next = quota === 0 ? 0 : quota + SLOT_STEP;
      db.prepare('UPDATE merchant SET slot_quota = ? WHERE account_id = ?').run(next, id);
      audit(request, 'merchant.add_slots', 'merchant', id, { from: quota, to: next });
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
