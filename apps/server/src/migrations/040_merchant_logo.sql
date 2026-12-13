-- 商家自己的标志：商家后台左上角显示商家自己的标志和显示名称，不再显示平台的「S」和「闪裳Live」
-- 存 media 下的相对路径（如 merchant-logo/xxx.png）；NULL 表示没上传，只显示名称
ALTER TABLE merchant ADD COLUMN logo_key TEXT;
