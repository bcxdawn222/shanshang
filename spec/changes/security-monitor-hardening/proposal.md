# Proposal: security-monitor-hardening

## Why

用户要求在 v1 安全基线之上继续加固（R-1），并希望“有人逆向时能追溯 IP 并立即封禁”（R-2），同时继续隐藏上游供应商身份（R-3），检测到异常时不要用显眼的报错暴露检测点（R-4），把校验放在服务端、让客户端无法绕过前端直接调用接口白嫖算力（R-5）。

Stage 1 多模型审计在代码中核实了以下可利用缺口：
- 前端反调试可被 `sessionStorage['sl_dbg_ok']='1'` 绕过，口令 MD5 摘要嵌在前端可离线枚举；
- `/api/device/rt/*` 只凭 `rt1.*` 票据放行，不要求设备身份；上游返回 `null` 到期时间时票据永不过期；
- `/rt/session` 原样透传任意字段与模型；relay 的 `ref_image_path` 接受明文 URL，可越权调用角色模型与任意参考图；
- 上游响应只清洗顶层 `message`，嵌套字段仍可能出现品牌词；
- 扣费只依据客户端自报的 segments，没有服务端对账；
- 未加固的旧安装包 1.0.3/1.0.4/1.0.7 仍公开下载；
- IP:80 明文 HTTP 可访问登录与管理接口；
- 公网 `/api/health` 暴露 `engineConfigured`；
- 系统没有任何安全事件持久化、IP 黑白名单或后台安全监控页面（A-10）。

监测封禁的能力边界（多模型一致结论）：服务端只能感知“在线调用本站接口”的行为，离线解包、静态分析不可感知；IP 只能定位到出口公网地址。商场多台广告机共用出口 IP，按 IP 自动封禁存在整店停业的风险。因此本变更以服务端不可伪造信号为主，处置优先级为设备/票据维度吊销 > 路径组限速与软降级 > IP 短 TTL 封禁，并默认以观察模式上线。

## What

**数据库与安全底座**
- 新增迁移 `026_security_monitor.sql`：`security_event`、`ip_rule`、`rt_session_usage` 三张表与索引，`device` 增加 `last_seen_ip`、`rt_epoch`、`hw_hash`，`setting.security_mode` 默认 `observe`。 | refs: R-2 | verify: `python scripts/manage.py test releaseMigration.test.js securityEvents.test.js` 通过；测试断言迁移后三表存在、`device` 新列默认值正确、`security_mode='observe'`、向 `security_event.note` 插入含 `rt1.` 或 `Bearer` 的值触发 CHECK 失败。
- 安全事件内存缓冲：60 秒同键合并、每 2 秒或满 200 键批量落库，30 天滚动清理（D 级与蜜罐 180 天），事件中不保存请求头、请求体、Cookie 与查询串。 | refs: R-2 | verify: `securityEvents.test.js` 用注入时钟发出 500 次同键信号后 flush，表中只有 1 行且 `count=500`；把时钟拨到 31 天后执行 purge，S 级事件被删除，D 级事件保留；带查询串的路径落库后不含 `?`。

**IP 规则、三层保护与路径组隔离**
- Fastify `onRequest` 安全门禁：IP 规则内存缓存 + SQLite 持久化；判定顺序为模式 → 管理员会话 → 白名单 → 路径组 → 封禁规则 → 保护集合。 | refs: R-2 | verify: `securityGate.test.js` 断言人工封禁 IP 在 `observe` 下访问 `/api/admin/*` 与 `/api/device/garments` 得到与 notFound 完全相同的 404；`off` 模式下同一请求放行。
- 三层保护：人工白名单、24 小时内有已绑定设备心跳的出口 IP、2 小时内有管理员会话的 IP，均不受 IP 维度拦截。 | refs: R-2 | verify: `securityGate.test.js` 断言已绑定设备心跳过的 IP 被加入封禁规则后，同 IP 请求仍放行，并写入 `action='skipped_protected'` 事件；`enforce` 下同 IP 触发 D 级信号也不生成自动封禁规则。
- 路径组隔离：心跳/状态/注册（H 组）与顾客领取/录像/快照（C 组）永不受 IP 规则影响；C 组仅按本组 404 枚举做每 IP 每分钟 30 次限速。 | refs: R-2 | verify: `securityGate.test.js` 断言被人工封禁的 IP 仍能调用 `/api/device/heartbeat` 与 `/api/consumer/pickup/*`、`/s/*`；对 C 组连续 31 次 404 后第 31 次返回 429。
- 自动封禁仅在 `enforce` 且 IP 不在保护集合时生效：D 级信号立即封禁，积分 ≥60 软降级 5 分钟（引擎组返回伪装的繁忙响应），≥100 封禁；TTL 按 15 分钟 / 60 分钟 / 24 小时 / 7 天递增，自动规则不会成为永久规则。 | refs: R-2, R-4 | verify: `securityGate.test.js` 用注入时钟断言四次连续触发后 `ip_rule.expires_at - now` 依次为 15m/60m/24h/7d，且每次到期后自动失效；`observe` 下同样触发只产生 `would_block` 事件、不写 `ip_rule`。

**蜜罐、诱饵与静默信标**
- 蜜罐路由 `/api/device/xmax-key`、`/api/device/rt/raw-key`、`/api/internal/upstream-config`、`/api/admin/debug/env`，响应与 notFound 完全一致；notFound 识别通用扫描路径；可选诱饵票据/诱饵引用比对。 | refs: R-2, R-4 | verify: `securityTraps.test.js` 断言蜜罐响应的状态码、响应体、响应头与随机不存在路径一致，且产生 `hp.path` 事件；配置 `SECURITY_CANARY_SHA256` 后提交对应票据产生 `hp.canary`。
- 静默信标 `POST /api/sec/b`：任何输入都返回 204，每 IP 每分钟 20 次，超额静默丢弃。 | refs: R-2, R-4 | verify: `securityTraps.test.js` 断言合法体、非法体、超额请求均为 204 且无响应体；仅合法且未超额的请求写入 `beacon.devtool` 事件。

**服务端调试放行**
- 删除前端 `sessionStorage` 放行与内嵌 MD5，改为 `POST /api/debug-bypass` 服务端校验后签发 4 小时 `HttpOnly; SameSite=Strict` 签名 Cookie `sl_dbg`，`GET /api/debug-bypass/status` 返回是否放行，`DELETE` 清除。 | refs: R-4, R-5 | verify: `debugBypass.test.js` 断言正确口令返回 204 与 HttpOnly Cookie，status 为 `enabled:true`；篡改 Cookie 或过期后为 `false`；错误口令 5 次后正确口令也返回 403；未配置口令时恒 403；`grep -rE "sl_dbg_ok|DEFAULT_BYPASS_MD5" packages apps/*/src` 无结果；构建产物中搜不到口令摘要。

**引擎代理与票据收紧**
- `rt1.*` 票据强制硬到期 `e`（上游为 `null` 时取 `keyExpireSeconds` 上限），内嵌 `rt_epoch`、授权模型、授权范围与参考图哈希；三处签发点（服饰试穿、付费角色、已授权测试角色）各自写入授权模型。 | refs: R-5 | verify: `engineProxyHardening.test.js` 断言上游返回 `expireTimestamp:null` 时签发的票据在 `keyExpireSeconds+60s` 后被拒绝；管理员调用 `rt-epoch` 后旧票据返回 401。
- `/api/device/rt/*` 叠加设备 Bearer 校验：Bearer 设备与票据设备不一致时一律拒绝；缺少 Bearer 时按 `SECURITY_RT_BEARER=warn|require` 两阶段处理（默认 `warn` 放行并记录）。 | refs: R-5 | verify: `engineProxyHardening.test.js` 断言设备 A 的票据配设备 B 的 Bearer 返回 401 且产生 `rt.mismatch`；无 Bearer 在 `warn` 下 200 并产生 `rt.no_bearer`，在 `require` 下 401。
- 请求体严格白名单：`/rt/session` 只允许 `{model}` 且须等于票据授权模型；relay 的 `modelId` 同样校验；`ref_image_path` 必须为 `rtref1:`，试穿票据须解码为本设备可见服饰的参考图，角色/测试票据须匹配签发时的参考图哈希。 | refs: R-5 | verify: `engineProxyHardening.test.js` 断言：试穿票据请求角色模型返回 403；多余字段返回 400；明文 URL 或其他商户服饰的引用返回 400；已授权测试设备的角色票据以 `config.consumer.characterModel` 与其参考图正常转发（200）；付费角色订单票据正常转发；现有 `xmaxConnection.test.js`、`consumerTestAccess.test.js`、`consumer.test.js` 全部通过。
- 上游 JSON 递归品牌词清洗：消息类字段整段替换，其他字段替换品牌片段，`modelExtra` 等不透明凭证字段不做改动。 | refs: R-3 | verify: `engineProxyHardening.test.js` 用假上游返回 `{data:{nested:{message:"xmax ..."}, host:"api.xmax..."}, modelExtra:"<含 xmax 字母的串>"}`，断言响应中除 `modelExtra` 原值外不再匹配 `/xmax|22duck/i`，`modelExtra` 与上游逐字一致。
- 代理会话用量记录与对账：按上游 `sessionUid` 记录创建/心跳/关闭，按设备按日与 `point_ledger` 试穿时长比对，缺口超过 3 分钟且超过 20% 时发出 `usage.gap` 告警。 | refs: R-5 | verify: `engineProxyHardening.test.js` 模拟 10 分钟心跳但只上报 2 分钟 segments，次日对账产生 `usage.gap`；如实上报时不产生。
- 公网 `/api/health` 去掉 `engineConfigured`。 | refs: R-3 | verify: `admin.test.js`、`device.test.js` 更新后断言响应只有 `ok`、`now` 两个字段。

**Web 前端**
- `viteRtStealth.mjs` 在 SDK 请求头中注入 `Authorization: Bearer <设备令牌>`（运行时读取 `localStorage['shanshang.device']`），补丁点未命中时构建失败；可选注入诱饵常量。 | refs: R-5 | verify: `python scripts/manage.py build` 成功；新增构建产物检查断言设备前台 rt chunk 中出现 `Authorization` 与 `shanshang.device`，且仍不出现 `/xmax|22duck/i` 与上游域名。
- 反调试改为“静默信标 + 柔性降级”：删除整页“页面受保护”提示；设备前台检测触发后发信标一次，并让新的试穿/角色/预热会话走现有“连接失败”分支，进行中的会话不中断；后台只发信标。 | refs: R-4 | verify: 新增 `scripts/security-frontend.test.mjs`（`node --test`）断言模拟 `ondevtoolopen` 后 `isDegraded()` 为真且只发出一次信标请求、admin 模式下不降级；`grep -r "页面受保护" packages apps/*/src` 无结果。

**总后台安全中心**
- 新增总后台「安全中心」（`role='admin'` 可见）：总览指标、模式切换、事件流筛选与单 IP/单设备时间线、IP 封禁/解封/转永久/白名单、受保护 IP 列表、一键清空自动封禁、设备风险列表与一键重置票据/吊销令牌、蜜罐命中统计；全部操作写 `audit_log`；设备管理列表增加出口 IP 与重置票据。 | refs: R-2 | verify: `adminSecurity.test.js` 断言商家与未登录请求访问 `/api/admin/security/*` 得到 401/403；每个写接口产生对应 `audit_log.action`；封禁受保护 IP 未带 `confirmProtected` 返回 409；`clear-auto` 只删除自动封禁；`python scripts/manage.py typecheck` 与 `build` 通过；新增 `scripts/ui-security.mjs` 浏览器检查截图覆盖六个页签的桌面与手机宽度。

**Nginx 收口**
- 旧安装包 1.0.3/1.0.4/1.0.7 改为 302 到 1.0.8；IP:80 的 `/sl/api/auth/`、`/sl/api/admin/`、`/sl/api/merchant/`、`/sl/api/debug-bypass` 返回 403；IP:80 的 `/mc/` 与设备接口保持不变。 | refs: R-1, R-3 | verify: `nginx -t` 通过；部署后 `curl -sI http://<IP>/mc/download/MagicMirrorDual-Setup-1.0.7.exe` 为 302 且 `Location` 指向 1.0.8；`curl -s -o /dev/null -w "%{http_code}" -X POST http://<IP>/sl/api/auth/login` 为 403；`curl http://<IP>/sl/api/device/status` 仍返回 401（接口可达）；`python scripts/manage.py test` 全部通过。

### Not in this change

- Electron 1.0.9：默认地址切换到 HTTPS 域名、本机设置桥 `127.0.0.1:17865` 增加随机令牌、调试参数拦截标记上报、硬件特征哈希上报（本轮 `hw_hash` 只建列）。
- 设备 API 全量 HMAC-SHA256 + 时间戳 + Nonce 请求签名与防重放。
- Nginx `limit_req` / fail2ban / CrowdSec / OpenResty 动态封禁。
- 自研 WebRTC 媒体中继（SFU）或任何隐藏声网/TRTC 媒体面流量的方案。
- 飞书、企业微信、短信、邮件等外部告警推送（本轮只在后台展示）。
- 可配置的积分阈值与 TTL 后台设置页（本轮为代码常量）。

## How

**已定决策与理由（实施者无需再查 research.md）**
- **DEC-1 封禁执行层**：采用 Fastify `onRequest` 内存缓存 + SQLite 持久化，不在每次封禁时改 Nginx 并 reload，暂不引入 CrowdSec。理由：设备活跃 IP 保护、路径组隔离、TTL 到期需要设备绑定状态与会话信息，这些只有应用进程知道；内存判定毫秒级生效，不 reload 就不会打断广告机长连接与上传。
- **DEC-2 三层防误封与路径组隔离**：人工白名单 + 24h 活跃绑定设备出口 IP + 2h 管理员会话 IP 三层豁免；活跃门店出口 IP 严禁自动 IP 封禁，改走设备令牌吊销/停用/`rt_epoch` 失效；心跳通道与顾客领取页不受其他路径组的 IP 规则连带影响。理由：商场 NAT 下封一个 IP 等于整店停业，且会切断远程开关。
- **DEC-3 立即修复已实锤缺口**：移除 `sessionStorage['sl_dbg_ok']` 与前端 MD5，改为服务端短时 HttpOnly Cookie；递归清洗上游 JSON；禁止 `exp=null`；禁止无授权透传角色模型与明文 `ref_image_path`；隐藏 `/api/health` 的 `engineConfigured`。理由：均已在代码中核实可利用，且不影响现网广告机。
- **DEC-4 总后台安全中心**：独立页面，仅 `role='admin'` 可见；所有手工封禁/解封/拉白/改模式/重置票据/吊销写入既有 `audit_log`。理由：与现有后台权限与审计体系一致（参照 `Devices.vue`、`Stats.vue`、`routes/admin.js`）。
- **DEC-5 Nginx IP:80 收口**：立即禁止 IP:80 明文访问 `/sl/api/auth/`、`/sl/api/admin/`、`/sl/api/merchant/`（本设计追加 `/sl/api/debug-bypass`），保留 IP:80 `/mc/` 与设备接口。理由：现网 1.0.8 的 `ours.url` 是 `http://<IP>/mc/`，设备接口不能断；管理口令不应走明文。
- **DEC-6 观察模式上线**：`security_mode` 默认 `observe`，后台一键切 `enforce`；自动封禁 15 分钟起递增、上限 7 天，永久封禁只能人工；手工封禁/解封/清空自动封禁在任何非 `off` 模式下都可用。理由：上线首日即可人工处置，同时用真实门店流量确认零误伤后再开自动封禁。
- **DEC-7 下线旧安装包**：1.0.3/1.0.4/1.0.7 改 302 到 1.0.8，并删除服务器上的旧文件。理由：旧包早于 fuses/bytenode 加固；已安装旧版的设备不受影响。
- **DEC-8 静默信标 + 柔性降级**：去掉“页面受保护”整页提示；设备前台触发后发信标并暗中让新会话走“连接失败”分支；后台只发信标。理由：不给攻击者明确的补丁点（R-4），同时不打断管理员排障。
- **DEC-9 本轮范围**：服务端 + Nginx + Web 前端（设备前台与总后台）；Electron 1.0.9 列入下一版本。理由：现网无自动更新，客户端改动需现场重装；本轮全部改动可零停机上线。
- **DEC-10 设备鉴权兼容方案**：`/rt/*` 叠加设备 Bearer（构建期注入）+ `rt_epoch` + `exp` 硬上限 + 严格 model/字段/参考图校验 + 用量对账 + 硬件哈希观察（不拒连）；全量 HMAC + Nonce 留到下一批。理由：立即封堵票据脱离设备复用、越权透传与用而不报，且兼容 1.0.8。

**关键实现约束**（详见 `design.md`）
- 模型白名单随票据下发：试穿票据授权 `config.xmax.tryonModel`（新增，默认 `'x2.1'`，与前端 `TRYON_MODEL` 一致）；付费角色票据授权订单 `model_snapshot`；已授权测试设备（例如 6/14/15 号设备）的角色票据授权 `consumer_test_access.model_snapshot`（来自 `config.consumer.characterModel`）。因此不存在全局模型列表误拦正常试穿或已授权角色体验的情况。
- 旧票据（缺少 epoch/model 字段且到期时间有限）在到期前兼容，`null` 到期的旧票据一律拒绝。
- `SECURITY_RT_BEARER` 先 `warn`：总览页 `noBearer` 连续 48 小时为 0 后，再改 `require` 并重启服务。
- 校验失败统一返回现有通用文案，不区分具体原因（R-4）。
- 安全模式只决定 IP 自动封禁是否执行；票据、Bearer、模型、参考图校验在所有模式下（包括 `off`）都执行，因为它们属于接口契约。
- 所有新增服务端代码放在 `apps/server/src/security/`（≤8 个文件）与三个新路由文件；单文件目标 ≤300 行。

**新增文件**
- `apps/server/src/migrations/026_security_monitor.sql`
- `apps/server/src/security/{types.ts, ipRules.ts, events.ts, gate.ts, usage.ts, index.ts}`
- `apps/server/src/routes/{securityTraps.ts, debugBypass.ts, adminSecurity.ts}`
- `apps/server/test/{securityEvents.test.js, securityGate.test.js, securityTraps.test.js, debugBypass.test.js, engineProxyHardening.test.js, adminSecurity.test.js}`
- `apps/admin/src/views/admin/Security.vue`、`apps/admin/src/views/admin/security/{Overview.vue, Events.vue, IpRules.vue, Devices.vue, Honeypots.vue, types.ts}`
- `scripts/security-frontend.test.mjs`、`scripts/ui-security.mjs`（并在 `scripts/manage.py` / `scripts/manage.sh` 增加 `security-ui-check` 与 `security-frontend-check` 动作）

**修改文件**
- 服务端：`app.js`、`config.js`、`lib/rtToken.js`、`lib/deviceGuard.js`、`routes/engineProxy.js`、`routes/public.js`、`routes/admin.js`、`consumer/sessions.ts`、`consumer/testAccess.ts`、`test/admin.test.js`、`test/device.test.js`
- 共享：`packages/shared/src/antiDevtool.ts`、`packages/shared/src/rtCodec.ts`、`packages/shared/viteRtStealth.mjs`
- 设备前台：`apps/device/src/main.js`、`apps/device/src/api.js`、`apps/device/src/views/{tryon.js, character.ts, cameraWarmup.ts}`
- 后台：`apps/admin/src/main.js`、`apps/admin/src/router.js`、`apps/admin/src/views/Shell.vue`、`apps/admin/src/views/admin/Devices.vue`
- 部署：`deploy/nginx/shanshang.conf`、`deploy/nginx/dedicated-https.conf`、`deploy/server.env.example`

**兼容迁移步骤**
1. 合并后先在本地执行 `python scripts/manage.py test`、`typecheck`、`build`、`security-frontend-check`、`security-ui-check`。
2. 服务器 `server.env` 增加 `DEVTOOL_BYPASS_SHA256`（运维自行计算，不进仓库）、`SECURITY_RT_BEARER=warn`，`SECURITY_MODE` 不设置（由后台控制）。
3. 部署服务端（026 迁移自动执行）→ 部署设备前台与后台静态文件 → 更新 Nginx 片段并 `nginx -t` 后 reload → 删除 `/opt/shanshang/downloads/` 下 1.0.3/1.0.4/1.0.7 旧包目录。
4. 部署选在营业低峰；部署后约 1 小时内旧票据自然过期。
5. 观察 1–2 周 `would_block` 与 `noBearer` 数据，再由用户决定切 `enforce` 与 `require`。

## Risk

- **商场 NAT 误封**：三层保护与路径组隔离限制了影响范围；`observe` 默认上线。若仍出现误封：后台“清空自动封禁”一键删除全部自动规则，并把模式切回 `observe`；紧急情况可在 `server.env` 设 `SECURITY_MODE=off` 并重启服务（此时 IP 规则完全不执行，票据契约校验仍执行）。
- **旧页面缺少 Bearer**：`warn` 阶段不拒绝，仅记录；切到 `require` 后如发现某台设备试穿失败，改回 `warn` 并重启即可恢复，同时提示现场刷新该设备页面。
- **模型/参考图校验误拦**：已授权测试设备与付费角色订单的模型随票据下发，由测试覆盖；若上游 SDK 升级改变请求体结构，`replaceOrThrow` 与请求体白名单测试会在构建/测试阶段暴露。线上出现误拦时，可回滚服务端到上一版本（026 新列与新表不影响旧代码）。
- **部署瞬间在途会话**：部署时正在进行的试穿可能因服务重启中断一次（与以往部署相同），旧票据兼容规则避免了部署后一小时内的批量失败。
- **SQLite 写入压力**：事件与用量均批量写入；扫描流量通过 60 秒合并控制行数。若观察到写锁等待，可调大 flush 间隔（代码常量）。
- **柔性降级误报**：disable-devtool 检测器误报时，该台设备新会话显示“连接失败”，刷新页面恢复；信标事件可用于区分误报。
- **诱饵常量被构建摇树删除**：实施时用构建产物检查确认诱饵存在；若被删除，按 design.md 改为挂到 `globalThis`。
- **Nginx 配置错误**：每次变更前备份 `/etc/nginx/shanshang-locations.conf` 与站点配置，`nginx -t` 通过后再 reload；失败时恢复备份文件并再次 `nginx -t` 后 reload（`scripts/reload_nginx.py` / `.sh`）。删除旧安装包前先确认 1.0.8 文件存在且 302 生效。
- **能力边界**：离线逆向、局域网被动抓包、换 IP 绕过、声网/TRTC 媒体面推断上游身份，本变更都无法消除，需要用户知悉。

<!-- APPROVED: 2026-11-28 04:54 -->
