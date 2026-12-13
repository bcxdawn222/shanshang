-- 训练包分三档 + 展示格位扩容（增值服务）
-- 原「渲染训练时长提速包」train_boost 改名为基础训练包 train_basic，已开通的照样保留（到期日、备注不变）
-- 新增 train_pro / train_max / slot_expand；SQLite 改不了 CHECK，只能重建表
CREATE TABLE merchant_feature_new (
  merchant_id INTEGER NOT NULL REFERENCES merchant(account_id) ON DELETE CASCADE,
  feature     TEXT    NOT NULL CHECK (feature IN ('train_basic', 'train_pro', 'train_max', 'slot_expand',
                                                  'stats_board', 'data_hosting', 'size_charts', 'devices', 'redeem', 'home')),
  expires_at  INTEGER,
  note        TEXT    NOT NULL DEFAULT '',
  actor_id    INTEGER REFERENCES account(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (merchant_id, feature)
);

INSERT INTO merchant_feature_new (merchant_id, feature, expires_at, note, actor_id, created_at, updated_at)
  SELECT merchant_id, CASE feature WHEN 'train_boost' THEN 'train_basic' ELSE feature END,
         expires_at, note, actor_id, created_at, updated_at
  FROM merchant_feature;

DROP TABLE merchant_feature;
ALTER TABLE merchant_feature_new RENAME TO merchant_feature;
