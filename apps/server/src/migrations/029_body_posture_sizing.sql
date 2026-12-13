-- 体态体型识别与尺码推荐 V2：下装品类、多维尺码表、成衣松量规则、单机开关与标定、匿名尺码统计

-- 1. 补齐下装品类（裤装、半身裙）
INSERT OR IGNORE INTO dict_item (kind, name, enabled, sort) VALUES
  ('category', '裤装', 1, 9),
  ('category', '半身裙', 1, 10);

-- 2. 单台设备体型尺码灰度开关（默认关闭）与单机标定参数
ALTER TABLE device ADD COLUMN sizing_enabled INTEGER NOT NULL DEFAULT 0 CHECK (sizing_enabled IN (0, 1));
ALTER TABLE device ADD COLUMN sizing_calibration_json TEXT;

-- 3. 扩展 size_chart：放宽 measurement_kind 支持 body/garment，新增性别、版型、商家归属
ALTER TABLE size_chart ADD COLUMN measurement_kind_v2 TEXT NOT NULL DEFAULT 'body'
  CHECK (measurement_kind_v2 IN ('body', 'garment'));
UPDATE size_chart SET measurement_kind_v2 = measurement_kind;
ALTER TABLE size_chart DROP COLUMN measurement_kind;
ALTER TABLE size_chart RENAME COLUMN measurement_kind_v2 TO measurement_kind;

ALTER TABLE size_chart ADD COLUMN gender TEXT NOT NULL DEFAULT 'unisex'
  CHECK (gender IN ('female', 'male', 'unisex'));
ALTER TABLE size_chart ADD COLUMN fit TEXT NOT NULL DEFAULT 'regular'
  CHECK (fit IN ('slim', 'regular', 'loose', 'oversize'));
ALTER TABLE size_chart ADD COLUMN merchant_id INTEGER REFERENCES account(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_size_chart_merchant_brand ON size_chart (merchant_id, brand, category_id);

-- 4. 可扩展维度明细表，并回填历史 size_chart_row 四维数据
CREATE TABLE IF NOT EXISTS size_chart_dim (
  row_id  INTEGER NOT NULL REFERENCES size_chart_row(id) ON DELETE CASCADE,
  dim     TEXT    NOT NULL CHECK (dim IN (
            'height', 'weight', 'chest', 'waist', 'hip',
            'shoulder', 'sleeve', 'garment_length', 'inseam', 'outseam'
          )),
  min_val REAL    NOT NULL CHECK (min_val > 0),
  max_val REAL    NOT NULL CHECK (max_val >= min_val),
  PRIMARY KEY (row_id, dim)
);

INSERT OR IGNORE INTO size_chart_dim (row_id, dim, min_val, max_val)
SELECT id, 'height', height_min, height_max FROM size_chart_row WHERE height_min IS NOT NULL AND height_max IS NOT NULL;
INSERT OR IGNORE INTO size_chart_dim (row_id, dim, min_val, max_val)
SELECT id, 'chest', chest_min, chest_max FROM size_chart_row WHERE chest_min IS NOT NULL AND chest_max IS NOT NULL;
INSERT OR IGNORE INTO size_chart_dim (row_id, dim, min_val, max_val)
SELECT id, 'waist', waist_min, waist_max FROM size_chart_row WHERE waist_min IS NOT NULL AND waist_max IS NOT NULL;
INSERT OR IGNORE INTO size_chart_dim (row_id, dim, min_val, max_val)
SELECT id, 'hip', hip_min, hip_max FROM size_chart_row WHERE hip_min IS NOT NULL AND hip_max IS NOT NULL;

-- 5. 品类匹配权重与成衣版型松量规则表
CREATE TABLE IF NOT EXISTS size_category_rule (
  category_id   INTEGER PRIMARY KEY REFERENCES dict_item(id) ON DELETE CASCADE,
  garment_group TEXT    NOT NULL CHECK (garment_group IN ('top', 'outer', 'bottom', 'dress')),
  weights_json  TEXT    NOT NULL,
  ease_json     TEXT    NOT NULL,
  updated_at    INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO size_category_rule (category_id, garment_group, weights_json, ease_json, updated_at)
SELECT id, 'top',
  '{"chest":1,"shoulder":0.6,"waist":0.35,"height":0.3,"weight":0.25}',
  '{"slim":{"chest":4,"waist":4,"shoulder":1},"regular":{"chest":8,"waist":8,"shoulder":2},"loose":{"chest":14,"waist":14,"shoulder":4},"oversize":{"chest":20,"waist":20,"shoulder":7}}',
  0
FROM dict_item WHERE kind = 'category' AND name IN ('T恤', '衬衫', '针织衫');

INSERT OR IGNORE INTO size_category_rule (category_id, garment_group, weights_json, ease_json, updated_at)
SELECT id, 'outer',
  '{"chest":1,"shoulder":0.8,"height":0.4,"waist":0.25,"weight":0.25}',
  '{"slim":{"chest":8,"waist":8,"shoulder":2},"regular":{"chest":12,"waist":12,"shoulder":3},"loose":{"chest":18,"waist":18,"shoulder":5},"oversize":{"chest":24,"waist":24,"shoulder":8}}',
  0
FROM dict_item WHERE kind = 'category' AND name IN ('外套', '风衣', '西装', '羽绒服');

INSERT OR IGNORE INTO size_category_rule (category_id, garment_group, weights_json, ease_json, updated_at)
SELECT id, 'dress',
  '{"chest":0.85,"waist":0.85,"hip":0.7,"height":0.4,"shoulder":0.35,"weight":0.2}',
  '{"slim":{"chest":4,"waist":3,"hip":4,"shoulder":1},"regular":{"chest":7,"waist":6,"hip":7,"shoulder":2},"loose":{"chest":12,"waist":12,"hip":12,"shoulder":3},"oversize":{"chest":18,"waist":18,"hip":16,"shoulder":5}}',
  0
FROM dict_item WHERE kind = 'category' AND name = '连衣裙';

INSERT OR IGNORE INTO size_category_rule (category_id, garment_group, weights_json, ease_json, updated_at)
SELECT id, 'bottom',
  '{"waist":1,"hip":0.85,"height":0.4,"inseam":0.5,"outseam":0.45,"weight":0.25}',
  '{"slim":{"waist":2,"hip":4},"regular":{"waist":4,"hip":7},"loose":{"waist":6,"hip":12},"oversize":{"waist":8,"hip":16}}',
  0
FROM dict_item WHERE kind = 'category' AND name IN ('裤装', '半身裙');

-- 6. 完全匿名的门店尺码需求日汇总与幂等去重表（不含任何图像或原始厘米围度）
CREATE TABLE IF NOT EXISTS sizing_stat_daily (
  day                   TEXT    NOT NULL,
  merchant_id           INTEGER NOT NULL DEFAULT 0,
  device_id             INTEGER NOT NULL DEFAULT 0,
  category_id           INTEGER NOT NULL DEFAULT 0,
  size_label            TEXT    NOT NULL,
  confidence            TEXT    NOT NULL CHECK (confidence IN ('high', 'medium', 'low', 'none')),
  body_shape            TEXT    NOT NULL CHECK (body_shape IN ('H', 'X', 'A', 'O', 'V', 'unknown')),
  count                 INTEGER NOT NULL DEFAULT 0,
  manual_adjusted_count INTEGER NOT NULL DEFAULT 0,
  side_view_count       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, merchant_id, device_id, category_id, size_label, confidence, body_shape)
);

CREATE INDEX IF NOT EXISTS idx_sizing_stat_merchant_day ON sizing_stat_daily (merchant_id, day);
CREATE INDEX IF NOT EXISTS idx_sizing_stat_device_day ON sizing_stat_daily (device_id, day);

CREATE TABLE IF NOT EXISTS sizing_event_dedup (
  device_id  INTEGER NOT NULL,
  request_id TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, request_id)
);

CREATE INDEX IF NOT EXISTS idx_sizing_dedup_created ON sizing_event_dedup (created_at);
