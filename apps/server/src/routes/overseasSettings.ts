import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireAccount } from '../lib/guards.js';
import { writeAudit } from '../lib/audit.js';
import { HttpError } from '../lib/http.js';
import { effectiveUiMode, overseasSettings } from '../lib/edition.ts';
import type { OverseasSettings, EditionConfig, UiMode } from '../lib/edition.ts';
import type { PaymentContext } from '../payments/types.ts';

interface Patch {
  adminUiMode?: UiMode | null;
  garmentConfirmMode?: 'auto' | 'manual';
  overseasTrainMinMinutes?: number;
  overseasTrainMaxMinutes?: number;
  lowPointsWarnThreshold?: number;
}
const KEYS: Record<keyof Patch, string> = {
  adminUiMode: 'admin_ui_mode', garmentConfirmMode: 'garment_confirm_mode',
  overseasTrainMinMinutes: 'overseas_train_min_minutes', overseasTrainMaxMinutes: 'overseas_train_max_minutes',
  lowPointsWarnThreshold: 'low_points_warn_threshold',
};
function accountId(request: FastifyRequest): number {
  if (!request.account) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录');
  return request.account.id;
}
export default async function overseasSettingsRoutes(app: FastifyInstance, { ctx }: { ctx: PaymentContext & { config: EditionConfig } }) {
  const { db, now, config } = ctx;
  app.addHook('preValidation', requireAccount('admin'));
  app.get('/admin/settings/overseas', async () => overseasSettings(db, config));
  app.put<{ Body: Patch }>('/admin/settings/overseas', { schema: { body: {
    type: 'object', additionalProperties: false, minProperties: 1,
    properties: {
      adminUiMode: { anyOf: [{ type: 'string', enum: ['domestic', 'overseas'] }, { type: 'null' }] },
      garmentConfirmMode: { type: 'string', enum: ['auto', 'manual'] },
      overseasTrainMinMinutes: { type: 'integer', minimum: 1, maximum: 240 },
      overseasTrainMaxMinutes: { type: 'integer', minimum: 1, maximum: 240 },
      lowPointsWarnThreshold: { type: 'number', minimum: 0, maximum: 100000 },
    },
  } } }, async request => {
    const merged: OverseasSettings = { ...overseasSettings(db, config), ...request.body };
    if (merged.overseasTrainMinMinutes > merged.overseasTrainMaxMinutes)
      throw new HttpError(400, 'BAD_REQUEST', '训练时间下限不能大于上限');
    return db.transaction(() => {
      const changed = [];
      for (const field of ['adminUiMode', 'garmentConfirmMode', 'overseasTrainMinMinutes', 'overseasTrainMaxMinutes', 'lowPointsWarnThreshold'] satisfies (keyof Patch)[]) {
        if (!Object.hasOwn(request.body, field)) continue;
        const key = KEYS[field];
        const value = request.body[field];
        if (value === null) db.prepare('DELETE FROM setting WHERE key=?').run(key);
        else db.prepare('INSERT INTO setting(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
          .run(key, String(value), now());
        changed.push(field);
      }
      writeAudit(db, { actorId: accountId(request), action: 'settings.overseas', targetType: 'setting', targetId: '', detail: { changed }, ip: request.ip, now: now() });
      return overseasSettings(db, config);
    })();
  });
  app.put<{ Params: { id: number }; Body: { uiMode: UiMode } }>('/admin/merchants/:id/ui-mode', { schema: {
    params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } },
    body: { type: 'object', additionalProperties: false, required: ['uiMode'], properties: { uiMode: { type: 'string', enum: ['domestic', 'overseas'] } } },
  } }, async request => {
    const previous = db.prepare<{ ui_mode: UiMode }>('SELECT ui_mode FROM merchant WHERE account_id=?').get(request.params.id);
    if (!previous) throw new HttpError(404, 'MERCHANT_NOT_FOUND', '商家不存在');
    return db.transaction(() => {
      db.prepare('UPDATE merchant SET ui_mode=? WHERE account_id=?').run(request.body.uiMode, request.params.id);
      writeAudit(db, { actorId: accountId(request), action: 'merchant.ui_mode', targetType: 'merchant', targetId: request.params.id,
        detail: { from: previous.ui_mode, to: request.body.uiMode }, ip: request.ip, now: now() });
      return { merchantId: request.params.id, uiMode: request.body.uiMode, effectiveUiMode: effectiveUiMode(db, config, request.params.id) };
    })();
  });
}
