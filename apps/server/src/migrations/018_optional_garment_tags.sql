-- 保留服饰及所有关联记录，只把三个标签列改为可空。
ALTER TABLE garment ADD COLUMN optional_set_type TEXT CHECK (optional_set_type IN ('suit', 'single'));
ALTER TABLE garment ADD COLUMN optional_category_id INTEGER REFERENCES dict_item(id);
ALTER TABLE garment ADD COLUMN optional_color_id INTEGER REFERENCES dict_item(id);
UPDATE garment SET optional_set_type=set_type, optional_category_id=category_id, optional_color_id=color_id;
ALTER TABLE garment DROP COLUMN set_type;
ALTER TABLE garment DROP COLUMN category_id;
ALTER TABLE garment DROP COLUMN color_id;
ALTER TABLE garment RENAME COLUMN optional_set_type TO set_type;
ALTER TABLE garment RENAME COLUMN optional_category_id TO category_id;
ALTER TABLE garment RENAME COLUMN optional_color_id TO color_id;
