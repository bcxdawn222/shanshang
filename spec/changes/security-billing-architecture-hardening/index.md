# Index: security-billing-architecture-hardening

Requirement source: 全仓代码审计报告 [`full_codebase_audit_report.md`](file:///C:/Users/22812/.gemini/antigravity-cli/brain/4456a1d7-2fb6-4518-bf1f-2e4c285be076/full_codebase_audit_report.md)（P0/P1/P2 延后架构项 `S-C01`、`S-C02`、`S-M06`、`N-C01`、`D-V12`）与用户 2026-11-30 确认指令（A1：“先修完剩余第二批高优 Major……随后起草 5 项架构级改造的 Spec 方案”）

## Requirements

- R-1 (`S-C01`): “建立服务端试穿会话账本（关联 `device_id`、服饰、商家及上游渲染会话），按服务端真实起止时间与累计水位结算，客户端仅作辅助心跳/事件通知。” | source: `full_codebase_audit_report.md` §二 模块 A `[S-C01]`
- R-2 (`S-C02`): “票据绑定 `entitlement_id`、`token_id`、允许的上游 `session_id` 与绝对截止时间；`rtProxy` 每次核对权益态；结束/退款时立刻撤销能力并强制关闭上游会话。” | source: `full_codebase_audit_report.md` §二 模块 A `[S-C02]`
- R-3 (`S-M06`): “10 次后转低频对账队列与日对账。”（解决自动轮询 `check_attempts < 10` 后永久退出导致漏回调订单不会自动追回，同时兼容现有 `rechargeLifecycle.test.js` 对短周期 10 次上限的既有断言） | source: `full_codebase_audit_report.md` §二 模块 A `[S-M06]`
- R-4 (`N-C01`): “引入 `androidx.webkit` 的 `WebViewCompat.addWebMessageListener`，基于回调 `sourceOrigin` 与 `isMainFrame == true` 严格鉴权并移除 `addJavascriptInterface`。” | source: `full_codebase_audit_report.md` §二 模块 D `[N-C01]`
- R-5 (`D-V12`): “将运维设置收进隐藏管理员门禁（PIN 校验）且原生桥对高危指令二次鉴权。”（避免公共触屏首页直接暴露关机/重启/切相机/Wi-Fi 按钮） | source: `full_codebase_audit_report.md` §二 模块 B `[D-V12]`

## Assets

- A-1: `apps/server/src/lib/points.js:97-128`（`consumeSegments`）与 `apps/server/src/routes/device.js:117-130`（`POST /device/tryon/segments`） | use: modify
  | impact: 现有设备端 `apps/device/src/segments.js:62` 与 `apps/server/test/points.test.js`、`billing` 审计脚本调用 `POST /api/device/tryon/segments`；生产表 `point_ledger` 以 `(device_id, session_id, seq)` 为幂等键且 `merchant.balance_milli` 为同步余额快照。改造必须保持幂等键与流水展示字段兼容，并为未升级旧客户端提供过渡期上界约束或灰度切换开关。
- A-2: `apps/server/src/lib/rtToken.js:22-74`、`apps/server/src/lib/rtProxy.js:58-135`、`apps/server/src/routes/engineProxy.js:80-147`、`apps/server/src/consumer/sessions.ts:25-73`、`apps/server/src/consumer/testAccess.ts:30-87`、`apps/server/src/security/usage.ts:9-74` | use: extend / modify
  | impact: `engineProxyHardening.test.js`、`device.test.js`、`consumer.test.js`、`consumerTestAccess.test.js` 验证 `rt1.` 封包、单次签 key、模型/参考图校验与 `rt_session_usage` 对账。升级需兼容现有 `rt1.` 校验逻辑并在 `rtProxy` 强制执行能力租约与单会话绑定。
- A-3: `apps/server/src/payments/orders.ts:112-198`、`apps/server/src/server.js:112-123`、`apps/server/test/rechargeLifecycle.test.js:13-35` | use: extend
  | impact: `rechargeLifecycle.test.js` 显式断言短周期 `pollOrders()` 在 12 次小时推进后 `check_attempts === 10`。新增独立低频对账函数/定时任务须与 `pollOrders()` 解耦，既不破坏 10 次短周期上限断言，又能自动追回 10 次后滞留的 `pending` 订单。
- A-4: `apps/android/app/build.gradle.kts:88-94`、`apps/android/app/src/main/java/top/ntylxxgc/shanshang/kiosk/MainActivity.kt:211-260`、`KioskJsBridge.kt:124-225`、`apps/android/app/src/main/assets/kiosk_bridge.js` | use: modify
  | impact: 本机 Gradle 缓存核查确认当前**未缓存** `androidx.webkit`（`Test-Path` 为 `False`），引入 `androidx.webkit:webkit:1.12.1` 需构建机访问 Google Maven 拉取依赖；Web 端零改动契约（`window.MagicMirrorKiosk` 异步 Promise 接口）由 `kiosk_bridge.js` 内部改用 `WebMessage` 通道维持不变。
- A-5: `apps/device/src/views/demoHome.js:26-56`、`apps/device/src/views/deviceSettings.ts:27-219`、`apps/device/src/views/home.js`、`scripts/ui-device-controls.mjs`、`scripts/ui-device-wifi.mjs`、`scripts/ui-device-camera.mjs` | use: modify
  | impact: 现有首页右上角直接渲染 `settings.button`；多个前端 UI 校验脚本点击设置入口打开 Wi-Fi/相机/电源弹窗。收拢入口后需同步提供稳定的运维解锁方式（隐藏手势 + PIN）并更新对应 UI 脚本与文档，避免误伤演示/门店运维效率。
- A-6: 全仓既有同类能力检索 | use: search-verified
  | impact: 已检视 `apps/server/src/migrations/001..027`、`apps/server/src/security/usage.ts`、`apps/android/app/src/main/java/.../ui/CornerTapDetector.kt` 与 `PinManager.kt`：服务端尚无 `rt_capability` 或 `tryon_billing_session` 表，也没有跨设备共享的 `device_maintenance_pin` 设置键；Android 端已有 `CornerTapDetector` 与 PBKDF2 `PinManager` 可作为设计范式，但 Web 端尚无对应 PIN 门禁组件。

## Exemplars

- E-1: 服务端状态机与数据库迁移范式 → `apps/server/src/migrations/026_security_monitor.sql`、`apps/server/src/migrations/027_agent_usage.sql`、`apps/server/src/agent/budget.ts`
- E-2: 支付补偿与测试范式 → `apps/server/src/payments/orders.ts`、`apps/server/test/rechargeLifecycle.test.js`
- E-3: 隐藏手势 + 盐值哈希 PIN 范式 → `apps/android/app/src/main/java/top/ntylxxgc/shanshang/kiosk/ui/CornerTapDetector.kt`、`security/PinManager.kt`

## Carriers

- C-1: 服务端权威试穿计费账本 → 新增迁移 `028_architecture_hardening.sql` 中的 `tryon_billing_session` 与 `tryon_billing_segment`（关联 `device_id`、`rt_session_id`、`garment_id`、`merchant_id`、`started_at`、`last_heartbeat_at`、`billed_ms`、`closed_at`） | minting required（现有 `point_ledger` 无在途会话水位与上游渲染关联）
- C-2: 渲染能力租约表与票据字段 → `028_architecture_hardening.sql` 新增 `rt_capability` 表（`token_id`、`device_id`、`scope`、`entitlement_type`、`entitlement_id`、`upstream_session_id`、`max_deadline_at`、`revoked_at`），扩展 `rtToken.js` 封包增加 `tid`（token_id） | minting required（现有 `rt_session_usage` 仅做次日事后审计，不承载实时准入/吊销状态）
- C-3: 充值长尾低频对账载体 → 复用 `recharge_order` 既有表结构，在 `028_architecture_hardening.sql` 增加 `last_reconcile_at` 列（或复合索引）并在 `payments/orders.ts` 新增 `reconcileStaleOrders()` + `server.js` 独立低频定时器 | extend existing carrier（`recharge_order`）
- C-4: 安卓安全跨帧消息通道 → `apps/android/app/build.gradle.kts` 新增 `androidx.webkit:webkit:1.12.1`，以 `WebViewCompat.addWebMessageListener`（对象名 `_ShanshangBridgePort`）替换 `addJavascriptInterface(_ShanshangNative)` 并更新 `kiosk_bridge.js` | minting required（依赖新引入 `androidx.webkit`）
- C-5: 设备端公屏运维门禁 → 复用 `setting` 表新增 `device_maintenance_pin` 哈希配置（经 `/api/device/config` 下发启用标识 + `/api/device/maintenance/verify` 服务端校验，或离线回落本地盐值哈希），在 `apps/device/src/views/demoHome.js` 与 `deviceSettings.ts` 引入 5 连点隐藏入口 + PIN 门禁弹窗 | extend existing carrier（`setting`、`deviceSettings.ts`） + minting required（门禁验证接口与隐藏手势组件）
