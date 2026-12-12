import { HttpError } from './http.js';
import { BOOST_TRAIN_MINUTES, ownsFeature } from './merchantFeatures.ts';

/**
 * 国内新服饰训练等待（上传后多少分钟自动上架）。
 * 取值顺序：提速包（5–10 分钟）→ 商家覆盖（train_min/max_minutes 都有值）→ 平台默认（setting domestic_train_*）→ 50–70 分钟。
 * 海外版另走 overseas_train_*，不在这里。
 */
export const DOMESTIC_TRAIN_DEFAULT = Object.freeze({ min: 50, max: 70 });
export const TRAIN_MINUTES_RANGE = Object.freeze({ min: 1, max: 240 });
const KEYS = { min: 'domestic_train_min_minutes', max: 'domestic_train_max_minutes' };

const validMinutes = (v) => Number.isInteger(v) && v >= TRAIN_MINUTES_RANGE.min && v <= TRAIN_MINUTES_RANGE.max;

/** 平台默认（分钟）。库里缺失或不合法时回落到 50–70，保证上传不因配置坏掉而失败 */
export function domesticTrainSettings(db) {
  const read = db.prepare('SELECT value FROM setting WHERE key = ?').pluck();
  const min = Number(read.get(KEYS.min));
  const max = Number(read.get(KEYS.max));
  if (!validMinutes(min) || !validMinutes(max) || min > max) return { ...DOMESTIC_TRAIN_DEFAULT };
  return { min, max };
}

/** @returns {{ minMs: number, maxMs: number }} */
export function domesticTrainWindow(db, merchantId, now = Date.now()) {
  // 开通了「渲染训练时长提速包」：5–10 分钟，优先于商家单独设置和平台默认
  if (ownsFeature(db, merchantId, 'train_boost', now)) {
    return { minMs: BOOST_TRAIN_MINUTES.min * 60_000, maxMs: BOOST_TRAIN_MINUTES.max * 60_000 };
  }
  const own = db
    .prepare('SELECT train_min_minutes AS min, train_max_minutes AS max FROM merchant WHERE account_id = ?')
    .get(merchantId);
  const pick = own && validMinutes(own.min) && validMinutes(own.max) && own.min <= own.max ? own : domesticTrainSettings(db);
  return { minMs: pick.min * 60_000, maxMs: pick.max * 60_000 };
}

/**
 * 更新平台默认：只改传入的项，和另一项合起来校验最短 ≤ 最长；返回改动的字段名。
 * 在调用方事务里调用。
 */
export function updateDomesticTrainSettings(db, { domesticTrainMinMinutes, domesticTrainMaxMinutes }, now) {
  if (domesticTrainMinMinutes === undefined && domesticTrainMaxMinutes === undefined) return [];
  const current = domesticTrainSettings(db);
  const min = domesticTrainMinMinutes ?? current.min;
  const max = domesticTrainMaxMinutes ?? current.max;
  if (!validMinutes(min) || !validMinutes(max)) throw new HttpError(400, 'BAD_REQUEST', '训练等待为 1 到 240 分钟的整数');
  if (min > max) throw new HttpError(400, 'BAD_REQUEST', '训练等待最短时间不能大于最长时间');
  const stmt = db.prepare(
    `INSERT INTO setting (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );
  const changed = [];
  if (domesticTrainMinMinutes !== undefined) { stmt.run(KEYS.min, String(min), now); changed.push('domesticTrainMinMinutes'); }
  if (domesticTrainMaxMinutes !== undefined) { stmt.run(KEYS.max, String(max), now); changed.push('domesticTrainMaxMinutes'); }
  return changed;
}
