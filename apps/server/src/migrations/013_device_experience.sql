CREATE TABLE character_asset_next (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('anime','future','cartoon','game','martial','funny')),
  image_path TEXT, xmax_url TEXT, source_note TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
INSERT INTO character_asset_next SELECT * FROM character_asset;
DROP TABLE character_asset;
ALTER TABLE character_asset_next RENAME TO character_asset;

CREATE TABLE consumer_test_access (
  id INTEGER PRIMARY KEY, device_id INTEGER NOT NULL REFERENCES device(id), request_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('online','character')), content_id INTEGER NOT NULL,
  title_snapshot TEXT NOT NULL, target_url_snapshot TEXT, reference_url_snapshot TEXT, prompt_snapshot TEXT, model_snapshot TEXT,
  state TEXT NOT NULL CHECK(state IN ('connecting','active','ended','failed')),
  created_at INTEGER NOT NULL, prepare_deadline_at INTEGER NOT NULL, started_at INTEGER, deadline_at INTEGER,
  last_heartbeat_at INTEGER NOT NULL, ended_at INTEGER, end_reason TEXT,
  UNIQUE(device_id,request_id)
);
CREATE INDEX consumer_test_pending ON consumer_test_access(state,deadline_at);
