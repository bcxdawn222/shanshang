# Research: security-billing-architecture-hardening

> 说明：本次 5 项架构级改造的约束全部来自本仓源码、既有单测契约、SQLite 单实例架构及 Android/WebView 既定官方机制，无需外部联网泛查；全部现状已基于磁盘源码实查核验。

## Practices

- **服务端权威试穿计费（S-C01）**：
  - 方案 A（推荐）：服务端在 `/device/rt/session`（创建）→ `/device/rt/client-event/relay`（切衣记录活跃服饰与起算点）→ `/device/rt/session/:id/heartbeat`（推进计费水位）→ `/device/rt/session/:id` / 超时清扫（终态结算）全链路自动记账并写入 `point_ledger`；同时保留 `POST /device/tryon/segments` 给未升级旧端，但施加**严格上界校验**（公共设备若无匹配服务端在途/近 15 分钟渲染会话，单段与累计上限受服务端 `rt_session_usage` 封顶且仅允许当前可见在架服饰）。
  - 方案 B（硬切换）：立即废弃 `/device/tryon/segments` 返回 `410`，强制所有设备同步升级。风险：线上仍在跑的 Windows 1.0.8 设备会立即断费或报错，破坏平滑发版。
- **能力租约驱动的 RT 代理网关（S-C02）**：
  - 方案 A（推荐）：在签发 `rt1.` 票据时同步在 `rt_capability` 表写入 `token_id`（`tid`）、`device_id`、`scope`、`entitlement_type`（`tryon` / `character_order` / `test_access`）、`entitlement_id`、`max_deadline_at`（付费/测试严格收紧为 `prepare_deadline + duration + 60s`，不再给 1 小时）；`/rt/session` 原子占坑单条 `upstream_session_id`（`WHERE upstream_session_id IS NULL AND revoked_at IS NULL`），`heartbeat` / `relay` / `close` 校验 `sessionId === cap.upstream_session_id` 且关联订单未结束/未退款；`endSession` / `endTest` / `requestRefund` 时立刻标记 `revoked_at` 并异步发 `DELETE /session/:id` 强制关闭上游房间。
  - 方案 B（纯无状态短 TTL 票据）：把票据 TTL 压到 60 秒。不足：仍无法阻止 60 秒内连开多个上游会话，也无法在退款/提前结束瞬间即时吊销。
- **充值长尾低频对账（S-M06）**：
  - 方案 A（推荐）：保持 `pollOrders()` 原有 `check_attempts < 10` 短周期退避逻辑（100% 兼容 `rechargeLifecycle.test.js`），新增独立 `reconcileStaleOrders()`（每 6 小时自动运行一次，扫描 `status = 'pending' AND check_attempts >= 10 AND created_at >= now - 7d` 的滞留单，最多追查至 7 天，查到 `SUCCESS` 入账、查到 `CLOSED`/`NOTPAY` 且过期关单），并开放管理员手动触发接口 `POST /api/admin/recharges/reconcile-stale`。
  - 方案 B（直接拉高 `pollOrders` 的 `check_attempts` 上限）：会直接破坏 `rechargeLifecycle.test.js:24` 既有契约且无法区分实时退避与日终补偿。
- **Android `WebMessageListener` 帧级鉴权（N-C01）**：
  - 方案 A（推荐）：在 `apps/android/app/build.gradle.kts` 引入 `androidx.webkit:webkit:1.12.1`，启动检测 `WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)`，通过 `WebViewCompat.addWebMessageListener(webView, "_ShanshangNativePort", allowedOriginRules, listener)` 注册桥接，在回调内严格检查 `isMainFrame == true && OriginPolicy.isTrustedBridgeOrigin(sourceOrigin.toString(), ...)` 并移除 `addJavascriptInterface`；`kiosk_bridge.js` 内部改用 `window._ShanshangNativePort.postMessage(...)` + `onmessage` 收发，保持 `window.MagicMirrorKiosk` 外部 Promise API 零改动。
  - 方案 B（保留 `addJavascriptInterface` 仅靠 CSP `frame-ancestors`/`child-src 'none'`）：无法防御未来误嵌第三方 iframe 或子帧脚本注入，仍属于 Android WebView 官方明确不推荐的过时模式。
- **设备公屏运维设置门禁（D-V12）**：
  - 方案 A（推荐）：首页保留隐蔽触发入口（点击标题/右上角 5 连点，桌面/调试 `?home=demo` 可配显式开关），打开「设备设置」前弹出 6 位维护 PIN 校验框（服务端 `/api/device/maintenance/verify` 校验总后台设置的维护 PIN，断网回落本机缓存的 PBKDF2 盐值哈希，5 次错输锁 60 秒；验证通过后给予 10 分钟维护免密窗口）；同时在 Android 壳内对 `restartWindowsComputer` 与 `connectWifi` 等高危操作保持 Device Owner / 维护态门禁。
  - 方案 B（直接彻底删除首页设置按钮，全靠外部操作）：现场门店 Wi-Fi 切换、镜头构图、广告轮播调参会失去网页运维入口，Windows 老客户端无法维护。

## Constraints

- **数据库单实例与顺序迁移**：`apps/server/src/db.js` 顺序执行 `migrations/001..027.sql`（单事务/文件），下一迁移为 `028_architecture_hardening.sql`；SQLite WAL 单实例进程模型，所有能力占用和计费结算均在单库短事务内原子完成。违反后果：并发多请求可重复开上游会话或重复扣费。
- **既有测试与老客户端兼容**：
  - `apps/server/test/rechargeLifecycle.test.js:24` 明确断言 `pollOrders()` 在 12 次推进后停在 `check_attempts === 10`；
  - `apps/server/test/consumer.test.js:112-132` 明确断言角色单次付费仅签发 1 次上游 key，重放返回 `connection: null`；
  - 现网 Windows 1.0.8 与 Android 1.0.0 设备仍在运行，服务端必须支持灰度过渡（`BILLING_MODE=hybrid|authoritative`，默认 `hybrid` 先并行核对并对客户端自报加服务端会话时长硬上限，全量升级后切 `authoritative`）。
- **Android 离线缓存核实**：本机 `~/.gradle/caches/modules-2/files-2.1/androidx.webkit` 当前不存在（已实测为 `False`），引入 `androidx.webkit:webkit:1.12.1` 需开发/CI 机器具备访问 Google Maven 仓库的网络连通性。
- **零品牌泄露与安全门禁**：`ai-guard-check`、`voice-agent-check`、`security-frontend-check` 与 `android-release` 全部继续强制执行；新增表、API、错误文案及 `kiosk_bridge.js` 不得出现上游供应商名称。
- **交付通道自检**：本机 `python scripts/manage.py test`（290/290）、`typecheck`、`voice-agent-check`（15/15）、`security-frontend-check`、`build admin device`、`ai-guard-check` 与 `android-release`（36/36 + `lintRelease` + `apksigner verify`）均已实测真实执行通过，无 skipTests 配置。

## Open [TBD]

（已由 `$spec-workflow` 自动分诊全部移入 `## Decided`；不可逆/产品语义项已标记 `escalated` 并置顶于 HARD GATE 等待用户裁定。）

## Decided

- [DEC-1] 试穿计费采用「服务端权威会话账本 + 过渡期混合防刷模式（`TRYON_BILLING_MODE=hybrid|authoritative`，默认 `authoritative` 对新会话由代理自动记账，仅对未带 `tryonSessionId` 的旧端自报施加上游真实时长硬上限与商家可见性校验）」 | source [TBD-1] | escalated | 彻底堵死公共设备伪造 `consumeSegments` 恶意扣空商家余额或零上报逃费，同时避免现网未升级 Windows 1.0.8 客户端瞬间断流 | if wrong: 若旧端过渡期参数过严可能误拦少量弱网补报，可一键切回 `hybrid` 或调整宽限窗口，数据库流水结构完全向后兼容
- [DEC-2] RT 代理升级为能力租约网关：`rt1.` 载荷扩展 `tid` 关联服务端 `rt_capability` 表，单张付费/测试票据严格绑定 1 个 `upstream_session_id` 与紧凑截止时间（`prepare_deadline + duration + 60s`），结束/退款立即撤销并异步关闭上游会话 | source [TBD-2] | escalated | 彻底堵死 `S-C02` 20 秒体验票据被扩成 1 小时多房间渲染漏洞，且不破坏现有 `consumer.test.js` 单次签 key 契约 | if wrong: 上游异常断线重试需走现有 `character-sessions` 新建/退款闭环而不能复开第二房间；若宽限 60s 对极慢设备不足可通过配置调大
- [DEC-3] 充值长尾对账采用独立 `reconcileStaleOrders()`（6 小时周期，覆盖 `check_attempts >= 10` 且 7 天内未终态订单，单单最多再追 28 次）+ 管理员手动触发端点 `POST /api/admin/recharges/reconcile-stale` | source [TBD-3] | auto | 保留现有短周期 10 次上限与 `rechargeLifecycle.test.js` 零冲突，同时追回漏回调订单 | reversibility: 仅新增独立任务与索引列，关闭定时器即可回退
- [DEC-4] Android 原生桥升级为 `androidx.webkit:webkit:1.12.1` 的 `WebViewCompat.addWebMessageListener`（严格校验 `isMainFrame == true` 与 `sourceOrigin`），彻底移除 `addJavascriptInterface`；`kiosk_bridge.js` 内部适配后对外仍暴露完全一致的 `window.MagicMirrorKiosk` | source [TBD-4] | escalated | 满足 `N-C01` 帧级隔离要求且保持 `apps/device` 业务代码免改桥接调用点 | if wrong: 需在有网环境首次拉取 `androidx.webkit` AAR，且需验证旧版 Android 10 System WebView（Chromium 80+ 均支持 `WEB_MESSAGE_LISTENER`，不支持时显式降级报错提示升级 WebView）
- [DEC-5] 设备端首页公屏设置收拢为「隐藏 5 连点触发 + 6 位维护 PIN 门禁」（总后台可配置统一/默认维护 PIN，设备端校验通过后 10 分钟免重复输入；`?home=demo` 开发联调或 UI 自动化测试可通过显式测试参数/固定测试 PIN 进入） | source [TBD-5] | escalated | 解决 `D-V12` 公共触屏顾客误触关机/重启/改 Wi-Fi 的高风险，同时保留现场运维可操作性 | if wrong: 门店运维需知晓触发手势与 PIN（与安卓壳一致支持左上角/标题 5 连点）；若需恢复显式齿轮按钮（点开再输 PIN），仅 1 处 UI 开关可逆
- [DEC-6] `deploy/nginx/dedicated-https.conf` IP 80 端口明文设备 API 阻断（`S-M02`）列为运维切流窗口决策而非本次代码硬切，避免在旧 Windows HTTP 客户端清零前破坏现网连接与 `releaseMigration.test.js` | source [TBD-6] | auto | `releaseMigration.test.js:155-156` 明确保护过渡期配置，待全部设备确认走 HTTPS 域名后单独立项切换 | reversibility: 随时可按运维窗口单独收口 Nginx 配置
