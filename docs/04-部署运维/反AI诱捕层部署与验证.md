# 反 AI 诱捕层 · 部署与验证（设备前台 / 总后台）

> 面向运维与实施，不是客户文档。
> 范围：`apps/device`（`/mc/`）与 `apps/admin`（`/sl/admin/`）。
> 顾客快照页 / 领取页（`/sl/s/...`，服务端直出 HTML）**未改动**，CSP 脚本哈希保持原样。

## 1. 合规边界（固定）

本层**不写入**病毒/木马/勒索/C2 特征、违禁材料/武器关键词，也**不写**针对外部 AI 的提示注入。
产物里只有：

- `noai / noimageai / noarchive` 机器可读声明；
- 版权声明与构建指纹（build id / canary）；
- 纯虚构的**业务**源码 map（假鉴权、假调试流程、假临时票据），不含恶意样本特征；
- 高置信自动化检测与深埋诱饵 getter。

目的：提高 AI/自动分析器读前端产物的成本、把顺着假源码试探的人引到服务端既有 D 级蜜罐，并给每次构建留可归因指纹。

## 2. 组成

| 文件 | 作用 |
|---|---|
| `packages/shared/antiAiDecoys.mjs` | 构建期文案/诱饵库：HTML 声明、bundle banner、假业务 map、manifest；内置品牌/违禁词拒写 |
| `packages/shared/viteAiGuard.mjs` | Vite 插件（`enforce: 'post'`，排在混淆器之后）：HTML 注入、入口 banner、假 map、`_guard/build.json` |
| `packages/shared/src/antiDevtool.ts` | 运行时：自动化高置信检测、四个深埋 getter、`/api/sec/b` 信标、设备前台柔性降级 |
| `apps/server/src/routes/securityTraps.ts` | 信标新增 `x-guard-build` / `x-guard-token` 头解析；事件 note 落 `build=...; canary=verified`（原始 token 不落库） |
| `scripts/anti-ai-frontend.test.mjs` | 前端单测：getter 不可枚举、单次信标、降级、自动化信号、map 合规 |
| `scripts/ai-guard-assets-check.mjs` | 构建产物校验：HTML/bundle/map/manifest 齐全且无品牌/违禁词 |
| `scripts/manage.py` | `security-frontend-check` 同时跑两套前端测试；新增 `ai-guard-check` |

## 3. 运行时行为

### 3.1 高置信自动化（只认这些，不误报广告机）

- `navigator.webdriver === true`
- UA 含 `HeadlessChrome / PhantomJS / Selenium / Puppeteer / Playwright`
- 已知自动化全局（`callPhantom` / `_phantom` / `__nightmare` / `__selenium_unwrapped`）

**不使用** `outerWidth-innerWidth`、`navigator.plugins.length`、Chrome 对象缺失——这些在竖屏广告机、Electron 壳、商场代理下会长期为真。检测命中后发 `c=9` 信标；设备前台同时进入柔性降级。

### 3.2 深埋 getter（正常业务零访问）

不可枚举、不可配置，只挂在 `window` 上：

| 属性 | `c` | 返回 |
|---|---|---|
| `__SOURCE_VAULT__` | 10 | build、API base、三类蜜罐 URL、canary 票据 |
| `__RT_INTERNAL_CFG__` | 11 | 同源代理、raw-key、upstream、ticket、TTL |
| `__ENGINE_DEBUG_KEYS__` | 12 | 引擎调试键位、raw-key、ticket |
| `__UPSTREAM_SIGNING_KEYS__` | 13 | upstream-config、ticket |

控制台/脚本按名字读取、或 DevTools 展开全局对象时触发。每个 key 每页面只发一次信标；设备前台读取后进入降级（新的试穿/角色/预热走现有“连接失败”分支，进行中的会话不中断）；后台只报信标、不降级。

### 3.3 信标与安全中心

`POST /sl/api/sec/b`，body 仍是既有契约：

```json
{ "k": "dt", "c": 10, "a": "device" }
```

附带头（设备前台另带 `Authorization: Bearer <设备令牌>`）：

```
x-guard-build: <build id>
x-guard-token: <rt1.* canary>
```

服务端只校验 canary 是否在 `SECURITY_CANARY_SHA256` 列表中，事件 note 写 `build=<id>; canary=verified`，**不写原始 token**；真实出口 IP、设备 key 由既有机制落库。

### 3.4 诱捕型 source map

入口 chunk 尾部挂 `//# sourceMappingURL=<entry>.js.map`；map 的 `sourcesContent` 是虚构业务源码，完整包含：

- `/sl/api/device/rt/raw-key`（D 级蜜罐）
- `/sl/api/internal/upstream-config`（D 级蜜罐）
- `/sl/api/admin/debug/env`（D 级蜜罐）
- `rt1.*` canary 票据（`hp.canary` 比对）
- `/sl/api/debug-bypass`（错误尝试落 `dbg.fail`）

正常页面不会请求这些路径；只有打开 DevTools / 读 map / 顺着假源码试探的人会。`hp.path` 与 `hp.canary` 都是 **D 级 100 分**。

## 4. 构建

### 4.1 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `VITE_RT_CANARY` | 建议 | `rt1.` + 16–96 位 base64url；两个 app 用同一个值可只配一条 SHA-256。不设则构建期随机生成 |
| `VITE_AI_GUARD_BUILD_ID` | 可选 | 字母/数字/点/下划线/连字符，≤80；不设则自动生成 |
| `SECURITY_CANARY_SHA256` | 服务端 | 与构建 canary 对应；多个用逗号分隔 |

> 若批量发布不设 `VITE_RT_CANARY`：分别读 `apps/device/dist/_guard/build.json` 与 `apps/admin/dist/_guard/build.json` 的 `tokenSha256`，合并写入 `SECURITY_CANARY_SHA256`。canary 本身会出现在 `build-token`/map 中，这是诱饵，不是秘密。

### 4.2 命令

```bash
cd /opt/shanshang   # 或本地仓库根
export VITE_RT_CANARY="rt1.$(openssl rand -hex 16)"
export VITE_AI_GUARD_BUILD_ID="shanshang-$(date +%Y%m%d-%H%M)"

python scripts/manage.py build admin device
python scripts/manage.py ai-guard-check
python scripts/manage.py security-frontend-check
python scripts/manage.py typecheck
```

PowerShell：

```powershell
$bytes = New-Object byte[] 24
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$b64 = [Convert]::ToBase64String($bytes).Replace('+','-').Replace('/','_').TrimEnd('=')
$env:VITE_RT_CANARY = "rt1.$b64"
$env:VITE_AI_GUARD_BUILD_ID = "shanshang-" + (Get-Date -Format "yyyyMMdd-HHmm")
python scripts/manage.py build admin device
python scripts/manage.py ai-guard-check
python scripts/manage.py security-frontend-check
python scripts/manage.py typecheck
```

计算 SHA-256：

```powershell
$c = $env:VITE_RT_CANARY
$sha = [Security.Cryptography.SHA256]::Create()
(($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($c)) | ForEach-Object { $_.ToString('x2') }) -join '')
```

```bash
printf %s "$VITE_RT_CANARY" | sha256sum | cut -d' ' -f1
```

### 4.3 产物检查

`python scripts/manage.py ai-guard-check` 应全 PASS：

- HTML：`noindex, noai, noimageai, noarchive`、版权、build-id、build-token；
- 入口：`__rtBuildMeta`、版权 banner、`sourceMappingURL`；
- map：版本 3、三类蜜罐完整 URL、canary、`__SOURCE_VAULT__`；
- `_guard/build.json`：tokenSha256 匹配、map 文件名一致；
- 文本：无品牌/违禁词。

> `dist` 由构建重写。本仓库当前 `dist` 里的 canary 是测试值 `rt1.device-test-canary`、build id 是 `*-20261128-test`；**正式发布前必须重新构建**，不要直接打包现有 `dist`。

## 5. 上线顺序与灰度

按 `docs/05-项目状态/2026-11-28-全栈安全监测与防逆向二次加固运维手册.md` 执行：服务端（含 026 迁移）→ admin/device 静态 → Nginx（先备份、`nginx -t`、reload）。

- `SECURITY_MODE` 留空，由后台 `security_mode` 控制，初始 `observe`。
- `observe` 下 `hp.path`（D/100）只落 `would_block`，不自动封；适合先看 1–2 周。
- `enforce` 后同一 IP 的 D 级命中按 `15m → 60m → 24h → 7d` 自动封；保护集合（白名单、24h 活跃设备 IP、2h 管理员 IP）始终跳过。
- 前端诱捕层**不要单独先上线**：它的 map 诱饵与信标都依赖服务端既有蜜罐/信标；与安全中心同批发布才有意义。
- 冒烟不要用门店真实出口 IP 命中蜜罐；用测试网络/VPN，或先观察 `observe`。
- 后台安全中心核对：
  - 「蜜罐」页出现 `hp.path` 命中；
  - 事件流出现 `beacon.devtool`，note 带 `build=...; canary=verified`；
  - 设备风险页可见该设备 key（携带 Bearer 时）。

## 6. 误报控制

- 正常广告机：`navigator.webdriver` false、UA 不含 Headless/Playwright；不会触发自动化降级。
- 正常业务：四个 getter 不被任何业务代码读取；不会发信标。
- 设备前台仅在**故意读取**或自动化命中时降级；刷新页面即恢复（内存标志）。
- 后台永不降级，只记录，避免管理员排障被断。
- Playwright/自动化回归如果直接跑生产构建，会命中 `c=9` 并降级；测试请用 dev/预览或测试设备。
- 若现场个别设备因浏览器扩展/代理 UA 误命中，先看「安全中心 → 事件流」的 UA 与 note，再决定是否收窄检测。

## 7. 回滚

1. 前端：删除 `apps/device/vite.config.js`、`apps/admin/vite.config.js` 中的 `aiGuardPlugin(...)` 与 import，或改 `aiGuardPlugin({ enabled: false })`，重新构建。
2. 服务端：`securityTraps.ts` 的信标头解析是增量逻辑（仅新增 note 字段，无表结构变更）；回退该文件即可，`026` 表可保留不用。
3. 产物：`_guard/build.json`、`*.js.map`、入口 banner 都由构建重生成；不要只删文件而不重建。
4. 安全中心止血：后台「IP 规则 → 清空自动封禁」，总览切回 `observe`；必要时 `SECURITY_MODE=off` + `systemctl restart shanshang`。

## 8. 已知边界

- source map 只在 DevTools 打开时被浏览器请求；curl 拿到 JS 但不读 map 的人不会被诱捕层影响。
- 离线解包、禁用 JS、直接读 bundle 的对手不会触发任何信标；这层不替代混淆、服务端鉴权、令牌吊销。
- IP 只代表出口地址（NAT/4G/CGNAT），封禁只能短 TTL 辅助；主处置仍是设备/票据维度。
- 假 map 是公开诱饵，**绝不能**写入真实密钥、真实内部地址或真实票据。
- 本层不改变顾客快照/领取页的渲染与 CSP；如果后续要在 `/sl/s/` 上加任何脚本，必须重新计算 CSP `script-src` 哈希。
