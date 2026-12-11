# Design: security-billing-architecture-hardening

## Architecture

```
═══ Layer 1: 外部上游与第三方通道 [external] ═══════════════════════════════════
  [ 实时渲染上游 API ]              [ 微信支付 / 退款通道 ]
          ▲                                  ▲
══════════╪══════════ 站内边界（上游密钥/私钥永不离库） ═════════════════════════
          │ ④强制关房/代理转发                │ ⑤低频对账查单
═══ Layer 2: 服务端权威账务与能力网关 (apps/server + SQLite WAL) ═══════════════
  [ RT 能力网关 (rtProxy) ] ──校验租约/占坑单房间──▶ [ 能力与计费账本 (028) ]
          │                                                ▲
          │ 切衣/心跳推进权威水位                             │ 事务写流水/防负逃费
          └──────────自动结算──▶ [ 积分账本 (points.js) ] ──┘
                                [ 长尾支付对账 (reconcileStaleOrders) ]
          ▲                                  ▲
══════════╪══════════ 信任边界（HTTPS + Device Bearer / 维护 PIN） ══════════════
          │ ②携带能力票据与受控上报            │ ③运维 PIN 校验
═══ Layer 3: 门店设备端 Web 前台 (apps/device) ═════════════════════════════════
  [ 试穿 / 角色会话 ]    [ 首页隐藏 5 连点 + PIN 门禁 ] ──放行──▶ [ 设备设置面板 ]
          │
          │ ①同源主帧 WebMessage (window.MagicMirrorKiosk 契约不变)
═══ Layer 4: 安卓 Kiosk 原生壳 (apps/android + androidx.webkit) ════════════════
  [ WebViewCompat.addWebMessageListener ] ──校验 isMainFrame & sourceOrigin──▶ [ 原生硬件/身份 ]
```

> 图例：`[external]` 表示站外上游；箭头方向表示主控流（发起 → 校验/落账 → 上游执行 → 状态回传）；表字段与接口 Schema 见下方 `## Interfaces` 与 `## Data Model`。

## Interfaces

### 1. 服务端权威试穿计费与兼容接口（`S-C01`）

- **`POST /api/device/rt/session`**（修改既有端点，设备 Bearer + `X-Rt-Token`）
  - Input: `{ model: string }`（与现有协议兼容）
  - Behavior:
    1. 解封 `rt1.` 票据并查 `rt_capability(token_id)`；若已吊销、过期或 `upstream_session_id IS NOT NULL`（针对 `character`/`test` 单会话租约）则拒绝 `403` / `409`。
    2. 转发上游创建房间成功后，原子写入 `rt_capability.upstream_session_id = sessionUid`；若 `scope === 'tryon'`，同步在 `tryon_billing_session` 建立活跃计费会话（`device_id, rt_session_id, started_at, last_heartbeat_at`）。
  - Error codes: `401 INVALID_RT_TOKEN`、`403 CAPABILITY_REVOKED`、`409 CAPABILITY_SESSION_BOUND`、`502 ENGINE_UNAVAILABLE`
  - Invariants: 单张付费/测试能力票据生命周期内最多绑定 1 个 `upstream_session_id`；上游成功建房必有对应服务端账本记录。

- **`POST /api/device/rt/client-event/relay`**（修改既有端点）
  - Input: `{ sessionId: string, modelId: string, data: object }`
  - Behavior:
    1. 校验 `cap.upstream_session_id === sessionId`（`character`/`test` 强制；`tryon` 校验 `sessionId` 归属本设备）及实时权益未结束/未退款。
    2. 当 `scope === 'tryon'` 且 `data.params.ref_image_path` 解析出当前可见服饰 `garment_id` 时：先按服务端时钟结算上一件服饰的累计时长到 `point_ledger`（幂等键 `rt:<sessionId>:<switchSeq>`），再将 `active_garment_id` / `active_merchant_id` / `segment_started_at` 切换为新服饰。
  - Error codes: `400 INVALID_REF`、`403 CAPABILITY_REVOKED`、`409 SESSION_MISMATCH`

- **`PUT /api/device/rt/session/:sessionId/heartbeat`** 与 **`DELETE /api/device/rt/session/:sessionId`**（修改既有端点）
  - Behavior:
    - 心跳校验 `cap` 有效且未超 `max_deadline_at`（超时直接拒绝 `403` 并主动转发 `DELETE` 关闭上游房间）；同时推进 `tryon_billing_session.last_heartbeat_at`，每累计达到 30s 增量水位即按服务端时钟落账 `TRYON_CONSUME`。
    - `DELETE` 或服务端超时清扫（`last_heartbeat_at + 45s < now`）结算尾段时长并标记 `closed_at`，同时写 `rt_capability.revoked_at`。

- **`POST /api/device/tryon/segments`**（保留兼容端点，增加服务端权威边界）
  - Input / Output: 保持既有 `{ sessionId, segments }` 与 `{ accepted, duplicates, skipped }` 契约不变。
  - Behavior:
    - 当 `TRYON_BILLING_MODE=authoritative` 且本设备近 15 分钟内存在服务端已结算的 `tryon_billing_session` 时，客户端上报段记为去重确认（不重复扣费）；
    - 对尚未走代理记账的过渡期旧端或单测：强制校验服饰在架可见性 + 单批/近 1 小时上报总时长不得超过该设备服务端代理真实活跃时长（宽限 60s）与 `tryonMaxMinutes` 上界，越界返回 `403 BILLING_MISMATCH` 并记录安全信号 `billing.tamper`。

### 2. 权益撤销与强制关房闭环（`S-C02`）

- **服务端内部契约 `revokeEntitlementCapabilities(ctx, entitlementType, entitlementId, reason)`**
  - Trigger: `endSession()`、`endTest()`、`requestRefund()`、设备停用/换绑。
  - Behavior: 事务内将关联 `rt_capability` 置 `revoked_at = now()`，随后对所有非空 `upstream_session_id` 异步发 `DELETE ${xmax.apiBase}/session/:id`（带 5s 超时与错误日志，不阻塞主事务）。

### 3. 充值长尾低频对账接口（`S-M06`）

- **`reconcileStaleOrders(ctx, report)`**（`apps/server/src/payments/orders.ts`）
  - Schedule: `server.js` 独立 6 小时 `setInterval`（与 `pollOrders` 的 5 秒周期及 `check_attempts < 10` 契约完全解耦）。
  - Query: `status = 'pending' AND check_attempts >= 10 AND stale_attempts < 28 AND created_at >= now - 7d AND (last_reconcile_at IS NULL OR last_reconcile_at <= now - 6h)`，每次最多 20 单。
  - Behavior: 查微信支付单；`SUCCESS` 走 `applyTransaction` 幂等入账，`CLOSED`/`NOTPAY` 且过期关单，异常累加 `stale_attempts` 与 `last_reconcile_at`。

- **`POST /api/admin/recharges/reconcile-stale`**（管理员 Cookie 鉴权，写审计日志）
  - Input: 无
  - Output: `{ scanned: number, paid: number, closed: number, failed: number }`
  - Error codes: `401 UNAUTHORIZED`、`403 FORBIDDEN`、`503 PAYMENT_NOT_CONFIGURED`

### 4. Android `WebMessageListener` 安全桥接（`N-C01`）

- **原生注册**：移除 `webView.addJavascriptInterface(jsBridge, "_ShanshangNative")`；通过 `WebViewCompat.addWebMessageListener(webView, "_ShanshangNativePort", allowedOriginRules, listener)` 接收 JSON 消息 `{ callId, method, argsJson }`。
- **鉴权不变式**：在 `onPostMessage(view, message, sourceOrigin, isMainFrame, replyProxy)` 中强制要求 `isMainFrame == true` 且 `OriginPolicy.isTrustedBridgeOrigin(sourceOrigin.toString(), prefs.targetUrl, BuildConfig.DEBUG)` 且 `!closed`，回包经 `replyProxy.postMessage(responseJson)` 直接返回给**调用帧本身**（天然绑定文档代次，不再拼装 `evaluateJavascript`）。
- **Web 侧契约**：`kiosk_bridge.js` 内部改用 `window._ShanshangNativePort.postMessage(...)` 与 `onmessage` 派发，对外仍冻结暴露 `window.MagicMirrorKiosk`，`apps/device` 业务调用点零改动。

### 5. 设备端公屏运维设置门禁（`D-V12`）

- **`GET /api/device/config`**（扩展既有输出字段）
  - 新增字段：`maintenancePinConfigured: boolean`（不返回 PIN 原文或哈希）。
- **`POST /api/device/maintenance/verify`**（设备 Bearer 鉴权）
  - Input: `{ pin: string }`（6 位数字 `^\d{6}$`）
  - Output: `{ ok: true, validUntil: number }`（10 分钟维护会话）或 `403 INVALID_PIN` / `429 PIN_LOCKED`（单设备连续 5 错锁 60 秒）。
- **`PUT /api/admin/settings`**（扩展既有管理员设置）
  - 可选字段：`deviceMaintenancePin?: string`（6 位数字，服务端 PBKDF2-SHA256 盐值哈希存入 `setting` 表 `device_maintenance_pin_hash`，接口永不回传明文）。
- **设备端触发交互**：`demoHome.js` 移除公开醒目设置按钮（改为点击左上角/标题 5 连点触发 PIN 弹窗，验证通过后打开 `deviceSettings`）；断网离线时可回落校验最近一次同步到本地加密/摘要缓存的维护盐值哈希。

## Data Model

新增单一顺序迁移 `apps/server/src/migrations/028_architecture_hardening.sql`：

1. **`rt_capability`**（渲染能力租约表，真相源 = 服务端签发与吊销状态）
   - `token_id TEXT PRIMARY KEY`（随机 24B base64url）
   - `device_id INTEGER NOT NULL REFERENCES device(id)`
   - `scope TEXT NOT NULL CHECK(scope IN ('tryon','character','test'))`
   - `entitlement_type TEXT NOT NULL CHECK(entitlement_type IN ('tryon','character_order','test_access'))`
   - `entitlement_id TEXT NOT NULL`（试穿用 `device:<id>:<ts>`，角色用 `order_no`，测试用 `test_access.id`）
   - `model TEXT NOT NULL`
   - `ref_hash TEXT`
   - `upstream_session_id TEXT`
   - `max_deadline_at INTEGER NOT NULL`
   - `revoked_at INTEGER`
   - `created_at INTEGER NOT NULL`
   - 索引：`idx_rt_cap_entitlement(entitlement_type, entitlement_id)`、`idx_rt_cap_device_active(device_id, revoked_at, max_deadline_at)`、`uq_rt_cap_session(upstream_session_id) WHERE upstream_session_id IS NOT NULL`

2. **`tryon_billing_session`**（服务端权威试穿计费会话，真相源 = 服务端代理转发时间线）
   - `id INTEGER PRIMARY KEY AUTOINCREMENT`
   - `device_id INTEGER NOT NULL REFERENCES device(id)`
   - `rt_session_id TEXT NOT NULL UNIQUE`
   - `token_id TEXT NOT NULL REFERENCES rt_capability(token_id)`
   - `active_garment_id INTEGER REFERENCES garment(id)`
   - `active_merchant_id INTEGER REFERENCES merchant(account_id)`
   - `segment_started_at INTEGER`
   - `billed_ms INTEGER NOT NULL DEFAULT 0`
   - `segment_seq INTEGER NOT NULL DEFAULT 0`
   - `started_at INTEGER NOT NULL`
   - `last_heartbeat_at INTEGER NOT NULL`
   - `closed_at INTEGER`
   - 索引：`idx_tryon_bill_open(closed_at, last_heartbeat_at)`、`idx_tryon_bill_device_time(device_id, started_at)`

3. **`recharge_order` 扩展列**
   - `ALTER TABLE recharge_order ADD COLUMN stale_attempts INTEGER NOT NULL DEFAULT 0;`
   - `ALTER TABLE recharge_order ADD COLUMN last_reconcile_at INTEGER;`
   - 索引：`idx_recharge_stale(status, check_attempts, last_reconcile_at)`

4. **`setting` 表复用键**
   - `device_maintenance_pin_hash`（格式 `pbkdf2$<salt_b64>$<hash_b64>`，默认未配置时沿用管理员初始化引导或环境变量 `DEVICE_MAINTENANCE_PIN`）

## Key Decisions

### 1. 服务端权威试穿计费与旧端兼容边界（DEC-1）
- **Problem**：当前设备端通过 `POST /device/tryon/segments` 自行上报 `durationMs` 与 `garmentId`，任意掌握合法设备凭证的攻击者可单批上报 500 分钟把任意合作商家余额扣成负数触发隐藏，或不报/报 0 白嫖算力。
- **Solution**：将试穿计费真相源迁至服务端 RT 代理链——创建房间建账、切衣事件按服务端时钟切换活跃服饰并结算前一段、心跳每 30 秒推进水位、关闭或 45 秒失联自动清扫尾段；同时通过配置模式 `authoritative` / `hybrid` 兼容尚未升级的旧客户端，并对客户端自报施加代理真实时长与在架可见性硬上界。
- **Cost**：计费颗粒度依赖代理切衣与心跳到达时间（网络抖动可能引入 ±2–5 秒边界误差，且未走代理的纯离屏本地逻辑不再单独计费）；新增 2 张 SQLite 表与一条 15 秒本地超时清扫任务。
- **Why not the alternatives**：
  - *维持现状（不做）*：存在 P0 级别资金恶意扣空与逃费漏洞，公共设备一旦泄密即可打垮全部入驻商家。
  - *立即废除 `/device/tryon/segments` 返回 410*：会导致现网已部署的 Windows 1.0.8 设备在滚动升级期间大面积报错。

### 2. 能力租约网关与单上游会话强制绑定（DEC-2）
- **Problem**：当前 `rt1.` 票据不含订单/测试体验标识，默认有效期近 1 小时且代理不限制同一票据反复调用 `/rt/session` 开新房间，退款或体验结束后旧票据依然可继续消耗昂贵的实时渲染算力。
- **Solution**：签发票据时在 `rt_capability` 持久化唯一 `token_id`、绑定权益主键与紧凑截止时间（付费/测试严格等于准备期 + 体验时长 + 60 秒宽限），首次 `/rt/session` 原子占坑 `upstream_session_id`，后续中继/心跳校验会话一致且权益仍有效，结束或退款瞬间置 `revoked_at` 并异步发上游 `DELETE` 强制关房。
- **Cost**：每次 RT 代理请求增加 1 次 SQLite 主键点查（WAL 内存缓存下 <0.2ms）；付费/测试会话若因上游临时故障掉线，不能复用同一张票据开第二个房间，必须走既有的未完成自动退款重来闭环。
- **Why not the alternatives**：
  - *维持现状（不做）*：1 元 20 秒体验或免费测试票据可被脚本滥用为近 1 小时多并发渲染，造成平台算力无界失血。
  - *仅把票据 TTL 缩短到 90 秒*：依然无法阻止 90 秒内并发开多房间，也无法在提前结束/退款瞬间切断上游连接。

## Migration / Compatibility

- **数据库迁移**：`028_architecture_hardening.sql` 全部为新增表与带默认值 `ADD COLUMN`，无锁表重建，启动即自动应用；生产升级前先按常规脚本备份 SQLite 文件。
- **旧客户端平滑兼容**：
  - 未带 `tid` 的旧 `rt1.` 票据仅在过渡开关 `ALLOW_LEGACY_RT_TOKEN=1` 下放行最多 1 个升级窗口（默认上线 24h 后切为 `0` 彻底拒绝无租约票据）；
  - 设备端 `window.MagicMirrorKiosk` 外部签名零变化，Android 升级 `WebMessageListener` 后直接兼容现有网页与新网页；
  - 设备端首页隐藏门禁上线前在运维文档与后台「平台设置」页明确展示维护 PIN 配置与 5 连点触发说明，UI 自动化脚本同步适配测试 PIN。
