# Screenshot Evidence Map: body-posture-sizing

Captured by `scripts/ui-sizing-v2.mjs` against production Vite builds (`apps/device/dist` and `apps/admin/dist`) with Chromium headless Playwright.

| Screen | Viewport | Spec Ref | File | Verified State |
|---|---|---|---|---|
| Device Home (ZH, Sizing Enabled) | 1080x1920 | R-10, R-13, I18N | `screens/home-sizing-enabled-1080.png` | `体型尺码` tile appears when `sizing.enabled = true`, top-right `EN` switch aligned with brand logo (hidden and zero algorithm preload verified when `false`) |
| Device Home (EN) | 1080x1920 | I18N | `screens/home-en-1080.png` | One-tap switch renders English kiosk home (`Style Studio`, `Featured Try-On`, `Men's`, `Women's`, `Kids`, `Body & Size`) with `中文` switch button |
| Device Maintenance Calibration Modal | 1080x1920 | R-11, I18N | `screens/calibration-modal-1080.png` | Accessible only after 5-tap maintenance PIN verification; shows known-height stepper, quick chips, unit toggle, and dark camera preview container |
| Kiosk Adult Styling & Sizing (ZH, Metric) | 1080x1920 | R-1–R-6, R-8 | `screens/sizing-adult-1080.png` | Auto-degrades to quick height chips without blocking; renders styling shape card (`A 型 · 梨形身形`), garment-ease size card (`US M (备选 US S)`), unlinked garment refusal, and privacy footer |
| Kiosk Adult Styling & Sizing (EN, Imperial) | 1080x1920 | I18N, Imperial | `screens/sizing-adult-en-imperial-1080.png` | Displays `EN` + `ft·in·lbs` switches, `-1 in / 5'5" / +1 in`, `5'1"–5'9"` chips, `100–165+ lbs` weight chips, English `A-Shape · Pear` styling advice, and `US M (Alt. US S)` recommendation |
| Kiosk Child Protection Mode | 1080x1920 | R-7 | `screens/sizing-child-1080.png` | Hides adult quick options, camera capture buttons, adult styling card, and adult garment recommendations; manual height chip (`130cm`) matches child chart (`130`, `高置信度`) |
| Live Try-On Active Session Size Badge | 1080x1920 | R-10, R-12 | `screens/tryon-size-badge-1080.png` | 1-tap jump carries volatile memory recommendation badge; cleared on `pagehide` with zero `localStorage`/`sessionStorage` persistence |
| Admin Devices (ZH) | 1440x900 | R-10, R-13, I18N | `screens/admin-devices-1440.png` | Shows per-device `体型尺码` toggle and `默认语言 / 单位` column in Admin Devices table |
| Admin Devices (EN) | 1440x900 | I18N | `screens/admin-devices-en-1440.png` | English Admin Console sidebar, header `中文` toggle, `Body Sizing: On`, `Locale / Units: EN · Imperial`, `Health: No Data` |
| Merchant Brand Size Charts (ZH) | 1440x900 | R-8, R-9 | `screens/merchant-size-charts-1440.png` | Displays merchant-owned editable chart (`US` size system, `成衣平铺`) and platform read-only chart (`平台公用`) |
| Merchant Size Chart Editor (EN, Imperial) | 1440x900 | I18N, Imperial | `screens/merchant-chart-editor-en-imperial-1440.png` | Elevated dark modal showing `Size System: US (United States)`, `Input & Preview Units: Imperial (in / lbs)`, and inch bounds (`Height in`, `Chest in`, `Waist in`, `Shoulder in`) auto-converted from canonical cm/kg |
| Merchant Anonymous Sizing Stats | 1440x900 | R-12 | `screens/merchant-sizing-stats-1440.png` | Displays anonymous session KPIs, size tags, confidence distribution, and styling body-shape tags with zero raw cm or images |
| Kiosk Contact Us (ZH) | 1080x1920 | Contact Us | `screens/contact-us-zh-1080.png` | Co-creation kiosk Contact Us page showing cropped QR code, admin-configured company name, phone, address, company profile + 6 capability tags, and agent recruitment with 3 pillars |
| Kiosk Contact Us (EN) | 1080x1920 | Contact Us, I18N | `screens/contact-us-en-1080.png` | English Contact Us page showing `+86` international phone format, English company profile, capability tags, and Partner With Us pillars |
| Admin Site Extras | 1440x900 | Contact Us | `screens/admin-site-extras-1440.png` | Admin form editing company name, contact phone, address, company profile, agency text, and WeChat QR upload |
