-- 安全事件、IP 规则、代理用量与设备出口观察。
ALTER TABLE device ADD COLUMN last_seen_ip TEXT;
ALTER TABLE device ADD COLUMN rt_epoch INTEGER NOT NULL DEFAULT 0 CHECK (rt_epoch >= 0);
ALTER TABLE device ADD COLUMN hw_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_device_active_ip
  ON device (last_seen_at, last_seen_ip)
  WHERE status = 'bound' AND last_seen_ip IS NOT NULL;

CREATE TABLE security_event (
  id INTEGER PRIMARY KEY,
  bucket_at INTEGER NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('D', 'S', 'A')),
  signal TEXT NOT NULL CHECK (length(signal) BETWEEN 3 AND 32),
  score INTEGER NOT NULL DEFAULT 0 CHECK (score >= 0),
  ip TEXT NOT NULL CHECK (length(ip) BETWEEN 2 AND 45),
  device_key INTEGER NOT NULL DEFAULT 0,
  account_id INTEGER,
  path_group TEXT NOT NULL CHECK (path_group IN ('C', 'H', 'E', 'D', 'M', 'P')),
  method TEXT NOT NULL DEFAULT '' CHECK (length(method) <= 8),
  path TEXT NOT NULL DEFAULT '' CHECK (length(path) <= 200 AND instr(path, '?') = 0),
  ua TEXT NOT NULL DEFAULT '' CHECK (length(ua) <= 160),
  action TEXT NOT NULL CHECK (action IN
    ('logged', 'rejected', 'limited', 'degraded', 'blocked', 'would_block', 'skipped_allow', 'skipped_protected')),
  count INTEGER NOT NULL DEFAULT 1 CHECK (count >= 1),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  CHECK (instr(note, 'rt1.') = 0 AND instr(note, 'Bearer') = 0 AND instr(note, 'rtref1:') = 0),
  CHECK (instr(path, 'rt1.') = 0 AND instr(path, 'rtref1:') = 0),
  UNIQUE (bucket_at, signal, ip, device_key, path_group, action)
);
CREATE INDEX idx_security_event_time ON security_event (last_at DESC, id DESC);
CREATE INDEX idx_security_event_ip ON security_event (ip, last_at DESC);
CREATE INDEX idx_security_event_device ON security_event (device_key, last_at DESC) WHERE device_key > 0;
CREATE INDEX idx_security_event_signal ON security_event (signal, last_at DESC);
CREATE INDEX idx_security_event_purge ON security_event (level, last_at);

CREATE TABLE ip_rule (
  id INTEGER PRIMARY KEY,
  cidr TEXT NOT NULL CHECK (length(cidr) BETWEEN 9 AND 49),
  kind TEXT NOT NULL CHECK (kind IN ('block', 'allow')),
  source TEXT NOT NULL CHECK (source IN ('auto', 'manual')),
  reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
  signal TEXT,
  hits INTEGER NOT NULL DEFAULT 0 CHECK (hits >= 0),
  strikes INTEGER NOT NULL DEFAULT 0 CHECK (strikes >= 0),
  expires_at INTEGER,
  created_by INTEGER REFERENCES account (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (source = 'manual' OR (expires_at IS NOT NULL AND kind = 'block')),
  UNIQUE (cidr, kind)
);
CREATE INDEX idx_ip_rule_active ON ip_rule (kind, expires_at);

CREATE TABLE rt_session_usage (
  device_id INTEGER NOT NULL,
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 128),
  scope TEXT NOT NULL CHECK (scope IN ('tryon', 'character', 'test')),
  model TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 64),
  first_seen_at INTEGER NOT NULL,
  last_heartbeat_at INTEGER NOT NULL,
  heartbeats INTEGER NOT NULL DEFAULT 0 CHECK (heartbeats >= 0),
  closed_at INTEGER,
  PRIMARY KEY (device_id, session_id)
);
CREATE INDEX idx_rt_usage_device_time ON rt_session_usage (device_id, first_seen_at);
CREATE INDEX idx_rt_usage_purge ON rt_session_usage (first_seen_at);
CREATE INDEX IF NOT EXISTS idx_garment_xmax_url
  ON garment (xmax_url) WHERE xmax_url IS NOT NULL AND deleted_at IS NULL;
INSERT OR IGNORE INTO setting (key, value, updated_at) VALUES ('security_mode', 'observe', 0);
