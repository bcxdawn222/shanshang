CREATE TABLE device_performance (
  device_id INTEGER PRIMARY KEY REFERENCES device(id) ON DELETE CASCADE,
  snapshot TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  last_issue_snapshot TEXT,
  last_issue_at INTEGER
);
