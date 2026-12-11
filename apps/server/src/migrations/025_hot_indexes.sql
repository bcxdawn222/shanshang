-- 025: 针对轮询、报表、列表与过期清理热路径补充复合索引与部分索引（纯索引迁移，不改表结构）

CREATE INDEX IF NOT EXISTS idx_consumer_order_unused
  ON consumer_order (use_expires_at)
  WHERE payment_status = 'paid' AND fulfillment_status = 'unused';

CREATE INDEX IF NOT EXISTS idx_consumer_order_created
  ON consumer_order (created_at DESC, order_no);

CREATE INDEX IF NOT EXISTS idx_consumer_refund_open_created
  ON consumer_refund (created_at)
  WHERE status != 'success';

CREATE INDEX IF NOT EXISTS idx_character_recording_purge
  ON character_recording (expires_at)
  WHERE purged_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_device_content_item
  ON device_content (kind, content_id, device_id);

CREATE INDEX IF NOT EXISTS idx_event_merchant_type_day
  ON event (merchant_id, type, day, counted, ts, garment_id, source_key);

CREATE INDEX IF NOT EXISTS idx_event_merchant_impression_views
  ON event (merchant_id, device_id, session_id, garment_id, view_key, day, ts)
  WHERE type = 'garment_impression' AND view_key <> '';

CREATE INDEX IF NOT EXISTS idx_event_click_view
  ON event (device_id, session_id, garment_id, view_key, merchant_id, ts)
  WHERE type = 'garment_click';

CREATE INDEX IF NOT EXISTS idx_ledger_merchant_id
  ON point_ledger (merchant_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_ledger_hot
  ON point_ledger (type, created_at, garment_id)
  WHERE garment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ledger_merchant_usage
  ON point_ledger (merchant_id, type, duration_ms, amount_milli);

CREATE INDEX IF NOT EXISTS idx_audit_action_id
  ON audit_log (action, id DESC);

CREATE INDEX IF NOT EXISTS idx_garment_display_ready
  ON garment (merchant_id, status, available_at, id)
  WHERE deleted_at IS NULL AND placement = 'display';

CREATE INDEX IF NOT EXISTS idx_garment_platform_display
  ON garment (status, merchant_id, available_at, id)
  WHERE deleted_at IS NULL AND placement = 'display';

CREATE INDEX IF NOT EXISTS idx_garment_size_chart
  ON garment (size_chart_id)
  WHERE size_chart_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_session_expires
  ON session (expires_at);

CREATE INDEX IF NOT EXISTS idx_character_session_open
  ON character_session (state)
  WHERE state IN ('connecting', 'active');
