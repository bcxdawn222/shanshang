import { writeAudit } from '../lib/audit.js';
import { requireAccount } from '../lib/guards.js';
import { getPointsBalance } from '../lib/xmax.js';

// 总后台 Xmax 账户余额与低余额弹窗阈值。只读 Xmax 余额，不做任何充值或转账。
export const XMAX_WARN_KEY = 'compute_balance_warn_threshold';
export const XMAX_WARN_DEFAULT = 5000;
const XMAX_WARN_MAX = 100_000_000;
const CACHE_MS = 60_000;

function readThreshold(db) {
  const raw = db.prepare('SELECT value FROM setting WHERE key = ?').pluck().get(XMAX_WARN_KEY);
  if (raw === undefined || raw === null || raw === '') return XMAX_WARN_DEFAULT;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 && value <= XMAX_WARN_MAX ? value : XMAX_WARN_DEFAULT;
}

const balanceQuery = {
  type: 'object',
  additionalProperties: false,
  properties: { refresh: { type: 'string', enum: ['0', '1'] } },
};
const alertBody = {
  type: 'object',
  additionalProperties: false,
  required: ['warnThreshold'],
  properties: { warnThreshold: { type: 'integer', minimum: 0, maximum: XMAX_WARN_MAX } },
};

export default async function adminXmaxRoutes(app, { ctx }) {
  const { db, now } = ctx;
  app.addHook('preValidation', requireAccount('admin'));

  // 多个管理员页面同时轮询时只打一次 Xmax；60 秒内复用结果
  let cache = null;
  let pending = null;
  function loadBalance(force) {
    if (!force && cache && now() - cache.checkedAt < CACHE_MS) return Promise.resolve(cache);
    pending ??= getPointsBalance(ctx)
      .then(({ balance }) => (cache = { balance, checkedAt: now() }))
      .finally(() => { pending = null; });
    return pending;
  }

  app.get('/admin/compute/balance', { schema: { querystring: balanceQuery } }, async (request) => {
    const warnThreshold = readThreshold(db);
    const { apiKey, apiBase } = ctx.config.xmax;
    if (!apiKey || !apiBase) return { configured: false, balance: null, warnThreshold, lowAlert: false, checkedAt: null };
    const { balance, checkedAt } = await loadBalance(request.query.refresh === '1');
    return { configured: true, balance, warnThreshold, lowAlert: warnThreshold > 0 && balance <= warnThreshold, checkedAt };
  });

  app.put('/admin/compute/alert', { schema: { body: alertBody } }, async (request) => {
    const { warnThreshold } = request.body;
    db.transaction(() => {
      db.prepare(
        `INSERT INTO setting (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).run(XMAX_WARN_KEY, String(warnThreshold), now());
      writeAudit(db, { actorId: request.account.id, action: 'compute.alert_config', targetType: 'setting',
        targetId: XMAX_WARN_KEY, detail: { warnThreshold }, ip: request.ip, now: now() });
    })();
    return { warnThreshold };
  });
}
