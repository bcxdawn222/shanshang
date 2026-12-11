# Design: body-posture-sizing

## Architecture

```text
═══ Layer 1: Local Kiosk Vision & Session Memory (Device Browser — Raw Frames Never Leave) ═══
  [ Camera Stream ] ──video frames──▶ [ Pose Worker (MediaPipe full/lite) ]
                                                    │
                    ┌───① live guide / multi-frame landmarks & mask───┘
                    ▼
  [ Sizing View + Guide Canvas ] ──② calibrate(2s)──▶ [ Maintenance Calibration Wizard ]
                    │
         ③ quick picks + visual ratios
                    ▼
  [ Shared Sizing Engine (packages/shared) ] ──④ size + body shape + garment picks──▶ [ Session Memory ]
                    │                                                                         │
                    │                                              ⑤ jump with size badge     │ (auto-clear on idle/leave)
                    │                                                                         ▼
                    │                                                                  [ Try-On View ]
════════════════════╪══════════════════════ Privacy Boundary (No Photos / No Raw cm Cross) ══╪═════════════
                    │                                                                         │
                    ▼ ⑥ anonymous aggregate event / calibration save                         │ ⑦ fetch charts & config
═══ Layer 2: Backend API & Persistence (apps/server — Fastify + SQLite) ═════════════════════▼═════════════
  [ Device Sizing & Config Routes ] ──▶ [ SQLite: device / size_chart* / sizing_stat_daily ]
                                                    ▲
                                                    │ ⑧ CRUD / device toggle / stats query
═══ Layer 3: Operations & Merchant Console (apps/admin — Vue 3) ═══════════════════════════════════════════
  [ Admin Console (All Charts, Rules, Device Toggle, Stats) ]   [ Merchant Console (Own Charts & Stats) ]
```

Legend:
- Privacy Boundary: 原始视频帧、分割掩码与顾客个人厘米估算值严格留在 Layer 1 设备内存，永不写入 `localStorage`、诊断队列或网络请求。
- Closed Loop: 顾客从首页进入 → 引导抓拍与快捷点选 → 本地计算体型与推荐码 → 推荐适配服饰一键进试穿 → 试穿页展示当前会话推荐码 → 结束或待机自动清空会话。

## Interfaces

### 1. Device Runtime Config & Heartbeat (Extend Existing)
- `GET /api/device/config` (Auth: Bearer device token, `requireBound`)
  - Output extension:
    ```json
    {
      "sizing": {
        "enabled": false,
        "calibration": {
          "version": 1,
          "referenceHeightCm": 170,
          "bodyHeightNorm": 0.72,
          "footYNorm": 0.91,
          "headYNorm": 0.19,
          "shoulderTiltDeg": 0.4,
          "frameWidth": 720,
          "frameHeight": 1280,
          "calibratedAt": 1796040000000
        }
      }
    }
    ```
  - Invariants: `calibration` is `null` when uncalibrated; `enabled` defaults to `false`.
- `POST /api/device/heartbeat` (Auth: Bearer device token)
  - Output extension: adds `sizingEnabled: boolean` so admin toggle takes effect on home screen within 10s.

### 2. Device Calibration Persistence (Maintenance-Protected)
- `PUT /api/device/sizing/calibration` (Auth: Bearer device token + `requireBound`)
  - Input:
    ```json
    {
      "pin": "886629",
      "referenceHeightCm": 170,
      "bodyHeightNorm": 0.72,
      "footYNorm": 0.91,
      "headYNorm": 0.19,
      "shoulderTiltDeg": 0.4,
      "frameWidth": 720,
      "frameHeight": 1280
    }
    ```
    Constraints: `pin` 6 digits verified via existing `verifyMaintenancePin` + `limiters.maintenancePin`; `referenceHeightCm` 100–220; `bodyHeightNorm` 0.35–0.92; `headYNorm` 0.01–0.45; `footYNorm` 0.55–0.99 (`footYNorm > headYNorm`); `shoulderTiltDeg` -15..15; `frameWidth`/`frameHeight` 160–4096.
  - Output: `{ ok: true, calibration: DeviceCalibration }`
  - Error codes: `400 BAD_REQUEST`, `403 INVALID_PIN`, `429 PIN_LOCKED`, `403 DEVICE_NOT_BOUND`.
- `DELETE /api/device/sizing/calibration` (Auth: Bearer device token + `requireBound`)
  - Input: `{ "pin": "886629" }`
  - Output: `{ ok: true, calibration: null }`
  - Invariants: calibration payload contains only normalized geometric ratios, zero image or PII data.

### 3. Admin Device Toggle (Extend Existing)
- `PATCH /api/admin/devices/:id` (Auth: admin)
  - Input extension: optional `sizingEnabled?: boolean`
  - Output: existing `{ device }` extended with `sizingEnabled: boolean` and `sizingCalibratedAt: number | null`.
  - Also returned in `GET /api/admin/devices`.

### 4. Size Charts, Category Rules & Garment Linking (Admin + Merchant + Device)
- Shared `SizeChartDto`:
  ```ts
  type SizeDimKey = 'height' | 'weight' | 'chest' | 'waist' | 'hip' | 'shoulder' | 'sleeve' | 'garment_length' | 'inseam' | 'outseam';
  type GarmentGroup = 'top' | 'outer' | 'bottom' | 'dress';
  type ChartGender = 'female' | 'male' | 'unisex';
  type GarmentFit = 'slim' | 'regular' | 'loose' | 'oversize';
  type MeasurementKind = 'body' | 'garment';
  interface SizeRowDto {
    label: string;
    dims: Partial<Record<SizeDimKey, { min: number; max: number }>>;
    // Legacy read-only mirror for compatibility during transition:
    height: { min: number; max: number } | null;
    chest: { min: number; max: number } | null;
    waist: { min: number; max: number } | null;
    hip: { min: number; max: number } | null;
  }
  interface SizeChartDto {
    id: number;
    merchantId: number | null;
    brand: string;
    categoryId: number;
    audience: 'adult' | 'child';
    gender: ChartGender;
    fit: GarmentFit;
    measurementKind: MeasurementKind;
    sourceNote: string;
    enabled: boolean;
    rows: SizeRowDto[];
    createdAt: number;
    updatedAt: number;
  }
  ```
- Admin routes (Auth: `requireAccount('admin')`):
  - `GET /api/admin/size-charts?page=&pageSize=&brand=&categoryId=` → `{ items: SizeChartDto[], total, page, pageSize }`
  - `POST /api/admin/size-charts` / `PUT /api/admin/size-charts/:id` → `201` / `200` `SizeChartDto`
  - `PATCH /api/admin/garments/:id/size-chart` → `{ ok: true }` (validates brand + category + gender compatibility + enabled)
  - `GET /api/admin/size-category-rules` → `{ items: CategoryRuleDto[] }`
  - `PUT /api/admin/size-category-rules/:categoryId` → `CategoryRuleDto` (validates `garmentGroup`, positive weights, bounded ease cm)
- Merchant routes (Auth: `requireAccount('merchant', { approved: true })`):
  - `GET /api/merchant/size-charts?page=&pageSize=` → lists only charts where `merchant_id = req.account.id` OR (`merchant_id IS NULL` AND `brand = merchant.brand_name`, marked `readOnly: true` when `merchant_id IS NULL`)
  - `POST /api/merchant/size-charts` / `PUT /api/merchant/size-charts/:id` → server forces `merchant_id = req.account.id` and `brand = merchant.brand_name`; `PUT` rejects editing another merchant's or platform chart with `403 FORBIDDEN` / `404 NOT_FOUND`
  - `PATCH /api/merchant/garments/:id/size-chart` → validates garment belongs to `req.account.id` AND chart is enabled + owned by merchant (or platform chart matching `merchant.brand_name`) + same `category_id`
  - Error codes: `400 BAD_REQUEST`, `400 SIZE_CHART_MISMATCH`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 SIZE_CHART_LINKED`.
- Device route (Auth: Bearer device token, `requireBound`):
  - `GET /api/device/size-charts` → `{ items: SizeChartDto[], rules: CategoryRuleDto[], garments: DeviceSizingGarmentDto[] }`
    - `DeviceSizingGarmentDto`: `{ id, title, gender, categoryId, categoryName, imagePath, xmaxUrl, sizeChartId }` (strictly filtered by `deviceGarments()`).

### 5. Anonymous Sizing Telemetry & Stats
- `POST /api/device/sizing-events` (Auth: Bearer device token, `requireBound`)
  - Input:
    ```json
    {
      "requestId": "uuid-v4",
      "categoryId": 2,
      "garmentId": 15,
      "recommendedLabel": "L",
      "alternateLabel": "XL",
      "confidence": "medium",
      "bodyShape": "H",
      "usedSideView": false,
      "manualAdjusted": true,
      "durationBucket": "fast"
    }
    ```
    Enums: `confidence: 'high' | 'medium' | 'low' | 'none'`; `bodyShape: 'H' | 'X' | 'A' | 'O' | 'V' | 'unknown'`; `durationBucket: 'fast' | 'normal' | 'slow'`.
  - Invariants: **strictly rejects any unknown fields** (`additionalProperties: false`); contains zero height/weight/cm numbers, zero landmarks, zero photos; idempotent by `(device_id, request_id)` window or bounded dedup table.
  - Output: `{ ok: true, counted: boolean }`
- `GET /api/admin/stats/sizing?from=&to=&merchantId=&deviceId=&categoryId=` & `GET /api/merchant/stats/sizing?from=&to=&categoryId=`
  - Output: `{ from, to, totalSessions, bySize: [{ categoryId, categoryName, label, count }], byConfidence: Record<string, number>, byBodyShape: Record<string, number> }` (merchant endpoint forces `merchantId = req.account.id`).

### 6. Shared Pure Engine (`packages/shared/src/bodySizingEngine.ts`)
- `estimateHeightFromCalibration(calibration, headYNorm, footYNorm, frameHeight)` → `{ heightCm, confidence }`
- `estimateBodyMeasurements(input: { heightCm, weightKg?, gender, clothingThickness, frontProfile?, sideProfile? })` → `{ measurements: Partial<Record<SizeDimKey, { value: number; sigma: number }>>, overallConfidence }`
- `classifyBodyShape(profile: FrontPoseMetrics)` → `{ shape: 'H'|'X'|'A'|'O'|'V', shoulderType: 'level'|'sloped'|'broad', torsoLegRatio, waistHipRatio, stylingAdvice: string[], recommendedCategories: GarmentGroup[] }`
- `matchGarmentSize(chart: SizeChartDto, rule: CategoryRuleDto, estimate, fitPreference: 'slim'|'regular'|'loose')` → `{ primary: string | null, alternate: string | null, confidence: 'high'|'medium'|'low'|'none', fitNotes: string[], score: number | null }`

## Data Model

Migration: `apps/server/src/migrations/029_body_posture_sizing.sql`

- `dict_item` (seed additive): insert `('category', '裤装', 9)` and `('category', '半身裙', 10)` via `INSERT OR IGNORE`.
- `device` (alter additive):
  - `sizing_enabled INTEGER NOT NULL DEFAULT 0 CHECK (sizing_enabled IN (0, 1))`
  - `sizing_calibration_json TEXT` (nullable JSON storing normalized `DeviceCalibration`)
- `size_chart` (recreate-copy-rename to relax `CHECK` cleanly in SQLite):
  - Keeps `id, brand, category_id, audience, source_note, enabled, created_at, updated_at`
  - Relaxes `measurement_kind TEXT NOT NULL DEFAULT 'body' CHECK (measurement_kind IN ('body', 'garment'))`
  - Adds `gender TEXT NOT NULL DEFAULT 'unisex' CHECK (gender IN ('female', 'male', 'unisex'))`
  - Adds `fit TEXT NOT NULL DEFAULT 'regular' CHECK (fit IN ('slim', 'regular', 'loose', 'oversize'))`
  - Adds `merchant_id INTEGER REFERENCES account(id) ON DELETE CASCADE` (nullable; `NULL` = platform-managed)
  - Index: `idx_size_chart_merchant_brand (merchant_id, brand, category_id)`
- `size_chart_dim` (new normalized dimension table):
  - `row_id INTEGER NOT NULL REFERENCES size_chart_row(id) ON DELETE CASCADE`
  - `dim TEXT NOT NULL CHECK (dim IN ('height','weight','chest','waist','hip','shoulder','sleeve','garment_length','inseam','outseam'))`
  - `min_val REAL NOT NULL CHECK (min_val > 0)`
  - `max_val REAL NOT NULL CHECK (max_val >= min_val)`
  - `PRIMARY KEY (row_id, dim)`
- `size_category_rule` (new category weighting & ease table):
  - `category_id INTEGER PRIMARY KEY REFERENCES dict_item(id)`
  - `garment_group TEXT NOT NULL CHECK (garment_group IN ('top', 'outer', 'bottom', 'dress'))`
  - `weights_json TEXT NOT NULL` (validated map of `SizeDimKey -> positive weight`)
  - `ease_json TEXT NOT NULL` (validated map of `GarmentFit -> Partial<Record<SizeDimKey, number>>` in cm)
  - Seeded for all 10 categories (`连衣裙`→`dress`, `T恤/衬衫/针织衫`→`top`, `外套/风衣/西装/羽绒服`→`outer`, `裤装/半身裙`→`bottom`).
- `sizing_stat_daily` + `sizing_event_dedup`:
  - `sizing_stat_daily (day TEXT, merchant_id INTEGER, device_id INTEGER, category_id INTEGER, size_label TEXT, confidence TEXT, body_shape TEXT, count INTEGER NOT NULL DEFAULT 0, manual_adjusted_count INTEGER NOT NULL DEFAULT 0, side_view_count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, merchant_id, device_id, category_id, size_label, confidence, body_shape))`
  - `sizing_event_dedup (device_id INTEGER NOT NULL, request_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (device_id, request_id))` (pruned older than 24h)
  - Ownership invariant: `merchant_id` is ALWAYS derived server-side from `garment.merchant_id` or `device.merchant_id`, never trusted from client payload.

## Key Decisions

### KD-1: Monocular RGB Fusion with ANSUR II Prior & Clothing-Thickness Uncertainty (DEC-2, DEC-4, DEC-5, DEC-14)
- Problem: On a single RGB kiosk camera, a customer standing in everyday outerwear creates 8–15 cm contour inflation and scale ambiguity; pure 2D mask slicing (existing `bodySizing.ts`) either forces 10+ seconds of awkward standing still or drifts 1–2 clothing sizes.
- Solution: Combine one-time staff height calibration (pixel-to-cm scale with automatic fallback to quick height tier picker) with multi-frame median front pose/mask slicing, then fuse visual widths with ANSUR II gender/height/weight linear regression priors weighted by inverse variance. Clothing thickness selection (`thin` / `regular` / `heavy_coat`) directly inflates visual uncertainty σ and applies empirical ease deduction, shifting weight toward statistical priors and downgrading confidence rather than outputting false precision. Optional side capture shrinks front-to-back depth σ to elevate confidence.
- Cost: Does not produce tailor-grade cm measurements under winter coats; requires a one-time 2-second store calibration or 2–3 quick taps on screen.
- Why not the alternatives: Doing nothing leaves the feature pulled offline due to poor accuracy and UX friction; cloud 3D SMPL/HMR violates zero-upload privacy, adds GPU cost, and hits non-commercial SMPL licensing; RGB-D depth hardware requires per-kiosk hardware procurement and native bridge maintenance (kept as a clean future adapter boundary, not Phase 1).

### KD-2: Normalized Dimension Table & Uncertainty-Weighted Soft-Scoring Match Engine (DEC-6, DEC-7, DEC-8)
- Problem: The existing 4-column `size_chart_row` and strict closed-interval `matchSize` return zero recommendation whenever chest and waist fall in adjacent sizes, when adjacent rows leave a 1 cm gap, or when a brand only supplies flat garment measurements; adding bottoms (`裤装`/`半身裙`) and shoulder/length dimensions would require endless schema column sprawl.
- Solution: Normalize row measurements into `size_chart_dim`, extend `size_chart` with `gender`, `fit`, `measurement_kind` (`body` / `garment`), and `merchant_id`, and configure category group weights and fit ease in `size_category_rule`. In `packages/shared`, convert garment charts to body equivalents via ease, compute weighted squared normalized distance outside `[min, max]` divided by dimension uncertainty σ, require ≥60% primary-weight coverage, and return primary + alternate size labels, tightness notes, and high/medium/low confidence. Unlinked garments still explicitly return no definitive size.
- Cost: Adds one normalized table, a SQLite table-rebuild migration for `size_chart`, and dynamic dimension columns in the admin/merchant UI.
- Why not the alternatives: Doing nothing leaves cross-size customers with blank recommendations and blocks bottoms/garment-flat charts; falling back to a generic Chinese size table when a brand chart is missing risks mis-sizing customers under brand names (explicitly rejected in DEC-7).

## Migration / Compatibility

- `029_body_posture_sizing.sql` runs inside a single SQLite transaction: preserves all existing `size_chart` rows (defaulting `gender='unisex'`, `fit='regular'`, `merchant_id=NULL`, `measurement_kind='body'`) and backfills all existing non-null `height/chest/waist/hip` columns from `size_chart_row` into `size_chart_dim`.
- Existing `size_chart_row` columns remain populated during write-through for one release cycle so read paths or backup rollbacks do not lose legacy data; `SizeRowDto` continues emitting `height/chest/waist/hip` alongside `dims`.
- `device.sizing_enabled` defaults to `0` on all existing devices; enabling requires explicit admin action per device, so deploying this change has zero user-visible impact on commercial stores until pilot devices pass real-human verification.
- Security gate (`apps/server/src/security/gate.ts`): `/api/device/sizing/*` falls cleanly under path group `D`, and `/api/merchant/size-charts*` / `/api/admin/size-category-rules*` fall under group `M` without changing `classifyPath` rules.
