-- 角色体验广告浮窗素材：支持图片（jpg/png/webp）或视频（mp4/webm），文件在 media/ads/ 下
CREATE TABLE character_floating_ad (
  id          INTEGER PRIMARY KEY,
  type        TEXT    NOT NULL CHECK (type IN ('image', 'video')),
  name        TEXT    NOT NULL,
  storage_key TEXT    NOT NULL UNIQUE,
  size_bytes  INTEGER NOT NULL,
  seconds     INTEGER NOT NULL DEFAULT 8 CHECK (seconds BETWEEN 1 AND 120),
  sort        INTEGER NOT NULL DEFAULT 0,
  enabled     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_by  INTEGER REFERENCES account (id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX idx_character_floating_ad_order ON character_floating_ad (enabled, sort, id);
