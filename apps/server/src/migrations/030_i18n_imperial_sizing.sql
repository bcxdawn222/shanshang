-- Bilingual zh/en kiosk defaults + overseas imperial unit & size system support
ALTER TABLE device ADD COLUMN default_locale TEXT NOT NULL DEFAULT 'zh' CHECK (default_locale IN ('zh', 'en'));
ALTER TABLE device ADD COLUMN default_unit TEXT NOT NULL DEFAULT 'metric' CHECK (default_unit IN ('metric', 'imperial'));
ALTER TABLE size_chart ADD COLUMN size_system TEXT NOT NULL DEFAULT 'INTL' CHECK (size_system IN ('INTL', 'CN', 'US', 'EU', 'UK'));
