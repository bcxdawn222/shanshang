# Stage 1 架构与威胁建模审计报告（安全架构 / 反逆向监控体系设计视角）

- 审计方：Claude（Orca worker，task_53de9ba9ffe8）
- 日期：2026-11-28
- 性质：只读审计。未修改任何源码、配置、数据库，未执行构建或部署命令。
- 证据等级标注：
  - **【代码确认】**：直接在仓库代码/配置中看到；
  - **【推断】**：根据代码推得，但未在生产环境或构建产物中核实；
  - **【待核实】**：需要登录服务器、解包安装包或询问用户才能确认。
- 审阅范围：`apps/server/src/app.js`、`routes/engineProxy.js`、`routes/device.js`、`lib/rtToken.js`、`lib/deviceGuard.js`、`packages/shared/src/antiDevtool.ts`、`packages/shared/src/rtCodec.ts`、`apps/device/src/api.js`、`apps/device/src/views/xmaxSession.ts`、`deploy/nginx/shanshang.conf`、`deploy/nginx/dedicated-https.conf`、`magicmirror-dual/electron/main.cjs`（部分段落）、`magicmirror-dual/electron/device-identity.cjs`、`magicmirror-dual/package.json`、`magicmirror-dual/electron-builder.cjs`（publish 注释）。
- 未审阅：consumer/merchant/admin 各路由的鉴权细节、`lib/xmax.js`、设备前台其余视图、生产服务器上实际生效的 nginx 与 `server.env`。

---

## 0. 结论摘要

1. **「反逆向监测 + IP 追溯 + 立即封禁」可以做，但只能覆盖"在线主动试探"这一类攻击者。** 离线逆向（下载安装包解包、静态分析 bytenode/混淆代码、在自己机器上跑本地副本）不会产生任何发往本站的请求，服务端无从感知。IP 只能定位到出口公网地址（家庭宽带、4G CGNAT、代理/VPN），不等于身份；IP 封禁可被换网绕过，且在商场 NAT 场景误伤成本很高。建议的定位是：**以蜜罐 / 令牌异常 / 用量对账这类"正常客户端永远不会触发"的服务端信号为主，以设备维度吊销为主处置手段，IP 封禁只做短 TTL 的辅助手段，先观察模式运行再开启执行模式。**
2. 现阶段比"监测封禁"收益更高的，是几处可直接利用的结构性缺口（详见 §1.6）：
   - **P0-A 历史安装包仍可下载**：`/mc/download/MagicMirrorDual-Setup-1.0.3/1.0.4/1.0.7.exe` 仍直接返回文件【代码确认】，这些版本早于 1.0.8 的 fuses/bytenode 加固【推断，待解包核实】，等于把未加固的主进程代码公开分发。
   - **P0-B 反调试放行可被 sessionStorage 绕过**：`hasSessionBypass()` 只检查 `sessionStorage['sl_dbg_ok'] === '1'`【代码确认】，任何人在同源的另一个未加载反调试的页面（例如 `/sl/api/...` 的 JSON 响应页）打开开发者工具写入该值，再在同一标签页跳转到 `/mc/` 或 `/sl/admin/`，即可跳过 disable-devtool，无需知道口令。此外 bundle 内的 MD5 摘要可被离线暴力枚举（口令强度未知，不评估）。
   - **P0-C 设备前台走明文 HTTP**：Electron 包内 `ours` 应用地址为 `http://<服务器IP>/mc/`【代码确认，`magicmirror-dual/package.json`】，nginx 的 IP:80 server 块完整 include 了 `/sl/api/` 等 location【代码确认】。设备 Bearer 令牌、`rt1.*` 票据、`renderRef` 在商场 Wi-Fi 上可被旁路抓取；这比前端混淆更直接地暴露控制权。
   - **P0-D 付费控制依赖客户端自报**：扣费只来自客户端上报的 `/device/tryon/segments`【代码确认】，而 `/device/rt/*` 代理仅凭 `rt1.*` 票据即可使用上游算力，不要求设备 Bearer，也不与上报的时长对账。改过的客户端或截获的票据可"用而不报"，成本由运营方的上游账户承担。
   - **P0-E 上游身份无法仅靠 HTTP 代理完全隐藏**：设备前台打包了 `@xmaxai/web-sdk` 与 `agora-rtc-sdk-ng`【代码确认，`apps/device/package.json`】，RTC 媒体流直连声网节点；浏览器端还会把 `rtref1:` 解码回原始对象存储 URL 交给 SDK【代码确认，`xmaxSession.ts:285`】。`rtref1:` 是静态 XOR 掩码（掩码常量在前端 bundle 内），属于遮挡而非保密。需要用户接受"上游可被有经验者推断"这一边界，或评估 P2 的服务端转发方案。
3. 推荐路线：P0 先修上述缺口 + 建立 `security_event` 观察日志与蜜罐；P1 上线执行模式（IP×设备双维度、TTL 解封）与 Admin 安全监控中心、客户端信标；P2 视需要做 nginx 层动态封禁、自有签名更新通道、设备证书等。

---

## 1. 端到端威胁建模

### 1.1 资产与攻击者画像

| 资产 | 价值 | 主要威胁方 |
|---|---|---|
| 上游实时引擎算力（临时密钥 → 按量计费） | 直接金钱成本 | 竞争者/白嫖者复用票据或代理 |
| 上游供应商身份（Xmax / 对象存储域名） | 商业保密 | 竞品调研、渠道方绕开本平台直接对接上游 |
| 设备控制权（远程锁屏、绑定商家） | 付费模式的执行点 | 商户/代理商试图脱离平台计费 |
| 商户积分/余额 | 计费准确性 | 商户少报用量 |
| 顾客人像（快照 `/sl/s/`、录像、领取页） | 隐私合规 | 令牌枚举、链接外泄 |
| 管理后台会话 | 全局控制 | 撞库、会话窃取 |

攻击者分层：A 普通好奇用户（F12、抓包）；B 有经验的逆向者（解 asar、反编译、改包、代理抓 HTTPS）；C 现场接触设备者（商户员工，可拿到磁盘、拔网线、接键盘）。A 类已被 v1 基线较好地覆盖；B、C 类是本次加固重点。

### 1.2 Nginx 边缘层

| STRIDE | 发现 | 证据 | 影响 |
|---|---|---|---|
| I/T | IP:80 server 块 `include shanshang-locations.conf`，`/sl/api/`（含登录、管理 API）、`/mc/`、`/mc/download/` 全部可经明文 HTTP 访问；只有 `/sl/admin`、`/sl/s` 被 308 到 HTTPS | `dedicated-https.conf` 第 15–25 行【代码确认】 | 设备令牌/票据明文传输；若有人用 IP 访问管理 API，口令明文 |
| I | `/mc/download/` 保留 1.0.3、1.0.4、1.0.7 的真实安装包 alias，且目录 `/mc/download/` 有 `index.html` | `shanshang.conf` DOWNLOADS 段【代码确认】 | 未加固版本可被下载分析（§1.6 P0-A）；`index.html` 内容未审阅【待核实】是否列出全部版本 |
| I | `/mc/download/*.exe` 匿名可下载 | 同上 | 1.0.8 本身也可被任何人拿到做静态分析；属于可接受风险，但意味着"反逆向"的对象随时可得 |
| S | `X-Forwarded-For $remote_addr` 覆盖 + `TRUST_PROXY=1`，`request.ip` 可信 | 【代码确认】 | 正确。前置 CDN/LB 时必须改为 real_ip，否则封禁会封到 CDN 节点 |
| D | nginx 层无 `limit_req`/`limit_conn` | 【代码确认】未见 | 扫描与爆破全部落到 Node；P1 可补 |
| I | HSTS 仅在注释中提示，各 location 未加 | 【代码确认】 | 首次 HTTP 访问可被降级 |
| — | `/mc/` 未设 `X-Frame-Options`/CSP（注释说明是为兼容外壳嵌入） | 【代码确认】 | 设备前台可被第三方页面 iframe 嵌入；Electron 用 WebContentsView 直接加载，并不需要被 iframe【推断】，可在确认后加 `frame-ancestors 'self'` |

### 1.3 Fastify API / 鉴权 / 代理层

| STRIDE | 发现 | 证据 | 影响 |
|---|---|---|---|
| S/E | `/device/rt/session`、`/heartbeat`、`/relay` 只校验 `x-rt-token`（`rt1.*`）+ 设备 `status==='bound'`，**不要求设备 Bearer**，也不校验调用 IP 与签发 IP 是否一致 | `engineProxy.js` `forwardUpstream`【代码确认】 | 票据一旦泄露（明文 HTTP、本地磁盘、日志），可从任意地点使用上游算力，直到过期或设备被停用 |
| E | `rt1.*` 的 `exp` 来自上游 `expireTimestamp`，上游返回 `null` 时票据**永不过期**；解封还额外放宽 60 秒 | `rtToken.js` `unsealRtToken`、`engineProxy.js` `issue()`【代码确认】 | 是否会出现 `null` 取决于上游行为【待核实】；建议服务端始终写入自身上限 |
| T/E | `/device/rt/session` body `additionalProperties: true`，`model` 只限长度，原样转发上游 | 【代码确认】 | 调用方可自行选择模型/附加参数（可能包括更贵的模型或更长时长），绕过前台的业务限制 |
| T | `unwrapRelayBody` 中 `decodeRtRef` 对**不带 `rtref1:` 前缀的值原样放行** | `rtCodec.ts decodeRtRef`【代码确认】 | 调用方可指定任意参考图 URL，绕开"只能试穿已上架服饰"的商家归属与扣费归属 |
| R | 扣费只依据客户端上报的 segments，服务端不与代理侧会话/心跳次数对账 | `device.js /device/tryon/segments`【代码确认】 | 改包客户端可"用而不报"；目前没有任何告警会发现 |
| I | `/device/register` 公开、`installationToken` 由客户端提供，限流 10 次/小时/IP | `device.js`【代码确认】 | 可批量生成 pending 设备码（低危）；同时 NAT 下 10 次/小时可能影响商场批量装机【推断】 |
| I | 设备 Bearer 令牌长期有效、无轮换、无 IP/硬件绑定校验（硬件特征只用于设备码分配） | `deviceGuard.js`、`device-identity.cjs`【代码确认】 | 从一台广告机的 `%APPDATA%` LevelDB 拷出 `shanshang.device` 即可冒充该设备【推断】 |
| D | `tryonTokens` 内存 Map、`WindowLimiter` 均为进程内状态 | 【代码确认】 | 单进程部署下可用；多实例或重启会重置计数，监控体系的计数也应考虑这一点 |
| I | 错误/上游消息已做品牌词清洗（`BRAND_LEAK_RE`） | 【代码确认】 | 基线有效；但只覆盖 `message` 字段，上游 session 响应里的其他字段（RTC appId/channel/房间 token 等）原样返回【推断，需抓一次真实响应核实】 |

### 1.4 Web 设备前台与后台前端层

| 发现 | 证据 | 影响 |
|---|---|---|
| sessionStorage 放行标记可被同源任意页面写入（§0 P0-B） | `antiDevtool.ts hasSessionBypass`【代码确认】 | 反调试形同可选 |
| 放行口令以 MD5 摘要形式嵌入前端，可离线枚举 | `DEFAULT_BYPASS_MD5`【代码确认】 | 口令强度决定被破解难度，本报告不记录也不评估明文 |
| disable-devtool 是纯前端检测：禁用 JS、本地覆盖（Local Overrides）、代理改写响应、无头浏览器均可绕过 | 机制本身决定 | 只能挡住 A 类攻击者，这是基线的已知边界，不应作为封禁依据 |
| `rtref1:` 为固定 16 字节 XOR 掩码，前端解码后把原始存储 URL 交给 SDK | `rtCodec.ts`、`xmaxSession.ts:285`【代码确认】 | 原始 URL 存在于浏览器内存与 SDK 请求中；SDK 的 relay 请求是否带原始 URL 取决于 SDK 实现【待核实】 |
| 设备令牌存 `localStorage['shanshang.device']` | `api.js`【代码确认】 | C 类攻击者可直接读取 |
| 前台 bundle 含 `@xmaxai/web-sdk`、`agora-rtc-sdk-ng`、`trtc-sdk-v5` | `apps/device/package.json`【代码确认】 | 混淆可增加阅读成本，但 SDK 的网络行为（声网/TRTC 节点域名、WebRTC ICE）在抓包层面可见，无法靠前端手段隐藏 |

### 1.5 Electron 1.0.8 客户端与分发层

| 发现 | 证据 | 影响 |
|---|---|---|
| **未配置 publish，客户端无自动更新** | `electron-builder.cjs` 注释第 5 行、`main.cjs` 检查 `app-update.yml`【代码确认】 | 任何客户端侧加固（新信标、HTTPS 地址、证书固定）都需要现场重装或远程运维工具推送；这是路线图最大的约束 |
| `ours` 应用默认地址 `http://<IP>/mc/`，并对 http origin 追加 `unsafely-treat-insecure-origin-as-secure` | `package.json magicmirror.apps`、`main.cjs allowCameraForHttpOrigin`【代码确认】 | §0 P0-C；若 kiosk 配置文件可改写应用 URL，可先通过配置切换到 HTTPS 域名【待核实配置下发方式】 |
| 本机 `127.0.0.1:17865` 设置桥，仅靠 `Origin` 头白名单 | `main.cjs handleSettingsBridgeRequest`【代码确认】 | 浏览器页面无法伪造 Origin，但本机任意进程可以；含离线密码校验与 Wi-Fi 连接接口。C 类攻击者已有本机执行权时影响有限，列为低危 |
| 打包态拦截调试参数后 `app.exit(1)`，无任何上报 | `main.cjs` 约第 88–108 行【代码确认】 | 可在退出前写本地标记、下次联网时上报，作为"仅告警"信号 |
| 购物 webview 去掉 UA 中的 Electron 标记 | 【代码确认】 | 与安全无关，但意味着服务端不能用 UA 区分 Electron 与普通 Chrome；客户端身份需另行证明（见 §2.2 信标） |
| 设备码由 MachineGuid 推导，硬件哈希用于克隆检测 | `device-identity.cjs`【代码确认】 | 硬件哈希由客户端计算上报，可伪造；仅能识别"无意的镜像克隆"，不能对抗恶意伪造 |

### 1.6 仍可能暴露上游或绕过付费/控制权的关键路径（按优先级）

1. **历史安装包下载 → 解包 1.0.3/1.0.4/1.0.7 → 读到未加固主进程逻辑、接口与设备身份算法。**（暴露面）
2. **商场 Wi-Fi 旁路抓 HTTP → 拿到设备 Bearer 与 `rt1.*` → 从任意地点调用 `/api/device/rt/*` 使用上游算力，不上报 segments。**（付费绕过）
3. **sessionStorage 放行 → 在 `/mc/` 打开 DevTools → 观察 SDK 内部、解码 `rtref1:`、看到 RTC 参数。**（上游推断）
4. **`/rt/session` 透传任意参数 + `ref_image_path` 接受任意 URL → 把本站代理当成通用上游网关。**（付费与业务规则绕过）
5. **拷贝广告机 localStorage 令牌 → 在另一台机器冒充设备**；远程锁屏只能靠管理员手动停用该设备，期间无自动发现。（控制权）
6. 抓包 WebRTC/ICE 与 SDK 域名 → 推断上游供应商。（这一条在不改变"浏览器直连 RTC"的架构前提下无法消除，只能接受或进入 P2 评估）

---

## 2. 「反逆向监测 + IP 追溯 + 立即封禁」架构评估

### 2.1 正面回答：行不行

**可以做，但需要先接受以下能力边界：**

| 维度 | 能做到 | 做不到 |
|---|---|---|
| 检测 | 在线调用本站接口时的异常：蜜罐命中、伪造/篡改票据、票据跨设备/跨 IP 使用、用量与上报不一致、扫描与爆破 | 离线静态逆向、在本地代理里改写响应、在攻击者自己的环境里调试离线副本 |
| 追溯 | 出口公网 IP、时间、UA、设备 ID/商户归属（若用了设备令牌）、行为序列 | 自然人身份。家庭宽带 IP 会变化、4G 是运营商级 NAT、代理/VPN 隐藏真实来源；需要法律程序才能由运营商协助对应到人 |
| 封禁 | 立即拒绝该 IP / 该设备令牌 / 该票据；吊销设备 | 防止换 IP 再来；B 类攻击者换网的成本接近于零 |

**误报与自锁风险（必须设计规避，见 §2.3）：**
- 商场多台广告机共用一个公网出口，封一个 IP = 整个商场所有设备锁死，属于营业事故。
- 顾客手机扫码领取页（`/sl/s/`、`/sl/api/consumer/pickup/`）流量来自商场 Wi-Fi 或 4G，同一出口下有大量顾客。
- 管理员排障时会主动使用 `?sl_dbg=`、打开 DevTools、重复调用接口，极易触发客户端类信号。
- 前端反调试检测器本身存在误报（基线已因此排除 Size/Performance 检测器）。

**对抗演进：** 一旦攻击者发现被封，会改为离线分析或使用更干净的出口。因此封禁的意义主要在于：①提高在线试探的成本；②把攻击行为留档以支持后续追责；③最关键的是**设备/票据维度的吊销**，这是换 IP 无法绕过的。

### 2.2 检测信号矩阵

分级定义：
- **D（直接处置）**：正常客户端与管理员在任何情况下都不会触发；命中即对相应维度执行处置（仍受 §2.3 保护规则约束）。
- **S（积分累加）**：单次可能是误操作，按窗口累计风险分，超过阈值再处置。
- **A（仅告警）**：只记录并通知管理员，不自动处置。

| # | 信号 | 来源 | 级别 | 维度 | 说明 / 误报来源 |
|---|---|---|---|---|---|
| 1 | 访问蜜罐路径：已下线的 `/api/device/xmax-key`、伪造的 `/api/device/rt/raw-key`、`/api/internal/upstream-config` 等 | 服务端蜜罐路由 | D（上线首 7 天降为 S，观察是否有旧缓存页面调用） | IP + 设备（若带令牌） | 前台 `index.html` 为 no-cache，理论上无旧代码调用【推断】，故设观察期 |
| 2 | 使用 canary 票据：在前端 bundle 中埋入一个格式正确但服务端登记为诱饵的 `rt1.*`/`rtref1:` 常量 | 服务端比对 | D | IP | 正常代码不引用该常量；只有读源码的人会尝试 |
| 3 | `rt1.*` GCM 认证失败（篡改/伪造），区分于"已过期" | `unsealRtToken` 细分失败原因 | S（高分，例如 40） | IP | 正常客户端只会产生"过期"，不会产生认证失败 |
| 4 | `rt1.*` 中 deviceId 与请求所带设备 Bearer 不一致（P0 要求代理同时携带 Bearer 后） | 代理层 | D | 设备 + IP | 正常客户端两者永远一致 |
| 5 | 同一设备令牌 5 分钟内从 ≥2 个不同公网 IP 发出心跳 | 心跳 | A → 人工确认后吊销 | 设备 | 广告机切换 4G/Wi-Fi 会触发，所以只告警 |
| 6 | 用量对账缺口：代理侧观察到的会话心跳时长 − 客户端上报 segments 时长 > 阈值（如 >20% 且 >3 分钟/日） | 定时任务 | A（并标记设备风险） | 设备 / 商户 | 断网导致 segments 队列延迟上报，需允许延迟窗口（例如 24h） |
| 7 | `/rt/session` 请求体出现白名单外字段或白名单外 model | 代理层 schema | S（20） | IP + 设备 | 上游 SDK 升级可能新增字段，需随 SDK 版本维护白名单 |
| 8 | `ref_image_path` 非 `rtref1:` 或解码后不属于本设备可见服饰 | 代理层 | S（30） | 设备 | 正常流程总是来自 `prepare-ref` |
| 9 | 对 `/sl/s/:token`、`/consumer/pickup/` 的 404 在 1 分钟内 >30 次 | 路由层计数 | S（按次累加）+ 该 IP 对该路径的限速 | IP（仅限该路径组） | 顾客反复刷新失效链接会少量触发；阈值要宽 |
| 10 | 扫描特征：`/.env`、`/.git/`、`/wp-admin`、`/actuator` 等通用探测路径 | notFound handler | S（10/次） | IP | 互联网背景噪声大，单独不应导致封禁 |
| 11 | 登录失败超过现有 FailureLimiter | 现有限流 | S | IP | 已有失败次数限制，这里只是接入积分 |
| 12 | `/device/register` 超过限流 | 现有限流 | A | IP | 商场批量装机会触发 |
| 13 | 客户端信标：disable-devtool `ondevtoolopen` 触发 | 前端 `navigator.sendBeacon` | A | 设备（若有令牌）/ IP | 检测器误报 + 管理员排障；只能告警 |
| 14 | 客户端信标：Electron 打包态检测到调试参数而退出（写本地标记，下次启动上报） | Electron 主进程 | A | 设备 | 现场技术人员误操作可能触发 |
| 15 | 客户端信标：Electron 上报 `app.getVersion()` + 外壳构建 ID，服务端发现不在已发布列表中 | 心跳附加字段 | A（发现历史版本时提示升级） | 设备 | 信标可被伪造，只能作为辅证 |
| 16 | 非 Electron 环境访问 `/mc/` 并携带有效设备令牌 | 需 Electron 注入签名头（P1） | A | 设备 | P1 之前无法区分，见 §1.5 UA 说明 |

**积分模型（建议起始值，需在观察期调整）：** IP 维度 15 分钟滑动窗口，≥60 分触发软降级、≥100 分触发 TTL 封禁；设备维度不自动封禁，只累计"风险分"供后台展示并允许一键吊销。积分与阈值均写入配置，不硬编码。

### 2.3 防误封与业务连续性架构

**核心原则：IP 处置永远不能影响已绑定且活跃的广告机，也不能挡住顾客领取页。**

1. **三类保护 IP 集合（优先级高于封禁）：**
   - `allow_manual`：后台手工配置的白名单（CIDR），用于公司办公网、管理员排障出口。命中后所有信号只记录、不处置。
   - `protected_auto`：最近 24 小时内有 ≥1 台 `status='bound'` 设备心跳的出口 IP（从心跳 `request.ip` 自动维护，带过期时间）。对这些 IP **禁止 IP 维度封禁**，只允许设备维度、票据维度处置。
   - `admin_session_ip`：最近 2 小时内有有效管理员会话的 IP，信号 13/14 在这些 IP 上自动降为仅记录。
2. **按路径组分级处置，而不是整站封禁：**
   - 组 E（引擎代理 `/api/device/rt/*`、`/api/device/rt-token`）：封禁优先作用于此组。
   - 组 M（管理 API、`/sl/admin/`）：可封。
   - 组 C（`/sl/s/`、`/sl/api/consumer/pickup/`、`/sl/api/consumer/recordings/`）：**永不因其他组的信号而封**，只按本组自身的 404 枚举做路径级限速（429），保证扫码领取不受连带影响。
   - 组 D（设备普通接口：心跳、配置、服饰清单）：只对设备令牌做处置，不对 IP 做处置。
3. **处置梯度（软降级优先）：** 观察记录 → 路径组限速（429 + Retry-After）→ "影子响应"（蜜罐/引擎组返回看似正常但无效的数据，延迟攻击者的判断）→ TTL 封禁（15 分钟 → 1 小时 → 24 小时 → 7 天，按重复命中递增）→ 仅人工可设的永久封禁。
4. **设备维度处置：** 吊销设备令牌（客户端回到注册流程，屏幕显示新设备码，管理员重新绑定）、停用设备（复用现有远程锁屏）、强制票据失效（为设备增加 `rt_epoch` 字段，`rt1.*` 内携带 epoch，代理校验不一致即拒绝）。
5. **全局开关：** `SECURITY_MODE=observe|enforce|off`（环境变量 + 后台可切换），首次上线为 `observe` 至少 1–2 周；出现大面积误封时可一键回到 `observe`，并支持"一键清空自动封禁"。
6. **执行位置：** Fastify `onRequest` 钩子 + 内存缓存（启动时从 SQLite 读取有效规则，写入时同步更新内存）。不在 P0/P1 引入 nginx 动态封禁，避免频繁 reload 与配置漂移。
7. **数据写入控制：** 事件表批量写入（例如每秒合并一次），对同一 IP+信号在 1 分钟内去重计数，避免扫描流量放大 SQLite 写锁争用（`deviceGuard.js` 已因同类原因做 15 秒写节流）；事件保留 30 天【TBD】。

### 2.4 Admin 安全监控中心设计

路由建议：`/sl/admin/#/security`（仅总后台超级管理员可见；所有操作写 `audit_log`）。

| 页面 | 内容 |
|---|---|
| **总览** | 当前模式（observe/enforce）与切换按钮；24h 指标卡：事件总数（D/S/A 分级）、蜜罐命中数、伪造票据数、当前生效封禁数（IP/设备）、受保护 IP 数、用量对账缺口最大的前 5 台设备；24h 事件趋势图；Top 10 风险 IP（附 ASN/归属地，若接入离线 IP 库【TBD】） |
| **事件流** | 实时列表（轮询或 SSE）：时间、级别、信号编号与名称、IP、设备码/商户、路径、方法、UA 摘要、处置结果（记录/限速/封禁/因保护跳过）；可按级别/信号/IP/设备/时间筛选；详情抽屉显示该 IP/设备最近 50 条事件时间线 |
| **IP 管理** | 三个页签：封禁列表（IP/CIDR、原因、来源 auto/manual、命中次数、到期时间、手动解封/延长/转永久）；白名单（CIDR、备注、创建人）；受保护 IP（自动维护，显示对应设备列表与最后心跳时间，可手动"取消保护"） |
| **设备风险** | 每台设备：风险分、近 7 日出口 IP 列表、多 IP 并发告警、用量对账（代理观测时长 vs 上报时长）、外壳版本；操作：吊销令牌、使票据失效（epoch+1）、停用设备 |
| **蜜罐** | 蜜罐/canary 清单（路径或诱饵值、启用状态、级别）；每个蜜罐的命中详情（首次/最近命中、IP、请求头摘要、请求体前 512 字节，敏感字段脱敏） |
| **策略设置** | 积分阈值、窗口长度、TTL 梯度、各路径组的处置开关、事件保留天数 |

数据模型（SQLite，均为显式列，避免无结构 JSON；`detail` 若需要，限定为少量已定义键）：
- `security_event(id, created_at, level, signal, ip, device_id, account_id, path_group, path, method, ua, action, count)`
- `ip_rule(id, cidr, kind['block'|'allow'], source['auto'|'manual'], reason, hits, expires_at, created_by, created_at)`
- `device` 表增加 `rt_epoch INTEGER DEFAULT 0`、`last_ip TEXT`、`shell_version TEXT`
- `rt_usage(device_id, session_id, first_seen, last_heartbeat, heartbeats)` 用于对账

---

## 3. 分阶段加固路线图

对广告机稳定性的影响标记：🟢 无需动客户端 / 🟡 需改服务端行为，旧客户端兼容 / 🔴 需现场重装或推送客户端。

### P0 立即落地（服务端与 nginx 为主，不依赖客户端更新）

| 项 | 改动模块 | 收益 | 复杂度 | 稳定性影响 |
|---|---|---|---|---|
| P0-1 历史安装包下线：1.0.3/1.0.4/1.0.7 改为 302 到 1.0.8（与 1.0.0–1.0.2 一致）或 410；服务器上删除旧文件；核查 `/mc/download/index.html` 不列旧版本 | `deploy/nginx/shanshang.conf`、服务器 `/opt/shanshang/downloads/` | 关闭未加固代码的公开分发 | 低 | 🟢（已装旧版设备不受影响） |
| P0-2 反调试放行改为服务端校验：删除 sessionStorage 标记；放行改为 POST 口令到服务端，服务端校验后下发短时 HttpOnly 签名 Cookie，前端启动时询问一次状态；前端不再嵌入口令摘要 | `packages/shared/src/antiDevtool.ts`、新增一个小路由 | 关闭无口令绕过与离线枚举 | 低–中 | 🟢（前台为 no-cache，刷新即生效） |
| P0-3 代理收紧：`/device/rt/*` 要求同时携带设备 Bearer 且与票据 deviceId 一致；服务端签发票据时 `exp = min(上游, now + keyExpireSeconds)`，不再允许 `null`；`/rt/session` body 改为白名单字段 + model 枚举；`ref_image_path` 只接受 `rtref1:` 且解码后在本设备可见服饰的引用集合内 | `routes/engineProxy.js`、`lib/rtToken.js`、设备前台调用处 | 票据泄露后不能脱离设备令牌单独使用；关闭通用网关用途 | 中 | 🟡 需确认上游 SDK 在调用 `/rt/*` 时能否附加自定义 Authorization 头【待核实】；若不能，可改为把设备身份封入票据并校验来源 IP 与签发时一致（NAT 场景下同一出口，误伤小） |
| P0-4 用量对账：代理层记录每个 session 的心跳次数与时长到 `rt_usage`，定时与 segments 比对，生成信号 6 | `engineProxy.js`、定时任务 | 发现"用而不报" | 中 | 🟢 |
| P0-5 `security_event` 表 + observe 模式 + 蜜罐路由（信号 1/2/3/7/8/9/10）+ 受保护 IP 自动维护；先只记录不处置 | `apps/server` 新增 `lib/security*` 与钩子 | 获得真实基线数据，为 P1 阈值提供依据 | 中 | 🟢 |
| P0-6 HTTP 收口：IP:80 server 块对 `/sl/api/auth/`、`/sl/api/admin/` 等管理 API 返回 403 或 308 到 HTTPS 域名；设备接口暂时保留 HTTP 以免现网设备离线 | `deploy/nginx/dedicated-https.conf` | 管理口令不再可能走明文 | 低 | 🟡 需确认无商户/管理员通过 IP 访问后台【TBD】 |
| P0-7 设备前台切换 HTTPS：评估能否通过 kiosk 配置文件把 `ours` 的 URL 改为 `https://<域名>/mc/`（不重装） | 运维操作 | 消除旁路抓包 | 取决于现场 | 🔴/🟡 取决于是否有远程改配置的途径【TBD】 |

### P1 深度加固

| 项 | 改动模块 | 收益 | 复杂度 | 稳定性影响 |
|---|---|---|---|---|
| P1-1 enforce 模式：IP × 设备双维度处置、路径组隔离、TTL 梯度、全局开关、一键清空 | `apps/server` 安全模块 | 在线试探可被自动拦截 | 中 | 🟡（受保护 IP 规则保证广告机不被 IP 封禁） |
| P1-2 Admin 安全监控中心（§2.4） | `apps/admin` 新页面 + 管理 API | 可视化、人工干预 | 中–高 | 🟢 |
| P1-3 设备票据 epoch 与令牌吊销 | `device` 表、`rtToken.js`、`deviceGuard.js` | 一键使某设备所有在途票据失效 | 低 | 🟢 |
| P1-4 前端信标（信号 13）与 nginx `limit_req`（扫描/枚举路径） | `antiDevtool.ts`、nginx | 辅助取证；减少到达 Node 的噪声 | 低 | 🟢 |
| P1-5 Electron 1.0.9：默认 HTTPS 地址；为本站域名做证书固定（`setCertificateVerifyProc`，需预留备用公钥以免证书续期自锁）；主进程向设备前台注入外壳身份签名头（信号 15/16）；调试参数退出前写本地标记；设置桥增加随机启动令牌 | `magicmirror-dual/electron/main.cjs` | 抓包与冒充难度显著上升 | 中–高 | 🔴 需现场重装；证书固定配置错误会导致整批设备离线，必须先小批量灰度 |
| P1-6 历史版本识别：心跳上报外壳版本，后台标出仍在运行 1.0.7 及以下的设备 | 服务端 + 1.0.9 起客户端 | 推动现场升级 | 低 | 🟢 |

### P2 可选演进

| 项 | 说明 | 代价 |
|---|---|---|
| P2-1 自建签名更新通道（electron-updater + 自有更新服务器 + 代码签名） | 解决"客户端加固无法推送"的长期问题；需注意 `electron-builder.cjs` 注释中"避免被原厂 OTA 覆盖"的原有考虑 | 需要代码签名证书与更新服务器运维；更新包本身成为新的攻击面 |
| P2-2 nginx 层动态封禁（fail2ban 读取应用安全日志，或 njs） | 把高频扫描挡在 Node 之前 | 增加运维部件；必须同步白名单与受保护 IP，否则会绕过 §2.3 的保护规则 |
| P2-3 设备强身份：设备证书 / mTLS，或基于 TPM 的密钥 | 令牌拷贝不再有效 | 广告机硬件是否具备 TPM 未知【TBD】；装机流程变复杂 |
| P2-4 上游隐藏的结构性方案：服务端中转 RTC 媒体（自建 SFU 中继）或与上游协商白标域名 | 唯一能真正去除声网/上游网络痕迹的方式 | 带宽与延迟成本高，可能违反上游服务条款【待核实】；不建议在没有明确商业需求时推进 |
| P2-5 分发水印：安装包按设备/商户生成一次性下载链接并嵌入构建 ID | 安装包外泄时可追溯来源 | 构建流水线改造；与"匿名下载页"的现有使用方式冲突 |
| P2-6 IP 情报：离线 IP 归属库、ASN 识别数据中心/代理出口 | 提升告警质量 | 数据库授权与更新 |

---

## 4. 需要用户确认的取舍点

- **[TBD-1]** 历史安装包 1.0.3/1.0.4/1.0.7：是 302 到 1.0.8，还是直接 410？是否有现场仍需要旧版本安装包？
- **[TBD-2]** 设备前台改 HTTPS 的方式：现网 1.0.8 设备能否远程修改 kiosk 配置中的 `ours` URL？若不能，是否接受分批现场重装？
- **[TBD-3]** 是否确认没有人通过服务器 IP（非域名）访问管理后台或商户后台？（决定 P0-6 能否直接执行）
- **[TBD-4]** 首次 enforce 前的 observe 期时长（建议 1–2 周）与初始阈值，是否由用户审阅观察期数据后再定？
- **[TBD-5]** 是否接受"上游供应商可被有经验者通过 RTC 流量与 SDK 推断"这一边界？若不接受，P2-4 需要单独做可行性与成本评估。
- **[TBD-6]** IP 永久封禁是否只允许人工设定？自动封禁上限是否为 7 天？
- **[TBD-7]** 安全事件保留天数（建议 30 天）以及是否需要导出给法务留证（涉及 IP 属于个人信息时的合规处理【待核实】）。
- **[TBD-8]** 是否投入 P2-1 自建签名更新通道。它与"避免原厂 OTA 覆盖"的原有决定相关，需要用户判断。
- **[TBD-9]** 告警通知渠道：只在后台展示，还是需要推送（企业微信/短信/邮件）？
- **[TBD-10]** `/device/register` 的 10 次/小时/IP 限流在商场批量装机时是否已造成问题？是否需要对受保护 IP 放宽？

---

## 5. 本报告未完成或需要后续核实的事项

- 未解包 1.0.3/1.0.4/1.0.7 安装包，"早于 fuses/bytenode 加固"是根据任务书中"1.0.8 引入这些加固"的描述推断。
- 未抓取一次真实的 `/api/device/rt/session` 响应，上游响应中是否含有可识别的供应商字段（RTC appId、域名等）待核实。
- 未确认上游 Web SDK 是否支持在请求 `/rt/*` 时附加自定义请求头，这决定 P0-3 的实现方式。
- 未核实生产服务器上实际生效的 nginx 配置、`server.env` 中 `cookieSecure` 的取值、`/mc/download/index.html` 的内容。
- 未审阅 consumer/merchant/admin 其余路由的鉴权实现，本报告对这些路由的结论仅限于"在安全监控体系中如何分组处置"。
- 本报告为单一审计方的分析，不构成独立复核。
