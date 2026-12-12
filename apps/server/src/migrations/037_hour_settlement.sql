-- 按小时计费的月度结算单（spec/changes/hourly-channel-billing 第二期）
-- 每个商家每月一张：上月扫码充值小时 × 生成时的结算单价；线下已收不进账单（钱已经到平台）。
-- 次月 5 日生成，15 日（北京时间）当天结束前未确认到账算逾期。
-- status：unpaid 待付款 → paid 已到账 → invoiced 已开票；void 作废（只能从待付款作废，要填原因）
CREATE TABLE hour_settlement (
  id               INTEGER PRIMARY KEY,
  merchant_id      INTEGER NOT NULL REFERENCES merchant(account_id),
  month            TEXT    NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  recharge_hours   INTEGER NOT NULL CHECK (recharge_hours > 0),
  settle_price_fen INTEGER NOT NULL CHECK (settle_price_fen > 0),
  amount_fen       INTEGER NOT NULL CHECK (amount_fen > 0),
  due_at           INTEGER NOT NULL,
  status           TEXT    NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'paid', 'invoiced', 'void')),
  paid_at          INTEGER,
  paid_note        TEXT    NOT NULL DEFAULT '',
  invoiced_at      INTEGER,
  invoice_no       TEXT    NOT NULL DEFAULT '',
  void_note        TEXT    NOT NULL DEFAULT '',
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  UNIQUE (merchant_id, month)
);
CREATE INDEX hour_settlement_status ON hour_settlement (status, due_at);
