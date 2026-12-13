ALTER TABLE merchant ADD COLUMN ui_mode TEXT NOT NULL DEFAULT 'domestic' CHECK (ui_mode IN ('domestic','overseas'));
ALTER TABLE garment ADD COLUMN confirm_mode TEXT NOT NULL DEFAULT 'auto' CHECK (confirm_mode IN ('auto','manual'));
ALTER TABLE garment ADD COLUMN train_mode TEXT NOT NULL DEFAULT 'standard' CHECK (train_mode IN ('standard','accelerated'));
ALTER TABLE garment ADD COLUMN confirmed_at INTEGER;
CREATE INDEX idx_garment_review_due ON garment(status, confirm_mode, available_at);
ALTER TABLE point_ledger ADD COLUMN occurred_at INTEGER;
ALTER TABLE recharge_package ADD COLUMN provider TEXT NOT NULL DEFAULT 'wechat' CHECK (provider IN ('wechat','overseas_gateway','factory_qr','mock'));
ALTER TABLE recharge_package ADD COLUMN currency TEXT NOT NULL DEFAULT 'CNY';
ALTER TABLE recharge_order ADD COLUMN provider TEXT NOT NULL DEFAULT 'wechat' CHECK (provider IN ('wechat','overseas_gateway','factory_qr','mock'));
ALTER TABLE recharge_order ADD COLUMN currency TEXT NOT NULL DEFAULT 'CNY';
ALTER TABLE recharge_order ADD COLUMN checkout_url TEXT;

CREATE TABLE training_boost_order (
  order_no TEXT PRIMARY KEY,
  merchant_id INTEGER NOT NULL REFERENCES merchant(account_id),
  provider TEXT NOT NULL CHECK (provider IN ('wechat','overseas_gateway','factory_qr','mock')),
  currency TEXT NOT NULL,
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0 OR provider = 'mock'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','closed')),
  payment_url TEXT,
  checkout_url TEXT,
  provider_transaction_id TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  paid_at INTEGER,
  last_error_code TEXT,
  CHECK (status != 'paid' OR (provider_transaction_id IS NOT NULL AND paid_at IS NOT NULL))
);
CREATE INDEX idx_boost_merchant ON training_boost_order(merchant_id, created_at);
CREATE INDEX idx_boost_pending ON training_boost_order(status, expires_at);
CREATE TABLE training_boost_order_item (
  order_no TEXT NOT NULL REFERENCES training_boost_order(order_no),
  garment_id INTEGER NOT NULL REFERENCES garment(id),
  applied_at INTEGER,
  skip_reason TEXT CHECK (skip_reason IS NULL OR skip_reason IN ('NOT_REVIEWING')),
  PRIMARY KEY (order_no, garment_id)
);
CREATE INDEX idx_boost_item_garment ON training_boost_order_item(garment_id);
INSERT OR IGNORE INTO setting (key,value,updated_at) VALUES
  ('garment_confirm_mode','auto',0),
  ('overseas_train_min_minutes','20',0),
  ('overseas_train_max_minutes','60',0),
  ('low_points_warn_threshold','350',0),
  ('fast_train_provider','unconfigured',0),
  ('fast_train_price_minor','',0),
  ('fast_train_currency','',0),
  ('fast_train_min_minutes','3',0),
  ('fast_train_max_minutes','5',0),
  ('fast_train_vendor_config','{}',0);
