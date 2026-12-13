# Stage 1 调研报告：反逆向监测、IP 追溯与即时封禁可行性

- 调研方：Grok（Orca worker，task_857a578afcb3）
- 日期：2026-11-28
- 性质：只读调研与代码抽查。未修改任何源码、构建脚本、数据库、Nginx 配置，未执行部署或上线命令。
- 交付范围：可行性边界、开源自托管选型、仓库残余缺口、需拍板的 `[TBD]`。
- 已上线 v1 基线不重复建议：心跳远程开关、Electron 1.0.8 fuses/bytenode/混淆、Web `disable-devtool`（仅 MD5、排除 Size/Performance）、`javascript-obfuscator`、关闭 sourcemap、中性 chunk 名、同源 `/api/device/rt/*`、`rt1.*` AES-256-GCM、`rtref1:`、下线 `/api/device/xmax-key`、清洗 health、Nginx `X-Forwarded-For $remote_addr` + `TRUST_PROXY=1`。
- 证据等级：
  - **【代码确认】**：仓库源码或配置原文。
  - **【推断】**：由代码推得，未在生产流量中实测。
  - **【外部资料】**：开源项目官方文档或 IETF 标准。
- 本报告不记录、不复现任何明文调试口令或前端旁路摘要原文。

---

## 0. 对用户原话的直接结论

用户诉求：「给我全面加固系统，最好有监测系统，一有人逆向可以追溯 IP 地址立刻封掉，这种行不行？」

**行，但只能覆盖「在线、会打到本站、且触发陷阱或鉴权失败」的行为。** 立刻封 IP 不能作为主处置手段。

三句话边界：

1. **能立刻封**：蜜罐路由、伪造/损坏令牌、登录爆破、扫描器、盗用令牌且出口 IP 与在线真机不一致。这些请求经过 Nginx 覆盖后的 `request.ip`，可以记事件并在应用层立刻 403。
2. **封了也绕得过、或会误伤门店**：代理池/秒换 IP、商场 NAT 共用出口、管理员排障 IP。硬封公网 IP 会把同店多台广告机和管理员一起踢掉。
3. **完全抓不到**：离线静态逆向 EXE/asar、只读抓包不发陷阱请求、Patch 掉前端反调试后不再上报、内存里掏出令牌再换网重放。

推荐产品定位（见 §3）：**服务端可观测信号为主，设备吊销为硬处置，IP 短 TTL 软封为辅，先观察 7 天再开自动执行。** 这与「全面加固」不矛盾：加固的真正收益在令牌不可移植、用量对账、蜜罐与看板，而不是「看见逆向就封 IP」。

---

## 1. 可行性结论矩阵

判定口径：

- **能抓**：正常客户端几乎不会触发；服务端能拿到可信出口 IP；可即时处置且误封可回滚。
- **半可抓**：能记事件，但 IP 可能是 NAT/代理，或攻击者关掉检测后不再上报。
- **抓不到**：不产生本站请求，或请求与正常流量无法区分。

| 行为 | 判定 | 能否拿到真实出口 IP | 能否即时封禁 | 说明与本仓库对应点 |
|---|---|---|---|---|
| 访问蜜罐路由（已下线 `/api/device/xmax-key`、伪造 `/api/device/rt/raw-key`、`/api/internal/*`、隐藏管理路径） | 能抓 | 能。`shanshang.conf` 用 `$remote_addr` 覆盖 `X-Forwarded-For`，Fastify `trustProxy` 后 `request.ip` 即 TCP 对端 | 能。应用层立即 403，事件落库 | 当前 `xmax-key` 只是普通 404（`app.js` 统一 `setNotFoundHandler`），**没有蜜罐计数**。【代码确认】 |
| 伪造 / 损坏 Bearer、错误 `rt1.*`、GCM 校验失败 | 能抓 | 能 | 能。按 IP + 可选 deviceId 累计，阈值后短 TTL 封 | `deviceGuard.js` 401 不记安全事件；`unsealRtToken` 失败只回 401。【代码确认】 |
| 重放过期/窗口外请求（若上线 HMAC 时间戳 + nonce） | 能抓 | 能 | 能 | **当前无请求签名、无 nonce、无时间戳。** 现有 `secret_hash = sha256(token)` 不可逆，不能直接拿哈希做 HMAC。【代码确认】 |
| 后台登录爆破 / 设备注册刷接口 | 能抓 | 能 | 半能。现有内存限流，重启即清 | `auth.js` 登录 5 次/15 分、IP 30 次/15 分；`device/register` 10 次/小时/IP。全部在 `FailureLimiter`/`WindowLimiter` 进程内存中。【代码确认】 |
| 目录扫描、漏洞扫描器、异常 UA 连打 404 | 半可抓 | 能拿到 IP | 扫描器可封；误伤爬虫/旧书签 | 无结构化 404 安全日志，nginx access_log 未按安全事件格式输出。【代码确认】 |
| 设备凭证跨机盗用（拷 `%APPDATA%` / `localStorage['shanshang.device']` 到另一台） | 半可抓 | 新出口 IP 能记；若与真机同商场 NAT 则撞车 | **应吊销设备令牌，而不是封 IP** | Bearer 长期有效、不绑 IP、不绑硬件。`device-identity.cjs` 已算 MAC/磁盘哈希，但 **API 鉴权不用**。【代码确认】 |
| 前端反调试触发后静默信标 | 半可抓 | 信标发出去就能拿到 IP | 只能作风险分，不能单独硬封 | 当前 `ondevtoolopen` 是整页 HTML 擦除，**无上报**。攻击者把这一处当调试锚点 Patch 掉后，服务端什么都看不见。【代码确认】 |
| 越权：用 A 设备令牌打 B 商家资源、改 `model`、塞任意参考图 URL | 半可抓 | 能 | 应停用该设备 + 记事件 | `/device/rt/session` body `additionalProperties: true`；`decodeRtRef` 对无前缀 URL 原样放行。【代码确认，见 Claude 架构报告】 |
| 「用而不报」：走 `/device/rt/*` 消耗上游算力，不打 `/device/tryon/segments` | 半可抓 | 能（代理层有 IP） | 应对账告警后停设备 | 扣费只信客户端自报；`/device/rt/*` 不要求 Bearer。【代码确认】 |
| 离线静态逆向 EXE / asar / bytenode / 混淆 JS | 抓不到 | 无请求 | 不能 | 1.0.3/1.0.4/1.0.7 安装包仍可匿名下载，降低逆向门槛。【代码确认】 |
| 被动抓包、不触发蜜罐、不发坏令牌 | 抓不到 | 无主动信号 | 不能 | HTTP 设备前台（`package.json` `ours` = `http://47.100.226.164/mc/`）使旁路抓包更容易。【代码确认】 |
| 代理池 / 住宅代理 / 秒换 IP | 抓得到每次 IP，封不住人 | 每次都是新地址 | IP 封禁失效；必须吊销令牌 | 标准对抗。 |
| 商场 NAT 下「真机 + 攻击者」同出口 | 事件能记，IP 不能当主键 | 只有一个公网 IP | **禁止自动硬封该 IP** | 见 §1.1。 |
| Patch 掉 disable-devtool、禁用 JS、Local Overrides | 抓不到（前端层） | 无信标 | 不能 | 开源 `disable-devtool` 存在公开绕过讨论；前端检测只能挡好奇用户。 |
| 内存 dump 取出 token / `rt1.*` 后换网重放 | 半可抓 | 新 IP 能记 | 令牌未轮换则重放一直成功 | 无绑定、无短租约。`rt1.*` 在 `exp === null` 时永不过期，另加 60s 宽限。【代码确认】 |
| WebRTC / 声网 / TRTC ICE 直连上游 | 抓不到本站 IP 封禁面 | 媒体不经 Nginx | 封本站 IP 不影响媒体 | HTTP 已同源代理；媒体面仍直连。【推断，SDK 在 `apps/device/package.json`】 |

### 1.1 线下商场 NAT：防误封与自锁

场景事实：多台广告机、店员手机、管理员排障电脑，经常共用同一个出口公网 IP。`request.ip` 在当前 Nginx 覆盖策略下是可信的**出口地址**，不是设备身份。

必须遵守的联锁（推荐写入设计，作为硬约束）：

1. **永不自动硬封「当前仍在心跳的已绑定设备」的 last-seen IP。** 真机在线时，该出口上的异常更可能是同店另一台电脑或同 NAT 的扫描，而不是「这台广告机是黑客」。
2. **管理员 / 运维 IP 白名单。** 登录成功的后台会话来源 IP 进入 24h 软白名单；配置文件再放永久白名单。白名单 IP 只记事件，不自动封。
3. **绑定设备活跃 IP 保护。** `device.last_seen_ip` 在心跳时更新；自动封禁跳过这些地址。设备迁店导致 IP 变化时，用「新 IP + 合法心跳 + 硬件特征一致」升级 last-seen，而不是把新 IP 当盗用。
4. **风险积分分级，禁止单事件永久封 IP。**
   - 低：404 扫描、一次坏令牌 → 只记。
   - 中：蜜罐命中、短时多次 401、反调试信标 → 15–60 分钟应用层 403（TTL）。
   - 高：盗用令牌（真机仍在心跳，另一 IP 持同一 Bearer）→ **吊销该设备令牌 + 远程 disabled**（已有 v1 能力），IP 只做 TTL。
   - 永久封 IP：仅人工在安全中心确认。
5. **软降级 vs 硬断连。**
   - 软：该 IP 的试穿/rt 代理降级（拒绝新 session，心跳仍通，屏幕可显示「维护中」）。门店广告机继续亮着，管理员能进后台。
   - 硬：nftables DROP。只用于明确的外网扫描段，且必须一键解封。默认不做。
6. **封禁主键优先级：device_id > token_hash > ip。** IP 是辅助索引。看板同时展示「受影响在线设备数」，大于 0 时禁止一键升永久封。

自锁演练（设计阶段就要写进验收）：封了门店出口后，管理员用白名单 IP 或服务器 SSH 能解封；广告机心跳通道不被 IP 封禁切断（心跳走同一出口）。否则「立刻封掉」会变成「全店黑屏 + 后台也进不去」。

---

## 2. 开源 / 自托管轻量方案选型

约束：零外部付费依赖、单机 Linux VPS 可直接跑、与现有 Fastify Node 22 + SQLite + Nginx 同机部署。

### 2.1 实时封 IP 执行层

| 方案 | 生效时延 | 误封回滚 | 与本栈契合 | 主要代价 | 结论 |
|---|---|---|---|---|---|
| **A. Fastify `onRequest` 内存 Set + SQLite 持久化** | 同进程立即 403 | UPDATE/DELETE 一行即解；白名单、设备 last-IP、TTL 全在应用内 | 与现有 `TRUST_PROXY`、`request.ip`、`device.status` 同一信任域；重启从 SQLite 热加载 | 只挡到 Node；扫描器仍占用 nginx→node 连接 | **v1 推荐** |
| B. Nginx `deny` / `geo` / `map` + reload | reload 约数百毫秒到数秒；高频率 reload 会断长连接 | 改 conf 再 reload；易与人工 conf 冲突 | 官方 nginx 无运行时 API | 每次封禁都 reload；广告机心跳/上传长连接有中断风险 | **不采用** |
| C. OpenResty `lua_shared_dict` / Redis + `access_by_lua` | 毫秒级，无需 reload | 删 shared dict / Redis key | 要换 OpenResty，现网是官方 nginx | 引入新运行时 | 现网未使用 OpenResty，**本阶段不做** |
| D. fail2ban 读日志 → iptables/nftables | 取决于 `findtime`（常见 10s–10min） | `fail2ban-client set <jail> unbanip`；nft 规则可残留 | 扫描/蜜罐 404 很适合；应用语义（盗用令牌）不适合 | 硬 DROP 会误伤 NAT；应用 403 日志格式要先结构化 | **v1.5 可选**：只吃蜜罐/扫描 jail，动作默认 `REJECT` 而非 DROP，且排除设备 last-IP |
| E. CrowdSec Security Engine + nginx bouncer | 引擎检测非实时拦截；**没有 bouncer 等于不封** | 控制台/cscli | 社区版可能默认向 Hub 同步；离线模式需额外配置 | 多一个守护进程 + 是否外联的合规问题 | **本阶段不采用**（bouncer + 外联策略未拍板） |

依据（【外部资料】）：

- Nginx `ngx_http_access_module` 的 `allow`/`deny` 写在配置里，变更需 reload。
- fail2ban 官方仓库说明其通过改防火墙规则封重复失败来源；nftables 后端已是主流。
- CrowdSec 文档明确：Security Engine 负责检测，**拦截必须安装 bouncer**；社区版与 Hub 的通信需单独评估是否接受。

**推荐路线：** 先做方案 A（应用层即时 403 + SQLite）。日志按固定字段打出 `security_event` 后，再视扫描噪声决定是否加 fail2ban jail。不要为封 IP 去 reload nginx，也不要在 v1 引入 CrowdSec。

### 2.2 API 防重放 / 防脱离客户端直调

当前鉴权：`Authorization: Bearer <长期 token>`，服务端只存 `secret_hash = sha256(token)`，无时间戳、无 nonce、无 IP 绑定、无硬件绑定。【代码确认：`deviceGuard.js`、`001_init.sql`】

关键约束：**不能用现有 `secret_hash` 做 HMAC。** SHA-256 不可逆，服务端没有 HMAC 密钥材料。若选 HMAC，必须在 `register` 时额外落库一份可验证密钥。

| 方案 | 防直调/重放 | 与现有存储模型 | 客户端改动 | 被拷走整个身份文件后 | 结论 |
|---|---|---|---|---|---|
| **HMAC-SHA256 + 时间戳 + nonce** | 窗口外重放失败；nonce 短时去重（SQLite/内存 LRU） | 注册时计算 `hmac_key = HKDF-SHA256(token, "device-hmac-v1")` 并落库；token 仍只存哈希 | Electron 与 `/mc/` 请求拦截器加 3 个头 | 攻击者拿到 token 仍能签 | **v1 推荐**（实现简单、自验证、无新依赖） |
| Ed25519 短租约票据（或 IETF HTTP Message Signatures RFC 9421） | 私钥不离开设备；短租约过期即废 | 注册上报公钥，服务端存 `device_pubkey`；短租约用服务端签发 | 要安全存私钥（DPAPI/文件 ACL）；Web 前台无硬件隔离 | 拷走私钥文件仍能签；但比「只拷 Bearer」多一道 | v2。适合「令牌泄漏后仍要抗重放」；纯自有服务验证时 HMAC 更快更简单 |
| 硬件指纹绑定设备令牌 | 换机即 401 | 客户端已有 MAC/磁盘/SMBIOS 哈希（`device-identity.cjs`），服务端未用于 API | 心跳带硬件哈希；服务端比对 | 克隆镜像 + 相同虚拟 MAC 可骗过 | **v1 只做观察绑定**（记录 mismatch 事件），v1.5 再拒绝 |

HMAC v1 最小头设计（建议，不新增第三方库，Node `crypto` 即可）：

- `X-Sl-Ts`：Unix 秒，允许 ±60s（与现有 `rt1.*` 宽限一致）。
- `X-Sl-Nonce`：16 字节 hex，5 分钟窗口内 unique。
- `X-Sl-Sign`：`HMAC-SHA256(hmac_key, method + "\n" + path + "\n" + ts + "\n" + nonce + "\n" + sha256(body))`。
- 覆盖范围：`/api/device/*` 除 `POST /device/register`。`/api/device/rt/*` 在 HMAC 上线前至少改为「`rt1.*` + 设备仍 bound」并记录调用 IP；HMAC 上线后 `rt/*` 也要签，避免「只偷票据不偷 Bearer」。

Ed25519 / RFC 9421 适用条件：需要向第三方证明「这台设备签过」或私钥与 Bearer 分离。当前只有自有 Fastify 验证，HMAC 足够。

### 2.3 客户端 / 前端分层检测 + 柔性降级

硬提示屏（当前 `renderProtectedFallback` 整页 `innerHTML` 擦除）的问题：

- 攻击者在 DevTools 里一眼看到「触发点 → 固定 DOM」。Patch `ondevtoolopen` 或改 `innerHTML` 赋值即可继续调试。
- 开源 `disable-devtool` 的检测器可被针对性绕过（禁用检测脚本、改函数、无头浏览器、CDP）。【外部资料：项目 README 自身把检测定位为提高成本，不是密码学保证】
- 当前无信标，服务端零可见性。

推荐分层（由外到内，任一层被 Patch 不影响其它层）：

| 层 | 位置 | 触发后行为 | 被 Patch 的后果 |
|---|---|---|---|
| L1 静默信标 | `/mc/` 与 Electron preload 各一份，路径/方法故意不像「安全上报」 | 只 POST 一次匿名事件（ts、reason_code、ua_hash），不改 UI | 服务端仍可能从 L3/L4 看到 |
| L2 柔性降级 | 设备前台状态机 | 关闭摄像头/停止新试穿/拉长心跳；UI 仍是待机广告，文案中性（「资源加载中」） | 攻击者不知道自己被降级 |
| L3 服务端权威 | 心跳返回已有 `status`（v1）+ 新 `capabilities` 位 | 即使前端被改，下一次心跳仍可 `disabled` | 已上线，保持 |
| L4 蜜罐与对账 | 服务端 | 见矩阵 | 与前端无关 |

明确不要做的：

- 不要把「检测到调试」做成大红锁屏。那是调试锚点。
- 不要用单一 `ondevtoolopen` 回调承担全部响应。
- 不要把信标做成 `/api/security/beacon` 这种一眼能 grep 掉的路径；混在现有 `device/tryon/error` 或心跳可选字段里更合适（需产品拍板，见 `[TBD-04]`）。

Electron 侧：打包态已屏蔽 CLI 调试参数（v1）。柔性降级应走 preload 的 IPC，而不是渲染进程里的明文 `if (devtool)`。硬件指纹继续上报，但 v1 只记 mismatch。

### 2.4 监控看板数据模型与告警

现有缺口：`audit_log` 只服务管理员/商家操作（`001_init.sql`）；限流器纯内存（`limiter.js`）；无 `last_seen_ip`；无安全事件表。最新迁移 `025_hot_indexes.sql` 仍无安全相关表。【代码确认】

建议 SQLite 表（v1，可放在新迁移，本阶段只给模型）：

```sql
-- 安全事件（热表，按时间分区清理）
CREATE TABLE security_event (
  id           INTEGER PRIMARY KEY,
  ts           INTEGER NOT NULL,
  kind         TEXT    NOT NULL,  -- honeypot | bad_token | replay | brute | beacon | token_theft | scan
  severity     TEXT    NOT NULL CHECK (severity IN ('low','mid','high')),
  ip           TEXT    NOT NULL,
  device_id    INTEGER REFERENCES device(id) ON DELETE SET NULL,
  account_id   INTEGER REFERENCES account(id) ON DELETE SET NULL,
  path         TEXT    NOT NULL DEFAULT '',
  ua_hash      TEXT    NOT NULL DEFAULT '',
  detail       TEXT    NOT NULL DEFAULT '',  -- JSON 文本，不含明文令牌
  action       TEXT    NOT NULL DEFAULT 'observe'  -- observe | ttl_ban | device_disable | none
);
CREATE INDEX idx_security_event_ts ON security_event (ts DESC);
CREATE INDEX idx_security_event_ip_ts ON security_event (ip, ts DESC);
CREATE INDEX idx_security_event_device_ts ON security_event (device_id, ts DESC);

CREATE TABLE ip_ban (
  ip           TEXT PRIMARY KEY,
  reason       TEXT    NOT NULL,
  source_event INTEGER REFERENCES security_event(id),
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER,          -- NULL = 永久（仅人工）
  created_by   TEXT    NOT NULL  -- 'auto' | 'admin:<id>'
);
CREATE INDEX idx_ip_ban_exp ON ip_ban (expires_at);

CREATE TABLE ip_allow (
  ip           TEXT PRIMARY KEY,
  note         TEXT    NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL
);

-- device 表增量（现有 last_seen_at，无 IP）
-- ALTER TABLE device ADD COLUMN last_seen_ip TEXT NOT NULL DEFAULT '';
-- ALTER TABLE device ADD COLUMN hmac_key TEXT;          -- HMAC 方案
-- ALTER TABLE device ADD COLUMN pubkey TEXT;            -- Ed25519 方案
-- ALTER TABLE device ADD COLUMN hw_hash TEXT NOT NULL DEFAULT '';
```

保留与清理：

- `security_event`：默认 30 天；`high` 保留 180 天。夜间 `DELETE FROM security_event WHERE ts < ? AND severity != 'high'`。
- `ip_ban`：启动时加载未过期行到内存 Set；每 30s 扫 `expires_at`。
- 明文令牌、Cookie、`rt1.*` **禁止写入 detail**。只写 `token_hash` 前 8 位、path、kind。

管理后台「安全中心」展示要素（Vue 3 + Element Plus，挂 `/sl/admin/`）：

- 近 24h 事件折线（kind 分色）。
- 当前 TTL 封禁 / 永久封禁 / 白名单三张表，带「受影响在线设备数」。
- 单设备时间线：心跳 IP、rt 调用 IP、segments 上报是否匹配。
- 一键：解封 IP、停用设备（复用已有 disabled）、拉白。
- 告警：v1 只做后台红点和站内通知。外部 Webhook/邮件/飞书为 `[TBD-06]`，无付费网关时可用自建 SMTP 或飞书自定义机器人（仍需用户提供 webhook，不算「必须外购 SaaS」）。

心跳路径不要被 IP 封禁误伤：`POST /api/device/heartbeat` 对已绑定且 `last_seen_ip == request.ip` 的设备绕过 IP ban（仍记事件）。否则自动封禁会切断远程关停通道，与 v1 能力打架。

---

## 3. 推荐实施路线（调研结论，非本阶段施工）

```
观察 7 天（只记不封）
  → 应用层 TTL 封禁 + 设备吊销（方案 A）
  → HMAC + nonce（register 补 hmac_key）
  → 柔性降级替换硬擦屏 + 静默信标
  → 安全中心看板
  → （可选）fail2ban 只吃蜜罐/扫描
```

明确不做（除非 `[TBD]` 改口）：

- 每次封禁 reload nginx。
- v1 上 CrowdSec。
- 把 NAT 出口公网 IP 永久拉黑。
- 用前端反调试结果作为唯一封禁依据。

---

## 4. Top 8 残余薄弱点（带路径证据）

以下均是 v1 加固之后**仍然最容易被用上的点**。已完成项（fuses、bytenode、同源 rt 代理、XFF 覆盖等）不列入。

### 缺口 1 — 设备 Bearer 可携带、无绑定、无过期

- 证据：`D:\Desktop\赛博换装\shanshang\apps\server\src\lib\deviceGuard.js` 第 11–14 行只做 `Bearer` + `sha256` 查 `secret_hash`；第 16–18 行只节流写 `last_seen_at`，不写 IP。
- 证据：`D:\Desktop\赛博换装\shanshang\apps\server\src\migrations\001_init.sql` 第 38–47 行 `device` 表无 `last_seen_ip`、无 `hmac_key`、无 `pubkey`。
- 证据：`D:\Desktop\赛博换装\shanshang\apps\device\src\api.js` 第 4–18 行把 `{code, token}` 放进 `localStorage['shanshang.device']`。
- 利用：从广告机磁盘或浏览器配置目录拷出 token，任意机器即可调用设备 API，直到管理员手动 disabled。
- 利用面：高。这是「立刻封 IP」也补不上的洞——攻击者换一个 IP 继续用同一 token。

### 缺口 2 — `rt1.*` 可重放，且 `/device/rt/*` 不要求设备 Bearer

- 证据：`D:\Desktop\赛博换装\shanshang\apps\server\src\routes\engineProxy.js` 第 190–199 行 `forwardUpstream` 只读 `x-rt-token`，解封成功且设备 `bound` 即转发；第 232–274 行 session/heartbeat/relay **无** `deviceAuth`。
- 证据：`D:\Desktop\赛博换装\shanshang\apps\server\src\lib\rtToken.js` 第 46–48 行：`exp` 为空则永不过期；非空时再放宽 60_000 ms。
- 利用：抓到一张有效 `rt1.*`（明文 HTTP、控制台、内存）即可在有效期内从任意 IP 消耗上游算力，不必持有设备 Bearer，也不必上报 segments。
- 利用面：高，直接对应金钱成本。

### 缺口 3 — 没有安全事件管道，限流重启即消失

- 证据：`D:\Desktop\赛博换装\shanshang\apps\server\src\app.js` 第 95–105 行限流器全部 `new FailureLimiter` / `new WindowLimiter`；第 121–128 行 `onRequest` 只加载后台 session，**无 IP 黑名单检查**。
- 证据：`D:\Desktop\赛博换装\shanshang\apps\server\src\lib\limiter.js` 第 20、75 行状态在 `this.entries` Map。
- 证据：`D:\Desktop\赛博换装\shanshang\apps\server\src\migrations\001_init.sql` 第 50–59 行 `audit_log` 面向管理员操作；`025_hot_indexes.sql` 无安全表。
- 利用：爆破、扫目录、撞令牌都不会进入可追溯档案；进程重启后锁定计数归零。
- 利用面：高（监测诉求的前置缺口）。

### 缺口 4 — 反调试硬擦屏是调试锚点，且无静默上报

- 证据：`D:\Desktop\赛博换装\shanshang\packages\shared\src\antiDevtool.ts` 第 43–56 行 `renderProtectedFallback` 整页替换；第 92 行 `ondevtoolopen: renderProtectedFallback`。
- 证据：同文件第 27–32 行 `hasSessionBypass()` 只看 sessionStorage 标记位。同源任意页面写入该标记后，再导航到 `/mc/` 或 `/sl/admin/` 即可跳过检测（无需知道旁路口令）。
- 利用：Patch 这一处回调或写 sessionStorage，前端防护归零；服务端收不到任何信标。
- 利用面：中高。挡得住 F12 好奇，挡不住针对性逆向。

### 缺口 5 — 生产旁路材料打进前端产物

- 证据：`D:\Desktop\赛博换装\shanshang\packages\shared\src\antiDevtool.ts` 第 1–3 行：默认旁路材料以摘要形式写死在源码，构建时可被 `VITE_DEVTOOL_BYPASS_MD5` 覆盖；查询参数名与 sessionStorage 键同样进入 bundle。
- 本报告不引用摘要原文、不复现口令。
- 利用：摘要可离线枚举（强度取决于口令，此处不评估）；参数名可被静态搜到。
- 利用面：中。排障需要旁路，但不应把验证材料放进所有客户端。

### 缺口 6 — 公开面过大：自助注册、健康信息、旧安装包、设备站明文 HTTP

- 证据：`D:\Desktop\赛博换装\shanshang\apps\server\src\routes\device.js` 第 53–82 行 `POST /device/register` 无认证，10 次/小时/IP。
- 证据：`D:\Desktop\赛博换装\shanshang\apps\server\src\routes\public.js` 第 6–9 行 `GET /health` 返回 `engineConfigured`（是否已配上游密钥）。
- 证据：`D:\Desktop\赛博换装\shanshang\deploy\nginx\shanshang.conf` 第 167–184 行仍 alias 提供 `MagicMirrorDual-Setup-1.0.3.exe` / `1.0.4.exe` / `1.0.7.exe`（早于 1.0.8 fuses/bytenode）。
- 证据：`D:\Desktop\赛博换装\magicmirror-dual\package.json` 第 36–38 行 `ours.url` 为 `http://47.100.226.164/mc/`。
- 证据：`D:\Desktop\赛博换装\shanshang\deploy\nginx\dedicated-https.conf` 第 13–18 行：按 IP 访问的 80 端口对 `/mc/`、`/sl/api/` **不跳转 HTTPS**（只把 `/sl/admin` 与 `/sl/s` 308 到 HTTPS）。
- 利用：匿名下载未加固客户端做静态分析；局域网旁路抓到 Bearer 与 `rt1.*`；`engineConfigured` 帮助判断值得不值得打实时接口。
- 利用面：高。明文 HTTP 比混淆更直接。

### 缺口 7 — 设备在线态无 IP，安全审计缺位

- 证据：`deviceGuard.js` 只更新 `last_seen_at`。
- 证据：`D:\Desktop\赛博换装\shanshang\apps\server\src\routes\admin.js` 设备视图使用 `last_seen_at` 判断在线（约第 115–121 行），无 IP 字段。
- 证据：`audit_log.ip` 存在但只在管理操作时写入（`auth.js` 第 74 行 admin.login）。
- 利用：即便明天上封禁，也没有「这台设备平时从哪来」的基线，NAT 保护与盗用判定都缺少对照。
- 利用面：中（监测系统的数据前提）。

### 缺口 8 — 客户端硬件特征未进入 API 鉴权；本机设置桥 CORS 偏宽

- 证据：`D:\Desktop\赛博换装\magicmirror-dual\electron\device-identity.cjs` 第 47–60 行已计算 MAC/磁盘/SMBIOS 哈希，用途是壳设备码防克隆，**不随 Bearer 校验**。
- 证据：`D:\Desktop\赛博换装\magicmirror-dual\electron\main.cjs` 第 31 行 `SETTINGS_BRIDGE_PORT = 17865`；第 1354–1363 行允许已配置站点 **以及** `localhost` / `127.0.0.1` / `[::1]` 任意端口访问；桥本身无令牌。
- 利用：拷走身份文件即可冒充设备（与缺口 1 叠加）。本机若打开恶意本地页，可打设置桥（攻击前提是已能在该 Windows 上跑代码，属于现场接触者）。
- 利用面：中。现场人员 > 远程扫描者。

### 4.1 额外记录（未挤进 Top 8，设计时不要丢）

- `D:\Desktop\赛博换装\shanshang\deploy\nginx\dedicated-nginx.conf` 第 13–14 行 `real_ip_header X-Forwarded-For`：若误用该模板且 `set_real_ip_from` 过宽，客户端可伪造 IP 绕过限流与封禁。当前更像生产的是 `dedicated-https.conf`（无此指令）。**【待核实】线上实际 include 的是哪份。**
- `D:\Desktop\赛博换装\shanshang\deploy\nginx\shanshang.conf` 第 245–247 行 HSTS 仍是注释；`/mc/`、`/sl/admin/` 无 CSP。
- `D:\Desktop\赛博换装\shanshang\apps\server\src\config.js` 第 23 行会话默认 168 小时；Cookie `sl_sid` path `/`、`sameSite: 'lax'`（`auth.js` 第 43–48 行）。
- `D:\Desktop\赛博换装\shanshang\apps\server\src\routes\media.js` 第 37–42 行媒体按不可猜文件名公开；泄漏 URL 即可持续拉取。
- `packages/shared/src/rtCodec.ts` 固定 XOR 掩码，属于遮挡不是保密；浏览器仍会解出上游存储 URL。
- 扣费信任客户端 `POST /device/tryon/segments`，与 rt 代理用量不对账（与缺口 2 连锁）。

---

## 5. 需要拍板的 `[TBD]` 决策项

每项给出候选与推荐。推荐仅供下一阶段 proposal 使用，本阶段不改代码。

### `[TBD-01]` 自动封禁执行层

- 选项：A Fastify 内存 + SQLite / B Nginx deny+reload / C fail2ban+nftables / D CrowdSec / E A 为主、fail2ban 只吃扫描
- 推荐：**A**，观察期后再考虑 **E**
- 理由：与 `request.ip`、设备白名单、TTL、心跳绕过同一进程；reload nginx 会碰长连接；CrowdSec 要 bouncer 和外联策略

### `[TBD-02]` 设备 API 防重放算法

- 选项：A HMAC-SHA256+ts+nonce（register 落 `hmac_key`）/ B Ed25519 公钥 + 短租约 / C 仅绑 IP / D 先观察不签名
- 推荐：**A**
- 理由：现有 `secret_hash` 无法直接 HMAC；HKDF 派生密钥可并存；Ed25519 留 v2；只绑 IP 在 NAT 下不可用

### `[TBD-03]` 硬件指纹进入鉴权的时机

- 选项：A v1 只记录 mismatch / B v1 即拒绝换机 / C 永不绑定
- 推荐：**A**
- 理由：`device-identity.cjs` 已有哈希；主板占位序列号、镜像克隆、USB 网卡更换会造成误拒，需先看误报率

### `[TBD-04]` 反调试响应

- 选项：A 保持硬擦屏 / B 静默信标 + 柔性降级（去掉整页替换）/ C 信标 + 保留擦屏
- 推荐：**B**
- 理由：硬擦屏是 Patch 锚点；柔性降级不给攻击者明确反馈；远程停用已由心跳 `status` 覆盖

### `[TBD-05]` 旧安装包 1.0.3 / 1.0.4 / 1.0.7 是否继续公网提供

- 选项：A 立即 404 或只保留 1.0.8 / B 鉴权下载 / C 维持现状
- 推荐：**A**
- 理由：未加固包等于公开分发主进程源码形态；与「防逆向」目标直接冲突

### `[TBD-06]` 告警出口

- 选项：A 仅后台安全中心 / B 加飞书自定义机器人 / C 加 SMTP
- 推荐：v1 **A**，有现成飞书再开 B
- 理由：零付费、无人值守门店夜间告警价值有限，白天看看板即可

### `[TBD-07]` 观察期长度与自动封禁开关默认值

- 选项：A 7 天只记不封 / B 上线即 TTL 封 / C 永久默认人工
- 推荐：**A**，然后开 TTL（15–60 分钟），永久封仅人工
- 理由：NAT 误封成本高于漏封扫描器

### `[TBD-08]` `/device/rt/*` 是否强制叠加设备 Bearer / HMAC

- 选项：A 仅 `rt1.*`（现状）/ B `rt1.*` + 设备仍 bound + 调用 IP 记入事件 / C `rt1.*` + Bearer/HMAC
- 推荐：**C**（可分两步：先 B 再 C）
- 理由：缺口 2 是直接花钱的洞；SDK 改请求头需要设备前台同步发版

### `[TBD-09]` 设备前台是否强制 HTTPS

- 选项：A `ours.url` 改为 https 域名并让 IP:80 的 `/mc/`、`/sl/api/` 也 308 / B 维持 HTTP 以兼容现场证书问题 / C 仅 API HTTPS、页面 HTTP
- 推荐：**A**（需先确认现场机能否信任现有 Let's Encrypt 证书）
- 理由：明文 Bearer/`rt1.*` 使后续所有监测都变成「先被偷再封 IP」
- 依赖：现场网络、证书、广告机系统时间。【待核实】

### `[TBD-10]` 健康接口 `engineConfigured`

- 选项：A 对公网去掉该字段 / B 仅本机或鉴权可见 / C 保留
- 推荐：**A**
- 理由：不增加运维成本，减少「值不值得打实时接口」的侦察信号

### `[TBD-11]` 安全事件保留天数

- 选项：A 30 天 / B 90 天 / C 180 天全量
- 推荐：普通 30 天，`high` 180 天
- 理由：单机 SQLite 体积；门店纠纷追溯窗口

### `[TBD-12]` fail2ban 是否纳入 v1.5

- 选项：A 不做 / B 只对蜜罐与登录 401 做 jail，排除设备 last-IP 与白名单 / C 全站 404 都吃
- 推荐：观察期结束后 **B**
- 理由：C 会把错误书签、旧客户端、监控探针一起封进防火墙，回滚成本高于应用层 403

---

## 6. 与已上线 v1 的关系（避免重复施工）

| v1 已有 | 本报告如何复用 |
|---|---|
| 心跳返回 `status`，后台一键停用，0–10 秒锁屏 | 作为硬处置主通道；IP 封禁不得切断心跳 |
| Electron fuses / bytenode / 混淆 | 继续；不能替代服务端监测 |
| disable-devtool MD5-only、排除 Size/Performance | 保留检测，改响应方式（`[TBD-04]`） |
| `rt1.*` AES-GCM、同源 `/device/rt/*`、下线 xmax-key | 把 xmax-key 的 404 升级为蜜罐；rt 代理补鉴权 |
| Nginx XFF 覆盖 + TRUST_PROXY | 封禁与限流继续信任 `request.ip`；不要改回可伪造的 `real_ip_header` |

---

## 7. 资料与抽查范围

代码抽查（只读）：

- `D:\Desktop\赛博换装\shanshang\apps\server\src\app.js`
- `D:\Desktop\赛博换装\shanshang\apps\server\src\config.js`
- `D:\Desktop\赛博换装\shanshang\apps\server\src\lib\deviceGuard.js`
- `D:\Desktop\赛博换装\shanshang\apps\server\src\lib\rtToken.js`
- `D:\Desktop\赛博换装\shanshang\apps\server\src\lib\limiter.js`
- `D:\Desktop\赛博换装\shanshang\apps\server\src\lib\session.js`
- `D:\Desktop\赛博换装\shanshang\apps\server\src\routes\device.js`
- `D:\Desktop\赛博换装\shanshang\apps\server\src\routes\engineProxy.js`
- `D:\Desktop\赛博换装\shanshang\apps\server\src\routes\public.js`
- `D:\Desktop\赛博换装\shanshang\apps\server\src\routes\auth.js`
- `D:\Desktop\赛博换装\shanshang\apps\server\src\routes\media.js`
- `D:\Desktop\赛博换装\shanshang\apps\server\src\migrations\001_init.sql`
- `D:\Desktop\赛博换装\shanshang\apps\server\src\migrations\025_hot_indexes.sql`
- `D:\Desktop\赛博换装\shanshang\packages\shared\src\antiDevtool.ts`
- `D:\Desktop\赛博换装\shanshang\packages\shared\src\rtCodec.ts`
- `D:\Desktop\赛博换装\shanshang\apps\device\src\api.js`
- `D:\Desktop\赛博换装\shanshang\deploy\nginx\shanshang.conf`
- `D:\Desktop\赛博换装\shanshang\deploy\nginx\dedicated-https.conf`
- `D:\Desktop\赛博换装\shanshang\deploy\nginx\dedicated-nginx.conf`
- `D:\Desktop\赛博换装\magicmirror-dual\electron\main.cjs`
- `D:\Desktop\赛博换装\magicmirror-dual\electron\device-identity.cjs`
- `D:\Desktop\赛博换装\magicmirror-dual\package.json`

外部选型依据（标准与官方文档，未付费）：

- Nginx `ngx_http_access_module`（`allow`/`deny` 为配置项，变更需 reload）
- fail2ban 项目说明（日志匹配 → 防火墙封禁）
- CrowdSec 文档（Engine 检测与 bouncer 拦截分离）
- IETF RFC 9421 HTTP Message Signatures（Ed25519 签名的标准化形态）
- Node.js `crypto`：`createHmac('sha256')`、`hkdfSync`、Ed25519 `generateKeyPairSync`（无新依赖）
- `disable-devtool` 开源定位：提高调试成本，非密码学保证

未做：生产流量实测、解包已分发 EXE、登录服务器核对 nginx 生效文件、口令强度评估。

同目录对照：`D:\Desktop\赛博换装\shanshang\spec\changes\security-monitor-hardening\research\claude-architecture.md` 侧重 STRIDE 威胁建模；本文件侧重「封不封得住、用什么封、仓库还剩哪 8 个洞、要拍哪些板」。两者结论一致处：离线逆向不可监测、NAT 不可自动硬封、设备吊销优先于封 IP、rt 代理缺 Bearer、明文 HTTP 与旧包是 P0。
