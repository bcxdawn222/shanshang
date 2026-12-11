# Index: security-monitor-hardening

Requirement source: 用户 2026-11-28 连续需求消息与安全防护说明

## Requirements

- R-1: “你帮我用 /tri-agent orca编排，所有模型看看给我加固我的系统” | source: 用户当前消息（2026-11-28）
- R-2: “然后最好有监测系统，一有人逆向可以追溯IP地址立刻封掉这种行不行” | source: 用户当前消息（2026-11-28）
- R-3: “重要的是我的网站加固，让别人找不到我这个是来自xmax” | source: 用户前序消息（2026-11-27，本轮针对多模型审出的残余泄露面持续收口）
- R-4: “分层检测 + 柔性响应：检测到异常不要硬崩溃报错（会被当成调试锚点去 patch），改成功能悄悄降级或标记账号，让攻击者难以确认哪一步被发现” | source: 用户当前消息参考准则（2026-11-28）
- R-5: “核心价值放服务端：客户端越薄、服务端越厚……API 做签名/时间戳校验防止直接绕过前端调 API……许可证在线验证 + 签名票据（短时效、绑定 nonce 防重放，避免验签失败后有兜底容错口子）” | source: 用户当前消息参考准则（2026-11-28）

## Assets

- A-1: `apps/server/src/app.js` 全局 `onRequest` / `onSend` / `setNotFoundHandler` 与 `limiters` | use: extend
  | impact: 所有 `/api/*` 与 `/s/*` 路由均经过该入口；`onRequest` 目前仅加载管理员 Cookie 会话，新增 IP 封禁拦截与扫描计数必须跳过白名单、受保护活跃设备 IP、以及顾客扫码领取路径（`/api/consumer/pickup/`、`/api/consumer/recordings/`、`/s/`）。
- A-2: `apps/server/src/lib/deviceGuard.js` 设备鉴权与 `last_seen_at` 15 秒写节流 | use: extend
  | impact: 所有 `/api/device/*` 鉴权均调用 `deviceAuthFor(ctx)`；扩展记录 `last_seen_ip` 与可选设备请求签名/硬件指纹观测时必须保持写节流，避免 SQLite 锁争用，并保持旧版 Electron 1.0.8 兼容（除非灰度切换）。
- A-3: `apps/server/src/routes/engineProxy.js` 与 `apps/server/src/lib/rtToken.js` 同源代理与 `rt1.*` 票据 | use: modify
  | impact: 浏览器实时试穿/角色体验依赖 `/api/device/rt-token` 与 `/api/device/rt/*`；必须同步联动 `packages/shared/viteRtStealth.mjs` 注入请求头，且递归清洗上游 JSON、强制 `exp` 上限与 `rt_epoch`、收紧 `model` 与 `ref_image_path` 白名单、记录代理会话时长供对账。
- A-4: `packages/shared/src/antiDevtool.ts` 反调试与调试放行模块 | use: modify
  | impact: `apps/device` 与 `apps/admin` 均调用 `initAntiDevtool`；移除可伪造的 `sessionStorage['sl_dbg_ok']` 与前端内置 MD5 摘要，改为服务端签发短时 `HttpOnly` 放行 Cookie，并把单一硬擦屏升级为静默信标上报 + 可选柔性降级。
- A-5: `packages/shared/viteRtStealth.mjs` 构建期 SDK 头部与引用编码插件 | use: extend
  | impact: 负责改写 `@xmaxai/web-sdk` 发往 `/sl/api/device/rt/*` 的请求头与 `ref_image_path`；需扩展为同时携带设备 `Authorization: Bearer`（及后续防重放签名头），使 `/device/rt/*` 不再仅凭单张 `rt1.*` 票据放行。
- A-6: `deploy/nginx/shanshang.conf`、`deploy/nginx/dedicated-https.conf` 与 `deploy/download/index.html` | use: modify
  | impact: 决定线上真实 IP 传递（`X-Forwarded-For $remote_addr`）、旧版安装包 `/mc/download/MagicMirrorDual-Setup-1.0.{3,4,7}.exe` 下线、IP:80 管理接口禁明文 HTTP，以及扫描/枚举路径限速；注意不可破坏现网 1.0.8 广告机当前 `http://47.100.226.164/mc/` 连通性直到客户端切换 HTTPS。
- A-7: `apps/server/src/routes/public.js`（`/api/health`）与 `apps/server/src/routes/device.js`（`/device/register`、`/device/tryon/segments`） | use: extend
  | impact: 隐藏公网健康检查中的 `engineConfigured` 侦察线索；保持现有远程关停心跳通道不被 IP 封禁阻断；用代理侧会话记录与 `segments` 做用量对账告警。
- A-8: `apps/admin/src/views/Shell.vue`、`apps/admin/src/router.js`、`apps/admin/src/views/admin/Devices.vue` | use: extend
  | impact: 总后台新增「安全中心」菜单与路由（仅超级管理员可见），设备列表联动展示出口 IP / 风险标记 / 一键重置票据（`rt_epoch+1`）与吊销设备令牌。
- A-9: `magicmirror-dual/package.json`、`magicmirror-dual/electron/main.cjs`、`magicmirror-dual/electron/device-identity.cjs` | use: extend（P1/1.0.9 客户端阶段）
  | impact: 当前 1.0.8 无自动更新，改客户端需生成 1.0.9 安装包并现场/远程覆盖升级；涉及将默认 `ours.url` 切到 `https://ntylxxgc.top/mc/`、本地设置桥 `127.0.0.1:17865` 加随机令牌、退出前记录调试参数拦截标记并在下次联网上报。
- A-10: 全仓既有等价物搜索记录（安全监测 / IP 封禁 / 蜜罐） | use: search-verified
  | impact: 已检索 `apps/server/src/migrations/001_init.sql`..`025_hot_indexes.sql`、`apps/server/src/lib/`、`apps/admin/src/views/admin/`：仅有 `audit_log`（面向管理员/商家业务操作）与内存版 `FailureLimiter`/`WindowLimiter`（进程重启清空），**无**安全事件持久化表、IP 黑白名单表、蜜罐模块或管理后台安全监控页。

## Exemplars

- E-1: 管理后台监控与操作页 → `apps/admin/src/views/admin/Devices.vue`（列表 + 实时状态 + 开关操作）与 `apps/admin/src/views/admin/Stats.vue`（指标卡与统计面板）
- E-2: 服务端路由与迁移模式 → `apps/server/src/routes/admin.js`（超管权限 `requireAdmin` + `audit_log`）与 `apps/server/src/migrations/025_hot_indexes.sql`

## Carriers

- C-1: 设备远程停用与立即断流 → 现有 `device.status` + `POST /api/device/heartbeat` | reuse — no new carrier
- C-2: 设备活跃出口 IP 与票据强制失效 → `device` 表新增 `last_seen_ip`、`rt_epoch`（可选 `hw_hash`） | minting required（扩展既有 `device` 表）
- C-3: 安全事件流与取证留档 → 新表 `security_event`（独立于业务操作 `audit_log`，高频事件做时间窗口合并与 30 天滚动清理） | minting required（全仓检索确认无等价持久化表）
- C-4: IP 自动 TTL 封禁 / 人工永久封禁 / 白名单 → 新表 `ip_rule`（或 `ip_ban` + `ip_allow`），启动加载到 Fastify 内存缓存并同步刷新 | minting required（全仓检索确认仅有内存限流器无持久化规则表）
- C-5: 代理会话用量对账记录 → 新表 `rt_session_usage`（按 `device_id + session_id` 记录代理心跳/时长，与既有 `tryon_segment` 对比发现“用而不报”） | minting required
- C-6: 服务端调试放行验证 → 新增 `POST /api/debug-bypass` + `GET /api/debug-bypass/status` + `HttpOnly` 签名短时 Cookie | minting required（替换存在绕过缺陷的 `sessionStorage['sl_dbg_ok']` 与前端明文摘要）
- C-7: 蜜罐路由与诱饵令牌 → 复用已下线 `/api/device/xmax-key` + 新增高置信度诱饵路径与 canary 票据比对 | minting required
- C-8: 安全监控全局开关与后台管理接口 → 新增 `SECURITY_MODE=observe|enforce|off` 配置项 + `/api/admin/security/*` 接口与总后台安全中心页 | minting required
