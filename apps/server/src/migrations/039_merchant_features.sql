-- 增值服务：国内商家后台默认只留「上传服饰」，其他功能按商家开通（总后台线下收款后开通，可设到期日）
-- merchant_feature 一行 = 某商家开通了某项；expires_at 为 NULL 表示长期有效，过期即视为未开通
CREATE TABLE merchant_feature (
  merchant_id INTEGER NOT NULL REFERENCES merchant(account_id) ON DELETE CASCADE,
  feature     TEXT    NOT NULL CHECK (feature IN ('train_boost', 'stats_board', 'data_hosting', 'size_charts', 'devices', 'redeem', 'home')),
  expires_at  INTEGER,
  note        TEXT    NOT NULL DEFAULT '',
  actor_id    INTEGER REFERENCES account(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (merchant_id, feature)
);

-- 全站开关：on 时国内商家后台按开通情况收起功能；改成 off 立即恢复完整菜单（应急回退，不用重启）
INSERT OR IGNORE INTO setting (key, value, updated_at) VALUES ('merchant_feature_gate', 'on', 0);
