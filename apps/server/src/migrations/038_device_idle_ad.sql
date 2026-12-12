-- 待机视频（没人操作时自动轮播）可在后台调：开关、等几秒开始放、音量
-- 四列都为 NULL 表示后台没设过，设备继续用本机设置；idle_ad_updated_at 是后台最后一次保存的时间，
-- 设备看到它变了才覆盖本机（谁后改听谁的：后台改了听后台，之后现场改了听现场）
ALTER TABLE device ADD COLUMN idle_ad_enabled INTEGER CHECK (idle_ad_enabled IS NULL OR idle_ad_enabled IN (0, 1));
ALTER TABLE device ADD COLUMN idle_ad_seconds INTEGER CHECK (idle_ad_seconds IS NULL OR idle_ad_seconds BETWEEN 1 AND 3600);
ALTER TABLE device ADD COLUMN idle_ad_volume INTEGER CHECK (idle_ad_volume IS NULL OR idle_ad_volume BETWEEN 0 AND 100);
ALTER TABLE device ADD COLUMN idle_ad_updated_at INTEGER;
-- 设备随心跳上报的当前实际设置（JSON）与变化时间，后台据此显示「设备当前」
ALTER TABLE device ADD COLUMN idle_ad_reported TEXT;
ALTER TABLE device ADD COLUMN idle_ad_reported_at INTEGER;
