# Research: security-monitor-hardening

> 本文件汇总 Stage 1 多模型并行只读审计结果：
> - Claude（`claude-opus-5-5`）：`research/claude-architecture.md`（STRIDE 威胁建模、16 项信号矩阵、防误封架构、安全监控中心、P0/P1/P2 路线图）
> - Grok（`grok-4.6`）：`research/grok-research.md`（可行性边界矩阵、开源自托管选型、Top 8 残余缺口、SQLite 模型）
> - Codex（`gpt-6.1-sol`）：首轮源码核对与内存实测线索（`nestedBrandLeaked`、`character_model_forwarded_without_order`、`null_expiry`、`copied_device_token`、`rtref` 明文透传；续跑因中转池 503 中止，已由协调者直接核对源码逐项复证）
> - DSH（DeepSeek Harness）：`dsh-tui: fetch failed` 启动失败未产出，已如实记入审计记录。

## Practices

- **实时监测 + IP 追溯与封禁的可行性边界（多模型一致结论）**：
  - **能可靠抓到真实出口 IP 并处置**：高置信度服务端蜜罐（`/api/device/xmax-key`、假密钥/假配置路径、前端埋设的 canary 诱饵票据）、`rt1.*` GCM 验签篡改失败、票据与设备 Bearer 不一致、非法 `model` 或明文/越权 `ref_image_path`、高频登录/接口爆破与漏洞扫描、同一设备令牌短时跨多 IP 异常调用。依托现网 Nginx `proxy_set_header X-Forwarded-For $remote_addr;` + Fastify `TRUST_PROXY=1`，`request.ip` 为可信 TCP 对端出口 IP。
  - **抓不到或单靠封 IP 拦不住**：下载安装包后离线逆向/解包、局域网被动抓包不触发陷阱、浏览器禁用 JS/Patch 掉前端 `disable-devtool`、代理池/4G 秒换 IP、WebRTC/声网直连媒体面流量。
  - **核心设计原则**：以**服务端不可伪造信号为主**，处置优先级为 **`设备/票据维度吊销 > 路径组限速/软降级 > IP 短 TTL 封禁`**；默认先跑 `observe`（观察模式只记不封）再切 `enforce`，永久封 IP 仅限管理员手工操作。
- **IP 封禁执行层选型（单机 Linux VPS、零外部付费依赖）**：
  - **Option A（推荐 v1）：Fastify `onRequest` 内存缓存 + SQLite 持久化** — 毫秒级生效、与 `request.ip`/白名单/活跃绑定设备 IP 保护/路径组隔离/TTL 自动解封同进程零同步延迟、一行操作即时回滚、不中断广告机长连接。缺点：仅拦截进入 Node 的 `/api/*` 与 `/s/*` 流量，静态文件仍由 Nginx 直出。
  - **Option B（不推荐）：每次封禁修改 Nginx `deny` 并 `reload`** — 官方 Nginx 无运行时 API，频繁 `reload` 有打断上传/心跳长连接与配置漂移风险。
  - **Option C（可选 v1.5 补充）：Nginx `limit_req` + `fail2ban` 只读蜜罐/高频扫描日志 → `nftables`** — 把扫描噪声挡在 Node 之前；前提是必须排除白名单与活跃绑定设备 IP，否则会绕过应用层防误封保护。
  - **Option D（暂不采用）：CrowdSec / OpenResty** — 引入额外守护进程或替换现有官方 Nginx，运维复杂度高。
- **API 防重放与防凭证盗用选型**：
  - **立即收紧（P0，兼容现网 1.0.8，只需更新服务端 + 设备 Web 前端）**：
    1. `viteRtStealth.mjs` 已在构建期重写 SDK 请求头，可直接把设备 `Authorization: Bearer` 一并附带到 `/api/device/rt/*`，服务端强制校验 `Bearer` 对应 `device.id === rt1.deviceId` 且 `rt1.epoch === device.rt_epoch`。
    2. `rtToken.js` 封禁 `exp === null` 永不过期漏洞，服务端强制写入硬过期上限；`engineProxy.js` 递归清洗上游 JSON 所有字符串字段（堵住嵌套品牌泄露）；`POST /device/rt/session` 收紧 `model` 白名单（无有效角色订单/测试权限禁止透传角色模型）与请求体字段白名单；`unwrapRelayBody` 拒绝非 `rtref1:` 明文 URL 并校验目标参考图属于本设备可见服饰或当前有效角色素材。
  - **进阶防重放（P1）：HMAC-SHA256 + 时间戳（±60s）+ Nonce 去重（Node 内置 `crypto`，零新依赖）** — 因现有 `device.secret_hash = sha256(token)` 不可逆，需在签发/握手或升级流程派生独立 `hmac_key`；Ed25519 短租约/mTLS 留作 P2。
- **客户端反调试升级（分层检测 + 柔性降级）**：
  - 删除 `packages/shared/src/antiDevtool.ts` 的 `sessionStorage['sl_dbg_ok']` 绕过口子及前端内嵌 MD5 摘要，改由服务端验证调试口令后签发短时 `HttpOnly` 签名 Cookie。
  - 触发检测时发出静默信标上报服务端（仅作低/中风险事件，不单独硬封 IP），并可选由“整页擦除硬提示屏”改为“静默降级（暂停发起新试穿、保持中性待机态）”，消除攻击者的单点 Patch 锚点。

## Constraints

- **商场共享公网 IP（NAT）防自锁硬约束**：多家门店多台广告机、店员手机及排障电脑常共用同一出口公网 IP；任何自动 IP 封禁必须受三层保护优先豁免：① 人工白名单 CIDR；② 最近 24h 有已绑定设备心跳的 `protected_auto` 出口 IP（严禁自动 IP 封禁，仅允许设备/票据维度处置）；③ 最近 2h 有效管理员会话 IP。同时，心跳路由 `/api/device/heartbeat` 与顾客扫码领取路由（`/sl/s/`、`/sl/api/consumer/pickup/`、`/sl/api/consumer/recordings/`）不得因其他接口告警被连带封禁，否则会造成整店广告机黑屏停业或切断远程开关通道。
- **现网 Electron 1.0.8 兼容性约束**：`magicmirror-dual` 未启用自动更新（`electron-builder.cjs` 无 publish 配置），且 `magicmirror-dual/package.json` 当前 `ours.url` 为 `http://47.100.226.164/mc/`。因此在现网设备全部切换 HTTPS 或升级 1.0.9 之前，IP:80 的 `/mc/` 与设备 API 不可直接一刀切关闭（但 IP:80 的 `/sl/api/auth/`、`/sl/api/admin/`、`/sl/api/merchant/` 管理后台接口可立即禁止明文 HTTP）；同时服务端设备鉴权改造必须兼容旧版 1.0.8 客户端或平滑过渡。
- **历史未加固安装包泄露现状**：`deploy/nginx/shanshang.conf` 第 167–187 行仍公网直出 `MagicMirrorDual-Setup-1.0.3.exe` / `1.0.4.exe` / `1.0.7.exe`（早于 1.0.8 的 fuses/bytenode 加固），`deploy/download/index.html` 已只推荐 `1.0.8.exe`。如不撤除旧版，攻击者可直接下载旧包读取明文逻辑。
- **SQLite 单写锁性能约束**：高频扫描或安全事件落库若逐条同步写库，会阻塞正常设备心跳与扣费事务（参考 `deviceGuard.js` 既有 15 秒 `last_seen_at` 写节流）。安全事件写入必须做短窗合并/批量落库与 30 天滚动清理，且禁止把明文令牌/Cookie/`rt1.*` 写入 `security_event.detail`。
- **上游隐匿客观技术边界**：实时试穿依赖 `@xmaxai/web-sdk` 与浏览器直连声网/TRTC 媒体通道，且 `rtref1:` 前端静态 XOR 仍需在客户端解码后喂给 SDK。HTTP 与前端产物已可做到零明文品牌词与零明文 COS URL（修复递归响应清洗与明文透传后更严密），但网络层 WebRTC/ICE 节点直连在不开高成本服务端媒体中继（SFU）前提下无法完全隐身。
- **交付与测试通道核查**：`shanshang` 服务端现有 207 项测试（`node --test`）与 `typecheck` 正常执行无跳过；所有新增路由、钩子与迁移必须保证内存 SQLite 测试全部通过，不得引入真实付费上游或微信调用。

## Open [TBD]

（已全部澄清完毕，均已移入 `## Decided`。）

## Decided

- [DEC-1] **IP 封禁执行层采用 Fastify `onRequest` 内存缓存 + SQLite 持久化（不采用每次封禁 reload Nginx，暂不上 CrowdSec）** | source: status-quo + Grok §2.1 + Claude §2.3 | 单机 Fastify 与 `request.ip`、设备活跃 IP 保护、路径组隔离、TTL 到期在同一进程内原子联动，毫秒级生效且一键回滚、不中断广告机长连接；后续若出现大规模底层扫描再按需补充 Nginx `limit_req` / `fail2ban`。
- [DEC-2] **强制实施三层防误封保护（人工白名单 + 活跃绑定设备 24h 出口 IP 保护 + 管理员活跃会话 IP 保护）与路径组隔离** | source: Constraints（线下商场多机 NAT 场景） | 活跃门店公网出口 IP 严禁自动 IP 硬封，改走设备令牌吊销/停用/`rt_epoch` 失效；顾客扫码领取页（`/sl/s/`、`/sl/api/consumer/pickup/`、`/sl/api/consumer/recordings/`）和设备心跳通道不受其他路径组 IP 封禁连带影响。
- [DEC-3] **立即修复代码核实的高危缺口：移除 `sessionStorage['sl_dbg_ok']` 绕过与前端 MD5 摘要改服务端短时 `HttpOnly` Cookie；修复 `engineProxy.js` 递归 JSON 品牌清洗、`rtToken.js` 禁止 `exp=null`、禁止无授权透传角色模型与明文 `ref_image_path`、隐藏公网 `/api/health` 的 `engineConfigured`** | source: 代码实查（Claude + Grok + Codex 首轮实测 + 协调者复核） | 均为已实锤可利用缺陷，且零副作用、不破坏现网广告机。
- [DEC-4] **总后台新增独立「安全中心」页面（仅超级管理员可见），所有手工封禁/解封/拉白/改模式操作写入既有 `audit_log`** | source: Exemplars E-1/E-2 + 现有超管权限模型 | 满足“监控 + 追溯 IP + 立即封禁/解封”全闭环，且与现有后台体系一致。
- [DEC-5] **Nginx `dedicated-https.conf` 立即禁止 IP:80 明文访问管理/商户/登录 API（`/sl/api/auth/`、`/sl/api/admin/`、`/sl/api/merchant/`），保留 IP:80 `/mc/` 与设备接口直至现场客户端完成 HTTPS 迁移** | source: `magicmirror-dual/package.json` 现状核查 | 防止管理员/商户口令明文泄露，同时确保现网未升级 1.0.8 广告机不掉线。
- [DEC-6] **自动封禁默认以观察模式（`observe`）上线，总后台支持一键切换为 `enforce` 自动短 TTL 封禁（15–60 分钟递增，上限 7 天，永久封仅人工）且始终支持一键手工封禁/解封/清空自动封禁** | source [TBD-1]（用户确认） | 既可在上线首日即通过后台实时告警与一键手工封 IP 应对逆向试探，又可在观察真实门店 NAT 流量确认零误伤后一键切自动封禁，彻底避免自锁营业事故。
- [DEC-7] **立即下线历史未加固客户端安装包（`1.0.3` / `1.0.4` / `1.0.7`）：Nginx 将旧包链接改为 `302` 跳转到 `1.0.8`，发布时清理公网旧包文件** | source [TBD-2]（用户确认） | 关闭未加固明文包的公网分发口子；已装旧版广告机正常运行不受影响。
- [DEC-8] **Web 前端触发反调试时改为「静默信标上报 + 柔性降级」，去除显眼的“页面受保护”硬擦屏调试锚点** | source [TBD-3]（用户确认） | 攻击者触发检测时服务端收到静默信标留档，同时前台暗中暂停新试穿保持中性待机，让攻击者难以定位 Patch 点；管理后台保留正常可用性仅记录静默信标。
- [DEC-9] **本轮聚焦交付「服务端 + Nginx 配置 + Web 前端（设备前台/总后台安全中心）」全栈闭环（零现场停机立即上线）；Electron 1.0.9 切默认 HTTPS 与本机设置桥加令牌列为下一独立版本（Not in this change）** | source [TBD-4]（用户确认） | 无需等待线下门店逐台重装客户端即可立即生效服务端防御与监控封禁闭环。
- [DEC-10] **本轮设备鉴权与代理加固采用高收益兼容方案：`/device/rt/*` 强制叠加设备 Bearer（通过 `viteRtStealth.mjs` 注入）+ `rt_epoch` + `exp` 硬上限 + 严格 `model`/字段/可见服饰参考图校验 + 代理时长与 `segments` 用量对账 + 硬件指纹观察记录（不拒连）；设备全量 HMAC-SHA256 + Nonce 签名留作下一批灰度** | source [TBD-5]（用户确认） | 立即封堵免费白嫖算力、越权透传角色模型与票据脱离设备复用漏洞，且 100% 兼容现网 1.0.8 广告机。
