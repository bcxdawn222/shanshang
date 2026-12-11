CREATE TABLE recharge_package (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  amount_fen INTEGER NOT NULL CHECK (amount_fen > 0),
  points_milli INTEGER NOT NULL CHECK (points_milli > 0),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1))
);
INSERT INTO recharge_package VALUES ('compute-1h', '1小时算力', 3900, 60000, 0);

CREATE TABLE recharge_order (
  order_no TEXT PRIMARY KEY,
  merchant_id INTEGER NOT NULL REFERENCES merchant(account_id),
  package_id TEXT NOT NULL,
  package_name TEXT NOT NULL,
  amount_fen INTEGER NOT NULL CHECK (amount_fen > 0),
  points_milli INTEGER NOT NULL CHECK (points_milli > 0),
  appid TEXT NOT NULL,
  mchid TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','closed')),
  payment_url TEXT,
  provider_transaction_id TEXT UNIQUE,
  ledger_id INTEGER UNIQUE REFERENCES point_ledger(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  paid_at INTEGER,
  next_check_at INTEGER NOT NULL,
  check_attempts INTEGER NOT NULL DEFAULT 0,
  last_error_code TEXT,
  CHECK (status != 'paid' OR (provider_transaction_id IS NOT NULL AND ledger_id IS NOT NULL AND paid_at IS NOT NULL))
);
CREATE INDEX idx_recharge_merchant ON recharge_order(merchant_id, created_at);
CREATE INDEX idx_recharge_pending ON recharge_order(status, next_check_at);

CREATE TABLE business_plan (
  id TEXT PRIMARY KEY,
  family TEXT NOT NULL CHECK (family IN ('park','standard')),
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  software_fee TEXT NOT NULL,
  device_fee TEXT NOT NULL,
  advertising_fee TEXT NOT NULL,
  scene_fee TEXT NOT NULL,
  slot_rule TEXT NOT NULL,
  gift_rule TEXT NOT NULL,
  gift_status TEXT NOT NULL DEFAULT 'draft' CHECK (gift_status IN ('draft','recorded')),
  note TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE merchant_plan (
  merchant_id INTEGER PRIMARY KEY REFERENCES merchant(account_id),
  plan_id TEXT NOT NULL REFERENCES business_plan(id),
  assigned_at INTEGER NOT NULL
);
INSERT INTO business_plan
 (id,family,name,software_fee,device_fee,advertising_fee,scene_fee,slot_rule,gift_rule,gift_status,note) VALUES
 ('park-display-self','park','展出·自行广告','799元/季','','388元/季','88元','8格','每月8小时','recorded',''),
 ('park-display-device','park','展出·设备广告','799元/季','','688元/季','88元','8格','每月8小时','recorded',''),
 ('park-union-month','park','联合体·月结','1199元/月','','','188元','15格','每月8小时','recorded',''),
 ('park-union-quarter','park','联合体·季结','3199元/季','','','','15格','赠10小时，周期未写','draft','赠送周期需确认'),
 ('park-exclusive-basic','park','独占·基本','6199元/季','8999元','每季1条','','50格','赠16小时，周期未写','draft','赠送周期需确认'),
 ('park-exclusive-custom','park','独占·定制','15888元/年','8999元','每季8条','','99格','返36小时算力现金，周期未写','draft','返还形式与周期需确认'),
 ('park-bulk','park','批发·5台起','6199元/季','8699元','','','50格','赠16小时，周期未写','draft','5台起；赠送周期需确认'),
 ('standard-month','standard','标准·月订阅','月结1099元/户/季','','388/888元/季','88元','18格','每月3小时','recorded','软件费用原文周期冲突，待确认'),
 ('standard-quarter','standard','标准·季订阅','2699元/季','','388/888元/季','88元','18格','每月6小时','recorded','广告档位需按实际业务确定'),
 ('pro-basic','standard','PRO·标准','6199元/季','8999元','每季3条','188元','满格，数量未写','每季16小时','recorded',''),
 ('pro-custom','standard','PRO·定制','15888元/年','8999元','每季3条','188元','满格，数量未写','66小时/年；另写返36小时','draft','同表数量冲突，暂不发放'),
 ('bulk-basic','standard','团购·标准','6199元/季','8699元','每季3条','188元','满格，数量未写','每季16小时','recorded',''),
 ('bulk-custom','standard','团购·定制','15888元/年','8699元','每季3条','188元','满格，数量未写','每年36小时','recorded','');
