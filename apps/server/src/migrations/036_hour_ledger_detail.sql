-- 按小时计费细化（spec/changes/hourly-channel-billing）：人工调整分四种，流水写明来源和收款信息
-- source：'' 为系统记账（新设备赠送、扫码充值、扣时长）和本迁移之前的人工调整
--   offline      线下收款充值：商家已把钱付给平台；加到充值时长，算「已收」，不算「应结」
--   compensation 补偿：加到赠送时长，不收钱，计入成本
--   promo        活动赠送：加到赠送时长，不收钱，单独统计
--   correction   纠错：可加可减，赠送或充值由操作人选
ALTER TABLE hour_ledger ADD COLUMN source TEXT NOT NULL DEFAULT ''
  CHECK (source IN ('', 'offline', 'compensation', 'promo', 'correction'));
-- 线下收款金额（分）、收款方式、凭证号；凭证号去重靠 order_no = 'offline:<凭证号>'
ALTER TABLE hour_ledger ADD COLUMN amount_fen INTEGER CHECK (amount_fen IS NULL OR amount_fen > 0);
ALTER TABLE hour_ledger ADD COLUMN pay_method TEXT NOT NULL DEFAULT '';
ALTER TABLE hour_ledger ADD COLUMN voucher_no TEXT NOT NULL DEFAULT '';

-- 使用明细按「扣时长」那一条逐小时展开
CREATE INDEX hour_ledger_consume ON hour_ledger (created_at, device_id) WHERE type = 'CONSUME';
