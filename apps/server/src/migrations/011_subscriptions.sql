CREATE TABLE merchant_subscription (
  id INTEGER PRIMARY KEY,
  merchant_id INTEGER NOT NULL REFERENCES account(id),
  amount_fen INTEGER NOT NULL CHECK(amount_fen BETWEEN 1 AND 100000000),
  cycle_months INTEGER NOT NULL CHECK(cycle_months IN (1,3,12)),
  start_day TEXT NOT NULL,
  end_day TEXT NOT NULL CHECK(end_day > start_day),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_subscription_merchant ON merchant_subscription(merchant_id, start_day);

-- 扩展事件类型时保留所有原始字段、编号及去重键。
CREATE TABLE event_next (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES device(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('brand_click','brand_dwell','tryon_start','tryon_end','ai_recommend','snapshot_create','garment_click','garment_impression')),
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
  view_key TEXT NOT NULL DEFAULT '',
  UNIQUE(device_id,session_id,seq)
);
INSERT INTO event_next
  (id,device_id,session_id,seq,type,ts,day,merchant_id,garment_id,garment_ids,snapshot_id,duration_ms,question_key,counted,created_at,source_key)
  SELECT id,device_id,session_id,seq,type,ts,day,merchant_id,garment_id,garment_ids,snapshot_id,duration_ms,question_key,counted,created_at,source_key
  FROM event;
DROP TABLE event;
ALTER TABLE event_next RENAME TO event;
CREATE INDEX idx_event_tryon ON event(device_id,session_id,garment_id,ts) WHERE type='tryon_start';
CREATE INDEX idx_event_day ON event(day);
CREATE INDEX idx_event_merchant_day ON event(merchant_id,day,type);
CREATE INDEX idx_event_view ON event(device_id,session_id,garment_id,view_key,type) WHERE view_key<>'';
INSERT INTO setting(key,value,updated_at)
  VALUES('garment_impression_since',CAST(strftime('%s','now') AS INTEGER)*1000,CAST(strftime('%s','now') AS INTEGER)*1000);
