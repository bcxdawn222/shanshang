# Proposal: security-billing-architecture-hardening

## Why

前期全仓代码审计与两批高优修复已解决单点稳定性与防误操作缺陷，但全仓仍有 5 项涉及协议契约、数据库表结构、依赖升级与公屏交互的架构级安全/资金隐患尚未收口：设备端自报试穿扣费可被恶意扣空商家余额或零上报逃费（`S-C01`）；渲染票据脱离付费/测试权益生命周期可扩成长时间多会话渲染（`S-C02`）；充值订单满 10 次短周期查单后永久退出轮询导致漏回调订单无法自动追回（`S-M06`）；Android 原生桥仍用全局 `addJavascriptInterface` 存在子帧越权面（`N-C01`）；公屏首页直接暴露含关机/重启/Wi-Fi 的设置按钮存在顾客误触风险（`D-V12`）。

本变更通过一次统一架构迁移（`028_architecture_hardening.sql` + 能力网关 + 长尾对账 + `WebMessageListener` + 运维 PIN 门禁）收口全部 5 条硬边界，同时保持既有单测契约与现网老客户端平滑过渡。

## What

- **服务端权威试穿计费账本（`S-C01`）**：新增迁移 `028_architecture_hardening.sql`（`tryon_billing_session`）并在 `rtProxy.js` / `points.js` / `device.js` 实现代理链自动按服务端起止/切衣/心跳水位结算 `TRYON_CONSUME`；对兼容端点 `POST /api/device/tryon/segments` 施加代理真实时长与可见性硬上界。 | refs: R-1 | verify: 服务端单测验证：代理创建房间→切衣 A→切衣 B→心跳→关闭后自动向对应商家写入精确 `TRYON_CONSUME` 流水；恶意伪造 500 分钟 `consumeSegments` 上报被拒 `403 BILLING_MISMATCH` 且商家余额零扣减；不调用 `consumeSegments` 仅走代理渲染仍照常扣费。
- **权益绑定与单会话 RT 能力网关（`S-C02`）**：新增 `rt_capability` 表与 `rt1.` 票据 `tid` 字段，在 `engineProxy.js`、`consumer/sessions.ts`、`consumer/testAccess.ts` 与 `rtProxy.js` 强制单票据仅绑定 1 个 `upstream_session_id` 与紧凑截止时间，并在结束、退款或设备停用时立即吊销能力且异步关闭上游房间。 | refs: R-2 | verify: 服务端单测验证：同一张付费/测试票据第二次调用 `POST /api/device/rt/session` 返回 `409 CAPABILITY_SESSION_BOUND`；体验结束或退款后立即发心跳/中继返回 `403 CAPABILITY_REVOKED` 且上游收到 `DELETE /session/:id`；既有 `consumer.test.js` 单次签 key 断言继续通过。
- **充值订单长尾低频对账任务与管理员触发入口（`S-M06`）**：在 `recharge_order` 增补 `stale_attempts` / `last_reconcile_at`，于 `payments/orders.ts` 新增 6 小时周期的 `reconcileStaleOrders()`、接入 `server.js` 独立定时器并新增 `POST /api/admin/recharges/reconcile-stale`。 | refs: R-3 | verify: 服务端单测验证：既有 `rechargeLifecycle.test.js` 10 次短周期上限断言继续 100% 通过；对 `check_attempts = 10` 且微信侧已支付的滞留单运行 `reconcileStaleOrders()` 后自动转为 `paid` 并幂等入账积分；管理员接口非管理员调用返回 `401/403`。
- **Android 壳迁移至 `androidx.webkit` `WebMessageListener`（`N-C01`）**：在 `apps/android/app/build.gradle.kts` 引入 `androidx.webkit:webkit:1.12.1`，以 `WebViewCompat.addWebMessageListener`（严格校验 `isMainFrame == true` 与 `sourceOrigin`）替换 `addJavascriptInterface` 并更新 `kiosk_bridge.js`，保持 `window.MagicMirrorKiosk` 外部契约不变。 | refs: R-4 | verify: 静态断言 `MainActivity.kt` 不再调用 `addJavascriptInterface`；Android JVM 单测覆盖主帧放行、子帧（`isMainFrame=false`）拒绝、非白名单 `sourceOrigin` 拒绝与 `kiosk_bridge.js` 消息契约；`python scripts/manage.py android-release` 全量通过并产出 V2 签名包。
- **设备端公屏设置收拢至隐藏手势 + 维护 PIN 门禁（`D-V12`）**：在服务端扩展 `setting` 维护 PIN 盐值哈希（管理员设置页可配）与 `POST /api/device/maintenance/verify`（5 错锁 60s），在 `apps/device/src/views/demoHome.js` 与 `deviceSettings.ts` 收起公开设置按钮改为 5 连点触发 PIN 弹窗解锁（10 分钟免密窗口），并更新受影响 UI 校验脚本。 | refs: R-5 | verify: 服务端单测验证维护 PIN 校验、5 次错输 60s 锁定与设置接口不回传明文；前端测试验证公屏首页不直接暴露关机/重启/Wi-Fi 按钮，5 连点 + 正确 PIN 后完整打开设备设置且 10 分钟内免重复输入；全量 `build admin device`、`ai-guard-check` 与 `voice-agent-check` 通过。

**Not in this change**: 1) 关闭 `deploy/nginx/dedicated-https.conf` IP 80 端口明文设备 API（待线上老 Windows HTTP 客户端清零后独立切流，保留 `releaseMigration.test.js` 现状）；2) 线上生产服务器自动部署或改动已有微信支付商户密钥；3) 合并重写 `consumer/sessions.ts` 与 `testAccess.ts` 两套状态机或迁移 `ScriptProcessorNode` 至 `AudioWorklet`；4) 归档现有并行 Spec（`android-device-kiosk`、`security-monitor-hardening`、`voice-agent-pilot`）。

## How

- **服务端权威账本与过渡兼容（DEC-1）**：选择在 RT 代理层按真实创建/切衣/心跳/关闭时间线自动记账，并保留 `POST /device/tryon/segments` 给旧端但施加上游真实时长硬上界（而非直接 `410` 废除），理由是既立即封堵逃费与恶意刷扣商家余额，又保证现网未升级 Windows 1.0.8 广告机零中断。失败降级策略：切衣参考图解析失败拒绝转发且不切换计费归属；心跳中断超 45s 由独立本地定时任务自动结算尾段，杜绝无限挂账。
- **能力租约与强制关房（DEC-2）**：选择在 `rt_capability` 表持久化 `token_id → entitlement → upstream_session_id` 并在 `rt1.` 增加 `tid`（而非仅缩短期限），理由是单次付费/测试可从协议层杜绝并发多房间与退款后继续渲染；结束/退款时先事务置 `revoked_at` 再异步发上游 `DELETE`，上游网络失败只记日志不影响主退款事务，后续心跳/中继已被本地门禁阻断。
- **长尾支付对账解耦（DEC-3）**：选择独立 6 小时 `reconcileStaleOrders()` 扫描 `check_attempts >= 10` 的 7 天内待付单并开放管理员手动入口（而非改高 `pollOrders` 上限），理由是零破坏 `rechargeLifecycle.test.js` 既有退避契约且兼顾微信长尾补单。
- **Android 帧级消息桥（DEC-4）**：选择 `androidx.webkit:webkit:1.12.1` 的 `WebViewCompat.addWebMessageListener` 替换 `addJavascriptInterface` 并复用既有 `OriginPolicy` 与 `KioskBridgeDispatcher`，理由是获得 Chromium 引擎级 `isMainFrame` 与 `sourceOrigin` 证明且不改 `apps/device` 业务代码；若极老 WebView 不支持该特性则显式展示升级提示，不静默回落不安全注入。
- **公屏运维门禁（DEC-5）**：选择 5 连点 + 6 位维护 PIN（服务端校验 + 断网本地盐值哈希兜底 + 10 分钟会话免密），理由是兼顾公共防误触与门店断网时仍可进入 Wi-Fi 排障；管理后台「平台设置」增加修改入口但不回显明文。

## Risk

- **影响范围**：触及 `apps/server`（迁移 `028`、RT 代理、积分账本、支付对账、设备配置/鉴权）、`apps/admin`（平台设置与人工长尾对账按钮）、`apps/device`（公屏首页门禁与试穿计费协调）、`apps/android`（Gradle 新增 `androidx.webkit` 依赖、桥接通道替换）。
- **风险 1 — 权威计费与旧端补报双扣或误拒**：若客户端仍向 `/device/tryon/segments` 上报同一会话时长可能造成重复扣费，或弱网延迟补报触发 `BILLING_MISMATCH`。缓解：新端带服务端会话关联标记或在 `authoritative` 模式下由服务端依据同设备活跃代理会话去重；灰度期通过环境变量 `TRYON_BILLING_MODE=hybrid` 先比对差异再切全量权威模式。
- **风险 2 — Android 构建机联网依赖 `androidx.webkit`**：本机 Gradle 缓存目前无 `androidx.webkit`，离线环境下首次构建会失败。缓解：执行 `/spec-apply` 前先在联网构建环境拉取并缓存 `androidx.webkit:webkit:1.12.1`（或用户明确改选暂缓 `N-C01`）。
- **风险 3 — 门店运维不熟悉首页隐藏设置入口**：直接隐藏设置齿轮后，现场人员可能找不到 Wi-Fi/镜头入口。缓解：同步更新门店运维手册与管理后台说明，并支持管理员在门禁生效前统一配置熟悉的 6 位维护 PIN；如用户偏好保留齿轮按钮仅点击时弹 PIN，可在本次审批中一键覆盖 DEC-5。
- **回滚方案**：服务端通过回退应用代码 + 环境变量切回 `TRYON_BILLING_MODE=hybrid` / `ALLOW_LEGACY_RT_TOKEN=1` 即刻无损回退（`028` 新增表/列不影响旧代码查询）；Android 端回装上一版本签名 APK 即可回滚。


<!-- APPROVED: 2026-11-30 04:31 -->
