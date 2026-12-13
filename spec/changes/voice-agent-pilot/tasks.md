# Tasks: voice-agent-pilot

> 依据 `proposal.md`（待用户审批）与 `design.md`。方案细节以 `design.md` 为准，本文件只写归属、依赖与验收。
> owner 取值：`backend` / `frontend` / `ops`；契约与迁移类共享任务不标 owner。`deps` 省略 = 紧随上一项；`—` = 无前置。
> 所有测试、构建通过 `scripts/manage.py`（或 `.sh`）执行，不直接调用业务模块；每项完成后勾选并在 `verify.md` 记录命令与结果。

## Group 1 契约、迁移与配置底座（高扇出闸门）

- [x] 1.1 编写 `apps/server/src/migrations/027_agent_usage.sql`（按 `design.md §3.1–3.2` 建两表、约束与 3 个索引）。 | deps: — | 验收：`python scripts/manage.py test releaseMigration.test.js` 通过；新增断言两表/索引存在、幂等键唯一、CHECK 生效。
- [x] 1.2 `apps/server/src/config.js` 增加 `voiceAgent` 解析（`design.md §2.8` 全表，含启动报错规则）；`deploy/server.env.example` 补充变量说明（不写真实值）。 | deps: — | 验收：`voiceAgentConfig.test.js`（默认 mock、名单格式错误报错、非 mock 缺 Key/价格报错、与 `CONSUMER_TEST_DEVICE_IDS` 互不影响）。
- [x] 1.3 `apps/server/src/security/gate.ts` 的 `classifyPath` 将 `/api/device/agent/turns`（含 `/ack`、`/speech` 及查询串）归入 E 组。 | deps: — | 验收：`python scripts/manage.py test securityGate.test.js` 覆盖 3 个端点、查询串及相邻非法路径，既有用例不变。
- [x] 1.4 `apps/server/src/agent/types.ts`：`VoiceProvider`、`ChatChunk`、`ToolName/ToolArgs`、`PageContext`、SSE 事件、`AckBody` 等类型（逐字对应 `design.md §2.2–2.7`）。 | deps: — | 验收：`python scripts/manage.py typecheck` 通过；前端实现以本节类型为契约（mock 联调前不得改字段名）。

## Group 2 服务端实现

- [x] 2.1 `agent/wav.ts`：按 `design.md §2.6` 七步精确解析，输出 PCM、`audioMs`、`input_sha256`。 | owner: backend | deps: 1.4 | 验收：`voiceAgentWav.test.js`（15.0s 通过、15.1s / <0.3s / 8kHz / 双声道 / 24bit / `RIFF` 长度不符 / 块越界 / 缺 `fmt ` / 奇数 data 全部被拒，含 `LIST` 块的合法文件通过）。
- [x] 2.2 `agent/budget.ts`：复用 `lib/stats.js:shanghaiDay`；同步事务内清扫 → 并发 → 频率 → 按实际构造输入上界（`res_in_tokens ≥ computedUpperBound`）执行设备行与全局行条件预留 → 插入轮次；`settleChat` / `settleSpeech` / `releaseSpeech`；启动恢复；90%/100% 标记（`design.md §2.7 & §3.3`）。 | owner: backend | deps: 1.1, 1.2 | 验收：`voiceAgentBudget.test.js`（120 轮上限、剩余 1,500 但上界 1,501 时在调供应商前拒绝且上游调用为 0、全局 ¥20 跨设备生效、重启不清零、跨零点入账、过期释放、`warn_at` 只写一次、预留失败整事务回滚）。
- [x] 2.3 `agent/provider.ts`：`createVoiceProvider` 工厂 + `mock` 实现（关键词规则映射 4 工具与简答、估算 usage、0.5s 静音 WAV）。 | owner: backend | deps: 1.4 | 验收：`voiceAgentProvider.test.js` mock 用例（“下一件/拍照/换一批/试穿 X/门店在哪”各得到预期 chunk 序列）。
- [x] 2.4 `agent/providerHttp.ts`：`dashscope` 与 `openai_compat` 实现，仅经注入的 `fetchImpl`，流式解析 chat，Key 只进请求头；实施时按官方文档核实端点与字段并在代码注释中注明文档地址。 | owner: backend | deps: 2.3 | 验收：`voiceAgentProvider.test.js` 假 `fetchImpl` 用例（请求头含 Key、URL 基于 `VOICE_AGENT_BASE_URL`、上游 5xx/超时转为 `AGENT_ASR_FAILED`/`AGENT_LLM_FAILED`、返回值与日志中搜不到 Key）。
- [x] 2.5 `agent/tools.ts`：工具 schema 按 `pageContext` 填充 enum（场合/感觉键对齐 `adminFun.js` 32 字符正则）、系统提示词与截断后的可见服饰精简表（`visibleGarmentIds ∩ deviceGarments`）、保守输入 token 上界估算、工具调用第一道校验、输出文本截断与品牌词清洗。 | owner: backend | deps: 1.4 | 验收：`voiceAgentRoutes.test.js` 中工具校验用例（25/32 字符合法键通过、越权 ID、错页工具、`refresh` 非结果页、多工具只取首个）。
- [x] 2.6 `routes/deviceAgent.ts`：`POST /device/agent/turns`（multipart 字段顺序、512 KiB 单文件限制、预检错误表、`reply.hijack()` SSE、10s ping、60s 总时限、客户端断开及应用关闭中止、幂等重放）。 | owner: backend | deps: 2.1, 2.2, 2.3, 2.5 | 验收：`voiceAgentRoutes.test.js` turns 用例（`design.md §2.2` 错误码逐项、事件顺序、`done` 恰好一次且最后、重放不动账本、安全头存在）。
- [x] 2.7 `routes/deviceAgent.ts`：`/ack` 状态机（显式允许 `recommend_garments` 从 `null -> completed`）与 `/speech` 一次合成；`app.js` 注册路由并接入应用关闭终止信号；`routes/device.js` 的 `/device/config` 追加 `voiceAgent`（含预算耗尽当日关闭）。 | owner: backend | deps: 2.6 | 验收：`voiceAgentRoutes.test.js` ack/speech 用例（含推荐首次 `completed` 得 200 与账本终态校验）+ `device.test.js` config 用例；`python scripts/manage.py test` 全量通过。

## Group 3 设备前台实现

- [x] 3.1 `apps/device/src/config.js` 的 `normalize()` 解析 `voiceAgent`（`design.md §2.1` 缺省规则）；新增 `voice/controls.ts`（页面代次、受控入口注册/注销表，无其他依赖）。 | owner: frontend | deps: 1.4 | 验收：`voice-agent.test.mjs` 中 normalize 与 controls 用例；`python scripts/manage.py typecheck`。
- [x] 3.2 `voice/voiceSession.ts`：独立音频轨采集、16kHz 单声道 16 位 WAV 编码（44 字节头、15s 自动停、<0.3s 丢弃）、半双工与 300ms 尾音保护、空闲 30s 释放麦克风、`pagehide`/`visibilitychange` 清理。 | owner: frontend | deps: 3.1 | 验收：`voice-agent.test.mjs` 编码用例（产物逐字节满足 `design.md §2.6`，时长误差 ≤1 采样；播报中按下无效；结束 300ms 内按下无效）。
- [x] 3.3 `voice/agentApi.ts`：复用 `api.js` 的 `API_BASE` 与当前令牌，独立 `fetch` + `ReadableStream` SSE 解析（跨 chunk 拼帧、`: ping` 忽略、75s 超时、`AbortSignal`）、`ack`、`speech` Blob 拉取；503 门禁格式统一处理；收到 `403 DEVICE_NOT_BOUND` 触发现有访问失效通知。必要时在 `api.js` 抽极小 Bearer 准备层，保持 `request()` 对 `token:null`/FormData/无体请求/超时行为完全不变。 | owner: frontend | deps: 3.1 | 验收：`voice-agent.test.mjs` 用假 `fetch` 流验证分片拼帧、事件顺序、预检 JSON 错误、403 访问失效联动、204 无播报。
- [x] 3.4 受控桥接：`browse.js` / `tryonWardrobe.ts` 复用完整选衣状态交接（含 `warmup.take()`、`wardrobe`、`sequence`）；`tryon.js` 在 render 内注册受控选衣入口（返回 `accepted/busy/completed/failed`，teardown 注销，保持原 `running` 时 `billing.open()` 计费时机）；`recommend.js` 导出受控推荐入口（解析配置对象、支持省略 `occasion/feeling`、含换一批并保留原 `ai_recommend` 埋点）；`snapshot.js` 区分 `canSnapshot`（`preview` 有结果时为真）与 `isBusy` 并增加“仅打开确认层”方法；`voice/agentTools.ts` 实现第二道校验、屏上确认层（15s 超时）、5s 节流与 ack 序列（`design.md §2.5`）。手点路径行为不变。 | owner: frontend | deps: 3.1 | 验收：`voice-agent.test.mjs` 执行用例（过期代次、越权 ID、4.9s 节流、首页确认前不入栈、确认进入后移出/清空无 TypeError、省略场合/感觉推荐、`preview` 打开快照确认层不发起上传）；`python scripts/manage.py device-ui-check` 回归通过。
- [x] 3.5 `voice/VoiceAgentWidget.ts` + `voice/voice.css`：悬浮球（点击/按住说话、录音中/思考中/播报中/不可用状态、字幕、停止按钮、`done.budget==='exhausted'` 当日隐藏、提供 `destroy()` 清理一切自持音频轨/计时器/等待确认层）；语音活跃期每 ≤5s `resetIdle()`；导出 `isVoiceActive()`。 | owner: frontend | deps: 3.2, 3.3, 3.4 | 验收：`voice-ui-check` 截图中各状态可见、竖屏不遮挡试穿 rail 与拍留念按钮。
- [x] 3.6 `deviceSettings.ts` 实验开关（仅 `voiceAgent.enabled===true` 时显示，`shanshang.voice-agent-enabled.v1`，默认关）；`main.js` 统一管理悬浮球创建/更新/销毁生命周期（响应开关变更、`enabled true->false`、预算耗尽、跨日恢复、解绑/停用、身份变化、页面隐藏），启用且非买断版时懒加载悬浮球，`isVoiceActive()` 纳入 `sync.busy()`、同步中止通知与 `goIdle()`；`?home=demo` 下 `devTextInput` 显示文字输入框。 | owner: frontend | deps: 3.5 | 验收：设置 `PRODUCT_EDITION=buyout` + 隔离 `FRONTEND_OUT_DIR` 重新构建设备端并确认新鲜买断产物无语音模块代码；`typecheck` 通过；`voice-agent.test.mjs` 守卫与生命周期销毁用例通过。
- [x] 3.7 `scripts/voice-agent.test.mjs` 汇总前端单测，并在 `scripts/manage.py` / `scripts/manage.sh` 增加 `voice-agent-check` 动作。 | owner: frontend | deps: 3.1 | 验收：`python scripts/manage.py voice-agent-check` 全部通过。

## Group 4 部署、零泄露与集成验收

- [x] 4.1 `deploy/nginx/shanshang.conf` 新增 `location ^~ /sl/api/device/agent/`（完整显式声明 `proxy_pass`、HTTP/1.1、空 `Connection`、可信 IP/协议头、3m、gzip off、两项 buffering off、90s 读超时与安全头），位置在通用 `/sl/api/` 之前；若经旧站转发同步核对 `legacy-forward.conf`；补静态契约测试。 | owner: ops | deps: — | 验收：静态契约测试通过；`nginx -t` 列入上线前现场核验。
- [x] 4.2 零泄露补充：在真实业务 chunk 混淆前门禁 `packages/shared/viteObfuscator.mjs` 补充语音供应商关键词，并让 `scripts/ai-guard-assets-check.mjs` 遍历所有生成文本 chunk；确认 `apps/device` 无 `VITE_VOICE*` 变量。 | owner: ops | deps: 3.6 | 验收：`python scripts/manage.py ai-guard-check` 与 `security-frontend-check` 通过（所有 chunk 命中 0），并含模拟懒加载业务 chunk 注入供应商名必须失败的负例。
- [x] 4.3 `scripts/ui-voice-agent.mjs` + `voice-ui-check` 动作：服务端 mock Provider + `VOICE_AGENT_DEV_TEXT=1` + `?home=demo`，Playwright 用文字输入与预录 WAV 两条路径跑通“推荐 → 屏上确认进试穿 → 点击移出/清空验证 `wardrobe` 无报错 → 语音换下一件 → 5s 内再次被节流 → 在 `preview` 打开拍留念确认层”；桌面 1920×1080 与竖屏 1080×1920 截图存 `spec/changes/voice-agent-pilot/screens/` 并写 `screens.md`。 | owner: ops | deps: 2.7, 3.6 | 验收：`python scripts/manage.py voice-ui-check` 通过且截图齐全。
- [ ] 4.4 全栈回归：`test`（现有 245 项 + 新增）、`typecheck`、`build admin device`、`security-frontend-check`、`ai-guard-check`、`device-ui-check`、`voice-agent-check`、`voice-ui-check`。 | owner: ops | deps: 4.1, 4.2, 4.3 | 验收：全部通过，结果写入 `verify.md`。
- [x] 4.5 内部运维说明 `docs/05-项目状态/2026-11-28-语音智能体试点运维说明.md`：环境变量填写、白名单开关与回滚、Nginx 片段部署、价格表人工核对、Windows 麦克风隐私核验清单（`设置 → 隐私和安全性 → 麦克风` 允许桌面应用、`ConsentStore\microphone` 值、设备管理器中麦克风与摄像头分接不同 USB 控制器、开发机麦 + `?home=demo` 冒烟步骤）。 | owner: ops | deps: 4.1 | 验收：文档落盘，命令与仓库脚本、配置一致。

## 并行关系

- 1.1–1.4 为闸门：Group 2 依赖 1.1/1.2/1.4，Group 3 只依赖 1.4（按 `design.md §2` 契约用 mock 数据先行），两组可由 backend / frontend 两个执行者并行。
- 4.1 可与 Group 2/3 同时进行；4.3 是前后端首次真实联调点；4.4 为终点节点。
- 实施完成后由非实施者执行独立核验（`$spec-verify` → `verify.md`）。
