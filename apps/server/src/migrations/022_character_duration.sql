-- 保留订单及关联记录，放宽原时长列的固定20秒约束。
ALTER TABLE consumer_order ADD COLUMN configurable_duration_seconds INTEGER
  CHECK (configurable_duration_seconds BETWEEN 1 AND 60);
UPDATE consumer_order SET configurable_duration_seconds=duration_seconds;
ALTER TABLE consumer_order DROP COLUMN duration_seconds;
ALTER TABLE consumer_order RENAME COLUMN configurable_duration_seconds TO duration_seconds;

ALTER TABLE consumer_test_access ADD COLUMN duration_seconds INTEGER
  CHECK (duration_seconds BETWEEN 1 AND 60);
UPDATE consumer_test_access SET duration_seconds=20 WHERE kind='character';
ALTER TABLE character_recording ADD COLUMN duration_seconds INTEGER NOT NULL DEFAULT 20
  CHECK (duration_seconds BETWEEN 1 AND 60);
