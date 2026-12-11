-- 远程关机 / 重启与每日定时关机
-- power_off_at：北京时间 HH:MM，NULL 表示不定时关机；由设备按服务器时间自行判断，只在运行中跨过该时刻才触发
ALTER TABLE device ADD COLUMN power_off_at TEXT CHECK (power_off_at IS NULL OR power_off_at GLOB '[0-2][0-9]:[0-5][0-9]');

-- 远程电源指令：设备心跳时领取，执行前回报 executing；过期（expires_at）后不再下发
CREATE TABLE device_power_command (
  id TEXT PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES device(id),
  action TEXT NOT NULL CHECK (action IN ('shutdown','restart')),
  source TEXT NOT NULL CHECK (source IN ('admin','merchant','schedule')),
  actor_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','executing','failed','cancelled')),
  reason TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  delivered_at INTEGER,
  acked_at INTEGER
);
CREATE INDEX idx_device_power_command_device ON device_power_command(device_id, created_at DESC);
