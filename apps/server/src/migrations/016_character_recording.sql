CREATE TABLE character_recording (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES device(id),
  session_id INTEGER UNIQUE REFERENCES character_session(id),
  test_access_id INTEGER UNIQUE REFERENCES consumer_test_access(id),
  token TEXT NOT NULL UNIQUE,
  storage_key TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  purged_at INTEGER,
  CHECK ((session_id IS NOT NULL) != (test_access_id IS NOT NULL))
);
CREATE INDEX character_recording_expiry ON character_recording(expires_at);
