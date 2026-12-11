-- Extend site_extras with admin-editable company name, company profile, and agency recruitment text for kiosk Contact Us
INSERT OR IGNORE INTO setting (key, value, updated_at) VALUES
  ('site_company_name', '', 0),
  ('site_company_intro', '我司主营包括AI接待终端、展厅讲解设备、服务设备、工程现场辅助记录设备、智能巡检与异常提醒设备，以及具有语音识别、图像识别能力的专业交互设备。我们会根据客户场所、使用对象、网络条件、安全要求和售后条件，确定合适的终端和能力组合。', 0),
  ('site_agency_text', '诚邀全国各地渠道伙伴、系统集成商与商业空间运营方合作，提供场景定制方案、软硬件交付部署及长期售后技术支持。', 0);
