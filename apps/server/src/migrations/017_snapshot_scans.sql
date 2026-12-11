ALTER TABLE snapshot ADD COLUMN first_scanned_at INTEGER;
CREATE INDEX idx_snapshot_merchant_first_scan ON snapshot(merchant_id, first_scanned_at)
  WHERE first_scanned_at IS NOT NULL;
