# Tasks: body-posture-sizing

> deps omitted = sequential, follows the previous item; mark explicitly only for parallel / cross-branch gating
> owner appears for cross-stack collaboration (`shared` / `backend` / `frontend`)

- [x] 1. Contract & Database Migration
  - [x] 1.1 Finalize shared DTO types & validators in `packages/shared/src/consumer.ts` (align with `design.md ## Interfaces`)
  - [x] 1.2 Add `apps/server/src/migrations/029_body_posture_sizing.sql` (`裤装`/`半身裙` seed, `size_chart` rebuild, `size_chart_dim` + backfill, `size_category_rule` + defaults, `device.sizing_enabled` + `sizing_calibration_json`, `sizing_stat_daily` + `sizing_event_dedup`)
  - [x] 1.3 Write migration compatibility & foreign-key integrity tests in `apps/server/test/sizingEngine.test.js`

- [x] 2. Shared Body-Shape & Soft-Scoring Engine
  - [x] 2.1 Implement calibration height estimator, ANSUR II prior fusion, and clothing-thickness uncertainty model in `packages/shared/src/bodySizingEngine.ts`  owner: shared  deps: 1.1
  - [x] 2.2 Implement styling body-shape classifier (`H/X/A/O/V`, shoulder type, proportions, styling advice) and weighted soft-scoring size matcher (`body`/`garment` ease, unlinked refusal, child manual-height guard)  owner: shared  deps: 2.1
  - [x] 2.3 Add comprehensive unit tests covering cross-size, row gaps, ease conversion, outerwear confidence downgrade, and child mode  owner: shared  deps: 2.2

- [x] 3. Backend APIs, Merchant Isolation & Anonymous Stats
  - [x] 3.1 Refactor `apps/server/src/sizing/charts.ts` for normalized `size_chart_dim`, legacy 4-column write-through, `gender`/`fit`/`measurementKind`/`merchantId`, and category rules CRUD  owner: backend  deps: 1.1, 1.2
  - [x] 3.2 Extend `apps/server/src/routes/sizeCharts.ts` with admin category rules, merchant-isolated `/merchant/size-charts*` + garment linking, and upgraded `/device/size-charts` payload  owner: backend  deps: 3.1
  - [x] 3.3 Extend `apps/server/src/routes/admin.js` and `apps/server/src/routes/device.js` for `sizingEnabled` toggle, `/device/config` + heartbeat propagation, and PIN-protected `PUT/DELETE /device/sizing/calibration`  owner: backend  deps: 1.2
  - [x] 3.4 Implement `POST /api/device/sizing-events` (strict schema + dedup + `sizing_stat_daily` upsert) and `GET /api/{admin,merchant}/stats/sizing`  owner: backend  deps: 1.2
  - [x] 3.5 Add backend API & security isolation tests in `apps/server/test/sizingV2.test.js` (merchant cross-tenant 403/404, PIN lock, strict telemetry rejection, dedup)  owner: backend  deps: 3.2, 3.3, 3.4

- [x] 4. Device Kiosk Vision, Calibration & Try-On Linkage
  - [x] 4.1 Host Apache-2.0 `pose_landmarker_full.task` (+ `.gz`) in `apps/device/public/head-runtime/` and upgrade `bodyPose.worker.ts` for multi-frame median extraction, local extrema torso slicing, and automatic `lite` fallback  owner: frontend  deps: 1.1
  - [x] 4.2 Build volatile in-memory `sizingSession.ts` (auto-clear on idle/leave/pagehide) and maintenance PIN-protected `sizingCalibration.ts` wizard inside `deviceSettings.ts`  owner: frontend  deps: 1.1, 4.1
  - [x] 4.3 Redesign `apps/device/src/views/sizing.ts` & `sizing.css`: live guide/skeleton overlay, 1–2s front capture + optional side capture, 2–3 tap quick pickers, calibration height + uncalibrated fallback, styling recommendations + 1-tap try-on jump, and anonymous event dispatch  owner: frontend  deps: 2.2, 3.2, 3.3, 3.4, 4.2
  - [x] 4.4 Wire per-device `sizingEnabled` home entry in `home.js` (co-creation + buyout), heartbeat/config refresh in `config.js`, idle memory wipe in `idle.js`, and active session size badge in `tryon.js`  owner: frontend  deps: 4.3

- [x] 5. Admin & Merchant Size Chart, Device Switch & Stats UI
  - [x] 5.1 Extract reusable dynamic-dimension size chart editor (`apps/admin/src/components/sizing/`) supporting `body`/`garment`, `gender`, `fit`, and garment linking, and wire into `admin/SizeCharts.vue` and new `merchant/SizeCharts.vue` (`router.js` + `Shell.vue`)  owner: frontend  deps: 1.1, 3.2
  - [x] 5.2 Add admin category rule editor, per-device `sizingEnabled` toggle in `admin/Devices.vue`, and sizing distribution panels in `admin/Stats.vue` & `merchant/Stats.vue`  owner: frontend  deps: 3.2, 3.3, 3.4, 5.1

- [x] 6. Integration Verification & Pilot Readiness
  - [x] 6.1 Run full `manage.py test`, `typecheck` (server/admin/device), and `build` (admin/device)  deps: 2.3, 3.5, 4.4, 5.2
  - [x] 6.2 Add and run Playwright UI verification script covering device switch gating, calibration wizard, uncalibrated fallback, try-on size badge, idle memory clear, and merchant isolation  deps: 6.1
  - [x] 6.3 Prepare real-human 30–50 subject field validation sheet and pilot checklist (test devices only, default OFF globally)  deps: 6.2

- [x] 7. Addendum: Bilingual zh/en & Overseas Imperial Sizing
  - [x] 7.1 Add canonical metric/imperial unit conversion (`packages/shared/src/units.ts`), `sizeSystem` (`INTL/CN/US/EU/UK`) in `consumer.ts`, and full English copy in `bodySizingEngine.ts`  owner: shared
  - [x] 7.2 Add migration `030_i18n_imperial_sizing.sql` (`device.default_locale`, `device.default_unit`, `size_chart.size_system`) and wire Admin/Device/Heartbeat APIs + `apps/server/test/sizingI18n.test.js`  owner: backend
  - [x] 7.3 Implement device kiosk `i18n.ts`, top-right language switcher, idle auto-reset to device default locale/unit, full bilingual customer flows, and imperial (`ft'in"` / `lbs` / `in`) sizing & calibration UI  owner: frontend
  - [x] 7.4 Implement admin `i18n.ts`, Element Plus `el-config-provider` locale switching, `Shell.vue` toggle, per-device default locale/unit in `Devices.vue`, and `sizeSystem` + metric/imperial input toggle in `SizeChartManager.vue` & `SizingStatsPanel.vue`  owner: frontend
  - [x] 7.5 Re-run full tests (309/309), typechecks (4/4), builds (admin/device), and extended 12-screenshot Playwright verification (`scripts/ui-sizing-v2.mjs`)  deps: 7.1, 7.2, 7.3, 7.4
