-- 架构安全与账务加固：RT 能力租约、服务端权威试穿计费账本、充值长尾对账跟踪列

CREATE TABLE IF NOT EXISTS rt_capability (
  token_id TEXT PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES device(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK(scope IN ('tryon', 'character', 'test')),
  entitlement_type TEXT NOT NULL CHECK(entitlement_type IN ('tryon', 'character_order', 'test_access')),
  entitlement_id TEXT NOT NULL,
  model TEXT NOT NULL,
  ref_hash TEXT,
  upstream_session_id TEXT,
  sealed_token TEXT,
  max_deadline_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoke_reason TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rt_cap_entitlement ON rt_capability(entitlement_type, entitlement_id);
CREATE INDEX IF NOT EXISTS idx_rt_cap_device_active ON rt_capability(device_id, revoked_at, max_deadline_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_rt_cap_session ON rt_capability(upstream_session_id) WHERE upstream_session_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS tryon_billing_session (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES device(id) ON DELETE CASCADE,
  rt_session_id TEXT NOT NULL UNIQUE,
  token_id TEXT NOT NULL REFERENCES rt_capability(token_id),
  active_garment_id INTEGER REFERENCES garment(id),
  active_merchant_id INTEGER REFERENCES merchant(account_id),
  segment_started_at INTEGER,
  billed_ms INTEGER NOT NULL DEFAULT 0,
  segment_seq INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  last_heartbeat_at INTEGER NOT NULL,
  closed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_tryon_bill_open ON tryon_billing_session(closed_at, last_heartbeat_at);
CREATE INDEX IF NOT EXISTS idx_tryon_bill_device_time ON tryon_billing_session(device_id, started_at);

ALTER TABLE recharge_order ADD COLUMN stale_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE recharge_order ADD COLUMN last_reconcile_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_recharge_stale ON recharge_order(status, check_attempts, last_reconcile_at);
