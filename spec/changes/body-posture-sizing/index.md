# Index: body-posture-sizing

Requirement source: 用户 2026-11-30 原始需求消息 + `/grill-me` 12 轮设计访谈逐项确认回答 + 最终确认「可以」

## Requirements

- R-1: “对了，你要研究一下体态识别的玩意，他们那边有要求，就是摄像头采集人体数据，然后给出尺码推荐，看看github上有没有开源的” | source: 用户消息（2026-11-30）
- R-2: “升级闪裳Live广告机里的体型尺码功能，对外只承诺带置信度的推荐衣码和体型参考，不承诺厘米级精确量体” | source: `/grill-me` Q1 回答（2026-11-30）
- R-3: “零加硬件，先用现有普通 RGB 摄像头，在浏览器端升级算法并可选配合地面站位贴做一次性机位标定” | source: `/grill-me` Q2 回答（2026-11-30）
- R-4: “聚焦穿搭体型特征，输出肩型、腰臀比例、上下身比例和 H/X/A/O/V 身形分类，直接转化为版型和选款建议” | source: `/grill-me` Q3 回答（2026-11-30）
- R-5: “固定机位标定自动估身高并允许一键微调，配合 2 到 3 步触屏快捷点选性别、体重档和当前衣着厚薄，无需键盘打字” | source: `/grill-me` Q4 回答（2026-11-30）
- R-6: “默认单正面 1 到 2 秒多帧抓拍直接出尺码与体型结果，同时提供可选转身补拍侧面按钮以提升置信度” | source: `/grill-me` Q5 回答（2026-11-30）
- R-7: “首期覆盖成人男女的上衣、外套、连衣裙，并补齐裤装和半身裙品类，暂不对儿童做视觉量体，童装只支持手选身高查表” | source: `/grill-me` Q6 回答（2026-11-30）
- R-8: “同时支持净体身体尺码表和成衣平铺尺码表加版型松量换算；未关联品牌尺码表时明确提示暂不给确定码，不拿通用表冒充品牌尺码” | source: `/grill-me` Q7 回答（2026-11-30）
- R-9: “平台总后台可管理全部品牌尺码表，同时开放商家分后台维护和关联自己品牌的尺码表，服务端按商家隔离校验” | source: `/grill-me` Q8 回答（2026-11-30）
- R-10: “在设备首页恢复体型尺码独立入口并按单台设备开关控制，测完后除展示推荐码和体型标签外，直接推荐适配款式并支持一键跳转实时试穿，且在试穿页内也带出当前会话的推荐码提示” | source: `/grill-me` Q9 回答（2026-11-30）
- R-11: “在广告机维护设置里提供傻瓜式标定向导：店员输入自己已知身高并在地贴处站立 2 秒自动完成标定并按设备保存；未标定的设备自动降级为触屏快选身高档位，不阻断使用” | source: `/grill-me` Q10 回答（2026-11-30）
- R-12: “人体图像与具体围度绝不上传不落盘，仅在当前顾客会话内存保留且待机超时自动清空；服务端仅上报完全匿名的汇总埋点如设备、品类、推荐码和置信度档位，供后台查看门店尺码需求分布” | source: `/grill-me` Q11 回答（2026-11-30）
- R-13: “共创款与买断款都包含该能力，但线上默认关闭，通过总后台单台设备开关先在测试机灰度开放，完成实机与 30 到 50 人真人软尺加试穿对照达标后再对门店开放” | source: `/grill-me` Q12 回答（2026-11-30）

## Assets

- A-1: `apps/device/src/views/sizing.ts`、`apps/device/src/views/bodySizing.ts`、`apps/device/src/views/bodyPose.worker.ts`、`apps/device/src/views/sizing.css`、`apps/device/public/head-runtime/` | use: extend
  | impact: 现有验证版基于 `@mediapipe/tasks-vision` 的 `pose_landmarker_lite.task` 与 CPU `IMAGE` 模式；升级为多帧稳定抓拍、引导叠加层、固定机位标定与可选 `pose_landmarker_full.task` 本地托管（不请求外网 CDN），并保持帧在 Worker 内 `bitmap.close()` 不落盘。
- A-2: `packages/shared/src/consumer.ts`、`packages/shared/src/recommend.js` | use: extend / reuse
  | impact: `SizeChart` 与 `SizeRow` 共享契约升级为支持 `gender`、`fit`、`measurementKind: 'body' | 'garment'` 与可扩展维度映射；新的软打分匹配与体型分类纯函数放 `packages/shared`，供设备端与服务端单测共用。
- A-3: `apps/server/src/migrations/002_garments.sql`、`apps/server/src/migrations/012_consumer.sql`、`apps/server/src/sizing/charts.ts`、`apps/server/src/routes/sizeCharts.ts` | use: extend
  | impact: 现有 `dict_item` 缺 `裤装`/`半身裙`；`size_chart` 锁死 `measurement_kind='body'` 且无 `gender`/`fit`/`merchant_id`；`size_chart_row` 固定四列；`sizeCharts.ts` 仅挂 `/admin/*` 与 `/device/size-charts`，需新增商家隔离路由并保持已有数据向前兼容。
- A-4: `apps/server/src/routes/admin.js`、`apps/server/src/routes/device.js`、`apps/device/src/config.js`、`apps/device/src/views/home.js`、`apps/device/src/views/tryon.js` | use: extend
  | impact: `admin.js` 管理单台设备属性，`device.js` 的 `/device/config` 与 `/device/heartbeat` 下发实时开关与配置；`home.js` 按单台设备开关恢复「体型尺码」入口（共创与买断款均可用，不再过滤）；`tryon.js` 接收并展示当前顾客会话的推荐码提示，并在待机/结束时清空会话体型内存。
- A-5: `apps/device/src/views/deviceSettings.ts`、`apps/device/src/views/tryonFraming.ts`、`apps/device/src/idle.js` | use: extend / pattern
  | impact: 维护设置已受 6 位维护 PIN 保护且已有相机交互弹窗模式（`createTryonFraming`）；在设置菜单挂载「机位标定」向导；待机触发 `onIdle` 时必须同步清空当前会话体型数据。
- A-6: `apps/admin/src/views/admin/SizeCharts.vue`、`apps/admin/src/views/admin/Devices.vue`、`apps/admin/src/views/admin/Stats.vue`、`apps/admin/src/views/merchant/Stats.vue`、`apps/admin/src/router.js`、`apps/admin/src/views/Shell.vue` | use: extend
  | impact: 复用 `SizeCharts.vue` 表单能力拆出可复用的尺码表编辑组件给总后台与商家后台共用；总后台设备管理新增单台「体型尺码」开关；统计页增加匿名尺码需求分布模块。
- A-7: `apps/server/src/security/gate.ts`、`apps/server/src/routes/deviceEvents.js`、`apps/server/src/lib/stats.js` | use: reuse / extend
  | impact: `/api/device/sizing/*` 自动归入安全门禁 D 组，`/api/admin/*` 与 `/api/merchant/*` 归入 M 组；匿名尺码汇总沿用 `stat_daily` 按北京时间日汇总模式，但单独建表以避免污染现有试穿/核销指标列。
- A-8: `apps/device/src/diagnosticQueue.ts`、`magicmirror-dual`（v1.0.8）、`apps/android` | use: reuse（零壳改动）
  | impact: `diagnosticQueue.ts` 仅接受白名单错误码，不接触图像或围度；Windows 与 Android 外壳均加载同一 `apps/device` 网页且已放行摄像头权限，无需发新客户端安装包。

## Exemplars

- E-1: 商家尺码表页面（`apps/admin/src/views/merchant/SizeCharts.vue`） → `apps/admin/src/views/admin/SizeCharts.vue` + `apps/admin/src/views/merchant/Garments.vue`
- E-2: 机位标定向导（`apps/device/src/views/sizingCalibration.ts`） → `apps/device/src/views/tryonFraming.ts` + `apps/device/src/views/deviceSettings.ts`
- E-3: 数据库迁移与服务端测试（`apps/server/src/migrations/029_body_posture_sizing.sql` + `apps/server/test/sizingV2.test.js`） → `apps/server/src/migrations/012_consumer.sql` + `apps/server/src/migrations/028_architecture_hardening.sql` + `apps/server/test/sizingAuto.test.js`

## Carriers

- C-1: 单台设备体型尺码开关 → NOT FOUND（已查 `apps/server/src/migrations/001..028` 与 `routes/admin.js`、`routes/device.js`，`device` 表仅含整机 `status`，无功能级开关列；`voiceAgent` 走 env 白名单不适合后台逐台切换） | minting required — `device.sizing_enabled`（默认 0）+ `PATCH /api/admin/devices/:id` + `/device/config` 与 `/device/heartbeat` 下发
- C-2: 单机机位标定参数 → NOT FOUND（已查 `device` 表与 `apps/device/src/config.js`，现有 `tryonFraming` 仅存裁剪框在本地，无身高像素比例/地面标定数据） | minting required — `device.sizing_calibration_json` + `PUT/DELETE /api/device/sizing/calibration` + 本地缓存副本
- C-3: 尺码表性别、版型、测量口径、商家归属 → 现有 `size_chart` 仅含 `brand/category_id/audience/measurement_kind='body'`（已查 `012_consumer.sql` 与 `charts.ts`） | extend existing carrier — `size_chart` 放宽 `measurement_kind IN ('body','garment')`，新增 `gender`、`fit`、`merchant_id`（NULL 为平台公用/按品牌，非 NULL 为商家自有）
- C-4: 多维度尺码区间（含肩宽/体重/衣长/裤长等） → 现有 `size_chart_row` 固定 4 列 `height/chest/waist/hip`（已查 `012_consumer.sql`） | minting required — 新增 `size_chart_dim(row_id, dim, min_val, max_val)` 维度明细表，旧四列迁移回填
- C-5: 品类大类权重与版型松量规则 → NOT FOUND（已查 `002_garments.sql`、`012_consumer.sql` 与 `packages/shared/`，无品类松量与权重配置） | minting required — 新增 `size_category_rule(category_id, garment_group, weights_json, ease_json)` 与默认种子数据（并补 `裤装`/`半身裙` 到 `dict_item`）
- C-6: 商家尺码表 CRUD 与服饰关联路由 → NOT FOUND（已查 `apps/server/src/routes/sizeCharts.ts` 与 `merchantGarments.js`，尺码表路由目前仅限 `admin`） | minting required — 新增 `GET/POST/PUT /api/merchant/size-charts[/:id]` 与 `PATCH /api/merchant/garments/:id/size-chart`
- C-7: 匿名尺码需求分布汇总 → NOT FOUND（已查 `007_stats.sql` 与 `lib/stats.js`，`stat_daily` 仅记录点击/停留/试穿/核销/推荐计数，无推荐码与置信度维度） | minting required — 新增 `sizing_stat_daily` 日汇总表、`POST /api/device/sizing-events` 与 `GET /api/{admin,merchant}/stats/sizing`
- C-8: 当前顾客会话推荐体型与尺码缓存 → NOT FOUND（已查 `apps/device/src/views/sizing.ts`、`tryon.js` 与 `idle.js`，现有 `sizing.ts` 仅局部 state，不跨页面共享） | minting required — 设备端纯内存模块 `apps/device/src/views/sizingSession.ts`（离开/待机/超时清零，绝不写 `localStorage`）
- C-9: 体型估算与软打分匹配引擎 → 现有 `apps/device/src/views/bodySizing.ts`（仅严格闭区间 `matchSize` 与固定切片椭圆） | extend / promote existing carrier — 将纯算法抽至 `packages/shared/src/bodySizingEngine.ts`，前端与服务端单测共用
- C-10: 本地 MediaPipe 模型文件 → 现有 `apps/device/public/head-runtime/pose_landmarker_lite.task` | extend existing carrier — 同目录增加 `pose_landmarker_full.task`（及 `.gz`），保持 Apache-2.0 与 `NOTICE.txt` 归属，支持按设备性能回退 `lite`
