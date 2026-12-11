# 实施任务：security-monitor-hardening

> 依据 `proposal.md`（已于 `2026-11-28 04:54` 获批）与 `design.md`。每项完成后在本文件勾选，并在 `verify.md` 记录验证命令与结果。
> owner 取值：`backend` / `frontend` / `shared` / `ops`。`deps` 为必须先完成的任务编号。
> 所有测试通过 `scripts/manage.py`（或 `.sh`）执行，不直接调用业务模块。

## Group 1 数据库与安全核心底座

- [x] 1.1 编写 `apps/server/src/migrations/026_security_monitor.sql`（按 design.md §3 原样建表、索引、`device` 新列、`security_mode` 初始值）。 | owner: backend | deps: — | 验证：`python scripts/manage.py test releaseMigration.test.js` 通过；新增断言迁移幂等、默认值正确、`security_event` 脱敏 CHECK 生效。
- [x] 1.2 `security/types.ts`：模式、路径组、信号目录（design.md §2.1 全表）、规则与事件行类型。 | owner: backend | deps: — | 验证：`python scripts/manage.py typecheck`。
- [x] 1.3 `security/events.ts`：内存缓冲、60 秒合并键、2 秒/200 键批量事务落库、`redact()`、30/180 天分批清理、`onClose` flush。 | owner: backend | deps: 1.1, 1.2 | 验证：`securityEvents.test.js`（合并计数、清理分级、路径去查询串、`redact` 去除 `rt1.`/`Bearer`/`rtref1:`/长 base64url/URL）。
- [x] 1.4 `security/ipRules.ts`：IP 规范化（含 `::ffff:` 前缀）、IPv4 CIDR 与 IPv6 单地址匹配、规则缓存加载/写穿/过期清理、`protectedIps`（24h 活跃绑定设备，60 秒刷新 + 同步加入）、`adminIps`（2h）。 | owner: backend | deps: 1.1, 1.2 | 验证：`securityGate.test.js` 中 CIDR 匹配、过期失效、保护集合用例。
- [x] 1.5 `security/index.ts`：`createSecurity(ctx)` 组装、读取模式（环境变量 > setting > observe）、定时器 `unref` 与 `onClose` 清理；`config.js` 增加 `security.*` 与 `xmax.tryonModel`；`deploy/server.env.example` 增加配置项说明（不写真实值）。 | owner: backend | deps: 1.3, 1.4 | 验证：现有全部测试在不设任何新环境变量时通过（`python scripts/manage.py test`）。

## Group 2 代理 / 鉴权 / 反调试服务端加固

- [x] 2.1 `security/gate.ts`：`classifyPath`、`securityGate` 判定顺序（design.md §1.2）、伪装拦截响应、IP 积分窗口、软降级、TTL 梯度自动封禁、C 组 404 限速（`onResponse`）；在 `app.js` 中注册到既有会话钩子之后。 | owner: backend | deps: 1.5 | 验证：`securityGate.test.js`（observe/enforce/off、三层保护、H/C 组隔离、TTL 梯度、`would_block`、拦截响应与 notFound 一致）。
- [x] 2.2 `lib/deviceGuard.js`：写节流内同时更新 `last_seen_ip`（IP 变化时也写）；已绑定设备鉴权成功同步加入 `protectedIps`；5 分钟内第二个出口 IP 发 `dev.multi_ip`；可选 `X-Device-Hw` 观察写入 `hw_hash` / 发 `hw.change`。 | owner: backend | deps: 1.4 | 验证：`device.test.js` 新增用例；现有设备测试全部通过；同一设备 15 秒内多次请求只写库一次。
- [x] 2.3 `routes/securityTraps.ts`：四个蜜罐路由、`/api/sec/b` 信标、诱饵票据/引用比对工具函数；`app.js` 的 notFound 识别扫描特征发 `scan.path`；登录/改密/设备注册限流拒绝时发 `auth.limited` / `reg.limited`。 | owner: backend | deps: 1.5 | 验证：`securityTraps.test.js`（蜜罐响应与 notFound 逐项一致、信标恒 204、限速静默、canary 命中）。
- [x] 2.4 `routes/debugBypass.ts`：`POST`/`GET status`/`DELETE` 三个接口、SHA-256 与明文两种配置、HMAC 签名 Cookie、IP 失败限流（失败限制期内恒 403）、`dbg.fail`。 | owner: backend | deps: 1.5 | 验证：`debugBypass.test.js`；日志与事件中搜不到测试口令与 Cookie 值。
- [x] 2.5 `lib/rtToken.js`：新载荷 `{k,d,e,p,m,s,r}`、硬到期、旧票据兼容判定、解封失败原因区分（expired / forged）；三处签发点（`engineProxy.js` rt-token、`consumer/sessions.ts`、`consumer/testAccess.ts`）传入 epoch/model/scope/参考图哈希，`model_snapshot` 为空时返回 410。 | owner: backend | deps: 1.1 | 验证：`engineProxyHardening.test.js` 票据用例；`consumer.test.js`、`consumerTestAccess.test.js`、`characterDuration.test.js` 通过。
- [x] 2.6 `routes/engineProxy.js`：design.md §4.3 校验顺序（canary → 解封 → Bearer 两阶段 → 设备状态与 epoch → 体白名单 → 转发）；`rt-token` 缓存随 epoch 失效；`decodeRtRefStrict` 与参考图归属校验；递归 `scrubUpstreamJson`（OPAQUE_KEYS 不改动）。`packages/shared/src/rtCodec.ts` 增加 `decodeRtRefStrict`。 | owner: backend + shared | deps: 2.5, 2.1 | 验证：`engineProxyHardening.test.js`（mismatch、no_bearer warn/require、model、字段、ref、递归清洗、modelExtra 原样）；`xmaxConnection.test.js` 通过。
- [x] 2.7 `security/usage.ts`：代理会话用量缓冲与 30 秒批量 upsert；按设备按日与 `point_ledger` 试穿扣费对账（已确认 `TRYON_CONSUME`），前一日缺口发 `usage.gap`。 | owner: backend | deps: 2.6 | 验证：`engineProxyHardening.test.js` 对账用例（用而不报产生告警，如实上报不产生，当日不自动告警）。
- [x] 2.8 `routes/public.js` 去掉 `engineConfigured`；更新 `admin.test.js`、`device.test.js` 断言。 | owner: backend | deps: — | 验证：两个测试文件通过。

## Group 3 Web 前端：静默信标、柔性降级与 Bearer 注入

- [x] 3.1 `packages/shared/viteRtStealth.mjs`：`__rtDeviceAuth` 运行时辅助与请求头补丁替换串；存储键与 `apps/device/src/api.js` 导出的常量保持一致；可选 `VITE_RT_CANARY` 诱饵常量挂 `globalThis.__rtCfg` 防摇树/混淆删除。 | owner: shared | deps: 2.6 | 验证：`python scripts/manage.py build admin device` 与 `security-frontend-check` 通过（混淆前插件单测断言出现 `Authorization` 与 `shanshang.device`，混淆构建零泄露门禁与真机 Playwright 诱饵校验通过）。
- [x] 3.2 `packages/shared/src/antiDevtool.ts`：删除 sessionStorage 放行、内嵌 MD5、`renderProtectedFallback`、disable-devtool 的 `md5`/`tkName`；实现 URL 参数提交后 `replaceState` 去参、1500ms 状态查询、信标（每页一次）、`isDegraded()`；签名改为 `initAntiDevtool(disableDevtool, { isProd, apiBase, app, onDetected? }): Promise<void>`。 | owner: shared | deps: 2.4, 2.3 | 验证：`security-frontend-check` 11/11 通过；禁用字符串全仓搜索为 0。
- [x] 3.3 设备前台接入：`apps/device/src/main.js` 按新签名调用（`app:'device'`）；`views/tryon.js`、`views/character.ts`、`views/cameraWarmup.ts` 会话入口检查 `isDegraded()` 并走现有“连接失败”分支；`apps/admin/src/main.js` 按新签名调用（`app:'admin'`，不降级）。 | owner: frontend | deps: 3.2 | 验证：`python scripts/manage.py typecheck`、`build admin device`、`device-ui-check` 回归通过。
- [x] 3.4 新增 `scripts/security-frontend.test.mjs` 并在 `scripts/manage.py` 增加 `security-frontend-check`。 | owner: shared | deps: 3.2 | 验证：`python scripts/manage.py security-frontend-check` 通过（11/11）。

## Group 4 总后台安全监控中心

- [x] 4.1 `routes/adminSecurity.ts`（拆分为 `adminSecurity.ts` / `adminSecurityQueries.ts` / `adminSecurityCommon.ts`）：design.md §4.5 全部 14 个接口，`requireAccount('admin')`，写操作 `writeAudit`；封禁受保护 IP / 自身 IP 按 E5 统一返回 409 `IP_PROTECTED`；`revoke` 需 `{confirm:true}`。`routes/admin.js` 设备列表增加 `lastSeenIp`、`rtEpoch`。 | owner: backend | deps: 2.1, 2.2, 2.7 | 验证：`adminSecurity.test.js` 全部通过。
- [x] 4.2 `apps/admin/src/views/admin/security/types.ts`：各接口响应类型与入口校验函数（无 `any`），并纳入 `apps/admin/tsconfig.json`。 | owner: frontend | deps: 4.1 | 验证：`python scripts/manage.py typecheck`。
- [x] 4.3 `Security.vue` 与 `security/{Overview,Events,IpRules,Devices,Honeypots,Timeline}.vue`：指标卡与 24h 趋势、事件流筛选与时间线抽屉、IP 规则与受保护 IP 视图、一键清空自动封禁、设备风险与重置票据/吊销、蜜罐统计、模式切换与二次确认。 | owner: frontend | deps: 4.2 | 验证：`python scripts/manage.py build admin device` 与 `security-ui-check`（17 截图）通过。
- [x] 4.4 `router.js` 增加 `security` 路由；`Shell.vue` 总后台菜单增加入口；`Devices.vue` 增加出口 IP 列与“重置票据”按钮。 | owner: frontend | deps: 4.3 | 验证：`security-ui-check` 确认商家菜单隔离与入口正常。
- [x] 4.5 新增 `scripts/ui-security.mjs` 并在 `scripts/manage.py` 增加 `security-ui-check`。 | owner: frontend | deps: 4.4 | 验证：`python scripts/manage.py security-ui-check` 通过（17 截图存入 `screens/` 与 `screens.md`）。

## Group 5 Nginx 配置收口与全栈测试验证

- [x] 5.1 `deploy/nginx/shanshang.conf`：1.0.3/1.0.4/1.0.7 三个 `location =` 改为 `return 302 /mc/download/MagicMirrorDual-Setup-1.0.8.exe;`。 | owner: ops | deps: — | 验证：静态契约校验通过（本地无 nginx/Docker，`nginx -t` 列入上线前现场核验）。
- [x] 5.2 `deploy/nginx/dedicated-https.conf`：IP:80 server 块增加 `/sl/api/auth/`、`/sl/api/admin/`、`/sl/api/merchant/`、`/sl/api/debug-bypass` 返回 403 JSON，`/mc/` 与设备接口不变。 | owner: ops | deps: — | 验证：静态契约校验通过（真实 `nginx -t` 与 `curl` 列入 5.5 现场验收）。
- [x] 5.3 全栈回归：`test`（245/245）、`typecheck`、`build admin device`、`security-frontend-check`（11/11）、`security-ui-check`（17 截图）、`identity-check`、`device-ui-check`。 | owner: backend + frontend | deps: 1.*–4.* | 验证：全量通过。
- [x] 5.4 内部运维手册：`docs/05-项目状态/2026-11-28-全栈安全监测与防逆向二次加固运维手册.md`（仅内部 md，不另出 `.txt`）。 | owner: ops | deps: 5.1, 5.2 | 验证：文档已落盘且与仓库脚本/配置一致。
- [x] 5.5 生产部署与现场冒烟（已于 2026-11-28 发布 `/opt/shanshang/releases/20261128-074300-security-monitor`，`nginx -t` + 全套 10 项公网 `curl` 冒烟全部通过）。 | owner: ops | deps: 5.3, 5.4 | 验证：上线后执行 `nginx -t`、`curl` 校验与线上后台安全中心冒烟。

## 并行关系

- Group 1–2（backend）与 Group 3–4.2~4.5（frontend + shared）已通过两路独立 `codex` worker 并行实现、零文件冲突。
- 接下来由非实施者（新上下文 `claude-opus-5-5`）执行 Stage 4 独立核验（`$spec-verify` → `verify.md` round 1）。
