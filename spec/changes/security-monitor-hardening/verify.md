---
change: security-monitor-hardening
round: 1
stage: verify
date: 2026-11-28
verifier: claude-opus-5-5（独立新上下文 spec-verifier，未参与实现；Orca task_01ca7df55140）
dimensions:
  completeness: pass
  correctness: pass
  coherence: pass
  reuse_conformance: pass
overall: pass
ledger: "round 1 — fixed 3 (V-01 closed, V-02, V-03) · still open 0 · new 4 (V-04..V-07, 均为 low/info，不阻断)"
---

# Verification Ledger: security-monitor-hardening

## Findings

| ID | 级别 | 维度 | 位置 | 事实与建议 | 状态 |
|---|---|---|---|---|---|
| V-01 | info | Completeness | `apps/server/src/security/usage.ts`（`reconcile` SQL） | 对账 SQL 使用 `type='TRYON_CONSUME'`，与 round 0 核实值一致；`setting` 读写使用 `(key, value, updated_at)`（`security/index.ts`）。 | fixed(r1)（closed） |
| V-02 | — | Correctness | `tasks.md 3.1`、`scripts/security-frontend.test.mjs` 第 142–164 行 | 已按建议修改：`tasks.md 3.1` 的验证改为“混淆前插件单测 + 混淆构建零泄露门禁”；`security-frontend.test.mjs` 对真实 SDK 文件调用 `rtStealthPlugin().transform()`，断言输出含 `Authorization` 与 `shanshang.device`，且不含 `/xmax\|22duck/i`；补丁点未命中时抛错。本轮实跑 11/11 通过。本轮生产构建后扫描 `apps/device/dist`、`apps/admin/dist` 的 JS/CSS/HTML，未发现品牌词（见 Evidence E-6）。`proposal.md` 中残留的旧措辞见 V-04。 | fixed(r1) |
| V-03 | — | Coherence | `design.md §4.5`、`apps/server/src/routes/adminSecurity.ts`（`protectedFor` 及 POST/PATCH `ip-rules`）、`apps/server/test/adminSecurity.test.js` | 已采用方案 A：`design.md §4.5` 改为“按 E5 确认”，受保护活跃设备出口、覆盖该出口的网段、管理员自身 IP 一律返回 `409 IP_PROTECTED`，不再接受 `confirmProtected`；PATCH 延长或转永久同样检查。测试“活跃设备出口、覆盖网段、自身IP一律409且不接受强行确认”通过。这与 `gate.ts` 第 6 步“受保护 IP 先放行”一致。 | fixed(r1) |
| V-04 | low | Coherence（文档一致性） | `proposal.md ## What` 第 98 行（Web 前端 / `viteRtStealth` verify）、第 102 行（安全中心 verify） | 两条 `verify:` 仍是批准前的措辞：第 98 行要求“构建产物 rt chunk 中出现 `Authorization` 与 `shanshang.device`”，与 V-02 结论冲突（产物经过 rc4 混淆，不可能出现）；第 102 行写“未带 `confirmProtected` 返回 409”，与 V-03 采用的方案 A 不一致。实现与 `design.md`/`tasks.md` 一致，偏差只在提案文本。建议用 `/spec:revise what` 同步这两条 verify 文本，并按流程重新过 HARD GATE；本核验未修改提案。 | open(r1) |
| V-05 | low | Reuse & Conformance | `apps/server/src/routes/adminSecurity.ts` 第 16 行 `app.addHook('preValidation', guard)`，以及各路由的 `preHandler: guard`（含 `adminSecurityQueries.ts`） | 插件作用域的钩子和每条路由的 `preHandler` 都会执行 `requireAccount('admin')`，每个请求鉴权两次。行为正确（测试 14 个接口均 401/403），但属于冗余。E-2 的 `routes/admin.js` 只用 `preHandler`。建议保留其中一种，可在后续整理时处理。 | open(r1) |
| V-06 | low | Correctness（可观测性） | `apps/server/src/security/gate.ts` `onRequest`：`events.emit({ signal: rule.signal ?? 'scan.path', … })` | 人工规则的 `signal` 为 `NULL`，所以命中人工封禁的请求和受保护跳过事件都会记成 `scan.path`，后台显示为“异常路径访问”，与真正的扫描事件混在一起统计。拦截行为本身正确，只影响事件流的归类。`design.md §2.1` 没有规定“规则命中”应记哪个信号。建议后续增加专用信号（例如 `rule.hit`，A 级、0 分），或在 `note` 中注明 `manual_rule`。 | open(r1) |
| V-07 | info | Correctness（未复跑项） | `scripts/ui-security.mjs` 第 222–245 行（`UI_RT_BUILD_DIR`） | 只有设置 `UI_RT_BUILD_DIR` + `UI_RT_EXPECT_CANARY` 时，才会验证生产混淆构建中的诱饵常量 `globalThis.__rtCfg` 仍然存在。本轮未构建带 `VITE_RT_CANARY` 的产物，所以没有复跑这一项。实施方日志 `D:\Desktop\赛博换装\shanshang\logs\security-ui-2026-11-28T10-09-30-152Z.log` 中有通过记录，但属于实施方自报，未经独立复核。诱饵是可选功能，不影响其他逻辑。 | pending live check |

### Round 0 历史记录（stage: propose，保留原文要点）

- Critique Panel：`interrupted`（Grok 402、Codex 503、dsh fetch failed），不将主协调者自检冒充为独立评审。
- V-01（noted r0）、V-02（open r0）、V-03（open r0）原文见上表“事实与建议”的前因；本轮已逐项复核并更新状态。

## Evidence (round 1)

以下命令均由本核验者在 `D:\Desktop\赛博换装\shanshang` 亲自执行，退出码为实际值。

| # | 命令 | 退出码 | 关键输出 |
|---|---|---|---|
| E-1 | `python scripts/manage.py typecheck` | 0 | 日志 `D:\Desktop\赛博换装\shanshang\logs\typecheck-20261128-051552-818571.log` |
| E-2 | `python scripts/manage.py test` | 0 | `# tests 245 / # pass 245 / # fail 0 / # skipped 0`；包含 `securityEvents`、`securityGate`、`securityTraps`、`debugBypass`、`engineProxyHardening`、`adminSecurity`、`releaseMigration` 等用例（共 37 条安全相关用例，与 `proposal.md` 各 verify 子项逐条对得上） |
| E-3 | `python scripts/manage.py security-frontend-check` | 0 | `# tests 11 / # pass 11`（单次信标与内存降级、admin 不降级、去参、1500ms 超时、仅 `enabled===true` 放行、SDK 补丁含 Bearer 且无品牌词、入口校验不把错误吞成空列表、严格类型检查） |
| E-4 | `python scripts/manage.py build admin device` | 0 | 两端生产构建成功（含 `shanshang-business-obfuscator`） |
| E-5 | `python scripts/manage.py security-ui-check` | 0 | `{"result":"passed","screenshots":17}`；日志 `D:\Desktop\赛博换装\shanshang\logs\security-ui-check-20261128-051724-299398.log`、`D:\Desktop\赛博换装\shanshang\logs\security-ui-2026-11-28T10-17-24-779Z.log`；截图目录 `D:\Desktop\赛博换装\shanshang\spec\changes\security-monitor-hardening\screens\` |
| E-6 | `grep -rlE 'xmax\|22duck\|sl_dbg_ok\|DEFAULT_BYPASS_MD5\|页面受保护' apps/device/dist apps/admin/dist` | — | admin 0 个文件；device 只命中 `apps/device/dist/head-runtime/vision_wasm_module_internal.wasm`。该文件是第三方 MediaPipe 二进制，原样复制自 `public/head-runtime/`，命中的是一处二进制字节巧合（`xmax` 后接非文本字节），不在本变更范围，也不是 JS 中的品牌字符串 |
| E-7 | `grep -rnE "sl_dbg_ok\|DEFAULT_BYPASS_MD5\|页面受保护" packages apps/*/src` | 无输出（经 `head` 管道，未单独记录 grep 退出码） | 0 处匹配 |
| E-8 | `grep -rn DEVLOG`（新增/修改的安全文件） | 无输出（同上） | 0 处匹配 |
| E-9 | 排除区检查：`D:\Desktop\赛博换装\magicmirror-dual` 执行 `git status --short`，并用 `find -newermt "2026-11-28 04:54"` 查找批准后修改的文件 | 0 | 无改动、无批准后修改的文件；服务端安全代码无 Nonce/HMAC 请求签名实现，也没有 fail2ban/CrowdSec 或外部推送相关代码 |
| E-10 | 截图抽查 `overview-desktop.png`、`events-mobile.png` | — | 无溢出和遮挡；文案为中文业务用语（“诱饵路径访问”“活跃设备保护”等），没有开发者术语外露 |

### 抽查代码要点（独立阅读结论）

- `security/gate.ts`：判定顺序为 off → 管理员会话（touch）→ 白名单 → C 组（仅自身 404 限速，第 31 次 429）→ H 组 → 保护集合 → 规则（manual 恒拦，auto 仅在 enforce 下拦）→ E 组软降级。与 `design.md §1.2`（V-03 方案 A）一致。拦截响应按组伪装：E 组 503 `ENGINE_BUSY`，其余 404 `NOT_FOUND`。被封禁 IP 请求 `/api/sec/b` 仍返回 204。TTL 梯度为 15m/60m/24h/7d，计次依据 `note='auto_rule'` 与 `ip_rule.strikes`。
- `security/ipRules.ts`：`::ffff:` 映射与 IPv6 规范化；IPv4 CIDR 用整数掩码匹配；IPv6 仅支持 `/128`。`protectedIps` 包括 24h 内活跃的已绑定设备（每 60s 刷新，鉴权成功时同步加入）和 2h 内的管理员 IP。
- `security/events.ts`：`redact` 清除 `rt1.`/`rtref1:`/`Bearer`/URL/≥32 位长串/`cookie|password|secret|sl_dbg|token=`/控制字符。路径落库前去掉查询串。数据库 CHECK 作为第二道约束（`releaseMigration.test.js` 断言违反时抛错）。
- `lib/rtProxy.js`：校验顺序为 canary → 解封（`expired` 与 `forged` 分开处理）→ Bearer 两阶段（`warn`/`require`，设备不一致时记 `rt.mismatch`）→ 设备状态与 epoch → 请求体白名单 / model / `rtref1:` 严格解码 + 参考图归属或哈希 → 转发。`scrubUpstreamJson` 递归处理（深度 12），`OPAQUE_KEYS` 原样保留，`MESSAGE_KEYS` 整段替换；日志只记录经过 redact 的键路径，不记录值。
- `lib/rtToken.js`：`e = min(上游, now + keyExpireSeconds)`，`null` 时取上限；旧票据 `e` 有限时兼容到期，无 grace；新票据只有心跳/关闭有 60s grace。
- `routes/debugBypass.ts`：使用 SHA-256 + `timingSafeEqual`；`FailureLimiter(5, 15min)` 锁定期内一律 403（不返回 429）；Cookie 属性为 `HttpOnly; SameSite=Strict; Path=/; Max-Age=14400`，`Secure` 跟随 `cookieSecure`；status 返回 `no-store`，并校验 `exp ≤ now + 4h`。
- `packages/shared/src/antiDevtool.ts`：已删除 sessionStorage 放行、MD5、`md5`/`tkName`；URL 中的 `sl_dbg` 先用 `replaceState` 去掉再提交；状态查询 1500ms 超时，失败按未放行处理；每页只发一次信标；只有 device 会降级。`viteRtStealth.mjs` 注入 `...__rtDeviceAuth()`，并用 `replaceOrThrow` 保证补丁点命中。
- Charter 子审计：新增代码中的 `catch` 都属于提案或设计授权的范围：信标非法体恒 204（§4.1）、放行状态不可验证按未放行（§4.2）、信标失败静默（R-4）、CIDR 解析失败转 400、上游失败转 502 并 `log.warn`。写库路径没有静默兜底。前端 `useSecurityResource`/`performAction` 会把错误显示给用户，不会把错误吞成空列表（E-3 第 10 项）。日志与事件中没有发现明文 `rt1.`/Bearer/`rtref1:`/口令/Cookie（`debugBypass.test.js` 第 45 行起有专门断言）。
- 配置在边界处校验：`config.js` 对 `SECURITY_MODE`/`SECURITY_RT_BEARER`/`SECURITY_CANARY_SHA256`/`DEVTOOL_BYPASS_SHA256` 做格式校验，非法值启动即失败。Nginx：所有 `proxy_pass` 均设置 `X-Forwarded-For $remote_addr`；`dedicated-nginx.conf` 只对 `@SOURCE_IP@` 设置 `set_real_ip_from`。

### pending live check / not run

- pending live check: `nginx -t`（本地无 nginx/Docker）。
- pending live check: 部署后执行 `curl -sI http://<IP>/mc/download/MagicMirrorDual-Setup-1.0.7.exe`，预期 302 → 1.0.8。
- pending live check: `curl -X POST http://<IP>/sl/api/auth/login`，预期 403；`curl http://<IP>/sl/api/device/status`，预期 401。目前只有静态契约测试（`releaseMigration.test.js` 中的 Nginx 契约用例）覆盖。
- pending live check: `tasks.md 5.5` 的生产部署、服务器删除旧安装包、线上安全中心冒烟、`server.env` 写入 `DEVTOOL_BYPASS_SHA256` 与 `SECURITY_RT_BEARER=warn`。
- not run: 带 `VITE_RT_CANARY` 的生产混淆构建诱饵校验（见 V-07）。
- not run: `identity-check`、`device-ui-check` 回归（不在本任务书要求复跑的列表中，未执行）。
