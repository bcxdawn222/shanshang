import { HttpError } from './http.js';
import { consumptionSummary } from './pointLedger.ts';
export { queryLedger, consumptionSummary } from './pointLedger.ts';

/**
 * 积分账本（PT-01~06）。金额一律用毫积分整数（1 积分 = 1000）存储和计算，避免浮点误差；
 * 只在接口出口换算成积分。merchant.balance_milli 是快照，和流水在同一事务里更新。
 */
export const MILLI = 1000;
export const LEDGER_TYPES = ['ADMIN_ADD', 'ADMIN_DEDUCT', 'TRYON_CONSUME', 'REFUND'];

const CONFIG_MAP = {
  pointsPerMinute: { key: 'points_per_minute' },
  hideThreshold: { key: 'hide_threshold' },
  computeRatio: { key: 'xmax_ratio', fallback: '' },
  rechargeContact: { key: 'recharge_contact', fallback: '' },
  rechargeQrUrl: { key: 'recharge_qr_url', fallback: '' },
  tryonMaxMinutes: { key: 'tryon_max_minutes' },
  // 无操作多少分钟进入待机播放（Phase 4）
  idleMinutes: { key: 'idle_minutes' },
};

/**
 * 毫积分 → 积分（保留 2 位小数的数字）。先在整数上四舍五入到 10 毫积分再除，
 * 避免 toFixed 的浮点误差（99.225 → 99.22）；负数按绝对值舍入，正负对称
 */
export const toPoints = (milli) => (Math.sign(milli) * Math.round(Math.abs(milli) / 10)) / 100 || 0;
export const toMilli = (points) => Math.round(points * MILLI);

/** 扣费：cost_milli = round(duration_ms * pointsPerMinute * 1000 / 60000)，按秒累计 */
export function costMilli(durationMs, pointsPerMinute) {
  return Math.round((durationMs * pointsPerMinute * MILLI) / 60_000);
}

/** 余额低于阈值的商家，其服饰不进设备清单 */
export function isHidden(balanceMilli, config) {
  return balanceMilli < toMilli(config.hideThreshold);
}

/**
 * @param {string} key
 * @param {unknown} raw
 * @param {number} min
 * @param {number} max
 * @param {boolean} integer
 */
function parsePointNumber(key, raw, min, max, integer) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new HttpError(500, 'CONFIG_INVALID', `配置 ${key} 必须为非空数值`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new HttpError(500, 'CONFIG_INVALID', `配置 ${key} 必须为 ${min} 至 ${max} 范围内的${integer ? '整数' : '有限数值'}`);
  }
  return value;
}

/**
 * @returns {{
 *   pointsPerMinute: number,
 *   hideThreshold: number,
 *   computeRatio: string,
 *   rechargeContact: string,
 *   rechargeQrUrl: string,
 *   tryonMaxMinutes: number,
 *   idleMinutes: number,
 * }}
 */
export function getPointsConfig(db) {
  const stmt = db.prepare('SELECT value FROM setting WHERE key = ?').pluck();
  const readNumber = (key, min, max, integer) => parsePointNumber(key, stmt.get(key), min, max, integer);
  return {
    pointsPerMinute: readNumber(CONFIG_MAP.pointsPerMinute.key, 0.01, 100, false),
    hideThreshold: readNumber(CONFIG_MAP.hideThreshold.key, 0, 100000, false),
    computeRatio: stmt.get(CONFIG_MAP.computeRatio.key) ?? CONFIG_MAP.computeRatio.fallback,
    rechargeContact: stmt.get(CONFIG_MAP.rechargeContact.key) ?? CONFIG_MAP.rechargeContact.fallback,
    rechargeQrUrl: stmt.get(CONFIG_MAP.rechargeQrUrl.key) ?? CONFIG_MAP.rechargeQrUrl.fallback,
    tryonMaxMinutes: readNumber(CONFIG_MAP.tryonMaxMinutes.key, 1, 30, true),
    idleMinutes: readNumber(CONFIG_MAP.idleMinutes.key, 1, 60, true),
  };
}

/** 只更新传入的字段，返回实际改动的字段名 */
export function updatePointsConfig(db, patch, now) {
  const changed = [];
  const stmt = db.prepare(
    `INSERT INTO setting (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );
  db.transaction(() => {
    for (const [field, def] of Object.entries(CONFIG_MAP)) {
      if (patch[field] === undefined) continue;
      stmt.run(def.key, String(patch[field]), now);
      changed.push(field);
    }
  })();
  return changed;
}

/**
 * 记一笔账：更新余额快照并追加流水，返回记账后的余额（毫积分）。
 * 在调用方的事务里调用时会成为 savepoint，和审计等写入一起提交。
 * @param {any} db
 * @param {{
 *   merchantId: number,
 *   type: string,
 *   amountMilli: number,
 *   garmentId?: number | null,
 *   deviceId?: number | null,
 *   sessionId?: string | null,
 *   seq?: number | null,
 *   durationMs?: number | null,
 *   note?: string,
 *   actorId?: number | null,
 *   now: number,
 *   occurredAt?: number | null,
 * }} entry
 */
export function appendEntry(
  db,
  { merchantId, type, amountMilli, garmentId = null, deviceId = null, sessionId = null, seq = null, durationMs = null, note = '', actorId = null, now, occurredAt = null },
) {
  return db.transaction(() => {
    const balance = db
      .prepare('UPDATE merchant SET balance_milli = balance_milli + ? WHERE account_id = ? RETURNING balance_milli')
      .pluck()
      .get(amountMilli, merchantId);
    if (balance === undefined) throw new HttpError(404, 'MERCHANT_NOT_FOUND', '商家不存在');
    const { lastInsertRowid: ledgerId } = db.prepare(
      `INSERT INTO point_ledger (merchant_id, type, amount_milli, balance_after_milli, garment_id, device_id,
                                 session_id, seq, duration_ms, note, actor_id, created_at, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(merchantId, type, amountMilli, balance, garmentId, deviceId, sessionId, seq, durationMs, note, actorId, now, occurredAt);
    return { balance, ledgerId };
  })();
}

/** 积分代付方：设了 points_payer_id 的商家由它付，否则自己付 */
export function pointsPayerId(db, merchantId) {
  const payer = db.prepare('SELECT points_payer_id FROM merchant WHERE account_id = ?').pluck().get(merchantId);
  return payer ?? merchantId;
}

/** 是否被别的商家代付积分（被代付商家的后台和设备一律不下发余额） */
export function isSponsored(db, merchantId) {
  return merchantId != null && pointsPayerId(db, merchantId) !== merchantId;
}

/** 设备范围：设备商家自己的服饰，或设备商家代付方、同屏商家的服饰；设备商家为空时不限（与 garments.js DEVICE_SCOPE_SQL 同口径） */
export function inDeviceScope(db, scopeMerchantId, garmentMerchantId) {
  if (scopeMerchantId == null || garmentMerchantId === scopeMerchantId) return true;
  if (pointsPayerId(db, scopeMerchantId) === garmentMerchantId) return true;
  const coDisplay = db.prepare('SELECT co_display_merchant_id FROM merchant WHERE account_id = ?').pluck().get(scopeMerchantId);
  return coDisplay != null && coDisplay === garmentMerchantId;
}

/** 试穿扣费落到谁名下：代付时 note 记「代付·<服饰商家品牌名>」，自己付时 note 为空（与旧行为一致） */
export function billingTarget(db, garmentMerchantId) {
  const payerId = pointsPayerId(db, garmentMerchantId);
  if (payerId === garmentMerchantId) return { merchantId: payerId, note: '' };
  const brand = db.prepare('SELECT brand_name FROM merchant WHERE account_id = ?').pluck().get(garmentMerchantId) ?? '';
  return { merchantId: payerId, note: `代付·${brand}` };
}

/**
 * 设备上报离屏时长，即时扣到服饰所属商家（有代付方时扣代付方），允许透支为负。
 * 幂等键 device_id + session_id + seq：已记过的计入 duplicates；服饰不存在（含已删除）计入 skipped。
 */
export function consumeSegments(db, { deviceId, sessionId, segments, now, scopeMerchantId = null }) {
  const { pointsPerMinute } = getPointsConfig(db);
  const seen = db.prepare('SELECT 1 FROM point_ledger WHERE device_id = ? AND session_id = ? AND seq = ?');
  const findGarment = db.prepare(
    `SELECT g.id, g.merchant_id
       FROM garment g
       JOIN account a ON a.id = g.merchant_id
      WHERE g.id = ? AND g.deleted_at IS NULL AND g.placement = 'display'
        AND g.status = 'ready' AND g.available_at <= ? AND a.status = 'approved'`,
  );
  return db.transaction(() => {
    const result = { accepted: 0, duplicates: 0, skipped: 0 };
    for (const s of segments) {
      if (seen.get(deviceId, sessionId, s.seq)) {
        result.duplicates += 1;
        continue;
      }
      const g = findGarment.get(s.garmentId, now);
      if (!g || !inDeviceScope(db, scopeMerchantId, g.merchant_id)) {
        result.skipped += 1;
        continue;
      }
      const target = billingTarget(db, g.merchant_id);
      appendEntry(db, {
        merchantId: target.merchantId,
        note: target.note,
        type: 'TRYON_CONSUME',
        amountMilli: 0 - costMilli(s.durationMs, pointsPerMinute),
        garmentId: g.id,
        deviceId,
        sessionId,
        seq: s.seq,
        durationMs: s.durationMs,
        occurredAt: Number.isInteger(s.occurredAt) && s.occurredAt >= now - 7 * 86400000 && s.occurredAt <= now + 300000 ? s.occurredAt : now,
        now,
      });
      result.accepted += 1;
    }
    return result;
  })();
}

/** 账号使用总时长 = 本商家所有 TRYON_CONSUME 的在屏时长之和，与扣费同口径 */
export function usageMs(db, merchantId) {
  return db
    .prepare("SELECT COALESCE(SUM(duration_ms), 0) FROM point_ledger WHERE merchant_id = ? AND type = 'TRYON_CONSUME'")
    .pluck()
    .get(merchantId);
}

/** 被代付商家想充值时的统一拒绝；文案不提代付方 */
export const pointsSponsoredError = () =>
  new HttpError(409, 'POINTS_SPONSORED', '试穿积分由平台统一结算，无需充值');

/** 自己服饰的试穿总时长，不论记在哪个商家的账上 */
export function usageMsByGarmentOwner(db, ownerId) {
  return db
    .prepare(
      `SELECT COALESCE(SUM(l.duration_ms), 0) FROM point_ledger l JOIN garment g ON g.id = l.garment_id
        WHERE g.merchant_id = ? AND l.type = 'TRYON_CONSUME'`,
    )
    .pluck()
    .get(ownerId);
}

/** 自己服饰的试穿消耗统计，结构同 consumptionSummary */
export function consumptionSummaryByGarmentOwner(db, ownerId, now) {
  return consumptionSummary(db, null, now, null, null, ownerId);
}

/**
 * 商家自己看的积分概况（不含 xmaxRatio）。
 * 被代付时只给自己服饰的消耗，不含余额、隐藏阈值、隐藏状态和低积分提醒。
 */
export function merchantPoints(db, merchantId, now = Date.now()) {
  if (isSponsored(db, merchantId)) {
    return {
      sponsored: true,
      balance: null,
      balanceMilli: null,
      usageMs: usageMsByGarmentOwner(db, merchantId),
      summary: consumptionSummaryByGarmentOwner(db, merchantId, now),
    };
  }
  const config = getPointsConfig(db);
  const balanceMilli = db.prepare('SELECT balance_milli FROM merchant WHERE account_id = ?').pluck().get(merchantId) ?? 0;
  return {
    sponsored: false,
    balance: toPoints(balanceMilli),
    balanceMilli,
    usageMs: usageMs(db, merchantId),
    hideThreshold: config.hideThreshold,
    hidden: isHidden(balanceMilli, config),
    ...pointsSnapshot(db, merchantId),
    summary: consumptionSummary(db, merchantId, now),
  };
}


/** 预警独立于设备服饰隐藏阈值；未绑定设备没有商家余额。 */
export function pointsSnapshot(db, merchantId) {
  const thresholdRow = db.prepare("SELECT value FROM setting WHERE key='low_points_warn_threshold'").get();
  const lowPointsWarnThreshold = parsePointNumber('low_points_warn_threshold', thresholdRow?.value, 0, 100000, false);
  const row = merchantId === null ? null : db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').get(merchantId);
  if (merchantId !== null && !row) throw new HttpError(404, 'MERCHANT_NOT_FOUND', '商家不存在');
  const balance = row ? toPoints(row.balance_milli) : null;
  return { balance, lowPointsWarnThreshold, lowPointsAlert: balance !== null && lowPointsWarnThreshold > 0 && balance <= lowPointsWarnThreshold };
}

/**
 * 总后台工作台的代付方余额提醒：只看至少有一个被代付商家的代付方。
 * 余额 < 展示阈值 → hidden（它和被代付商家的服饰已下架）；否则提醒线 > 0 且余额 ≤ 提醒线 → low；其余不列。
 */
export function sponsorBalanceAlerts(db) {
  const { hideThreshold } = getPointsConfig(db);
  const { lowPointsWarnThreshold } = pointsSnapshot(db, null);
  const payers = db
    .prepare(
      `SELECT p.account_id AS id, p.brand_name, p.balance_milli FROM merchant p
        WHERE EXISTS (SELECT 1 FROM merchant s WHERE s.points_payer_id = p.account_id)
        ORDER BY p.account_id`,
    )
    .all();
  const sponsoredOf = db.prepare('SELECT brand_name FROM merchant WHERE points_payer_id = ? ORDER BY account_id').pluck();
  const items = [];
  for (const p of payers) {
    const balance = toPoints(p.balance_milli);
    const level = p.balance_milli < toMilli(hideThreshold)
      ? 'hidden'
      : lowPointsWarnThreshold > 0 && balance <= lowPointsWarnThreshold ? 'low' : null;
    if (!level) continue;
    items.push({ id: p.id, brandName: p.brand_name, balance, level, lowPointsWarnThreshold, hideThreshold, sponsored: sponsoredOf.all(p.id) });
  }
  return items;
}

/** 设备看到的积分快照：设备商家被代付时不下发余额、不提醒，其余同 pointsSnapshot */
export function pointsSnapshotForDevice(db, deviceMerchantId) {
  const snapshot = pointsSnapshot(db, deviceMerchantId);
  if (!isSponsored(db, deviceMerchantId)) return snapshot;
  return { ...snapshot, balance: null, lowPointsAlert: false };
}
