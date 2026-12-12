// 按小时计费的利润：收入 = 扫码充值小时 × 结算单价（应结）+ 线下已收；成本 = 实际扣掉的小时 × 大模型成本价
// 收入按「卖出」算、成本按「用掉」算，两者有时间差：另给「还没用掉的时长」对应的成本（以后还要花的大模型钱）
import type { Db } from '../payments/types.ts';

export const DEFAULT_COST_FEN = 2000;
const COST_KEY = 'hourly_cost_fen';

export function costPriceFen(db: Db): number {
  const row = db.prepare<{ value: string }>('SELECT value FROM setting WHERE key = ?').get(COST_KEY);
  const n = Number(row?.value);
  return Number.isSafeInteger(n) && n > 0 ? n : DEFAULT_COST_FEN;
}

export function setCostPriceFen(db: Db, fen: number, now: number): void {
  db.prepare(
    `INSERT INTO setting (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(COST_KEY, String(fen), now);
}

interface ProfitRow {
  merchant_id: number; brand_name: string | null; settle_price_fen: number | null;
  recharge_hours: number; offline_fen: number; used_paid: number; used_gift: number; used_demo: number;
}

export interface MerchantProfit {
  merchantId: number; brandName: string; settlePriceFen: number;
  rechargeHours: number; settleFen: number; offlineFen: number; revenueFen: number;
  usedPaid: number; usedGift: number; usedDemo: number; costFen: number; grossFen: number;
  /** 毛利 / 收入；没有收入时为 null */
  marginRate: number | null;
}

/** [from, to) 内按商家算收入、成本、毛利 */
export function profitBetween(db: Db, from: number, to: number, costFen: number) {
  const rows = db.prepare<ProfitRow>(
    `SELECT l.merchant_id, m.brand_name, m.settle_price_fen,
            COALESCE(SUM(CASE WHEN l.type = 'RECHARGE' THEN l.hours END), 0) AS recharge_hours,
            COALESCE(SUM(CASE WHEN l.type = 'ADJUST' AND l.source = 'offline' THEN l.amount_fen END), 0) AS offline_fen,
            COALESCE(SUM(CASE WHEN l.type = 'CONSUME' AND l.bucket = 'paid' THEN 1 END), 0) AS used_paid,
            COALESCE(SUM(CASE WHEN l.type = 'CONSUME' AND l.bucket = 'gift' THEN 1 END), 0) AS used_gift,
            COALESCE(SUM(CASE WHEN l.type = 'CONSUME' AND l.bucket = 'demo' THEN 1 END), 0) AS used_demo
       FROM hour_ledger l LEFT JOIN merchant m ON m.account_id = l.merchant_id
      WHERE l.created_at >= ? AND l.created_at < ? AND l.merchant_id IS NOT NULL
      GROUP BY l.merchant_id`,
  ).all(from, to);
  const merchants: MerchantProfit[] = rows.map(r => {
    const settlePriceFen = r.settle_price_fen ?? 2800;
    const settleFen = r.recharge_hours * settlePriceFen;
    const revenueFen = settleFen + r.offline_fen;
    const cost = (r.used_paid + r.used_gift + r.used_demo) * costFen;
    const grossFen = revenueFen - cost;
    return {
      merchantId: r.merchant_id, brandName: r.brand_name ?? '', settlePriceFen, rechargeHours: r.recharge_hours, settleFen,
      offlineFen: r.offline_fen, revenueFen, usedPaid: r.used_paid, usedGift: r.used_gift, usedDemo: r.used_demo,
      costFen: cost, grossFen, marginRate: revenueFen ? grossFen / revenueFen : null,
    };
  }).sort((a, b) => b.revenueFen - a.revenueFen || a.merchantId - b.merchantId);
  const sum = (key: 'settleFen' | 'offlineFen' | 'revenueFen' | 'costFen' | 'grossFen' | 'usedPaid' | 'usedGift' | 'usedDemo') =>
    merchants.reduce((s, m) => s + m[key], 0);
  const revenueFen = sum('revenueFen');
  const grossFen = sum('grossFen');
  const totals = {
    settleFen: sum('settleFen'), offlineFen: sum('offlineFen'), revenueFen, costFen: sum('costFen'), grossFen,
    marginRate: revenueFen ? grossFen / revenueFen : null,
    usedPaid: sum('usedPaid'), usedGift: sum('usedGift'), usedDemo: sum('usedDemo'),
    costPaidFen: sum('usedPaid') * costFen, costGiftFen: sum('usedGift') * costFen, costDemoFen: sum('usedDemo') * costFen,
  };
  return { merchants, totals };
}

/** 所有设备现在还剩多少小时（赠送 + 充值），以及以后用掉要花的大模型成本 */
export function remainingCost(db: Db, costFen: number) {
  const row = db.prepare<{ gift: number; paid: number }>(
    'SELECT COALESCE(SUM(gift_hours), 0) AS gift, COALESCE(SUM(paid_hours), 0) AS paid FROM device_hours WHERE merchant_id IS NOT NULL',
  ).get();
  const gift = row?.gift ?? 0;
  const paid = row?.paid ?? 0;
  return { giftHours: gift, paidHours: paid, costFen: (gift + paid) * costFen };
}
