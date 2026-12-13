import { closeInvalidBoostOrders } from '../payments/boostInvalidation.ts';
import { HttpError } from './http.js';
import { MIME_BY_EXT } from './images.js';
import { getPointsConfig, toMilli } from './points.js';
import { uploadImage } from './xmax.js';
import { collectionKey, publishDue } from '../merchandising/catalog.ts';
import { encodeRtRef } from '../../../../packages/shared/src/rtCodec.ts';
import { effectiveSlotQuota } from './merchantFeatures.ts';

export const GENDERS = { female: '女', male: '男', kid: '童' };
export const SET_TYPES = { suit: '当季热卖套装', single: '上装单品' };

// 审核期：国内默认上传后随机 50~70 分钟自动上架（GAR-07）。实际取值见 lib/trainWindow.js（平台默认与商家覆盖均可调），这里只留默认值
export const REVIEW_DELAY_MIN_MS = 50 * 60_000;
export const REVIEW_DELAY_MAX_MS = 70 * 60_000;

/**
 * 代付方连接：pm/pa 是服饰商家的积分代付方（没有代付方时就是服饰商家自己），可见性看它的余额和账号状态
 */
export const PAYER_JOIN_SQL =
  'JOIN merchant pm ON pm.account_id = COALESCE(m.points_payer_id, m.account_id) JOIN account pa ON pa.id = pm.account_id';
const PAYER_LEFT_JOIN_SQL =
  'LEFT JOIN merchant pm ON pm.account_id = COALESCE(m.points_payer_id, m.account_id) LEFT JOIN account pa ON pa.id = pm.account_id';

/**
 * 设备范围：设备商家自己的服饰，加上设备商家代付方、同屏商家（co_display_merchant_id）的服饰。
 * 参数用 deviceScopeParams(设备商家)；设备商家为 null 时不限
 */
export const DEVICE_SCOPE_SQL =
  '(? IS NULL OR g.merchant_id = ? OR g.merchant_id = (SELECT points_payer_id FROM merchant WHERE account_id = ?)' +
  ' OR g.merchant_id = (SELECT co_display_merchant_id FROM merchant WHERE account_id = ?))';
export const deviceScopeParams = (merchantId) => [merchantId, merchantId, merchantId, merchantId];

/**
 * 设备商家按小时计费（全站开关 domestic_billing=hourly、站点非海外、设备商家是国内商家）：
 * 它的设备上服饰不再看积分余额。参数为 设备商家 ×1；与 deviceHours.ts 的 billingModeForDevice 同口径
 */
export const HOURLY_SCOPE_SQL =
  "((SELECT value FROM setting WHERE key = 'domestic_billing') = 'hourly'" +
  " AND COALESCE((SELECT value FROM setting WHERE key = 'admin_ui_mode'), 'domestic') != 'overseas'" +
  " AND (SELECT ui_mode FROM merchant WHERE account_id = ?) = 'domestic')";

/** 审核期已到、无人处理的服饰自动上架。列表接口查询前调用，不依赖定时任务 */
export function promoteDue(db, nowMs) {
  const hasDue = db
    .prepare("SELECT 1 FROM garment WHERE status = 'reviewing' AND confirm_mode = 'auto' AND available_at <= ? AND deleted_at IS NULL LIMIT 1")
    .get(nowMs);
  if (hasDue) {
    db.transaction(() => {
      db.prepare(
        `UPDATE garment SET status = 'ready', advance_review_requested_at = NULL, updated_at = ?
          WHERE status = 'reviewing' AND confirm_mode = 'auto' AND available_at <= ? AND deleted_at IS NULL`,
      ).run(nowMs, nowMs);
      closeInvalidBoostOrders(db);
    })();
  }
  publishDue(db, nowMs);
}

/**
 * 设备可见服饰（设备服饰清单、热门榜、短剧专题共用同一口径）：
 * 未删除、已上架、审核期已到、商家审核通过，且积分代付方已审核、余额不低于隐藏阈值。会先把到期的审核期服饰转上架。
 * 返回设备端视图数组，按商家、id 排序。
 * @param {number|null} merchantId 设备所属商家（范围含其代付方的服饰）
 */
export function deviceGarments(db, nowMs, merchantId = null) {
  promoteDue(db, nowMs);
  const dicts = loadDicts(db);
  const name = (id) => dicts.get(id)?.name ?? '';
  const rows = db
    .prepare(
      `SELECT g.*, m.brand_name, m.shop_location AS merchant_location
         FROM garment g
         JOIN account a ON a.id = g.merchant_id
         JOIN merchant m ON m.account_id = g.merchant_id
         ${PAYER_JOIN_SQL}
        WHERE g.deleted_at IS NULL AND g.placement = 'display' AND g.status = 'ready' AND g.available_at <= ? AND a.status = 'approved'
          AND (pm.balance_milli >= ? OR ${HOURLY_SCOPE_SQL}) AND pa.status = 'approved' AND ${DEVICE_SCOPE_SQL}
        ORDER BY (g.merchant_id = ?) DESC, g.merchant_id, g.id`,
    )
    .all(nowMs, toMilli(getPointsConfig(db).hideThreshold), merchantId, ...deviceScopeParams(merchantId), merchantId);
  return rows.map((g) => ({
    id: g.id,
    merchantId: g.merchant_id,
    brandName: g.brand_name,
    title: g.title,
    suitPriceFen: g.suit_price_fen,
    topPriceFen: g.top_price_fen,
    bottomPriceFen: g.bottom_price_fen,
    gender: g.gender,
    setType: g.set_type ?? '',
    collectionKey: collectionKey(g),
    category: name(g.category_id),
    color: name(g.color_id),
    scenes: JSON.parse(g.scene_ids).map(name).filter(Boolean),
    discountText: g.discount_text,
    shopLocation: g.shop_location || g.merchant_location,
    imagePath: `media/${g.image_key}`,
    tryonReferencePath: g.tryon_reference_key ? `media/${g.tryon_reference_key}` : null,
    renderRef: encodeRtRef(g.xmax_url),
  }));
}

/**
 * 单条服饰设备可见性核验（供参考图补传与 RT 代理共用，与 deviceGarments 保持一致）：
 * 仅允许展示区、已上架、审核期已到、商家启用、代付方启用且未低于隐藏阈值、在设备范围内的服饰通过。
 */
export function findVisibleDeviceGarment(db, nowMs, id, merchantId = null) {
  promoteDue(db, nowMs);
  const threshold = toMilli(getPointsConfig(db).hideThreshold);
  return db.prepare(
    `SELECT g.*
       FROM garment g
       JOIN account a ON a.id = g.merchant_id
       LEFT JOIN merchant m ON m.account_id = g.merchant_id
       ${PAYER_LEFT_JOIN_SQL}
      WHERE g.id = ? AND g.deleted_at IS NULL AND g.placement = 'display'
        AND g.status = 'ready' AND g.available_at <= ? AND a.status = 'approved'
        AND (m.account_id IS NULL OR ((pm.balance_milli >= ? OR ${HOURLY_SCOPE_SQL}) AND pa.status = 'approved'))
        AND ${DEVICE_SCOPE_SQL}`,
  ).get(id, nowMs, threshold, merchantId, ...deviceScopeParams(merchantId));
}

/** 查询 RT 代理转发的参考图地址归属的设备可见展示服饰（供权限核验与权威计费共用） */
export function findVisibleGarmentByRefUrl(db, nowMs, xmaxUrl, merchantId = null) {
  promoteDue(db, nowMs);
  const threshold = toMilli(getPointsConfig(db).hideThreshold);
  return db.prepare(
    `SELECT g.id, g.merchant_id
       FROM garment g
       JOIN account a ON a.id = g.merchant_id
       LEFT JOIN merchant m ON m.account_id = g.merchant_id
       ${PAYER_LEFT_JOIN_SQL}
      WHERE g.xmax_url = ? AND g.deleted_at IS NULL AND g.placement = 'display'
        AND g.status = 'ready' AND g.available_at <= ? AND a.status = 'approved'
        AND (m.account_id IS NULL OR ((pm.balance_milli >= ? OR ${HOURLY_SCOPE_SQL}) AND pa.status = 'approved'))
        AND ${DEVICE_SCOPE_SQL}
      ORDER BY g.id ASC
      LIMIT 1`,
  ).get(xmaxUrl, nowMs, threshold, merchantId, ...deviceScopeParams(merchantId)) ?? null;
}

/** 校验 RT 代理转发的参考图地址是否归属当前设备可见的在架展示服饰 */
export function isVisibleGarmentRefUrl(db, nowMs, xmaxUrl, merchantId = null) {
  return Boolean(findVisibleGarmentByRefUrl(db, nowMs, xmaxUrl, merchantId));
}

export function loadDicts(db) {
  const rows = db.prepare('SELECT id, kind, name, enabled, sort FROM dict_item ORDER BY kind, sort, id').all();
  return new Map(rows.map((r) => [r.id, r]));
}

/** 展示格位：quota 为实际格位（含训练包、扩容），base 为总后台设的格位 */
export function slotUsage(db, merchantId, now = Date.now()) {
  const { quota, base, tier, expand } = effectiveSlotQuota(db, merchantId, now);
  const used = db
    .prepare("SELECT COUNT(*) FROM garment WHERE merchant_id = ? AND deleted_at IS NULL AND placement = 'display'")
    .pluck()
    .get(merchantId);
  return { quota, used, base, tier, expand };
}

export function slotFullError() {
  return new HttpError(409, 'SLOT_FULL', '展示格位已用完，可开通训练包或格位扩容，或联系我们');
}

export function garmentView(g, dicts, nowMs, db) {
  const name = (id) => dicts.get(id)?.name ?? '';
  const sceneIds = JSON.parse(g.scene_ids);
  return {
    id: g.id,
    merchantId: g.merchant_id,
    title: g.title,
    suitPriceFen: g.suit_price_fen,
    topPriceFen: g.top_price_fen,
    bottomPriceFen: g.bottom_price_fen,
    gender: g.gender,
    setType: g.set_type ?? '',
    collectionKey: collectionKey(g),
    placement: g.placement,
    publishAt: g.publish_at,
    scheduleState: g.schedule_state,
    categoryId: g.category_id,
    category: name(g.category_id),
    colorId: g.color_id,
    color: name(g.color_id),
    sceneIds,
    sizeChartId: g.size_chart_id ?? null,
    scenes: sceneIds.map(name).filter(Boolean),
    discountText: g.discount_text,
    shopLocation: g.shop_location,
    imagePath: `media/${g.image_key}`,
    tryonReferencePath: g.tryon_reference_key ? `media/${g.tryon_reference_key}` : null,
    renderReady: Boolean(g.xmax_url),
    status: g.status,
    availableAt: g.available_at,
    confirmMode: g.confirm_mode,
    trainMode: g.train_mode,
    confirmedAt: g.confirmed_at,
    remainingSeconds: g.status === 'reviewing' ? Math.max(0, Math.ceil((g.available_at - nowMs) / 1000)) : 0,
    awaitingConfirm: g.status === 'reviewing' && g.confirm_mode === 'manual' && g.available_at <= nowMs,
    boostPending: Boolean(db.prepare(`SELECT 1 FROM training_boost_order o JOIN training_boost_order_item item ON item.order_no=o.order_no
      WHERE item.garment_id=? AND o.status='pending' LIMIT 1`).get(g.id)),
    offlineBy: g.offline_by,
    reviewNote: g.review_note,
    reviewedAt: g.reviewed_at,
    advanceReviewRequestedAt: g.advance_review_requested_at,
    createdAt: g.created_at,
  };
}

/** 校验上传表单（multipart 字段都是字符串）。字典项必须存在且启用 */
export function parseGarmentFields(dicts, f) {
  const bad = (message) => new HttpError(400, 'BAD_REQUEST', message);
  const text = (v) => (typeof v === 'string' ? v.trim() : '');

  const title = text(f.title);
  if (!title || title.length > 40) throw bad('请填写服饰名称（40 字以内）');
  if (!Object.hasOwn(GENDERS, f.gender)) throw bad('请选择性别');
  const setType = text(f.setType) || null;
  if (setType !== null && !Object.hasOwn(SET_TYPES, setType)) throw bad('请选择有效类型（当季热卖套装 / 上装单品）');

  const dictId = (value, kind, label) => {
    const id = Number(value);
    const item = Number.isInteger(id) ? dicts.get(id) : null;
    if (!item || item.kind !== kind || !item.enabled) throw bad(`请选择${label}`);
    return id;
  };
  const categoryId = text(f.categoryId) ? dictId(f.categoryId, 'category', '品类') : null;
  const colorId = text(f.colorId) ? dictId(f.colorId, 'color', '主色') : null;
  const sceneIds = [
    ...new Set(
      text(f.sceneIds)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ].map((v) => dictId(v, 'scene', '有效的场景标签'));
  if (sceneIds.length > 10) throw bad('场景标签最多 10 个');

  const discountText = text(f.discountText);
  if (discountText.length > 60) throw bad('折扣说明最多 60 字');
  const shopLocation = text(f.shopLocation);
  if (shopLocation.length > 60) throw bad('店铺位置最多 60 字');
  const price = key => {
    const value = text(f[key]);
    if (!value) return null;
    if (!/^(0|[1-9]\d{0,5})(\.\d{1,2})?$/.test(value)) throw bad('零售价须为 0～999999.99 元，最多两位小数');
    const [yuan, fen = ''] = value.split('.');
    return Number(yuan) * 100 + Number(fen.padEnd(2, '0'));
  };
  return { title, gender: f.gender, setType, categoryId, colorId, sceneIds, discountText, shopLocation,
    suitPriceFen: price('suitPrice'), topPriceFen: price('topPrice'), bottomPriceFen: price('bottomPrice') };
}

/** 原图转存到 Xmax；失败返回 null，不阻断上传（设备端会用官方 SDK 兜底上传） */
export async function tryXmaxUpload(ctx, buffer, mime, log) {
  try {
    return await uploadImage(ctx, buffer, mime);
  } catch (error) {
    log?.warn({ code: error.code }, 'xmax upload failed, device will fall back to sdk upload');
    return null;
  }
}

/** 给还没有 Xmax 地址的服饰补传一次（管理员审核通过时调用） */
export async function retryXmaxUpload(ctx, garment, log) {
  if (garment.xmax_url || ctx.closeSignal?.aborted) return garment.xmax_url;
  const key = garment.tryon_reference_key ?? garment.image_key;
  const ext = key.split('.').pop();
  let buffer;
  try {
    buffer = await ctx.storage.read(key);
  } catch (error) {
    log?.warn({ garmentId: garment.id, code: error.code }, 'tryon reference source unavailable during review');
    return null;
  }
  const url = await tryXmaxUpload(ctx, buffer, MIME_BY_EXT[ext], log);
  if (url && !ctx.closeSignal?.aborted && ctx.db.open) {
    try {
      const updated = ctx.db
        .prepare('UPDATE garment SET xmax_url = ? WHERE id = ? AND xmax_url IS NULL AND tryon_reference_key IS ?')
        .run(url, garment.id, garment.tryon_reference_key);
      if (updated.changes !== 1) {
        const latest = ctx.db.prepare('SELECT xmax_url FROM garment WHERE id = ? AND deleted_at IS NULL').get(garment.id);
        return latest?.xmax_url ?? null;
      }
    } catch (error) {
      log?.warn({ garmentId: garment.id, err: error }, 'xmax url writeback skipped');
    }
  }
  return url;
}
