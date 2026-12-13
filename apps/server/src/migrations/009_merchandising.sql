ALTER TABLE garment ADD COLUMN collection_key TEXT NOT NULL DEFAULT '';
ALTER TABLE garment ADD COLUMN placement TEXT NOT NULL DEFAULT 'display' CHECK (placement IN ('display','warehouse'));
ALTER TABLE garment ADD COLUMN publish_at INTEGER;
ALTER TABLE garment ADD COLUMN schedule_state TEXT NOT NULL DEFAULT 'none'
  CHECK (schedule_state IN ('none','pending','published','cancelled'));
CREATE INDEX idx_garment_schedule ON garment (schedule_state, publish_at);

CREATE TABLE coupon (
  id INTEGER PRIMARY KEY,
  merchant_id INTEGER NOT NULL REFERENCES account(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reduce','discount','experience')),
  amount_fen INTEGER NOT NULL DEFAULT 0,
  min_spend_fen INTEGER NOT NULL DEFAULT 0,
  discount INTEGER NOT NULL DEFAULT 100,
  total_count INTEGER NOT NULL,
  issued_count INTEGER NOT NULL DEFAULT 0,
  valid_days INTEGER NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  collection_key TEXT NOT NULL,
  weekdays TEXT NOT NULL,
  start_minute INTEGER NOT NULL,
  end_minute INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_coupon_merchant ON coupon(merchant_id, id);
CREATE TABLE coupon_claim (
  snapshot_id INTEGER PRIMARY KEY REFERENCES snapshot(id) ON DELETE CASCADE,
  coupon_id INTEGER NOT NULL REFERENCES coupon(id),
  expires_at INTEGER NOT NULL,
  order_fen INTEGER,
  discount_fen INTEGER
);
CREATE INDEX idx_coupon_claim_coupon ON coupon_claim(coupon_id);

-- 保留全部既有事件和去重约束，增加真实服饰点击事件与来源字段。
CREATE TABLE event_next (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES device(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('brand_click','brand_dwell','tryon_start','tryon_end','ai_recommend','snapshot_create','garment_click')),
  ts INTEGER NOT NULL,
  day TEXT NOT NULL,
  merchant_id INTEGER,
  garment_id INTEGER,
  garment_ids TEXT,
  snapshot_id INTEGER,
  duration_ms INTEGER,
  question_key TEXT,
  counted INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  source_key TEXT NOT NULL DEFAULT '',
  UNIQUE(device_id, session_id, seq)
);
INSERT INTO event_next
  (id,device_id,session_id,seq,type,ts,day,merchant_id,garment_id,garment_ids,snapshot_id,duration_ms,question_key,counted,created_at)
  SELECT id,device_id,session_id,seq,type,ts,day,merchant_id,garment_id,garment_ids,snapshot_id,duration_ms,question_key,counted,created_at FROM event;
DROP TABLE event;
ALTER TABLE event_next RENAME TO event;
CREATE INDEX idx_event_tryon ON event(device_id,session_id,garment_id,ts) WHERE type='tryon_start';
CREATE INDEX idx_event_day ON event(day);
CREATE INDEX idx_event_merchant_day ON event(merchant_id,day,type);
