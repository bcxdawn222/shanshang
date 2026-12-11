ALTER TABLE device ADD COLUMN merchant_id INTEGER REFERENCES merchant(account_id);
ALTER TABLE device ADD COLUMN shell_code TEXT;
CREATE INDEX idx_device_merchant ON device(merchant_id);
