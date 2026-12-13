# Tasks: security-billing-architecture-hardening

> deps omitted = sequential, follows the previous item; mark explicitly only for parallel / cross-branch gating
> owner appears for cross-stack collaboration (backend / frontend / android)

- [x] 1. 数据库迁移与共享契约落地
  - [x] 1.1 编写 `apps/server/src/migrations/028_architecture_hardening.sql`（`rt_capability`、`tryon_billing_session`、`recharge_order` 长尾对账列与索引）
  - [x] 1.2 确认 `design.md ## Interfaces` 跨端接口契约（`rt1.` `tid` 扩展、`/device/maintenance/verify`、`POST /admin/recharges/reconcile-stale`、`kiosk_bridge.js` 消息格式）
- [x] 2. 服务端能力租约网关与权威试穿账本（`S-C01` / `S-C02`）
  - [x] 2.1 扩展 `rtToken.js` 与 `rt_capability` 签发/吊销服务，并接入 `engineProxy.js`、`consumer/sessions.ts`、`consumer/testAccess.ts` 及停用/退款钩子        owner: backend  deps: 1.1, 1.2
  - [x] 2.2 在 `rtProxy.js` 实现单房间原子占坑、切衣/心跳服务端权威计费水位推进与超时尾段清扫；在 `points.js` / `device.js` 为兼容端点 `consumeSegments` 加服务端真实时长上界        owner: backend  deps: 2.1
  - [x] 2.3 补充 `S-C01` / `S-C02` 完整单测（防刷扣、防逃费、单票据多房间 `409`、退款/结束即时吊销 `403` + 上游关房）        owner: backend  deps: 2.2
- [x] 3. 充值长尾低频对账闭环（`S-M06`）
  - [x] 3.1 在 `payments/orders.ts` 实现 `reconcileStaleOrders()`，接入 `server.js` 6 小时独立定时器并开放 `POST /api/admin/recharges/reconcile-stale`        owner: backend  deps: 1.1
  - [x] 3.2 补充长尾对账单测并确认既有 `rechargeLifecycle.test.js` 10 次上限断言零回归        owner: backend  deps: 3.1
- [x] 4. 设备端公屏运维 PIN 门禁与后台配置（`D-V12`）
  - [x] 4.1 服务端实现维护 PIN 盐值哈希存储、`GET /api/device/config` 标记与 `POST /api/device/maintenance/verify`（5 错锁 60s）及单测        owner: backend  deps: 1.2
  - [x] 4.2 管理后台 `Settings.vue` 增加维护 PIN 设置项（不回传明文）与人工长尾对账入口        owner: frontend  deps: 3.1, 4.1
  - [x] 4.3 设备端 `demoHome.js` / `deviceSettings.ts` 实现 5 连点隐藏入口 + PIN 校验弹窗（含断网本地哈希回落与 10 分钟免密窗口），更新受影响 UI 校验脚本        owner: frontend  deps: 4.1
- [x] 5. Android `WebMessageListener` 安全桥接迁移（`N-C01`）
  - [x] 5.1 在 `apps/android/app/build.gradle.kts` 引入 `androidx.webkit:webkit:1.12.1` 并验证依赖拉取        owner: android  deps: 1.2
  - [x] 5.2 重构 `MainActivity.kt`、`KioskJsBridge.kt`、`kiosk_bridge.js` 使用 `WebViewCompat.addWebMessageListener`（强制 `isMainFrame && sourceOrigin`）并移除 `addJavascriptInterface`        owner: android  deps: 5.1
  - [x] 5.3 补充 Android JVM 单测（主帧放行、子帧拒绝、跨源拒绝、移除 `addJavascriptInterface` 静态断言）并跑通 `android-release`        owner: android  deps: 5.2
- [x] 6. 全仓集成回归与独立验证
  - [x] 6.1 运行全量门禁：`test`、`typecheck`、`identity-check`、`voice-agent-check`、`security-frontend-check`、`build admin device`、`ai-guard-check`、`android-release`        deps: 2.3, 3.2, 4.2, 4.3, 5.3
