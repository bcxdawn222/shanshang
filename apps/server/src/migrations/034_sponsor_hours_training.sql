-- 汉邦接入：积分代付方、商家训练等待覆盖、设备每日休眠时段、国内训练等待平台默认
-- points_payer_id：该商家服饰的试穿扣这个商家的积分、可见性看它的余额；NULL 表示自己付（与旧行为一致）
ALTER TABLE merchant ADD COLUMN points_payer_id INTEGER REFERENCES merchant(account_id);
-- 训练等待覆盖（分钟），两项都有值才生效；NULL 跟随平台 domestic_train_*
ALTER TABLE merchant ADD COLUMN train_min_minutes INTEGER CHECK (train_min_minutes IS NULL OR train_min_minutes BETWEEN 1 AND 240);
ALTER TABLE merchant ADD COLUMN train_max_minutes INTEGER CHECK (train_max_minutes IS NULL OR train_max_minutes BETWEEN 1 AND 240);
-- 每日休眠：北京时间 HH:MM，可跨午夜；两项同时为空或同时有值
ALTER TABLE device ADD COLUMN sleep_from TEXT CHECK (sleep_from IS NULL OR sleep_from GLOB '[0-2][0-9]:[0-5][0-9]');
ALTER TABLE device ADD COLUMN sleep_to TEXT CHECK (sleep_to IS NULL OR sleep_to GLOB '[0-2][0-9]:[0-5][0-9]');
INSERT OR IGNORE INTO setting (key, value, updated_at) VALUES
  ('domestic_train_min_minutes', '50', 0),
  ('domestic_train_max_minutes', '70', 0);
