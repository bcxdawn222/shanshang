-- 按小时计费（spec/changes/hourly-channel-billing）：时长挂在设备上，赠送与充值分开记
-- 售价（分/小时），由商家自己设置；NULL 表示未设置，设备上不能充值
ALTER TABLE merchant ADD COLUMN hourly_price_fen INTEGER CHECK (hourly_price_fen IS NULL OR hourly_price_fen > 0);
-- 和我司的结算单价（分/小时），默认 28 元
ALTER TABLE merchant ADD COLUMN settle_price_fen INTEGER NOT NULL DEFAULT 2800 CHECK (settle_price_fen > 0);
-- 总后台手动暂停该商家的新充值；已有时长照常能用
ALTER TABLE merchant ADD COLUMN recharge_suspended INTEGER NOT NULL DEFAULT 0 CHECK (recharge_suspended IN (0, 1));
-- 该商家的设备同时显示另一个商家的服饰（汉邦设为平台演示商家）；按设备时长扣，不涉及代付
ALTER TABLE merchant ADD COLUMN co_display_merchant_id INTEGER REFERENCES merchant(account_id);
-- 演示机：不扣时长、不进结算，使用照样记流水（进大模型成本报表）
ALTER TABLE device ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1));

-- 每台设备的时长账户（快照，和流水同事务更新）
CREATE TABLE device_hours (
  device_id       INTEGER PRIMARY KEY REFERENCES device(id) ON DELETE CASCADE,
  merchant_id     INTEGER REFERENCES merchant(account_id),
  gift_hours      INTEGER NOT NULL DEFAULT 0 CHECK (gift_hours >= 0),
  paid_hours      INTEGER NOT NULL DEFAULT 0 CHECK (paid_hours >= 0),
  window_ends_at  INTEGER,
  gift_granted_at INTEGER,
  updated_at      INTEGER NOT NULL
);

-- 时长流水：只追加。每条 CONSUME = 用掉 1 小时；演示机 bucket='demo'、hours=0（余额不变，只为统计成本）
CREATE TABLE hour_ledger (
  id             INTEGER PRIMARY KEY,
  device_id      INTEGER NOT NULL REFERENCES device(id),
  merchant_id    INTEGER REFERENCES merchant(account_id),
  type           TEXT    NOT NULL CHECK (type IN ('GIFT', 'RECHARGE', 'CONSUME', 'ADJUST')),
  bucket         TEXT    NOT NULL CHECK (bucket IN ('gift', 'paid', 'demo')),
  hours          INTEGER NOT NULL,
  gift_after     INTEGER NOT NULL CHECK (gift_after >= 0),
  paid_after     INTEGER NOT NULL CHECK (paid_after >= 0),
  order_no       TEXT    UNIQUE,
  rt_session_id  TEXT,
  window_ends_at INTEGER,
  note           TEXT    NOT NULL DEFAULT '',
  actor_id       INTEGER REFERENCES account(id) ON DELETE SET NULL,
  created_at     INTEGER NOT NULL,
  CHECK (type != 'CONSUME' OR window_ends_at IS NOT NULL),
  CHECK (bucket != 'demo' OR (type = 'CONSUME' AND hours = 0))
);
CREATE INDEX hour_ledger_device ON hour_ledger (device_id, created_at);
CREATE INDEX hour_ledger_merchant ON hour_ledger (merchant_id, type, created_at);

-- 国内试穿计费开关：hourly 按设备小时；points 退回按积分（应急回退：改这一行即时生效，不用重启）
INSERT OR IGNORE INTO setting (key, value, updated_at) VALUES ('domestic_billing', 'hourly', 0);

-- 公司演示机（设备码 ZSBPFF2P，名称「公司」，商户「平台演示商家」）；库里没有这台时不影响
UPDATE device SET is_demo = 1 WHERE code = 'ZSBPFF2P';
