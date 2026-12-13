CREATE TABLE size_chart (
  id INTEGER PRIMARY KEY, brand TEXT NOT NULL, category_id INTEGER NOT NULL REFERENCES dict_item(id),
  audience TEXT NOT NULL CHECK(audience IN ('adult','child')), measurement_kind TEXT NOT NULL DEFAULT 'body' CHECK(measurement_kind='body'),
  source_note TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE size_chart_row (
  id INTEGER PRIMARY KEY, chart_id INTEGER NOT NULL REFERENCES size_chart(id), label TEXT NOT NULL, sort INTEGER NOT NULL,
  height_min REAL, height_max REAL, chest_min REAL, chest_max REAL, waist_min REAL, waist_max REAL, hip_min REAL, hip_max REAL,
  UNIQUE(chart_id,label),
  CHECK ((height_min IS NULL AND height_max IS NULL) OR (height_min>0 AND height_max>=height_min)),
  CHECK ((chest_min IS NULL AND chest_max IS NULL) OR (chest_min>0 AND chest_max>=chest_min)),
  CHECK ((waist_min IS NULL AND waist_max IS NULL) OR (waist_min>0 AND waist_max>=waist_min)),
  CHECK ((hip_min IS NULL AND hip_max IS NULL) OR (hip_min>0 AND hip_max>=hip_min))
);
ALTER TABLE garment ADD COLUMN size_chart_id INTEGER REFERENCES size_chart(id);
CREATE TABLE online_style (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, image_path TEXT, target_url TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE character_asset (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL CHECK(category IN ('anime','future','cartoon')),
  image_path TEXT, xmax_url TEXT, source_note TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE device_content (
  device_id INTEGER NOT NULL REFERENCES device(id), kind TEXT NOT NULL CHECK(kind IN ('online','character')),
  content_id INTEGER NOT NULL, PRIMARY KEY(device_id,kind,content_id)
);
CREATE TABLE consumer_order (
  order_no TEXT PRIMARY KEY, device_id INTEGER NOT NULL REFERENCES device(id), request_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('online','character')), content_id INTEGER NOT NULL, title_snapshot TEXT NOT NULL,
  target_url_snapshot TEXT, reference_url_snapshot TEXT, prompt_snapshot TEXT, model_snapshot TEXT,
  amount_fen INTEGER NOT NULL DEFAULT 100 CHECK(amount_fen=100), currency TEXT NOT NULL DEFAULT 'CNY' CHECK(currency='CNY'),
  duration_seconds INTEGER CHECK(duration_seconds=20), appid TEXT NOT NULL, mchid TEXT NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'pending' CHECK(payment_status IN ('pending','paid','closed')),
  fulfillment_status TEXT NOT NULL DEFAULT 'unused' CHECK(fulfillment_status IN ('unused','connecting','active','completed','cancelled','failed')),
  payment_url TEXT, provider_transaction_id TEXT UNIQUE,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, paid_at INTEGER, use_expires_at INTEGER,
  pickup_token TEXT UNIQUE, claim_browser_hash TEXT, claimed_at INTEGER,
  next_check_at INTEGER NOT NULL, check_attempts INTEGER NOT NULL DEFAULT 0, last_error_code TEXT
);
CREATE UNIQUE INDEX consumer_request ON consumer_order(device_id,request_id);
CREATE INDEX consumer_device ON consumer_order(device_id,created_at);
CREATE INDEX consumer_due ON consumer_order(payment_status,next_check_at);
CREATE INDEX consumer_report ON consumer_order(kind,content_id,paid_at);
CREATE TABLE character_session (
  id INTEGER PRIMARY KEY, order_no TEXT NOT NULL UNIQUE REFERENCES consumer_order(order_no), character_id INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('connecting','active','ended','failed')), created_at INTEGER NOT NULL,
  prepare_deadline_at INTEGER NOT NULL, started_at INTEGER, deadline_at INTEGER, last_heartbeat_at INTEGER NOT NULL,
  ended_at INTEGER, end_reason TEXT
);
CREATE INDEX character_prepare ON character_session(state,prepare_deadline_at);
CREATE INDEX character_deadline ON character_session(state,deadline_at);
CREATE TABLE consumer_refund (
  refund_no TEXT PRIMARY KEY, order_no TEXT NOT NULL UNIQUE REFERENCES consumer_order(order_no),
  amount_fen INTEGER NOT NULL DEFAULT 100 CHECK(amount_fen=100), reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('requested','processing','success','attention')),
  provider_refund_id TEXT UNIQUE, created_at INTEGER NOT NULL, succeeded_at INTEGER,
  next_check_at INTEGER NOT NULL, check_attempts INTEGER NOT NULL DEFAULT 0, last_error_code TEXT
);
CREATE INDEX refund_due ON consumer_refund(status,next_check_at);
CREATE TABLE consumer_event (
  id INTEGER PRIMARY KEY, order_no TEXT NOT NULL REFERENCES consumer_order(order_no),
  kind TEXT NOT NULL CHECK(kind IN ('paid','redirect','character_started','character_completed','character_failed','refund_succeeded')),
  occurred_at INTEGER NOT NULL, reason_code TEXT, UNIQUE(order_no,kind)
);
CREATE INDEX consumer_event_date ON consumer_event(occurred_at,kind);
