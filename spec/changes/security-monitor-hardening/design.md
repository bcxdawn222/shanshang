# Design: security-monitor-hardening

> 输入：`index.md`（R-1..R-5 / A-1..A-10 / E-1..E-2 / C-1..C-8）、`research.md`（DEC-1..DEC-10）。
> 本文件只描述设计，不包含实现代码。涉及的现有代码均已按 2026-11-28 仓库状态核对，核对出处在各节以 `文件:行` 或函数名注明。

## 0. 设计核对记录（写方案前已在仓库中确认的事实）

| 事实 | 出处 |
|---|---|
| 最新迁移为 `025_hot_indexes.sql`，迁移按文件名顺序、每文件一个事务执行 | `apps/server/src/migrations/`、`apps/server/src/db.js migrate()` |
| `device` 表现有列：`id, code, secret_hash, name, location, status, created_at, bound_at, last_seen_at, background, merchant_id, shell_code` | `001_init.sql`、`003_points.sql`、`010_device_identity_scope.sql` |
| 系统设置存于 `setting(key, value, updated_at)`，`updateSettings` 只处理 `KEY_MAP` 中的平台展示字段 | `apps/server/src/lib/settings.js` |
| 总后台权限 = `requireAccount('admin')`；系统中只有 `admin` / `merchant` 两种角色，没有单独的“超级管理员”角色，本设计中“仅超级管理员可见”即 `role='admin'` | `apps/server/src/lib/guards.js` |
| 审计写入 `writeAudit(db, {actorId, action, targetType, targetId, detail, ip, now})` | `apps/server/src/lib/audit.js` |
| `rt1.*` 票据由三处签发：`/device/rt-token`（服饰试穿）、`consumer/sessions.ts`（付费角色体验）、`consumer/testAccess.ts`（已授权设备的免费角色体验） | `engineProxy.js`、`consumer/sessions.ts:61`、`consumer/testAccess.ts:75` |
| 服饰试穿模型由前端常量 `TRYON_MODEL = 'x2.1'` 决定；角色体验模型来自订单/测试记录的 `model_snapshot`，其值取自 `config.consumer.characterModel`（默认 `'x2.1'`） | `apps/device/src/views/tryon.js:24`、`consumer/testAccess.ts:62`、`config.js:29` |
| 上游 SDK 1.1.4 的请求体：`POST /session` 只有 `{ model }`；`PUT /session/:id/heartbeat` 为空或 `{ firstHeartbeatGraceSeconds }`；`POST /client-event/relay` 为 `{ sessionId, modelId, data }`；会话响应含 `sessionUid` 与编码后的 RTC 凭证 `modelExtra` | `apps/device/node_modules/@xmaxai/web-sdk/dist/chunk-QXBRFOPW.js` 第 11245、11390、17106 行附近 |
| SDK 所有 HTTP 请求的请求头在同一处对象字面量中构造，`viteRtStealth.mjs` 已对其做构建期正则替换（`X-Api-Key → X-Rt-Token`） | `chunk-QXBRFOPW.js:523`、`packages/shared/viteRtStealth.mjs` “ApiService headers” 补丁 |
| 设备令牌存于 `localStorage['shanshang.device']`，结构为 `{ code, token }` | `apps/device/src/api.js` |
| 服饰的 `renderRef = encodeRtRef(garment.xmax_url)` | `apps/server/src/lib/garments.js:71` |
| 试穿扣费流水 `point_ledger` 以 `device_id + session_id + seq` 幂等，含 `duration_ms` | `003_points.sql` |
| Electron 1.0.8 并未向本站上报硬件特征哈希（只上报 `shellCode`），因此 `hw_hash` 本轮只能建列、按可选请求头观察记录 | `magicmirror-dual/electron/shanshang-identity.cjs`、`routes/device.js registerBody` |
| `/api/health` 的 `engineConfigured` 字段被 `admin.test.js`、`device.test.js` 断言引用，前端未使用 | 全仓 grep |

## 1. System Architecture & Request Pipeline

### 1.1 总体结构

```mermaid
flowchart TD
  C[客户端: 广告机 Electron 1.0.8 / 顾客手机 / 后台浏览器 / 攻击者] --> N
  subgraph N[Nginx 边缘层]
    N1[IP:80 server: /sl/api/auth,admin,merchant,debug-bypass → 403]
    N2[/mc/download/1.0.3·1.0.4·1.0.7 → 302 1.0.8/]
    N3[X-Forwarded-For = $remote_addr]
  end
  N --> F0
  subgraph F[Fastify 进程]
    F0[onRequest #1 既有: 加载管理员 Cookie 会话] --> F1
    F1[onRequest #2 新增: securityGate] --> R
    R{路由分发}
    R --> HP[蜜罐路由 / notFound 扫描识别]
    R --> BC[静默信标 /api/sec/b]
    R --> DB[调试放行 /api/debug-bypass]
    R --> EP[引擎代理 /api/device/rt-token, /api/device/rt/*]
    R --> BIZ[其他业务路由]
    R --> AS[/api/admin/security/*]
    HP & BC & DB & EP & BIZ -.signal.-> SIG[signals.emit]
    SIG --> SC[IP 积分窗口 内存]
    SIG --> SINK[事件缓冲 内存]
    SC -- enforce 且非保护 IP --> RC[规则缓存 内存]
    SINK -- 每 2s / 满 200 条 批量事务 --> SQL[(SQLite: security_event)]
    RC <-- 启动加载 / 写穿 --> SQL2[(SQLite: ip_rule)]
    EP --> USG[会话用量缓冲] -- 每 30s 批量 --> SQL3[(SQLite: rt_session_usage)]
    AS --> RC
    AS --> SQL & SQL2 & SQL3
  end
  EP --> UP[上游实时引擎 HTTP]
```

### 1.2 `securityGate`（onRequest #2）判定顺序

`securityGate` 必须注册在既有会话钩子之后（`app.js` 中现有 `onRequest` 之后），这样 `request.account` 已就绪。按以下顺序短路：

```
1. mode = currentMode()                       // off | observe | enforce
   if mode == off            → 放行（不计分、不记事件；手工封禁也不执行）
2. ip = normalizeIp(request.ip)               // '::ffff:1.2.3.4' → '1.2.3.4'
   group = classifyPath(request.url)          // 见 1.3
3. if request.account?.role == 'admin'        → adminIps.touch(ip); 放行
4. if rules.isAllowed(ip)                     → 放行，request.securityExempt = 'allow'
5. if group ∈ {C, H}                          → 放行（C 组只受自身路径限速，见 1.4）
6. rule = rules.activeBlock(ip)
   if rule == null                            → 放行
   if protectedIps.has(ip) || adminIps.has(ip)
                                              → 放行，记事件 action='skipped_protected'（60s 合并）
   if rule.source == 'manual'                 → 拦截（observe 与 enforce 下都执行，DEC-6）
   if rule.source == 'auto' && mode == enforce→ 拦截
   否则                                        → 放行，记事件 action='would_block'
7. 若 IP 处于“软降级”（见 2.3）且 group == E → 返回引擎繁忙伪装响应
```

拦截响应按路径组伪装，不暴露“已被封禁”（R-4）：

| 组 | 拦截响应 |
|---|---|
| E | `503 {"success":false,"code":503,"message":"实时渲染服务暂时不可用"}`（与现有上游故障响应一致） |
| M / D / P | `404 {"error":{"code":"NOT_FOUND","message":"接口不存在"}}`（与 `setNotFoundHandler` 完全一致） |

### 1.3 路径组

`classifyPath` 基于去掉查询串后的 `request.url`（Fastify 内部路径，已去掉 nginx 的 `/sl` 前缀）：

| 组 | 前缀 | IP 封禁 | 说明 |
|---|---|---|---|
| C 顾客 | `/s/`、`/api/consumer/pickup/`、`/api/consumer/recordings/` | 永不 | 只按本组 404 枚举做路径级 429（DEC-2） |
| H 设备控制通道 | `/api/device/heartbeat`、`/api/device/status`、`/api/device/register` | 永不 | 远程开关通道（C-1）不得被连带切断 |
| E 引擎 | `/api/device/rt-token`、`/api/device/rt/`、`/api/device/garments/*/prepare-ref`、`/api/device/consumer-test-access`、`/api/device/character-sessions` | 可封 | 封禁首选作用组 |
| D 设备其他 | 其余 `/api/device/` | 可封（仅非保护 IP） | |
| M 管理 | `/api/auth/`、`/api/admin/`、`/api/merchant/`、`/api/debug-bypass` | 可封 | 管理员会话请求在第 3 步已放行 |
| P 其他 | 其余 | 可封 | 含 notFound、蜜罐 |

`/api/payment/notify` 等第三方回调落在 P 组；微信支付回调来源 IP 不会触发任何信号，不会被自动封禁；若人工误封，第 3、4 步不覆盖它，因此后台手工封禁表单对已知回调网段给出提示即可（实现时在 `POST ip-rules` 中不做额外拦截）。

### 1.4 三层保护集合

| 集合 | 来源 | 刷新 | 作用 |
|---|---|---|---|
| `allow` | `ip_rule.kind='allow'` | 写穿 + 启动加载 | 完全豁免：不封、不计分，仍记事件（action=`skipped_allow`） |
| `protectedIps` | `device.status='bound' AND last_seen_at >= now-24h` 的 `last_seen_ip` | 启动加载；每 60s 全量刷新；已绑定设备鉴权成功时同步加入 | 禁止 IP 维度拦截与自动封禁；设备/票据维度处置不受影响 |
| `adminIps` | 带有效 `admin` 会话的请求来源 IP，内存 `Map<ip, lastAt>` | 每次请求 touch，2h 过期 | 同 `protectedIps`；并把客户端信标降为仅记录 |

C 组自身限速：`WindowLimiter({ limit: 30, windowMs: 60_000 })`，键为 IP，仅统计 C 组 404 响应（在 `onResponse` 中计数）。超过后该 IP 的 C 组请求返回 `429` 并 `Retry-After`，同时发出 `enum.c` 信号。该限速在 `observe` 模式下也执行（属于既有接口防枚举保护，与封禁无关）。

### 1.5 事件与规则的写入路径

- **规则缓存**：`ip_rule` 在启动时全量读入内存（`Map<cidr, Rule>`，IPv4 CIDR 预计算为 `[network, mask]` 整数；IPv6 只支持单地址 `/128`）。所有变更先写 SQLite、成功后更新内存（单进程部署，无跨进程同步）。过期规则由读取时判断 `expires_at <= now` 视为失效，每 10 分钟清理一次内存与表中过期的 `auto` 规则。
- **事件缓冲**：`signals.emit()` 只写内存。合并键 `bucket_at(60s 取整) | signal | ip | device_key | path_group`，同键累加 `count`、更新 `last_at`。每 2 秒或缓冲达 200 个键时用一个事务 `INSERT ... ON CONFLICT DO UPDATE` 批量落库。进程关闭（`onClose`）时同步 flush 一次。
- **用量缓冲**：引擎代理对 session 创建/心跳/关闭在内存中累计，每 30 秒批量 upsert `rt_session_usage`。
- **清理**：启动后 1 分钟及每 6 小时执行一次：`security_event` 中 `level='D'` 或 `signal LIKE 'hp.%'` 保留 180 天，其余 30 天；分批 `DELETE ... WHERE id IN (SELECT id ... LIMIT 5000)` 直到无剩余，避免长事务。`rt_session_usage` 保留 90 天。
- **定时器**：所有定时器 `unref()`，在 `app.addHook('onClose')` 中清除，测试中可通过注入的 `now` 手动触发 `flush()` / `purge()`。

## 2. 信号目录与处置

### 2.1 信号目录（`signal` 字段取值固定）

| signal | 级别 | 分值 | 维度 | 触发点 | 同时的请求处理 |
|---|---|---|---|---|---|
| `hp.path` | D | 100 | IP(+设备) | 蜜罐路径（见 3.1） | 返回与 notFound 相同的 404 |
| `hp.canary` | D | 100 | IP | 请求中出现诱饵票据/诱饵引用 | 按普通无效票据/引用响应 |
| `rt.mismatch` | D | 100 | IP+设备 | 设备 Bearer 对应设备 ≠ 票据内 deviceId | 401 通用票据无效 |
| `rt.forged` | S | 40 | IP | `rt1.*` GCM 认证失败或结构非法（不含“已过期”） | 401 通用票据无效 |
| `rt.model` | S | 30 | IP+设备 | session/relay 的 model 与票据授权 model 不一致 | 403 通用 |
| `rt.ref` | S | 30 | IP+设备 | `ref_image_path` 非 `rtref1:` 或不在授权范围 | 400 `参考图标识无效` |
| `rt.fields` | S | 20 | IP+设备 | 请求体出现白名单外字段 | 400 通用 |
| `rt.no_bearer` | A | 0 | IP+设备 | 过渡期内 `/rt/*` 未携带 Bearer（见 Key Decision ②） | `warn` 期放行；`require` 期 401 |
| `rt.epoch` | A | 0 | 设备 | 票据 epoch 落后于 `device.rt_epoch`（管理员重置后正常出现） | 401 通用 |
| `scan.path` | S | 10 | IP | notFound 命中通用扫描特征（`.env`、`.git`、`wp-`、`actuator`、`phpmyadmin`、`server-status` 等） | 404 |
| `enum.c` | S | 5 | IP | C 组 404 超过 30 次/分钟 | 429 |
| `auth.limited` | S | 20 | IP | 既有登录/改密限流器拒绝 | 原有 429 |
| `dbg.fail` | S | 15 | IP | 调试放行口令错误 | 403 |
| `beacon.devtool` | A | 0 | IP(+设备) | 前端信标 | 204 |
| `dev.multi_ip` | A | 0 | 设备 | 同一设备 5 分钟内出现第 2 个不同出口 IP | 无 |
| `usage.gap` | A | 0 | 设备 | 用量对账缺口（见 4.4） | 无 |
| `reg.limited` | A | 0 | IP | 既有设备注册限流拒绝 | 原有 429 |
| `hw.change` | A | 0 | 设备 | 请求头 `X-Device-Hw` 存在且与 `device.hw_hash` 不同（1.0.8 不发送，本轮通常不会出现） | 无 |

### 2.2 IP 积分与自动封禁（只在 `enforce` 且 IP 不在三层保护集合中时生效）

- 积分窗口：每 IP 15 分钟滑动窗口，内存保存（重启清空，属已知限制）。
- D 级信号：立即自动封禁。
- 积分 ≥ 60：进入 5 分钟软降级（E 组返回引擎繁忙伪装响应）。
- 积分 ≥ 100：自动封禁。
- 自动封禁 TTL 梯度按该 IP 的 `ip_rule.strikes`（30 天内自动封禁次数）：第 1 次 15 分钟、第 2 次 60 分钟、第 3 次 24 小时、第 4 次及以后 7 天；自动封禁不会产生永久规则（DEC-6）。
- `observe` 模式：同样计算积分，达到阈值时只记录 `action='would_block'` 事件，供管理员评估误伤。

### 2.3 设备维度处置（任何模式下仅人工执行）

| 操作 | 效果 |
|---|---|
| 重置票据（`rt_epoch + 1`） | 该设备所有在途 `rt1.*` 立即失效；前端下次请求票据即恢复（属正常重连） |
| 吊销令牌 | `secret_hash` 改为随机值的哈希、`status='disabled'`、`rt_epoch + 1`；广告机下次心跳返回 401，客户端回到注册流程并显示新设备码，需管理员重新绑定。原设备行保留以便追溯 |
| 停用 / 启用 | 复用现有 `device.status` 开关（C-1） |

## 3. Database Schema（`apps/server/src/migrations/026_security_monitor.sql`）

```sql
-- 026: 安全监控底座：安全事件、IP 规则、引擎代理会话用量；device 增加出口 IP / 票据纪元 / 硬件哈希观察列；系统设置 security_mode

ALTER TABLE device ADD COLUMN last_seen_ip TEXT;
ALTER TABLE device ADD COLUMN rt_epoch INTEGER NOT NULL DEFAULT 0 CHECK (rt_epoch >= 0);
ALTER TABLE device ADD COLUMN hw_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_device_active_ip
  ON device (last_seen_at, last_seen_ip)
  WHERE status = 'bound' AND last_seen_ip IS NOT NULL;

-- 安全事件：60 秒窗口内同键合并计数；不保存请求头、请求体、Cookie、查询串
CREATE TABLE security_event (
  id          INTEGER PRIMARY KEY,
  bucket_at   INTEGER NOT NULL,                 -- floor(first_at / 60000) * 60000
  first_at    INTEGER NOT NULL,
  last_at     INTEGER NOT NULL,
  level       TEXT    NOT NULL CHECK (level IN ('D', 'S', 'A')),
  signal      TEXT    NOT NULL CHECK (length(signal) BETWEEN 3 AND 32),
  score       INTEGER NOT NULL DEFAULT 0 CHECK (score >= 0),
  ip          TEXT    NOT NULL CHECK (length(ip) BETWEEN 2 AND 45),
  device_key  INTEGER NOT NULL DEFAULT 0,       -- 0 = 无设备；否则为 device.id（不加外键，设备删除后保留取证）
  account_id  INTEGER,
  path_group  TEXT    NOT NULL CHECK (path_group IN ('C', 'H', 'E', 'D', 'M', 'P')),
  method      TEXT    NOT NULL DEFAULT '' CHECK (length(method) <= 8),
  path        TEXT    NOT NULL DEFAULT '' CHECK (length(path) <= 200 AND instr(path, '?') = 0),
  ua          TEXT    NOT NULL DEFAULT '' CHECK (length(ua) <= 160),
  action      TEXT    NOT NULL CHECK (action IN
                ('logged', 'rejected', 'limited', 'degraded', 'blocked', 'would_block', 'skipped_allow', 'skipped_protected')),
  count       INTEGER NOT NULL DEFAULT 1 CHECK (count >= 1),
  note        TEXT    NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  -- 明文凭证脱敏约束：应用层 redact() 之外，数据库层再做一次约束
  CHECK (instr(note, 'rt1.') = 0 AND instr(note, 'Bearer') = 0 AND instr(note, 'rtref1:') = 0),
  CHECK (instr(path, 'rt1.') = 0 AND instr(path, 'rtref1:') = 0),
  UNIQUE (bucket_at, signal, ip, device_key, path_group, action)
);

CREATE INDEX idx_security_event_time   ON security_event (last_at DESC, id DESC);
CREATE INDEX idx_security_event_ip     ON security_event (ip, last_at DESC);
CREATE INDEX idx_security_event_device ON security_event (device_key, last_at DESC) WHERE device_key > 0;
CREATE INDEX idx_security_event_signal ON security_event (signal, last_at DESC);
CREATE INDEX idx_security_event_purge  ON security_event (level, last_at);

-- IP 规则：封禁 / 白名单；自动规则必须带到期时间，永久规则只能人工创建
CREATE TABLE ip_rule (
  id          INTEGER PRIMARY KEY,
  cidr        TEXT    NOT NULL CHECK (length(cidr) BETWEEN 9 AND 49),  -- 统一规范化为 'a.b.c.d/n' 或 '<ipv6>/128'
  kind        TEXT    NOT NULL CHECK (kind IN ('block', 'allow')),
  source      TEXT    NOT NULL CHECK (source IN ('auto', 'manual')),
  reason      TEXT    NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
  signal      TEXT,                                -- 自动规则的最后触发信号
  hits        INTEGER NOT NULL DEFAULT 0 CHECK (hits >= 0),   -- 规则生效后拦截的请求数（内存累加，随事件批量回写）
  strikes     INTEGER NOT NULL DEFAULT 0 CHECK (strikes >= 0),-- 30 天内自动封禁次数，用于 TTL 梯度
  expires_at  INTEGER,                             -- NULL = 永久
  created_by  INTEGER REFERENCES account (id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  CHECK (source = 'manual' OR (expires_at IS NOT NULL AND kind = 'block')),
  UNIQUE (cidr, kind)
);

CREATE INDEX idx_ip_rule_active ON ip_rule (kind, expires_at);

-- 引擎代理会话用量：按上游 sessionUid 记录，用于与 point_ledger 试穿扣费对账
CREATE TABLE rt_session_usage (
  device_id          INTEGER NOT NULL,
  session_id         TEXT    NOT NULL CHECK (length(session_id) BETWEEN 1 AND 128),
  scope              TEXT    NOT NULL CHECK (scope IN ('tryon', 'character', 'test')),
  model              TEXT    NOT NULL CHECK (length(model) BETWEEN 1 AND 64),
  first_seen_at      INTEGER NOT NULL,
  last_heartbeat_at  INTEGER NOT NULL,
  heartbeats         INTEGER NOT NULL DEFAULT 0 CHECK (heartbeats >= 0),
  closed_at          INTEGER,
  PRIMARY KEY (device_id, session_id)
);

CREATE INDEX idx_rt_usage_device_time ON rt_session_usage (device_id, first_seen_at);
CREATE INDEX idx_rt_usage_purge       ON rt_session_usage (first_seen_at);

-- 服饰参考图白名单校验：按 xmax_url 反查服饰
CREATE INDEX IF NOT EXISTS idx_garment_xmax_url
  ON garment (xmax_url)
  WHERE xmax_url IS NOT NULL AND deleted_at IS NULL;

INSERT OR IGNORE INTO setting (key, value, updated_at) VALUES ('security_mode', 'observe', 0);
```

说明：
- `ALTER TABLE ... ADD COLUMN ... CHECK` 在 SQLite 中允许（常量默认值满足 CHECK）。实施时需确认 `setting` 表列名与 `001_init.sql` 一致（已核对为 `key, value, updated_at`）。
- `security_event` 不设 JSON 列，所有字段为显式类型（遵守“业务数据显式类型”规则）。`note` 只允许写入由代码生成的短说明（例如 `model mismatch: x9`；可以写模型名、检测器编号，不写票据、令牌、Cookie 与 URL），应用层再经 `redact()` 处理（去除 `rt1.`、`Bearer `、`rtref1:`、长度 ≥ 32 的 base64url 串、`http(s)://` URL）。
- `security_mode` 读取优先级：环境变量 `SECURITY_MODE`（若设置且合法）> `setting.security_mode` > `'observe'`。环境变量设置时后台切换接口返回 409。

## 4. Interfaces

所有新接口挂在 `/api` 下（nginx 映射为 `/sl/api/...`）。错误体沿用现有 `{"error":{"code","message"}}`（`lib/http.js errorHandler`），引擎代理沿用 `{"success","code","message"}`。

### 4.1 蜜罐、诱饵与静默信标（C-7）

**蜜罐路由**（`apps/server/src/security/honeypot.ts`，方法 `GET|POST|PUT|DELETE` 全部注册）：

| 路径 | 伪装 | 说明 |
|---|---|---|
| `/api/device/xmax-key` | 404 notFound 原样 | 已下线的旧接口 |
| `/api/device/rt/raw-key` | 404 notFound 原样 | 在设备 bundle 中以死代码形式埋入引用（见 4.3 诱饵） |
| `/api/internal/upstream-config` | 404 notFound 原样 | 诱饵 |
| `/api/admin/debug/env` | 404 notFound 原样 | 诱饵；位于 M 组，管理员会话请求不会到达蜜罐计分（第 3 步放行后仍会命中路由，此时只记 A 级事件，不计分） |

响应必须与 `setNotFoundHandler` 的输出逐字节一致（状态码、JSON、响应头），测试中直接比较两者。蜜罐本身不做限速；同一 IP 的重复命中由事件合并处理。

**诱饵票据 / 诱饵引用（canary）**：
- 服务端配置 `SECURITY_CANARY_SHA256`（逗号分隔的 64 位十六进制列表，可为空）。
- 构建期 `VITE_RT_CANARY`（可为空）由 `viteRtStealth.mjs` 注入 SDK 运行时辅助代码中的一个未被调用的常量，形如 `rt1.<随机 base64url>`；部署脚本保证两者对应（服务端只保存其 SHA-256）。
- `forwardUpstream` 与 `unwrapRelayBody` 在解封/解码前先计算 `sha256(token)` / `sha256(ref)` 比对，命中发 `hp.canary`，随后按普通无效票据响应。
- 两个配置均为空时该功能不生效，不影响其他逻辑。

**静默信标**：`POST /api/sec/b`

- 请求头：`Content-Type: application/json`；设备前台可附带 `Authorization: Bearer <设备令牌>`（使用 `fetch(..., { keepalive: true })`，不使用 `sendBeacon`，因为后者不能带请求头）。
- 请求体（`additionalProperties: false`）：
  ```json
  { "k": "dt", "c": 3, "a": "device" }
  ```
  - `k`：`'dt'`（开发者工具检测）— 本轮唯一取值，枚举便于后续扩展；
  - `c`：可选，整数 0..15，disable-devtool 检测器编号；
  - `a`：`'device' | 'admin'`，来源应用。
- 响应：任何情况下都是 `204`，无响应体（包括体格式错误、限速超额）。
- 限速：每 IP `WindowLimiter({ limit: 20, windowMs: 60_000 })`，超额静默丢弃，不记事件。
- 记录：`beacon.devtool`（A 级，score 0）；携带有效设备 Bearer 时填 `device_key`；来源 IP 在 `adminIps` 中时 `action='skipped_allow'`。

### 4.2 服务端调试放行（C-6）

配置（`config.js` 新增 `security.bypass`）：
- `DEVTOOL_BYPASS_SHA256`：口令 SHA-256 十六进制（推荐）；
- `DEVTOOL_BYPASS_SECRET`：口令明文（兼容；启动时计算 SHA-256 后只在内存保留哈希）；
- 两者都未配置 → 放行功能关闭，`POST` 恒返回 403。
- 签名密钥：`HMAC-SHA256(key = sha256('shanshang-dbg:v1:' + bypassSha256Hex))`，不额外引入密钥配置；更换口令即令所有放行 Cookie 失效。

| 接口 | 请求 | 响应 |
|---|---|---|
| `POST /api/debug-bypass` | `{"code": string(1..128)}`，`additionalProperties:false` | 成功 `204` + `Set-Cookie`；失败 `403 {"error":{"code":"FORBIDDEN","message":"没有权限"}}` 并发 `dbg.fail`；限流 `FailureLimiter({maxFailures:5, lockMs:15min})` 键为 IP，失败限制期内一律 403（不返回 429，避免提供口令错误与限流的区分） |
| `GET /api/debug-bypass/status` | 无 | 恒 `200 {"enabled": boolean}`，`Cache-Control: no-store` |
| `DELETE /api/debug-bypass` | 无 | `204` + 清除 Cookie |

Cookie：
- 名称 `sl_dbg`；值 `v1.<expMs>.<base64url(HMAC(key, 'v1.' + expMs))>`；
- 属性：`HttpOnly; SameSite=Strict; Path=/; Max-Age=14400`（4 小时），`Secure` 跟随 `config.cookieSecure`；
- 校验：格式、`expMs > now`、`timingSafeEqual`；
- 口令比较：`timingSafeEqual(sha256(code), configuredSha256)`；
- 日志：口令明文、Cookie 值不得写入日志与 `security_event`。

前端 `packages/shared/src/antiDevtool.ts` 新流程：
1. 删除 `DEFAULT_BYPASS_MD5`、`BYPASS_STORAGE_KEY`、`hasSessionBypass`、`saveSessionBypass`，不再向 disable-devtool 传 `md5` / `tkName`（关闭该库自带的 URL 口令放行）。
2. 若 URL（search 或 hash 内查询串）含 `sl_dbg`：读取后立即 `history.replaceState` 去掉该参数，再 `POST /api/debug-bypass`。
3. `GET /api/debug-bypass/status`，超时 1500ms；`enabled === true` 则跳过反调试初始化；超时、网络失败、非 200 一律按未放行处理并初始化反调试。
4. 接口基址由调用方传入（设备前台传 `API_BASE`，后台传其 `/sl/api/` 基址），`initAntiDevtool` 签名改为 `initAntiDevtool(disableDevtool, { isProd, apiBase, app: 'device' | 'admin', onDetected? })`，返回 `Promise<void>`。

### 4.3 收紧后的引擎票据与代理契约（A-3 / A-5，DEC-3 / DEC-10）

**`rt1.*` 载荷**（AES-256-GCM，前缀与密钥派生保持 `rt1.` / `shanshang-rt-seal:v1:` 不变）：

```ts
interface RtTokenPayload {
  k: string;          // 上游临时密钥
  d: number;          // device.id ≥ 1
  e: number;          // 硬过期毫秒时间戳，必填，不允许 null
  p: number;          // 签发时的 device.rt_epoch
  m: string;          // 授权模型（1..64）
  s: 'tryon' | 'character' | 'test';
  r: string | null;   // s='tryon' 时为 null（按设备可见服饰校验）；其他为授权参考图原始 URL 的 SHA-256 十六进制
}
```

- `e = min(上游到期毫秒 ?? +∞, now + config.xmax.keyExpireSeconds * 1000)`；上游返回 `null` 时取后者。
- 解封保留现有 60 秒宽限（`now > e + 60_000` 判过期），仅用于在途心跳/关闭。
- **兼容旧票据**：缺少 `p`/`m`/`s` 字段且 `e` 为有限数字的票据视为“旧票据”，在其 `e` 到期前接受，跳过 model/ref 校验；`e` 为 `null` 的旧票据一律拒绝。部署后最长 `keyExpireSeconds`（默认 1 小时）内自然消失。
- `sealRtToken(config, payload)` 由三处签发点调用，各自传入：
  - `/device/rt-token`：`m = config.xmax.tryonModel`（新增配置，默认 `'x2.1'`，环境变量 `XMAX_TRYON_MODEL`），`s='tryon'`，`r=null`；
  - `consumer/sessions.ts`：`m = order.model_snapshot`，`s='character'`，`r = sha256(order.reference_url_snapshot)`；
  - `consumer/testAccess.ts`：`m = row.model_snapshot`，`s='test'`，`r = sha256(row.reference_url_snapshot)`。
  这样白名单随票据走，不需要全局模型列表：已授权设备（例如 6/14/15 号设备）的角色体验使用 `consumer_test_access` 记录中的 `model_snapshot`，与付费角色订单同样被放行；未经订单/测试授权的设备拿到的只能是 `s='tryon'` 票据，无法透传角色模型或角色参考图。
- `model_snapshot` 为 `NULL` 时（数据异常）签发点直接返回现有 `410 ENTITLEMENT_EXPIRED`，不签发票据。

**`POST /api/device/rt-token`**：请求/响应体不变（`{ reuse?, replaceKeyId? }` → `{ token, expireTimestamp, pointsLimit, keyId? }`）。新增：缓存条目同时记录签发时 `rt_epoch`，`rt_epoch` 变化后不复用缓存。

**`/api/device/rt/*` 公共校验顺序**（`forwardUpstream` 内，全部失败响应保持现有通用文案，不区分具体原因）：

```
1. token = header 'x-rt-token'；canary 比对 → hp.canary
2. unseal → 失败：区分 'expired'（无信号）与 'forged'（rt.forged） → 401 试穿凭证无效或已过期
3. bearer = header 'authorization'
   有 bearer：deviceAuth(bearer) 失败 → 401；device.id ≠ token.d → rt.mismatch → 401
   无 bearer：SECURITY_RT_BEARER == 'require' → rt.no_bearer → 401
              SECURITY_RT_BEARER == 'warn'（默认）→ rt.no_bearer 记录后继续
4. device = SELECT id,status,rt_epoch,merchant_id FROM device WHERE id = token.d
   status ≠ 'bound' → 403 设备已停用或未绑定（现有）
   新票据 token.p < device.rt_epoch → rt.epoch → 401
5. 按端点做体校验（见下表）
6. 转发；响应经 scrubUpstreamJson（递归）后返回
```

| 端点 | 体白名单 | 额外校验 | 用量记录 |
|---|---|---|---|
| `POST /device/rt/session` | `{ model }`，`additionalProperties:false` | `model === token.m`（新票据） | 成功且能解析出 `sessionUid`（`data.sessionUid` 或顶层 `sessionUid`）时记录 `first_seen_at` |
| `PUT /device/rt/session/:sessionId/heartbeat` | 空体或 `{ firstHeartbeatGraceSeconds: integer 0..600 }` | 现有 `SESSION_ID_RE` | `heartbeats+1`、`last_heartbeat_at` |
| `DELETE /device/rt/session/:sessionId` | 空体 | 同上 | `closed_at` |
| `POST /device/rt/client-event/relay` | 顶层 `{ sessionId, modelId, data }`；`data` 内部结构由上游定义，不做字段白名单 | `modelId === token.m`（新票据）；若存在 `data.params.ref_image_path`：必须以 `rtref1:` 开头且可解码；`s='tryon'` 时解码后的 URL 必须等于该设备可见服饰（`garment.deleted_at IS NULL`，设备有 `merchant_id` 时 `garment.merchant_id` 相同）的某个 `xmax_url`；其他 scope 时 `sha256(url) === token.r` | 无 |

`decodeRtRef` 的“无前缀原样返回”行为保留给其他调用方，代理层改为调用新增的 `decodeRtRefStrict`（无前缀返回 `null`）。

**递归品牌词清洗 `scrubUpstreamJson`**：
- 递归遍历对象/数组（深度上限 12）；
- 键名属于 `OPAQUE_KEYS = {modelExtra, token, sign, signature, credential, credentials, userSig, appId}`（大小写不敏感）的值不做任何改动（RTC 凭证是编码串，随机内容可能偶然包含品牌字母组合，改动会破坏连接）；
- 键名属于 `MESSAGE_KEYS = {message, msg, error, detail, description, reason}` 的字符串命中 `BRAND_LEAK_RE` → 整段替换为 `实时渲染服务请求失败`；
- 其他字符串命中 → 品牌词片段替换为 `rt`（与 `viteRtStealth.mjs` 对 SDK 代码的处理一致），并以 `request.log.warn` 记录键路径（不记录值）以便发现新泄露点；
- 非 JSON 响应体沿用现有处理。

**`viteRtStealth.mjs` Bearer 注入**：在 `RUNTIME_HELPERS` 增加：

```js
const __rtDeviceAuth = () => {
  try {
    const v = JSON.parse(localStorage.getItem("shanshang.device") || "null");
    return v && typeof v.token === "string" && v.token ? { Authorization: "Bearer " + v.token } : {};
  } catch { return {}; }
};
```

并把现有 “ApiService headers” 补丁的替换串改为：

```js
'"X-Rt-Token": this.apiKey, "X-Platform": "web", "X-Rt-Client": "1.0", ...__rtDeviceAuth()'
```

- `replaceOrThrow` 保证补丁点未命中时构建失败，SDK 升级不会静默丢失 Bearer。
- 存储键 `shanshang.device` 与 `apps/device/src/api.js STORAGE_KEY` 必须一致；在 `api.js` 中导出该常量并在插件中以字符串常量引用，实施时增加一条构建产物检查（`scripts/ui-built-assets.mjs` 或新增断言）确认产物中出现 `Authorization`。
- 诱饵：`VITE_RT_CANARY` 非空时，在 `RUNTIME_HELPERS` 追加 `const __rtFallbackToken = "<canary>"; const __rtRawKeyPath = "/device/rt/raw-key";`（不被调用，只供阅读产物者发现）。混淆器不得把它们当作死代码删除：实施时确认 `javascript-obfuscator` 配置未开启 dead code 删除，且 Vite/Rollup tree-shaking 不会移除顶层副作用为零的常量——若会移除，则改为挂到 `globalThis.__rtCfg`（有副作用，不会被摇树）。

### 4.4 用量对账

- 每日 00:10（Asia/Shanghai，与 `lib/stats.js shanghaiDay` 一致）及后台总览请求时计算前一日/当日：
  - `proxyMs` = Σ`(COALESCE(closed_at, last_heartbeat_at) - first_seen_at)`，仅 `scope='tryon'`；
  - `reportedMs` = Σ`point_ledger.duration_ms`，同设备、同日、试穿扣费类型；
  - 缺口 `gapMs = proxyMs - reportedMs`；当 `gapMs > 180_000` 且 `gapMs > 0.2 * proxyMs` 时发 `usage.gap`（A 级），每设备每日一次。
- 当日数据允许 24 小时延迟（离线设备的 segments 队列补报），因此自动信号只对“前一日”发出；总览页展示当日值仅作参考。
- 实施时需在 `point_ledger` 中确认试穿扣费的 `type` 取值（`lib/points.js consumeSegments`）。

### 4.5 总后台安全中心接口（C-8，全部 `preHandler: requireAccount('admin')`）

通用：分页参数 `page`（≥1，默认 1）、`pageSize`（1..100，默认 20）；时间为毫秒时间戳；所有写操作 `writeAudit`，`ip = request.ip`。

| 方法 路径 | 请求 | 响应 | 审计 action |
|---|---|---|---|
| `GET /api/admin/security/overview` | — | `{ mode, modeSource: 'env'\|'setting', bearerPolicy: 'warn'\|'require', last24h: { total, byLevel: {D,S,A}, honeypotHits, forgedTokens, blocked, wouldBlock, noBearer }, activeBlocks: { auto, manual }, allowRules, protectedIps, topIps: [{ ip, score, events, lastAt, blocked, protected }], usageGaps: [{ deviceId, code, name, day, proxyMs, reportedMs, gapMs }], trend: [{ hourAt, D, S, A }] }` | — |
| `PUT /api/admin/security/mode` | `{ mode: 'observe'\|'enforce'\|'off' }` | `200 { mode }`；环境变量指定时 `409 MODE_FROM_ENV` | `security.mode` |
| `GET /api/admin/security/events` | `?page&pageSize&level&signal&ip&deviceId&from&to` | `{ items: [{ id, firstAt, lastAt, level, signal, score, ip, deviceId, deviceCode, pathGroup, method, path, ua, action, count, note }], total }` | — |
| `GET /api/admin/security/timeline` | `?ip=` 或 `?deviceId=`（二选一，必填其一） | `{ items: 最近 100 条事件, rules: 匹配该 IP 的规则, devices: 该 IP 近 7 天出现的设备 \| 该设备近 7 天的出口 IP }` | — |
| `GET /api/admin/security/ip-rules` | `?kind&source&active=1&page&pageSize` | `{ items: [{ id, cidr, kind, source, reason, signal, hits, strikes, expiresAt, createdBy, createdAt, updatedAt, active }], total }` | — |
| `POST /api/admin/security/ip-rules` | `{ cidr, kind, reason(1..200), expiresInMinutes?: integer 5..525600 \| null }` | `201 { rule }`；CIDR 非法 `400`；`kind='block'` 且命中受保护活跃设备 IP 或当前管理员自身 IP → 一律 `409 IP_PROTECTED { devices: [...] }`（按 E5 确认：活跃门店出口 IP 与管理员自身 IP 不允许建 IP 级封禁，请改走设备停用或重置票据）；同 `cidr+kind` 已存在 → 更新为人工规则并返回 `200` | `security.ip_rule.create` |
| `PATCH /api/admin/security/ip-rules/:id` | `{ expiresInMinutes?: integer \| null, reason? }`（`null` = 转永久，同时 `source='manual'`） | `200 { rule }` | `security.ip_rule.update` |
| `DELETE /api/admin/security/ip-rules/:id` | — | `204` | `security.ip_rule.delete` |
| `POST /api/admin/security/ip-rules/clear-auto` | — | `200 { removed }`（删除全部 `source='auto' AND kind='block'`） | `security.ip_rule.clear_auto` |
| `GET /api/admin/security/protected-ips` | — | `{ items: [{ ip, devices: [{ id, code, name, lastSeenAt }], adminSession: boolean }] }` | — |
| `GET /api/admin/security/devices` | `?page&pageSize&risky=1` | `{ items: [{ id, code, name, merchantId, status, lastSeenIp, lastSeenAt, rtEpoch, hwObserved: boolean, score7d, signals7d: [{ signal, count }], ips7d: string[], proxyMs7d, reportedMs7d }], total }` | — |
| `POST /api/admin/security/devices/:id/rt-epoch` | — | `200 { rtEpoch }` | `security.device.rt_epoch` |
| `POST /api/admin/security/devices/:id/revoke` | `{ confirm: true }` | `200 { ok: true }` | `security.device.revoke` |
| `GET /api/admin/security/honeypots` | — | `{ items: [{ signal, label, hits24h, hits30d, lastAt, lastIp }] }`（`label` 为蜜罐路径或“诱饵票据/诱饵引用”） | — |

既有接口扩展：
- `GET /api/admin/devices` 列表项增加 `lastSeenIp`、`rtEpoch`（`Devices.vue` 展示出口 IP 列与“重置票据”按钮，按钮调用上表 `rt-epoch` 接口）。
- `GET /api/health` 改为 `{ ok, now }`（去掉 `engineConfigured`），同步更新 `admin.test.js`、`device.test.js` 的断言；如运维需要引擎配置状态，在 `overview` 中增加 `engineConfigured`（仅管理员可见）。

### 4.6 设备前台柔性降级（DEC-8）

- `packages/shared/src/antiDevtool.ts` 导出 `isDegraded(): boolean`；`ondevtoolopen` 回调：首次触发时发送 4.1 信标（每页面生命周期一次）并置降级标志；`app === 'admin'` 时只发信标、不置降级、不擦屏、不跳转。
- 删除 `renderProtectedFallback`（整页“页面受保护”提示）。
- 设备前台在三个会话入口（`views/tryon.js` 启动试穿、`views/character.ts` 启动角色体验、`views/cameraWarmup.ts` 预热）开始处检查 `isDegraded()`：为真时走现有“连接失败”分支（同一 UI 文案与上报 `reason: 'connect_failed'`），不展示任何与检测相关的文字；已在进行的会话不中断。
- 降级标志只存内存，刷新页面即清除（广告机正常不会打开开发者工具，所以不影响营业）。

## 5. 模块与文件

新增（服务端，`apps/server/src/security/` 目录，避免 `lib/` 继续膨胀；8 个文件以内）：

| 文件 | 职责 |
|---|---|
| `security/types.ts` | `SecurityMode`、`PathGroup`、`SignalId`、`SignalDef`、`IpRule`、`SecurityEventRow`、`RtSessionUsage` 类型与信号目录常量 |
| `security/ipRules.ts` | IP 规范化、CIDR 解析/匹配、规则缓存（加载、写穿、过期清理）、保护集合（protectedIps / adminIps） |
| `security/events.ts` | 事件缓冲、合并、批量落库、`redact()`、清理任务 |
| `security/gate.ts` | `classifyPath`、`securityGate` onRequest 钩子、IP 积分窗口与自动封禁/软降级、C 组 404 限速（onResponse） |
| `security/usage.ts` | 用量缓冲与批量 upsert、对账计算 |
| `security/index.ts` | `createSecurity(ctx)` 组装上述部件、注册定时器与 `onClose`，供 `app.js` 调用并挂到 `ctx.security` |
| `routes/securityTraps.ts` | 蜜罐路由 + `/api/sec/b` 信标 |
| `routes/debugBypass.ts` | 调试放行三个接口 |
| `routes/adminSecurity.ts` | `/api/admin/security/*`（若超过 300 行，按“规则”与“查询”拆为两个路由文件） |

修改：`app.js`（注册钩子与路由、`notFound` 扫描识别、限流器拒绝时发信号）、`config.js`（`security.*`、`xmax.tryonModel`）、`lib/rtToken.js`（保持 `.js`，不改语言）、`routes/engineProxy.js`、`consumer/sessions.ts`、`consumer/testAccess.ts`、`lib/deviceGuard.js`（`last_seen_ip` 与多 IP 观察、保护集合同步）、`routes/public.js`、`routes/admin.js`（设备列表字段）、`packages/shared/src/rtCodec.ts`（`decodeRtRefStrict`）、`packages/shared/src/antiDevtool.ts`、`packages/shared/viteRtStealth.mjs`、`apps/device/src/main.js`、`apps/device/src/api.js`（导出存储键）、`apps/device/src/views/{tryon.js,character.ts,cameraWarmup.ts}`、`apps/admin/src/main.js`、`apps/admin/src/router.js`、`apps/admin/src/views/Shell.vue`、`apps/admin/src/views/admin/Devices.vue`、`deploy/nginx/shanshang.conf`、`deploy/nginx/dedicated-https.conf`、`deploy/server.env.example`。

新增（后台）：`apps/admin/src/views/admin/Security.vue`（`el-tabs` 外壳）与 `apps/admin/src/views/admin/security/` 下 `Overview.vue`、`Events.vue`、`IpRules.vue`、`Devices.vue`、`Honeypots.vue`、`types.ts`（接口响应类型与入口校验函数，`api()` 返回值按 `unknown` 接收后校验）。

## 6. Key Decisions

### Key Decision ①：商场 NAT 防自锁状态机与路径组隔离

**问题**：一家商场的十几台广告机、店员手机、顾客手机和驻场技术人员共用一个公网出口。如果按 IP 自动封禁，一次误触发（例如技术人员排障时误访问了诱饵路径，或者扫描器恰好也从该商场 4G 网络出来）会让整个商场的广告机同时断开试穿，更严重的是心跳通道被切断后，总后台的远程停用/启用也到不了这些设备，顾客扫码领取页也打不开，属于营业事故。

**方案**：
1. 把“是否可以按 IP 处置”与“是否检测到异常”分开：检测和计分对所有 IP 一视同仁，处置前经过三层保护集合（人工白名单 → 24h 活跃绑定设备出口 IP → 2h 管理员会话 IP）判断。保护集合中的 IP 永远只记录 `skipped_protected`，处置改走设备/票据维度（重置 `rt_epoch`、吊销令牌）。攻击者从商场网络发起攻击时，他用的是某台设备的令牌或票据，这个维度的处置精确到单台设备，不影响同出口的其他设备。
2. 路径组隔离：H 组（心跳/状态/注册）和 C 组（顾客领取/录像/快照）在判定的第 5 步直接放行，任何 IP 规则都不作用于它们；C 组只有自己的 404 枚举限速。这样即使人工封错了一个 IP，远程开关和顾客领取仍然可用，管理员可以从后台看到问题并解封。
3. 状态机：每个 IP 在内存中的状态为 `normal → degraded(5 分钟, E 组软降级) → blocked(TTL 梯度)`，只有 `enforce` 且不在保护集合时才会离开 `normal`；`observe` 下同一路径只产生 `would_block` 事件，管理员可以用 1–2 周的真实数据判断阈值是否会误伤，再切换到 `enforce`。手工封禁在 `observe` 下也执行，满足“发现后立即封禁”的需求。
4. 保护集合的时效：`protectedIps` 以设备心跳为准，24 小时窗口覆盖夜间关机；已绑定设备鉴权成功时同步加入内存，避免 60 秒刷新间隔内设备刚换 IP 就被误拦。

**代价**：攻击者如果恰好从某个活跃商场的出口发起攻击（例如商户员工本人），IP 封禁对他无效，只能靠设备/票据维度处置和人工判断；积分窗口在内存中，进程重启后清零。

**未采用的方案**：
- 只按 IP 封禁 + 人工白名单：白名单需要管理员事先知道每个商场的出口 IP，商场宽带 IP 变化时会突然失效。
- 按 IP + UA 组合封禁：广告机 UA 完全相同（且 Electron 去掉了 Electron 标记），区分不了设备。
- 在 Nginx 层封禁：拿不到设备绑定状态，无法实现第 1、2 点（DEC-1）。

### Key Decision ②：Web 前端柔性降级状态机与 `viteRtStealth` Bearer 注入兼容

**问题**：
1. 广告机上的设备前台页面通常长时间不刷新。服务端一旦强制要求 `/rt/*` 携带设备 Bearer，部署前已加载的旧页面（SDK 请求头中没有 Authorization）会在下一次创建会话时全部失败，表现为全店无法试穿，直到页面被重新加载。
2. 用户要求检测到异常后“不要硬崩溃报错”（R-4）。现有实现是整页替换为“页面受保护”，这本身告诉了攻击者“这里有检测，补丁打在 `ondevtoolopen`”。
3. 上游 SDK 的请求头由 SDK 内部构造，业务代码无法直接传入 Authorization。

**方案**：
1. Bearer 注入放在构建期：沿用 `viteRtStealth.mjs` 已有的请求头补丁点，把 `...__rtDeviceAuth()` 合入 SDK 请求头字面量，运行时从 `localStorage['shanshang.device']` 读取令牌。补丁点未命中时 `replaceOrThrow` 让构建失败，SDK 升级不会静默丢失 Bearer。
2. 服务端分两阶段启用：`SECURITY_RT_BEARER=warn`（默认）阶段，缺少 Bearer 的请求放行并记 `rt.no_bearer`；携带 Bearer 但与票据设备不一致的请求在两个阶段都直接拒绝（这是新前端才会产生的组合，不影响旧页面）。总览页显示最近 24 小时 `noBearer` 计数，管理员确认连续 48 小时为 0（所有广告机页面都已重新加载过）后，把环境变量改为 `require` 并重启服务。`rt_epoch`、`exp` 硬上限、model/ref 校验对新签发票据立即生效，因为它们不依赖前端改动（旧票据兼容规则见 4.3）。
3. 柔性降级状态机（仅设备前台）：`normal →（ondevtoolopen 首次触发）→ degraded`。进入 `degraded` 时只做两件事：发一次信标、置内存标志。之后新会话入口走与真实网络故障完全相同的“连接失败”分支，正在进行的会话不受影响，页面不出现任何提示。后台页面只发信标，保持完全可用，避免管理员排障时被打断。

**代价**：
- `warn` 阶段内，截获的旧票据仍可在不带 Bearer 的情况下使用（直到票据过期或管理员重置 `rt_epoch`），这个窗口由管理员观察 `noBearer` 计数后手动关闭。
- 降级后用户看到的是“连接失败”，若检测器误报，现场会表现为该台设备偶发无法试穿，刷新页面即恢复；信标事件可帮助区分是否误报。
- Bearer 从 `localStorage` 读取，与现有业务请求使用的是同一份令牌，不增加新的泄露面，但也没有降低 C 类（接触本机磁盘）攻击者的能力，这部分留给下一版本的请求签名方案（Not in this change）。

**未采用的方案**：
- 一次性切到 `require`：会造成部署后所有未刷新的广告机无法试穿。
- 通过 SDK 公共配置传入 Authorization：SDK 1.1.4 未提供自定义请求头配置（请求头为内部字面量，见第 0 节）。
- 在 `/rt/*` 上改用 Cookie 携带设备身份：设备前台以 Bearer 令牌为身份，不使用 Cookie，引入 Cookie 需要改动全部设备接口。

## 7. Migration / Compatibility

1. 部署顺序：服务端（含 026 迁移）→ 设备前台与后台静态文件 → Nginx 配置。服务端在旧前端下完全兼容（`warn` 阶段 + 旧票据兼容）。
2. 迁移 026 只新增表、索引、列与一条设置，不修改既有数据；回滚代码时新增列和表可保留不用（旧代码不读取它们）。
3. `security_mode` 初始为 `observe`；手工封禁立即可用。
4. 服务端配置新增项（写入 `deploy/server.env.example`，不写真实值）：`SECURITY_MODE`、`SECURITY_RT_BEARER`、`SECURITY_CANARY_SHA256`、`DEVTOOL_BYPASS_SHA256` / `DEVTOOL_BYPASS_SECRET`、`XMAX_TRYON_MODEL`。构建期新增：`VITE_RT_CANARY`（可选）。原 `VITE_DEVTOOL_BYPASS_MD5` 废弃。
5. 部署后约 1 小时（`keyExpireSeconds`）内旧票据自然过期；之后所有在途票据都带有 epoch/model/scope。
6. Electron 1.0.8 无需任何变更；IP:80 的 `/mc/` 与设备接口保持不变。
