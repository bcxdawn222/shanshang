import { getAccountView } from '../lib/accounts.js';
import { writeAudit } from '../lib/audit.js';
import { requireAccount } from '../lib/guards.js';
import { HttpError } from '../lib/http.js';
import { detectImage } from '../lib/images.js';
import { hashPassword } from '../lib/password.js';
import { revokeAllSessions } from '../lib/session.js';
import { getSettings, updateSettings } from '../lib/settings.js';
import { sendWorkbook, shanghaiDay, spreadsheetXml } from '../lib/stats.js';
import { randomPassword } from '../lib/tokens.js';
import { readImage } from './adminStats.js';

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

const bindBody = {
  type: 'object',
  required: ['code', 'name'],
  additionalProperties: false,
  properties: {
    code: { type: 'string', pattern: '^[A-Za-z0-9]{8}$' },
    name: { type: 'string', minLength: 1, maxLength: 40 },
    location: { type: 'string', maxLength: 60 },
  },
};

const deviceUpdateBody = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 40 },
    location: { type: 'string', maxLength: 60 },
    background: { type: 'string', enum: ['black', 'white'] },
  },
};

// 设备 2 分钟内有心跳视为在线（设备每 30 秒心跳一次）
export const ONLINE_WINDOW_MS = 2 * 60_000;

// 空串、http(s) 地址、站内路径或上传后的媒体路径（media/site/xxx.png）
// 媒体路径只认 media/site/ 下的单个文件名：不允许 ../ 或子目录，否则下次上传时“删除旧图”可能删到别的媒体文件
const urlField = { type: 'string', maxLength: 500, pattern: '^(|https?://\\S+|/\\S*|media/site/[A-Za-z0-9_-]+(\\.[A-Za-z0-9]+)?)$' };

// 上传 Logo / 登录背景：?kind=logo|loginBg
const settingsImageQuery = {
  type: 'object',
  required: ['kind'],
  additionalProperties: false,
  properties: { kind: { type: 'string', enum: ['logo', 'loginBg'] } },
};
const SETTINGS_IMAGE_FIELD = { logo: 'logoUrl', loginBg: 'loginBgUrl' };

// 审计日志筛选：action 精确匹配；from / to 为毫秒时间戳（含端点）
const auditQuery = {
  type: 'object',
  properties: {
    limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
    beforeId: { type: 'integer', minimum: 1 },
    action: { type: 'string', minLength: 1, maxLength: 64 },
    from: { type: 'integer', minimum: 0 },
    to: { type: 'integer', minimum: 0 },
  },
};
// 审计日志导出：筛选与列表一致（不分页），最多导出 AUDIT_EXPORT_MAX 行
const auditExportQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: auditQuery.properties.action,
    from: auditQuery.properties.from,
    to: auditQuery.properties.to,
  },
};
export const AUDIT_EXPORT_MAX = 10_000;
// 毫秒时间戳 → 北京时间 YYYY-MM-DD HH:mm:ss
const shanghaiTime = (ms) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');

const settingsBody = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    platformName: { type: 'string', minLength: 1, maxLength: 20 },
    logoUrl: urlField,
    loginBgUrl: urlField,
  },
};

function deviceView(d, t) {
  return {
    id: d.id,
    code: d.code,
    name: d.name,
    location: d.location,
    status: d.status,
    createdAt: d.created_at,
    boundAt: d.bound_at,
    lastSeenAt: d.last_seen_at,
    background: d.background,
    online: d.last_seen_at != null && t - d.last_seen_at <= ONLINE_WINDOW_MS,
  };
}

export default async function adminRoutes(app, { ctx }) {
  const { db, now, storage } = ctx;
  // 先鉴权再校验参数：未登录请求一律 401，不暴露接口参数格式
  app.addHook('preValidation', requireAccount('admin'));

  const audit = (request, action, targetType, targetId, detail) =>
    writeAudit(db, { actorId: request.account.id, action, targetType, targetId, detail, ip: request.ip, now: now() });

  // ---------- 商家（ACC-03、ACC-07） ----------

  app.get(
    '/admin/merchants',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: { status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'disabled'] } },
        },
      },
    },
    async (request) => {
      const status = request.query.status ?? null;
      const ids = db
        .prepare(
          `SELECT id FROM account
            WHERE role = 'merchant' AND (? IS NULL OR status = ?)
            ORDER BY created_at DESC, id DESC LIMIT 500`,
        )
        .pluck()
        .all(status, status);
      return { items: ids.map((id) => getAccountView(db, id)) };
    },
  );

  function loadMerchant(id) {
    const row = db
      .prepare(
        `SELECT a.id, a.status, m.status_before_disable FROM account a JOIN merchant m ON m.account_id = a.id
          WHERE a.id = ? AND a.role = 'merchant'`,
      )
      .get(id);
    if (!row) throw new HttpError(404, 'MERCHANT_NOT_FOUND', '商家不存在');
    return row;
  }

  /** 状态流转：from 列出允许的当前状态 */
  // id 默认取路由参数；批量接口逐条传入
  function transition(request, { id = request.params?.id, from, to, action, note }) {
    const merchant = loadMerchant(id);
    if (!from.includes(merchant.status)) {
      throw new HttpError(409, 'INVALID_STATUS', `当前状态（${merchant.status}）不能执行此操作`);
    }
    const target = typeof to === 'function' ? to(merchant) : to;
    const t = now();
    db.transaction(() => {
      db.prepare('UPDATE account SET status = ?, updated_at = ? WHERE id = ?').run(target, t, id);
      if (note !== undefined) {
        db.prepare('UPDATE merchant SET review_note = ?, reviewed_at = ? WHERE account_id = ?').run(note, t, id);
      }
      if (target === 'disabled') {
        db.prepare('UPDATE merchant SET status_before_disable = ? WHERE account_id = ?').run(merchant.status, id);
        revokeAllSessions(db, id);
      }
      audit(request, action, 'merchant', id, { from: merchant.status, to: target, ...(note ? { note } : {}) });
    })();
    return { account: getAccountView(db, id) };
  }

  // 审核通过：默认 18 格由表默认值保证
  app.post('/admin/merchants/:id/approve', { schema: { params: idParams, body: noteBody(false) } }, async (request) =>
    transition(request, {
      from: ['pending', 'rejected'],
      to: 'approved',
      action: 'merchant.approve',
      note: (request.body?.note ?? '').trim(),
    }),
  );

  app.post('/admin/merchants/:id/reject', { schema: { params: idParams, body: noteBody(true) } }, async (request) => {
    const note = request.body.note.trim();
    if (!note) throw new HttpError(400, 'BAD_REQUEST', '请填写驳回原因');
    return transition(request, { from: ['pending'], to: 'rejected', action: 'merchant.reject', note });
  });

  app.post('/admin/merchants/:id/disable', { schema: { params: idParams } }, async (request) =>
    transition(request, { from: ['pending', 'approved', 'rejected'], to: 'disabled', action: 'merchant.disable' }),
  );

  // 启用：恢复停用前的状态（待审核 / 已通过 / 已驳回），避免借启用跳过审核
  app.post('/admin/merchants/:id/enable', { schema: { params: idParams } }, async (request) =>
    transition(request, {
      from: ['disabled'],
      to: (m) => m.status_before_disable || 'pending',
      action: 'merchant.enable',
    }),
  );

  // 批量审核 / 停用 / 启用：与单条共用 transition 的状态校验和审计；整批一个事务，
  // 状态不允许或不存在的条目跳过（transition 在写库前抛错，不影响其他条目）
  const MERCHANT_BATCH = {
    approve: (note) => ({ from: ['pending', 'rejected'], to: 'approved', action: 'merchant.approve', note }),
    reject: (note) => ({ from: ['pending'], to: 'rejected', action: 'merchant.reject', note }),
    disable: () => ({ from: ['pending', 'approved', 'rejected'], to: 'disabled', action: 'merchant.disable' }),
    enable: () => ({ from: ['disabled'], to: (m) => m.status_before_disable || 'pending', action: 'merchant.enable' }),
  };

  app.post(
    '/admin/merchants/batch',
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['ids', 'action'],
          properties: {
            ids: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'integer', minimum: 1 } },
            action: { type: 'string', enum: ['approve', 'reject', 'disable', 'enable'] },
            note: { type: 'string', maxLength: 200 },
          },
        },
      },
    },
    async (request) => {
      const { action } = request.body;
      const note = (request.body.note ?? '').trim();
      // 驳回原因与单条一致：必填，整批共用
      if (action === 'reject' && !note) throw new HttpError(400, 'BAD_REQUEST', '请填写驳回原因');
      const ids = [...new Set(request.body.ids)];
      const ok = [];
      const skipped = [];
      db.transaction(() => {
        for (const id of ids) {
          try {
            transition(request, { id, ...MERCHANT_BATCH[action](note) });
            ok.push(id);
          } catch (error) {
            if (!(error instanceof HttpError)) throw error;
            skipped.push({ id, reason: error.message });
          }
        }
      })();
      return { ok, skipped };
    },
  );

  // 重置密码：临时密码只在本次响应里返回一次，不写日志
  app.post('/admin/merchants/:id/reset-password', { schema: { params: idParams } }, async (request) => {
    const id = request.params.id;
    loadMerchant(id);
    const temporaryPassword = randomPassword(12);
    const hash = await hashPassword(temporaryPassword);
    db.transaction(() => {
      db.prepare('UPDATE account SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, now(), id);
      revokeAllSessions(db, id);
      audit(request, 'merchant.reset_password', 'merchant', id);
    })();
    return { temporaryPassword };
  });

  // ---------- 设备（DVC-01、DVC-02、ADM-05） ----------

  app.get('/admin/devices', async () => {
    const t = now();
    const rows = db
      .prepare(
        `SELECT * FROM device
          ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'bound' THEN 1 ELSE 2 END, created_at DESC
          LIMIT 500`,
      )
      .all();
    return { items: rows.map((d) => deviceView(d, t)) };
  });

  app.post('/admin/devices/bind', { schema: { body: bindBody } }, async (request) => {
    const code = request.body.code.toUpperCase();
    const device = db.prepare('SELECT * FROM device WHERE code = ?').get(code);
    if (!device) throw new HttpError(404, 'DEVICE_NOT_FOUND', '设备码不存在，请核对屏幕上显示的设备码');
    if (device.status !== 'pending') throw new HttpError(409, 'DEVICE_ALREADY_BOUND', '该设备已绑定或已停用');
    const t = now();
    const name = request.body.name.trim();
    const location = (request.body.location ?? '').trim();
    db.transaction(() => {
      db.prepare("UPDATE device SET status = 'bound', name = ?, location = ?, bound_at = ? WHERE id = ?").run(
        name,
        location,
        t,
        device.id,
      );
      audit(request, 'device.bind', 'device', device.id, { code, name, location });
    })();
    return { device: deviceView(loadDevice(device.id), now()) };
  });

  function loadDevice(id) {
    const device = db.prepare('SELECT * FROM device WHERE id = ?').get(id);
    if (!device) throw new HttpError(404, 'DEVICE_NOT_FOUND', '设备不存在');
    return device;
  }

  app.patch('/admin/devices/:id', { schema: { params: idParams, body: deviceUpdateBody } }, async (request) => {
    const device = loadDevice(request.params.id);
    const name = request.body.name?.trim() ?? device.name;
    const location = request.body.location?.trim() ?? device.location;
    const background = request.body.background ?? device.background;
    db.transaction(() => {
      db.prepare('UPDATE device SET name = ?, location = ?, background = ? WHERE id = ?').run(
        name,
        location,
        background,
        device.id,
      );
      audit(request, 'device.update', 'device', device.id, { name, location, background });
    })();
    return { device: deviceView(loadDevice(device.id), now()) };
  });

  app.post('/admin/devices/:id/disable', { schema: { params: idParams } }, async (request) => {
    const device = loadDevice(request.params.id);
    if (device.status === 'disabled') throw new HttpError(409, 'INVALID_STATUS', '设备已停用');
    db.transaction(() => {
      db.prepare("UPDATE device SET status = 'disabled' WHERE id = ?").run(device.id);
      audit(request, 'device.disable', 'device', device.id, { from: device.status });
    })();
    return { device: deviceView(loadDevice(device.id), now()) };
  });

  app.post('/admin/devices/:id/enable', { schema: { params: idParams } }, async (request) => {
    const device = loadDevice(request.params.id);
    if (device.status !== 'disabled') throw new HttpError(409, 'INVALID_STATUS', '设备未停用');
    const target = device.bound_at ? 'bound' : 'pending';
    db.transaction(() => {
      db.prepare('UPDATE device SET status = ? WHERE id = ?').run(target, device.id);
      audit(request, 'device.enable', 'device', device.id, { to: target });
    })();
    return { device: deviceView(loadDevice(device.id), now()) };
  });

  // 清理待绑定设备（DVC-01）：只能删 pending，已绑定 / 停用的走停用流程
  app.delete('/admin/devices/:id', { schema: { params: idParams } }, async (request) => {
    const device = loadDevice(request.params.id);
    if (device.status !== 'pending') throw new HttpError(409, 'INVALID_STATUS', '只能删除待绑定的设备');
    db.transaction(() => {
      db.prepare('DELETE FROM device WHERE id = ?').run(device.id);
      audit(request, 'device.delete', 'device', device.id, { code: device.code });
    })();
    return { ok: true };
  });

  // ---------- 平台设置（ACC-04、ACC-05） ----------

  app.get('/admin/settings', async () => getSettings(db));

  app.put('/admin/settings', { schema: { body: settingsBody } }, async (request) => {
    const patch = { ...request.body };
    if (patch.platformName !== undefined) {
      patch.platformName = patch.platformName.trim();
      if (!patch.platformName) throw new HttpError(400, 'BAD_REQUEST', '平台名称不能为空');
    }
    const changed = updateSettings(db, patch, now());
    audit(request, 'settings.update', 'setting', '', { changed });
    return getSettings(db);
  });

  // 上传 Logo / 登录背景（ACC-04、ACC-05）：按文件头校验，存 media/site/，旧的上传图删除
  app.post('/admin/settings/image', { schema: { querystring: settingsImageQuery } }, async (request) => {
    const field = SETTINGS_IMAGE_FIELD[request.query.kind];
    const file = await readImage(request);
    if (!file?.length) throw new HttpError(400, 'BAD_REQUEST', '请选择图片');
    const image = detectImage(file);
    if (!image) throw new HttpError(400, 'UNSUPPORTED_MEDIA', '只支持 JPG、PNG、WebP 图片');
    const old = getSettings(db)[field];
    const key = await storage.put('site', file, image.ext);
    const url = `media/${key}`;
    try {
      db.transaction(() => {
        updateSettings(db, { [field]: url }, now());
        audit(request, 'settings.update', 'setting', '', { changed: [field], upload: true });
      })();
    } catch (error) {
      await storage.remove(key);
      throw error;
    }
    if (old.startsWith('media/site/')) await storage.remove(old.slice('media/'.length)).catch(() => {});
    return getSettings(db);
  });

  // ---------- 审计日志（ACC-08） ----------

  app.get(
    '/admin/audit-logs',
    { schema: { querystring: auditQuery } },
    async (request) => {
      const { limit, beforeId = null, action = null, from = null, to = null } = request.query;
      const items = db
        .prepare(
          `SELECT l.id, l.actor_id, a.username AS actor, l.action, l.target_type, l.target_id, l.detail, l.ip, l.created_at
             FROM audit_log l LEFT JOIN account a ON a.id = l.actor_id
            WHERE (@beforeId IS NULL OR l.id < @beforeId)
              AND (@action IS NULL OR l.action = @action)
              AND (@from IS NULL OR l.created_at >= @from)
              AND (@to IS NULL OR l.created_at <= @to)
            ORDER BY l.id DESC LIMIT @limit`,
        )
        .all({ beforeId, action, from, to, limit })
        .map((r) => ({
          id: r.id,
          actorId: r.actor_id,
          actor: r.actor,
          action: r.action,
          targetType: r.target_type,
          targetId: r.target_id,
          detail: r.detail ? JSON.parse(r.detail) : null,
          ip: r.ip,
          createdAt: r.created_at,
        }));
      return { items };
    },
  );

  // 导出审计日志（.xls），筛选同列表，新的在前，最多 AUDIT_EXPORT_MAX 行
  app.get('/admin/audit-logs/export', { schema: { querystring: auditExportQuery } }, async (request, reply) => {
    const { action = null, from = null, to = null } = request.query;
    const rows = db
      .prepare(
        `SELECT l.id, a.username AS actor, l.action, l.target_type, l.target_id, l.detail, l.ip, l.created_at
           FROM audit_log l LEFT JOIN account a ON a.id = l.actor_id
          WHERE (@action IS NULL OR l.action = @action)
            AND (@from IS NULL OR l.created_at >= @from)
            AND (@to IS NULL OR l.created_at <= @to)
          ORDER BY l.id DESC LIMIT @limit`,
      )
      .all({ action, from, to, limit: AUDIT_EXPORT_MAX });
    const xml = spreadsheetXml([
      {
        name: '操作日志',
        header: ['ID', '时间（北京时间）', '操作人', '操作', '对象类型', '对象 ID', '详情', 'IP'],
        rows: rows.map((r) => [r.id, shanghaiTime(r.created_at), r.actor ?? '', r.action, r.target_type, r.target_id, r.detail ?? '', r.ip]),
      },
    ]);
    audit(request, 'audit.export', 'audit_log', '', { action, from, to, rows: rows.length });
    return sendWorkbook(reply, xml, `操作日志_${shanghaiDay(now())}.xls`);
  });
}
