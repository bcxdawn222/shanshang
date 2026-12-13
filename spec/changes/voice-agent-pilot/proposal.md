# Proposal: voice-agent-pilot

## Why

门店侧已在群里确认要采购带麦克风的摄像头，并计划“接入个小型智能体进行一下测试”（R-1）。用户召集三模型研讨会讨论做法（R-2），并以“看你选择”授权按会议结论落定 MVP 范围、音频与云厂商方案、灰度隔离与硬预算、Electron 1.0.8 兼容边界（R-3）。

仓库现状（A-9 全仓检索）：没有任何音频采集模块、SSE 流式客户端、LLM/ASR/TTS 代理或跨重启的费用账本；现有 `WindowLimiter` 重启清零、`rt_session_usage` 只记试穿秒数，无法约束云端语音费用。同时存在几条必须守住的边界：试穿上屏即向商家计费（`tryon.js`）、拍留念上传必须人手确认（`snapshot.js`）、相机/RTC/录屏均为纯视频轨（`audio:false`）、`idle.js` 只认触控、`/api/device/agent/*` 目前会落入安全中心 D 组、全局 JSON 限制仅 64 KiB。

时间窗口：新硬件与付费云账号都未到位。本变更要在“无新硬件、无付费账号”的条件下，用离线 Mock Provider + 开发机麦克风 + 开发态文字输入把全链路做完并可回归；硬件到货后只需填服务端环境变量即可在白名单设备上试点。

## What

**服务端：契约、账本与配置底座**
- 新增迁移 `apps/server/src/migrations/027_agent_usage.sql`：`agent_turn`（幂等键 `UNIQUE(device_id, client_turn_id)`、指令状态、预留/实际用量）与 `agent_daily_usage`（`PRIMARY KEY(usage_date, device_id)`，`device_id=0` 为全局行），字段与约束按 `design.md §3`。 | refs: R-1, R-3 | verify: `python scripts/manage.py test releaseMigration.test.js voiceAgentBudget.test.js` 通过；断言迁移后两表与 3 个索引存在，重复 `(device_id, client_turn_id)` 插入抛唯一约束错误，`agent_turn.state='x'` 触发 CHECK 失败。
- `apps/server/src/config.js` 新增 `voiceAgent` 配置（`VOICE_AGENT_DEVICE_IDS` 等，见 `design.md §2.8`），与 `CONSUMER_TEST_DEVICE_IDS` 完全独立；`security/gate.ts` 的 `classifyPath` 把 `/api/device/agent/turns`（含 `/ack`、`/speech` 与查询串）归入 E 组；`deploy/server.env.example` 补充说明（不写真实值）。 | refs: R-3 | verify: `python scripts/manage.py test voiceAgentConfig.test.js securityGate.test.js` 通过；断言不设任何新变量时 `provider='mock'` 且名单为空，`VOICE_AGENT_PROVIDER=dashscope` 但缺 Key/价格时 `loadConfig` 抛错，只设 `CONSUMER_TEST_DEVICE_IDS=6,14,15` 时设备 6 的 `voiceAgent.enabled===false`，`classifyPath` 对 `/api/device/agent/turns`、`/turns/at_xxx/ack`、`/turns/at_xxx/speech?x=1` 均返回 `'E'` 而相邻非法路径维持原组。
- 硬预算账本：复用 `lib/stats.js:shanghaiDay`；同步事务内并发(1)/频率(6 轮/60s)检查 + 设备行与全局行条件预留（进入 `chat` 前按实际截断后提示词与工具 schema 计算保守输入 token 上界并确保 `res_in_tokens ≥ computedUpperBound`），`done` 结算 ASR/LLM，`/speech` 结算 TTS，过期/重启释放或保守计入，上海时区按创建日入账（`design.md §2.7 & §3.3`）。 | refs: R-3 | verify: `voiceAgentBudget.test.js` 用注入时钟断言：第 121 轮返回 429 `AGENT_BUDGET_EXHAUSTED`；剩余输入额度 1,500 但构造后上界为 1,501 时在调用供应商前拒绝且上游调用数为 0；全局 ¥20 用尽后另一白名单设备也被拒；重建 app（模拟重启）后计数不清零；23:59:59 创建的轮次在 00:00:01 结算仍计入前一日；达 90% 写 `warn_at` 一次。

**服务端：语音智能体路由与 Provider**
- 新增 `apps/server/src/routes/deviceAgent.ts` 与 `apps/server/src/agent/`（WAV 解析、预算、Provider 抽象、`mock` / `dashscope` / `openai_compat` 实现、提示词与工具校验）：`POST /api/device/agent/turns`（multipart，单文件 ≤512 KiB，SSE 事件 `transcript/text/command/error/done`，`occasionKeys/feelingKeys` 沿用 `adminFun.js` 的 32 字符键规则）、`POST …/:turnId/ack`（状态机防重放，显式允许同步工具如 `recommend_garments` 从 `null -> completed`）、`POST …/:turnId/speech`（仅一次合成、仅本设备、≤120s）；`/api/device/config` 追加 `voiceAgent`；服务关闭时中止在途 Provider 调用。全部契约按 `design.md §2`。 | refs: R-1, R-3 | verify: `python scripts/manage.py test voiceAgentRoutes.test.js voiceAgentWav.test.js voiceAgentProvider.test.js device.test.js` 通过；断言：44 字节头 + 15.0s 数据通过、15.1s 返回 `AGENT_AUDIO_TOO_LONG`、8kHz/双声道/`RIFF` 长度不符返回 `AGENT_BAD_AUDIO`、513 KiB 返回 413；25/32 字符合法场合键通过校验；mock 下“下一件”文本得到 `command.tool==='tryon_step'` 且最后一条事件为 `done`；`recommend_garments` 首次上报 `completed` 返回 200 且账本终态 `completed`；不在 `visibleGarmentIds` 的 `garmentId` 不下发 `command` 且 `done.status==='rejected'`；同 `clientTurnId` 重放 `done.replay===true` 且账本不变；`ack` 非法迁移 409、重复相同状态 `replay:true`；他设备拉 `/speech` 得 404、第二次 409；`dashscope`/`openai_compat` 仅用假 `fetchImpl` 测试，请求头含 Key 而 SSE/日志/库中搜不到 Key。

**设备前台：采集、客户端与受控执行**
- 新增 `apps/device/src/voice/`（`controls.ts`、`voiceSession.ts`、`agentApi.ts`、`agentTools.ts`、`VoiceAgentWidget.ts`、`voice.css`）：独立 `getUserMedia({audio, video:false})` 音频轨、16kHz 单声道 16 位 WAV 编码（≤15s 自动停、<0.3s 丢弃）、半双工（播报期间不收音 + 结束后 300ms 尾音保护）、`fetch` 读取 SSE（收到 `403 DEVICE_NOT_BOUND` 触发现有访问失效通知）、Blob 播报；受控执行规则（代次校验、可见服饰校验、非试穿页确认后复用 `garmentGrid`/`tryonWardrobe.ts` 完整参数含 `wardrobe` 入栈试穿、试穿中 5s 节流、`recommend` 省略 `occasion/feeling` 解析完整配置对象、`snapshot` 区分 `canSnapshot` 与 `isBusy` 且 `preview` 阶段允许仅开确认层）按 `design.md §2.5`。`tryon.js` / `browse.js` / `recommend.js` / `snapshot.js` 只增加受控入口，不改手点路径与既有计费时机。 | refs: R-1, R-3 | verify: `python scripts/manage.py voice-agent-check` 通过；断言 WAV 编码产物可被服务端同一解析规则接受、时长误差 ≤1 采样；`generation` 过期指令回报 `rejected/STALE_GENERATION`；4.9s 内第二次语音换衣回报 `busy/THROTTLED`；首页 `try_on_garment` 先回报 `confirmed_pending` 且未调用 `tryonEntry`，确认进入试穿后点击“移出”和“清空”无 TypeError；仅说“推荐女装”（省略场合/感觉）与“换一批”均正常出 6 件；`take_snapshot` 在 `preview` 有结果时打开确认层且 `request('device/snapshots')` 调用次数为 0；`grep -rn "audio: true\|audio:true" apps/device/src/views` 无新增匹配（视频轨保持纯视频）。
- 接入与开关：`config.js normalize()` 解析 `voiceAgent`；`deviceSettings.ts` 仅在 `voiceAgent.enabled===true` 时显示“语音助手（实验）”开关，存 `localStorage['shanshang.voice-agent-enabled.v1']`、默认关；`main.js` 管理悬浮球的创建/更新/销毁生命周期（响应开关变更、预算耗尽、跨日恢复、设备解绑/停用、身份变更、页面隐藏），在启用且非买断版时懒加载悬浮球，并把 `isVoiceActive()` 纳入 `sync.busy()`、同步中止通知与 `goIdle()` 守卫；语音活跃期间每 ≤5s 调用 `resetIdle()`。 | refs: R-3 | verify: `python scripts/manage.py voice-ui-check` 通过（离线 Mock + `?home=demo`，桌面 1920×1080 与竖屏 1080×1920 各截图：开关隐藏/显示、悬浮球、录音中、确认层、试穿中切换、移出/清空，存入 `spec/changes/voice-agent-pilot/screens/` 并写 `screens.md`）；以 `PRODUCT_EDITION=buyout` 指向全新隔离 `FRONTEND_OUT_DIR` 执行设备构建并确认新鲜买断产物中无语音模块代码；`python scripts/manage.py typecheck`、`device-ui-check` 回归通过。

**部署与零泄露**
- `deploy/nginx/shanshang.conf` 新增 `location ^~ /sl/api/device/agent/`（完整显式声明 `proxy_pass`、HTTP/1.1、可信转发头、`client_max_body_size 3m`、`gzip off`、`proxy_buffering off`、`proxy_request_buffering off`、`proxy_read_timeout 90s` 与安全头）；在真实业务 chunk 混淆前门禁 `packages/shared/viteObfuscator.mjs` 及全分块扫描脚本 `scripts/ai-guard-assets-check.mjs` 统一补充语音供应商关键词；内部运维说明含 Windows 麦克风隐私核验清单与旧站转发核对步骤。 | refs: R-1, R-3 | verify: `python scripts/manage.py ai-guard-check` 与 `security-frontend-check` 通过且所有生成 chunk 中新关键词命中数为 0，同时包含向模拟懒加载业务 chunk 注入供应商名必须失败的负例测试；`python scripts/manage.py test` 全量通过（含现有 245 项）；Nginx 片段以静态契约测试校验 location 顺序与全部显式代理指令存在（本地无 nginx，`nginx -t` 列入上线前现场核验）。

### Not in this change

- Electron 1.0.9 或任何 `magicmirror-dual/` 壳代码改动；唤醒词 / 常开收音；全双工 Realtime / WebSocket 语音。
- 修改 6/14/15 号设备现有计费或 `CONSUMER_TEST_DEVICE_IDS` 开关；买断版开放语音。
- 语音触发后台管理、充值、设置、电源控制、外链等任何非 4 个工具的能力；后台语音用量报表页面。
- 真实付费云模型在生产环境上线调用（本次只交付适配代码与假 `fetchImpl` 测试；开通与填价由用户另行决定）。

## How

**已定决策与理由（实施者无需再查 research.md）**
- **DEC-1 交互与工具范围**：全局悬浮球，点击或按住说话（PTT，半双工）；只注册 `recommend_garments`（含 `refresh` 换一批）、`try_on_garment`、`tryon_step`、`take_snapshot` 4 个工具 + 只读门店/穿搭简答；首次进试穿屏上大按钮确认、试穿中 5s 节流、拍留念只开确认层，红线能力物理不注册。理由：覆盖“首页一句话推荐”和“试穿中免走动换衣/拍照”两个高频场景，同时所有动作都落在既有 `recommend()`、`tryonEntry/selectGarment`、拍留念确认层闭环内，误识别不会直接产生扣费或上传。
- **DEC-2 音频与协议**：设备端独立 `VoiceSession` 采集 16kHz 单声道 16 位 PCM WAV（≤15s，≤480 KiB），`POST /sl/api/device/agent/turns` 上传 + `fetch` 流式读取 SSE，播报经鉴权端点拉取 Blob。理由：服务端无需 FFmpeg 即可按字节精确校验时长（计费上限不可被客户端绕过），天然支持 Bearer 头，不动 Nginx 现有配置与全局 64 KiB 限制（论证见 `design.md` KD-1）。
- **DEC-3 Provider 抽象**：服务端极薄 `VoiceProvider`（`transcribe/chat/synthesize`），生产实现对接阿里云百炼（Paraformer ASR + Qwen-Flash/Turbo FC + CosyVoice TTS）并兼容 OpenAI-compatible，内置零费用 `mock` 为默认值。理由：国内直连延迟低，一把服务端 Key 覆盖三环节且绝不下发前端；无付费账号时开发与 CI 仍可完整回归。具体端点与计价在实施时按官方文档核实。
- **DEC-4 灰度与硬预算**：独立 `VOICE_AGENT_DEVICE_IDS`（默认空）+ 设置页本地开关（默认关）+ 懒加载；`/api/device/agent/` 归 E 组；`027_agent_usage.sql` 原子预留/结算。上限：1 并发、6 轮/分、120 轮/日、ASR 1,800s/日、输入 60k / 输出 12k tokens/日、TTS 100 字/轮与 12k 字/日、¥5/台/日、全局 ¥20/日，90% 告警、100% 当天隐藏悬浮球。理由：与 6/14/15 计费测试机完全隔离，SQLite 持久计数跨重启不超支（论证见 `design.md` KD-2）。
- **DEC-5 壳与硬件基线**：保持 Electron 1.0.8 不变，部署时核验 Windows 麦克风隐私开关；硬件到货前用开发机麦 + `?home=demo` + 开发态文字输入完成验收。理由：1.0.8 已放行同源 `media` 权限与 `autoplay-policy=no-user-gesture-required`，无需等待硬件或重发安装包。

**Carrier 对应**（`index.md` C-1~C-6）
- C-1 → `config.voiceAgent.deviceIds` + `/device/config.voiceAgent`；C-2 → `localStorage['shanshang.voice-agent-enabled.v1']`；C-3 → 3 个 `/api/device/agent/turns*` 端点；C-4 → `027_agent_usage.sql`；C-5 → `classifyPath` E 组正则；C-6 → `VOICE_AGENT_*` 服务端环境变量（严禁 `VITE_*`）。

**关键实现约束**（详见 `design.md`）
- 预留计数口径为“已结算 + 未结算预留”，重启时未完成轮次按预留量保守计入；所有上限任一先到即停（按 `design.md §2.7` 提示词规模估算，每轮输入约 900~1,500 tokens，输入 60k/日可能先于 120 轮/日触顶，这是预期行为）。
- multipart 字段顺序固定为文本字段在前、`audio` 在后；路由内 `request.file({ limits: { fileSize: 512 KiB } })` 并检查 `truncated`，不调大全局 `bodyLimit` 与全局 multipart 限制。
- SSE 使用 `reply.hijack()` 手写响应，安全响应头在写流前手动补齐；客户端断开即中止 Provider 调用并按实际量结算。
- 服务端只信任设备上报的服饰 **ID**，服饰文字由 `deviceGarments()` 生成；供应商返回文本截断并清洗后才下发与入库；不保存音频，文本 7 天置空、整行 30 天删除。
- 前端受控入口通过 `apps/device/src/voice/controls.ts`（无依赖小模块）由 `tryon.js` / `recommend.js` / `snapshot.js` 注册与注销，避免静态页面反向依赖懒加载模块。
- 新增脚本动作：`scripts/manage.py` / `scripts/manage.sh` 增加 `voice-agent-check`（`node --test scripts/voice-agent.test.mjs`）与 `voice-ui-check`（`node scripts/ui-voice-agent.mjs`）。

**新增文件**
- 服务端：`apps/server/src/migrations/027_agent_usage.sql`、`apps/server/src/routes/deviceAgent.ts`、`apps/server/src/agent/{types.ts, wav.ts, budget.ts, provider.ts, providerHttp.ts, tools.ts}`、`apps/server/test/{voiceAgentConfig, voiceAgentBudget, voiceAgentWav, voiceAgentProvider, voiceAgentRoutes}.test.js`
- 设备前台：`apps/device/src/voice/{controls.ts, voiceSession.ts, agentApi.ts, agentTools.ts, VoiceAgentWidget.ts, voice.css}`
- 脚本：`scripts/voice-agent.test.mjs`、`scripts/ui-voice-agent.mjs`

**修改文件**
- 服务端：`app.js`（注册路由）、`config.js`、`routes/device.js`（`/device/config`）、`security/gate.ts`、`test/device.test.js`、`test/securityGate.test.js`
- 设备前台：`main.js`、`config.js`、`api.js`（提取极小 Bearer 准备层，原 `request()` 行为不变）、`views/{browse.js, tryon.js, recommend.js, snapshot.js, deviceSettings.ts}`
- 共享与部署：`packages/shared/viteObfuscator.mjs`、`scripts/ai-guard-assets-check.mjs`、`deploy/nginx/shanshang.conf`、`deploy/server.env.example`、`scripts/manage.py`、`scripts/manage.sh`

## Risk

- **影响范围**：新增端点与新表对现有接口零改动；对现有流程的触点只有 `/device/config` 追加字段、`classifyPath` 新增一条 E 组规则、`tryon.js`/`recommend.js`/`snapshot.js` 增加受控入口、`main.js` 守卫追加条件。非白名单设备与未开本地开关的设备不加载语音模块，行为与现网一致。
- **误识别导致扣费/上传**：触发场景是路人对话被收进 PTT 录音。缓解：非试穿页进入试穿必须点屏上按钮、拍留念只开确认层、服务端与设备端双重校验服饰 ID 与页面代次；试穿中切换已在计费会话内，5s 节流限制误切次数。若试点仍出现客诉，从 `VOICE_AGENT_DEVICE_IDS` 移除该设备并重启服务即刻关闭。
- **云费用失控**：触发场景是循环调用、重启清零或多设备并发。缓解：SQLite 原子预留在调用供应商**之前**完成，口径偏保守；全局 ¥20/日兜底；默认 `mock` 零费用；价格变量缺失时非 mock Provider 拒绝启动。残余风险：价格表由运维按官方报价填写，若填错金额上限会失真——上线前需人工核对一次（**需要验证**）。
- **声学与 Electron 兼容**：触发场景为 1.0.8 内置 Chromium 不支持 16kHz 采样上下文、Windows 麦克风隐私关闭（`NotAllowedError`）、扬声器尾音被收回导致自说自听。缓解：采集失败时悬浮球显示“麦克风不可用”并不影响其他功能；部署清单逐台核验 `ConsentStore\microphone`；半双工 + 300ms 尾音保护 + 浏览器回声消除；独立音频轨保证试穿画面不受连带。16kHz 上下文若真机不可用，回退为按设备采样率采集后在前端重采样（同一编码输出，契约不变）。
- **安全与泄露**：触发场景为密钥/供应商名进入前端构建或日志、他设备拉取播报、伪造 WAV 头绕过时长。缓解：密钥只在服务端环境变量与 Provider 请求头；`ai-guard-check` 扫描构建产物；`/speech` 与 `/ack` 校验设备归属；WAV 按块结构与 `RIFF` 长度精确解析；`/api/device/agent/` 纳入 E 组，安全中心降级时返回 503。
- **回滚方案**：清空 `VOICE_AGENT_DEVICE_IDS` 并重启服务即可全量关闭（前端悬浮球随下次配置同步消失）；需要彻底回退时回滚服务端与设备前台到上一版本，`027` 新表保留不影响旧代码；Nginx 新 location 删除后 `nginx -t` 通过再 reload（`scripts/reload_nginx.py` / `.sh`），失败时恢复备份。


<!-- APPROVED: 2026-11-28 10:09 -->
