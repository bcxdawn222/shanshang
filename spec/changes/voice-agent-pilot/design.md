# Design: voice-agent-pilot

> 输入：`index.md`（R-1..R-3 / A-1..A-9 / E-1..E-3 / C-1..C-6）、`research.md`（DEC-1..DEC-5）。
> 本文件只描述结构与契约，不包含实现代码。涉及的现有代码已按 2026-11-28 仓库状态只读核对，出处以 `文件:行` 或函数名注明。

## 0. 设计核对记录（写方案前在仓库中确认的事实）

| 事实 | 出处 | 对本设计的约束 |
|---|---|---|
| 全局 `bodyLimit: 64 * 1024`；`@fastify/multipart` 已全局注册 `{ files: 1, fileSize: 10MB, fields: 20, fieldSize: 4096 }` | `apps/server/src/app.js:77`、`:81` | 语音路由须在单次 `request.file({ limits })` 上把文件收紧到 512 KiB 并检查 `truncated`；`pageContext` 字段 ≤4096 字节；文本字段必须排在 `audio` 文件之前（`request.file()` 只能拿到文件之前解析的字段） |
| 最新迁移为 `026_security_monitor.sql` | `apps/server/src/migrations/` | 本次新增 `027_agent_usage.sql` |
| `classifyPath` 只把 `rt-token / rt/ / prepare-ref / consumer-test-access / character-sessions` 归 E 组，其余 `/api/device/*` 归 D 组；E 组降级时返回 503 `ENGINE_BUSY`（`{success:false,code:503,message}`，与业务错误格式不同） | `apps/server/src/security/gate.ts:10-17`、`:82-84` | 正则追加 `agent/turns(?:/[^/]+/(?:ack|speech))?$`（覆盖 3 个端点及查询串）；前端须把 503 当作“暂时不可用”统一处理 |
| 测试白名单 `CONSUMER_TEST_DEVICE_IDS` 解析规则：逗号分隔正整数，非法即启动报错 | `apps/server/src/config.js:11-15`、`consumer/testAccess.ts:testAllowed` | `VOICE_AGENT_DEVICE_IDS` 复用同一解析规则但为独立字段 |
| `/device/config` 仅返回 `platformName, logoUrl, background, tryonMaxMinutes, idleMinutes` | `apps/server/src/routes/device.js:105-110` | 追加 `voiceAgent` 对象 |
| 设备端 `config.js normalize()` 会丢弃未知字段并写回 `localStorage['shanshang.config.v1']` | `apps/device/src/config.js:normalize` | **新发现约束**：必须在 `normalize()` 中显式解析 `voiceAgent`，否则字段在设备端被静默丢弃 |
| `deviceGarments(db, now, merchantId)` 返回 `id, title, brandName, gender, category, color, scenes, discountText, shopLocation, suitPriceFen…` | `apps/server/src/lib/garments.js:35-73` | 服务端以此做服饰可见性校验与简答数据源 |
| 上海日期惯例：`shanghaiDay(ms)` 位于 `lib/stats.js:37-39` | `apps/server/src/lib/stats.js:37-39` | 账本 `usage_date` 直接复用 `shanghaiDay`，不另造日期函数 |
| `selectGarment(id)` 是 `tryonEntry().render` 内部闭包，`phase !== 'running'` 时静默 `return`；`browse.js:237-246` 进入 `tryonEntry` 时必须传入 `wardrobe`（第 5 参数无默认值，`tryon.js:216/280` 直接调用 `wardrobe.clear()/remove()`） | `apps/device/src/views/tryon.js:167,216,280,552-568`、`browse.js:237-246`、`tryonWardrobe.ts` | 须复用 `tryonWardrobe.ts` / `garmentGrid` 完整参数（含 `warmup.take()`、`wardrobe`、`sequence`）进入试穿，并在 render 内注册受控选衣入口 |
| 拍留念按钮在 `tryon.js:332-347` 生成结束调用 `snap.complete(garment)` 后于 `preview` 阶段启用；确认层 `confirmModal` 点击“确认”才上传 | `apps/device/src/views/snapshot.js:215-218`、`:262`、`:313-320`、`tryon.js:332-347` | 将“有可确认快照结果（`canSnapshot`）”与“正在上传占用（`isBusy`）”分开暴露；不得把 `phase !== 'running'` 一概视为快照不可用 |
| `recommend.js` 的 `resultEntry` / `nextBatch` 未导出且直接读取选项对象的 `.key/.label`；`adminFun.js:53-61` 允许场合/感觉键匹配 `^[a-z][a-z0-9_]{0,31}$`（最长 32 字符） | `apps/device/src/views/recommend.js:29-98`、`apps/server/src/routes/adminFun.js:53-61` | 导出受控入口：将键解析为本机完整配置对象、支持省略 `occasion/feeling`（按“不限/默认”处理）；协议键正则对齐 32 字符 |
| `main.js` 的 `sync.busy()` 与 `goIdle()` 守卫未包含语音；`deviceSync.ts:45-53,79-98` 仅在导航通知时中止正在进行的拉取 | `apps/device/src/main.js:86`、`:113-118`、`deviceSync.ts:45-53` | 追加 `isVoiceActive()`，并在语音开始忙时触发既有同步中止通知、结束忙后恢复 |
| 真实业务 chunk 零泄露门禁位于 `packages/shared/viteObfuscator.mjs:55-56,98-139`；`antiAiDecoys.mjs` 仅查诱饵；`ai-guard-assets-check.mjs` 未遍历懒加载 chunk | `packages/shared/viteObfuscator.mjs`、`scripts/ai-guard-assets-check.mjs` | 在 `viteObfuscator.mjs` 业务 chunk 混淆前门禁统一补充语音供应商关键词，并让 `ai-guard-assets-check.mjs` 遍历全部生成文本 chunk（加负例验证） |
| 设备端单测位于 `scripts/*.test.mjs`，由 `scripts/manage.py` 动作驱动 `node --test` | `scripts/manage.py:156-165` | 新增 `voice-agent-check` / `voice-ui-check` 动作 |
| Nginx `/sl/api/` 为 `client_max_body_size 210m`、`proxy_read_timeout 300s`、`gzip_types application/json text/plain` | `deploy/nginx/shanshang.conf:57-90` | 新增更具体的 `^~ /sl/api/device/agent/` location |

## 1. Architecture

### 1.1 结构图（容器级，3 个域）

```mermaid
flowchart TB
  subgraph DEV[设备前台 apps/device · Electron 1.0.8 不改壳]
    W[语音悬浮球<br/>懒加载 UI · PTT]
    VS[语音采集会话<br/>独立麦克风轨 · 16kHz WAV · 半双工]
    AC[智能体客户端<br/>Bearer + 流式读取]
    BR[受控执行桥<br/>校验 · 确认 · 节流]
    PG[既有页面<br/>首页 / 推荐 / 试穿 / 拍留念]
  end
  subgraph SRV[服务端 apps/server · Fastify]
    GT[安全门禁<br/>E 组归类]
    RT[语音智能体路由<br/>上传边界 · SSE]
    LG[预算账本<br/>原子预留 / 结算]
    PV[供应商适配层<br/>mock / dashscope / openai_compat]
  end
  subgraph EXT[外部 · 仅边界]
    CLOUD[[云端 ASR / LLM / TTS<br/>external]]
  end
  W -->|按下说话| VS -->|WAV| AC -->|①上传一轮| GT --> RT
  RT -->|②预留额度| LG
  RT -->|③识别·推理·合成| PV -->|密钥只在此层| CLOUD
  RT -->|④流回识别文本/回复/指令| AC -->|指令| BR -->|调用受控入口| PG
  BR -->|⑤回报执行结果| RT
  AC -->|⑥拉取播报| RT
  PG -.页面上下文.-> BR
```

图例：实线 = 一轮交互的主路径（编号即顺序）；虚线 = 页面上下文上报。供应商密钥与供应商名称只出现在“供应商适配层”与外部边界，设备域中不存在（零泄露由布局表达，并由构建产物扫描验证）。

### 1.2 单轮端到端时序

```mermaid
sequenceDiagram
  autonumber
  actor U as 顾客
  participant W as 悬浮球/VoiceSession
  participant A as agentApi
  participant B as 受控执行桥
  participant P as 页面(tryon/recommend/snapshot)
  participant N as Nginx /sl/api/device/agent/
  participant S as deviceAgent 路由
  participant L as 预算账本(SQLite)
  participant V as VoiceProvider
  U->>W: 按下/点击说话（resetIdle，busy=true）
  W->>W: 独立 getUserMedia(audio only) → 16kHz mono PCM，≤15s 自动停
  W->>A: WAV Blob + clientTurnId + pageContext + generation
  A->>N: POST /sl/api/device/agent/turns (multipart, Bearer)
  N->>S: 透传（不缓冲、不压缩、90s 读超时）
  S->>S: 设备鉴权 + 已绑定 + 白名单 + WAV 精确解析
  S->>L: 事务内：并发/频率检查 + 按上限预留（设备行 + 全局行）
  alt 超限或忙
    S-->>A: HTTP 409/429 JSON 错误（不开 SSE）
  end
  S-->>A: 200 text/event-stream
  S->>V: transcribe(PCM)
  V-->>S: 识别文本
  S-->>A: event: transcript
  S->>V: chat(上下文 + 4 工具)（流式）
  V-->>S: 文本增量 / 工具调用 / 用量
  S-->>A: event: text（增量）
  S->>S: 工具参数校验 + 服饰可见性/在架校验
  S-->>A: event: command（至多 1 条）
  S->>L: 结算 ASR/LLM 实际用量，释放差额（TTS 预留保留）
  S-->>A: event: done {speech, budget}
  A->>B: command
  B->>B: generation 不符 → rejected；参数再校验
  alt 非试穿页 try_on_garment
    B->>P: 弹屏上大按钮确认（15s 超时）
    B->>A: ack confirmed_pending
    U->>P: 点“开始试穿”→ tryonEntry 上屏开始计费
    B->>A: ack completed（取消/超时 → rejected）
  else 试穿中 try_on_garment / tryon_step
    B->>P: 距上次语音切换 <5s → busy；否则受控 selectGarment
    B->>A: ack accepted → completed / failed
  else take_snapshot
    B->>P: 仅打开确认层（上传仍需人手点“确认”）
    B->>A: ack confirmed_pending
  end
  A->>S: POST /turns/:id/ack
  A->>S: POST /turns/:id/speech
  S->>V: synthesize(回复文本 ≤100 字)
  S->>L: 结算 TTS 字数
  S-->>A: audio/mpeg 或 audio/wav 字节
  A->>W: Blob 播放（录音按钮禁用）
  W->>W: 播放结束 + 300ms 尾音保护后才允许再次收音；busy=false
```

### 1.3 叙述说明

- **一轮 = 一次请求**：顾客说一句，设备上传一段音频，服务端在同一条流式响应里依次给出“听到了什么”“回答什么”“要不要执行动作”，然后结束。没有常驻连接，所以没有分钟计费和背景噪声误触发。
- **执行权始终在设备前端**：服务端只“建议”一条指令；设备按自己当前所在页面再校验一次，过期（页面已切换）、越权（服饰不在当前列表）、过快（5 秒内重复换衣）一律不执行，并把结果回报给服务端记账。
- **花钱的动作都要人手确认**：从首页进入试穿（开始计费）必须点屏上大按钮；拍留念只打开确认层，上传与领券仍需人手点“确认”。
- **语音与试穿画面互不影响**：采麦是一条独立的音频轨，不与摄像头、RTC、录屏的视频轨合流；任何一方出错或关闭都不会连带另一方。
- **半双工防自激**：播报期间不收音，播报结束后再等 300ms 才允许按下说话，避免扬声器尾音被麦克风收回去。

## 2. Interfaces（前后端并行实现的契约源）

> 路径为服务端视角（Nginx 去掉 `/sl` 前缀）；设备端经 `API_BASE`（`/sl/api/`）访问。所有端点均需 `Authorization: Bearer <设备令牌>`，复用 `deviceAuthFor` + `requireBound`。业务错误统一沿用现有格式 `{ "error": { "code": string, "message": string } }`；安全门禁降级时返回 503 `{ success:false, code:503, message }`。

### 2.1 `GET /api/device/config`（扩展）

在现有返回体上追加：

```ts
interface VoiceAgentConfig {
  enabled: boolean;          // 设备在 VOICE_AGENT_DEVICE_IDS 中 且 当日设备/全局预算未耗尽（买断版前端在编译期剔除，不读此值）
  maxAudioSeconds: 15;       // 常量
  maxTextLength: 200;        // 常量
  devTextInput: boolean;     // 仅 enabled 且 VOICE_AGENT_DEV_TEXT=1 时为 true
}
// 返回体：{ platformName, logoUrl, background, tryonMaxMinutes, idleMinutes, voiceAgent: VoiceAgentConfig }
```

- 非白名单设备：**始终**返回 `voiceAgent: { enabled: false, maxAudioSeconds: 15, maxTextLength: 200, devTextInput: false }`（字段形状稳定，前端无需区分“缺失”与“关闭”）。
- 预算耗尽（设备或全局当日 `cost_micro` / 任一硬上限达到 100%）：`enabled: false`，次日（上海时区）自动恢复。
- 设备端 `config.js normalize()` 解析规则：`voiceAgent` 非对象或 `enabled !== true` → 视为 `{ enabled:false, devTextInput:false, maxAudioSeconds:15, maxTextLength:200 }`；`maxAudioSeconds` 取 `intIn(v,1,15,15)`，`maxTextLength` 取 `intIn(v,1,200,200)`。

### 2.2 `POST /api/device/agent/turns`

**请求**：`Content-Type: multipart/form-data`。字段顺序固定：文本字段在前，文件在后。

| 字段 | 类型 | 必填 | 规则 |
|---|---|---|---|
| `clientTurnId` | string | 是 | `^[A-Za-z0-9_-]{8,64}$`；与设备 ID 组成幂等键 |
| `generation` | string（十进制整数） | 是 | `0..2^31-1`；设备端页面代次，原样回显在 `command` 中 |
| `pageContext` | string（JSON） | 是 | UTF-8 ≤4096 字节，结构见下 |
| `text` | string | 否 | 仅当该设备 `devTextInput === true` 时允许；1..200 字符（去首尾空白后）；与 `audio` 二选一 |
| `audio` | file | 否 | `audio/wav`（文件名任意）；≤512 KiB；与 `text` 二选一；解析规则见 §2.6 |

```ts
type PageName = 'home' | 'recommend' | 'recommend_result' | 'tryon' | 'other';
interface PageContext {
  page: PageName;
  visibleGarmentIds: number[];        // 当前屏上可见/可选的服饰 ID，≤12 个正整数（推荐结果页=结果卡片，试穿页=底部 rail）
  tryon?: { currentGarmentId: number; canSnapshot: boolean };   // 仅 page==='tryon'
  recommend?: { gender?: 'female'|'male'|'kid'; occasion?: string; feeling?: string }; // 推荐结果页当前问题
  occasionKeys: string[];             // 本机趣味配置的场合键，≤16 个，每个 ^[a-z][a-z0-9_]{0,31}$（与 adminFun.js 对齐）
  feelingKeys: string[];              // 本机趣味配置的感觉键，≤16 个，同上
}
```

**预检失败（不开流，返回 JSON）**：

| HTTP | code | 条件 |
|---|---|---|
| 401 | `DEVICE_UNAUTHENTICATED` | 既有鉴权 |
| 403 | `DEVICE_NOT_BOUND` | 既有 `requireBound` |
| 403 | `AGENT_NOT_ENABLED` | 设备不在白名单 / 当日已因预算关闭 |
| 400 | `AGENT_BAD_REQUEST` | 字段缺失、顺序错误、`pageContext` 非法、`audio` 与 `text` 同时存在或都不存在 |
| 400 | `AGENT_TEXT_NOT_ALLOWED` | 携带 `text` 但 `devTextInput` 为 false |
| 400 | `AGENT_BAD_AUDIO` | WAV 不满足 §2.6 任一条 |
| 400 | `AGENT_AUDIO_TOO_LONG` | 时长 >15.0s |
| 413 | `AGENT_AUDIO_TOO_LARGE` | 文件 >512 KiB（`truncated`） |
| 409 | `AGENT_TURN_BUSY` | 该设备已有 `running` 轮次（1 并发），或同一 `clientTurnId` 仍在进行 |
| 409 | `AGENT_TURN_CONFLICT` | 同一 `clientTurnId` 但 `input_sha256` 不同 |
| 429 | `AGENT_RATE_LIMITED` | 近 60s 已建 ≥6 轮 |
| 429 | `AGENT_BUDGET_EXHAUSTED` | 任一日上限（设备或全局）预留失败 |

**成功响应**：`200`，`Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-store`、`X-Accel-Buffering: no`、`X-Content-Type-Options: nosniff`（流式响应绕过 `onSend` 钩子，安全头须在写流前手动设置）。每 10s 写注释行 `: ping`。服务端单轮总时限 60s（超时 → `error` + `done`）。

事件格式：`event: <name>\ndata: <单行 JSON>\n\n`。顺序约束：`transcript?` → `text*` → `command?` → (`error`?) → `done`（恰好一次，且为最后一条）。

```ts
interface TranscriptEvent { turnId: string; text: string }                 // ≤200 字符；text 输入时原样回显
interface TextEvent       { turnId: string; delta: string }                // 回复增量；累计 ≤200 字符，超出截断
interface CommandEvent    { turnId: string; commandId: string; generation: number; tool: ToolName; args: ToolArgs }
interface ErrorEvent      { turnId: string; code: AgentStreamError; message: string; retryable: boolean }
interface DoneEvent       { turnId: string; status: 'completed' | 'failed' | 'rejected';
                            speech: boolean;                               // 可调用 /speech 拉取播报
                            budget: 'ok' | 'warn' | 'exhausted';           // warn=任一上限 ≥90%；exhausted 时前端当天隐藏悬浮球
                            replay: boolean }                              // 幂等重放
type AgentStreamError = 'AGENT_ASR_EMPTY' | 'AGENT_ASR_FAILED' | 'AGENT_LLM_FAILED' | 'AGENT_TIMEOUT' | 'AGENT_TOOL_REJECTED';
```

- `turnId`：`^at_[A-Za-z0-9_-]{22}$`；`commandId`：`^ac_[A-Za-z0-9_-]{22}$`。
- `status`：`completed` = 正常结束（有无指令均可）；`rejected` = 模型提出的工具调用未通过服务端校验（此时不发 `command`，`text` 给出兜底话术）；`failed` = ASR/LLM 失败或超时。
- **幂等重放**：同设备同 `clientTurnId` 同 `input_sha256` 且轮次已结束 → 不再调用供应商、不再预留，按库中记录重放 `transcript` / 一条完整 `text` / `command` / `done{replay:true}`。
- **客户端中断**：连接关闭时服务端中止供应商调用（`AbortSignal`），按已产生的实际用量结算，轮次记 `failed`、`error_code='CLIENT_ABORT'`。

### 2.3 `POST /api/device/agent/turns/:turnId/ack`

**请求**：`application/json`（走全局 64 KiB 限制）

```ts
interface AckBody {
  commandId: string;                                   // 必须等于该轮下发的 commandId
  status: 'accepted' | 'completed' | 'confirmed_pending' | 'busy' | 'rejected' | 'failed';
  reason?: AckReason;
}
type AckReason = 'STALE_GENERATION' | 'NOT_VISIBLE' | 'INVALID_ARGS' | 'THROTTLED' | 'SWITCHING'
  | 'USER_CANCELLED' | 'CONFIRM_TIMEOUT' | 'SNAPSHOT_UNAVAILABLE' | 'PAGE_MISMATCH' | 'EXEC_ERROR';
```

**状态机**（服务端强制）：

| 当前 | 允许的下一个 |
|---|---|
| `null`（未回报） | `accepted` / `confirmed_pending` / `completed`（仅同步完成类工具如 `recommend_garments`）/ `busy` / `rejected` / `failed` |
| `accepted` | `completed` / `failed` |
| `confirmed_pending` | `completed` / `rejected`（仅 `USER_CANCELLED` / `CONFIRM_TIMEOUT`）/ `failed` |
| `completed` / `busy` / `rejected` / `failed` | 终态 |

**响应**：`200 { ok: true, replay: boolean }`（与当前状态相同的重复回报 → `replay:true`，不改库）。

| HTTP | code | 条件 |
|---|---|---|
| 404 | `AGENT_TURN_NOT_FOUND` | `turnId` 不存在或不属于该设备 |
| 409 | `AGENT_ACK_CONFLICT` | `commandId` 不符、非法状态迁移、该轮无指令 |
| 410 | `AGENT_TURN_EXPIRED` | 轮次创建超过 10 分钟 |
| 400 | `AGENT_BAD_REQUEST` | 体校验失败（`additionalProperties:false`） |

### 2.4 `POST /api/device/agent/turns/:turnId/speech`

- **请求**：无体（不发 `Content-Type`，与 `request()` 约定一致）。
- **前置**：轮次属于该设备、`state='done'` 且 `done.speech===true`、创建 ≤120s、`tts_state='reserved'`。
- **成功**：`200`，`Content-Type: audio/mpeg` 或 `audio/wav`（由 Provider 决定），`Content-Length`，`Cache-Control: no-store`；字节流为完整音频。每轮**只能成功合成一次**（成功后 `tts_state='done'`）。
- **无播报**：回复文本为空 → `204`。

| HTTP | code | 条件 |
|---|---|---|
| 404 | `AGENT_TURN_NOT_FOUND` | 同上 |
| 409 | `AGENT_SPEECH_CONSUMED` | 已合成过 |
| 410 | `AGENT_TURN_EXPIRED` | 超过 120s（TTS 预留已释放） |
| 502 | `AGENT_TTS_FAILED` | 供应商失败（释放 TTS 预留） |

### 2.5 工具（Function Calling）契约

模型侧以 OpenAI 兼容 `tools` 结构注册，**只注册以下 4 个**；只读简答不注册工具，由模型直接回答文本。服务端在发出 `command` 前做第一道校验，设备端执行前做第二道（信任边界）校验。

```jsonc
// recommend_garments：在推荐结果页展示 6 件；refresh=true 表示同一问题“换一批”
{ "name": "recommend_garments", "parameters": { "type": "object", "additionalProperties": false,
  "required": ["gender", "refresh"],
  "properties": {
    "gender":   { "type": "string", "enum": ["female", "male", "kid"] },
    "occasion": { "type": "string", "enum": "<pageContext.occasionKeys>" },
    "feeling":  { "type": "string", "enum": "<pageContext.feelingKeys>" },
    "refresh":  { "type": "boolean" } } } }

// try_on_garment：试穿指定服饰
{ "name": "try_on_garment", "parameters": { "type": "object", "additionalProperties": false,
  "required": ["garmentId"],
  "properties": { "garmentId": { "type": "integer", "enum": "<pageContext.visibleGarmentIds>" } } } }

// tryon_step：试穿中切到 rail 上一件/下一件
{ "name": "tryon_step", "parameters": { "type": "object", "additionalProperties": false,
  "required": ["direction"],
  "properties": { "direction": { "type": "string", "enum": ["next", "prev"] } } } }

// take_snapshot：仅打开“扫码领优惠”确认层
{ "name": "take_snapshot", "parameters": { "type": "object", "additionalProperties": false, "properties": {} } }
```

```ts
type ToolName = 'recommend_garments' | 'try_on_garment' | 'tryon_step' | 'take_snapshot';
type ToolArgs =
  | { gender: 'female'|'male'|'kid'; occasion?: string; feeling?: string; refresh: boolean }
  | { garmentId: number }
  | { direction: 'next' | 'prev' }
  | Record<string, never>;
```

**服务端校验（第一道）**：参数 JSON 可解析且严格符合 schema；`try_on_garment.garmentId ∈ pageContext.visibleGarmentIds ∩ deviceGarments(db, now, device.merchant_id).id`；`tryon_step` / `take_snapshot` 仅 `page==='tryon'`；`take_snapshot` 额外要求 `tryon.canSnapshot===true`；`recommend_garments.refresh===true` 仅 `page==='recommend_result'`。一轮至多 1 个工具调用，多余的丢弃。失败 → 不发 `command`，`done.status='rejected'`。

**设备端校验（第二道，`agentTools.ts`）**：

| 检查 | 失败回报 |
|---|---|
| `command.generation !== 当前页面代次` | `rejected` / `STALE_GENERATION` |
| 参数不符合上表结构（不信任服务端） | `rejected` / `INVALID_ARGS` |
| `garmentId` 不在本机 `loadGarments()` 清单或当前可见列表 | `rejected` / `NOT_VISIBLE` |
| `occasion` / `feeling` 不在本机 `loadFunConfig()` 当前选项 | `rejected` / `INVALID_ARGS` |
| 工具与当前页面不匹配 | `rejected` / `PAGE_MISMATCH` |
| 试穿中距上次**语音触发**切换 <5000ms | `busy` / `THROTTLED` |
| 试穿 `phase` 非 `running` 或远端未就绪（仅适用于 `try_on_garment` 试穿中切换 / `tryon_step`） | `busy` / `SWITCHING` |
| `take_snapshot` 时无可用快照结果或正在上传占用（`!canSnapshot || isBusy`；`preview` 阶段有快照结果时允许） | `busy` / `SNAPSHOT_UNAVAILABLE` |

**设备端受控执行语义**：

| 工具 / 场景 | 行为 | ack 序列 |
|---|---|---|
| `try_on_garment`（非试穿页） | 弹屏上确认层“开始试穿「标题」？”，大按钮“开始试穿 / 取消”，15s 无操作关闭；点“开始试穿”后复用 `garmentGrid`/`tryonWardrobe.ts` 完整参数（含 `warmup.take()`、`wardrobe`、`sequence`）调用 `tryonEntry`，保持原有在远端 `running` 时 `billing.open()` 的计费时机不变 | `confirmed_pending` → `completed` / `rejected(USER_CANCELLED|CONFIRM_TIMEOUT)` |
| `try_on_garment` / `tryon_step`（试穿中） | 经受控选衣入口切换，不弹确认 | `accepted` → `completed` / `failed(EXEC_ERROR)`，或直接 `busy` |
| `recommend_garments` | 将 `occasion`/`feeling` 键解析为本机完整配置对象（省略时按“不限”处理），进入推荐结果页或在结果页换一批，复用 `recommend()`、会话去重与原有 `ai_recommend` 埋点 | `completed`（同步直达终态） |
| `take_snapshot` | 只在 `canSnapshot && !isBusy` 时调用“打开确认层”；上传与二维码仍需人手点“确认” | `confirmed_pending`（不再追加终态） |

### 2.6 WAV 精确解析规则（服务端信任边界）

输入为完整文件字节 `buf`（已按 512 KiB 截断检测）。按顺序校验，任一失败 → `AGENT_BAD_AUDIO`（时长超限 → `AGENT_AUDIO_TOO_LONG`）：

1. `buf.length ≥ 44` 且 `≤ 524288`。
2. `buf[0..4) === 'RIFF'`，`buf[8..12) === 'WAVE'`，`readUInt32LE(4) === buf.length - 8`。
3. 自偏移 12 起遍历块：`id = buf[o..o+4)`，`size = readUInt32LE(o+4)`，块体 `[o+8, o+8+size)` 必须不越界；下一块偏移 `o + 8 + size + (size & 1)`。最多遍历 8 个块。
4. 必须先出现 `'fmt '` 块（`size ≥ 16`），且：`audioFormat=1`（PCM）、`channels=1`、`sampleRate=16000`、`byteRate=32000`、`blockAlign=2`、`bitsPerSample=16`。
5. 之后必须出现 `'data'` 块：`size > 0`、`size % 2 === 0`；其余块（如 `LIST`）忽略。
6. 时长 `seconds = dataSize / 32000`：`≥ 0.3` 且 `≤ 15.0`（15s = 480000 字节数据 + 44 字节头 = 480044 字节 < 512 KiB）。
7. 输出给 Provider 的是 `data` 块原始 PCM（`Int16LE` 单声道 16kHz）与 `audioMs = round(seconds*1000)`；`input_sha256 = sha256(buf)`。

设备端编码约定：44 字节标准头（`RIFF`/`WAVE`/`fmt `16/`data`），无其他块；录音 15.0s 自动停止；<0.3s 视为误触，不上传。

### 2.7 `VoiceProvider` 服务端抽象

```ts
interface AgentMessage { role: 'system' | 'user' | 'assistant'; content: string }
interface ToolSpec { name: ToolName; description: string; parameters: object }   // §2.5 结构，enum 已按 pageContext 填充
type ChatChunk =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; name: string; argumentsJson: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number };

interface VoiceProvider {
  readonly name: 'mock' | 'dashscope' | 'openai_compat';
  transcribe(input: { pcm: Buffer; sampleRate: 16000; audioMs: number; signal: AbortSignal }):
    Promise<{ text: string }>;
  chat(input: { messages: AgentMessage[]; tools: ToolSpec[]; maxOutputTokens: number; signal: AbortSignal }):
    AsyncIterable<ChatChunk>;
  synthesize(input: { text: string; signal: AbortSignal }):
    Promise<{ contentType: 'audio/mpeg' | 'audio/wav'; bytes: Buffer }>;
}
function createVoiceProvider(config: VoiceAgentServerConfig, fetchImpl: typeof fetch): VoiceProvider;
```

- `mock`：零网络、零费用、确定性。`transcribe` 返回固定或由测试注入的文本；`chat` 用关键词规则映射到 4 个工具或固定简答（如含“换一件/下一件”→ `tryon_step{next}`，含“拍照/留念”→ `take_snapshot`），并上报估算 `usage`；`synthesize` 返回 0.5s 静音 16kHz WAV。
- `dashscope` / `openai_compat`：仅经注入的 `fetchImpl` 访问 `VOICE_AGENT_BASE_URL`，密钥只放服务端请求头；具体端点路径、模型名与计价**须在实施时按供应商官方文档核实（本设计未核实）**，单测只用假 `fetchImpl`。
- 所有 Provider 返回的文本在入库与下发前做长度截断与品牌词清洗（复用安全模块 `redact` 风格，不出现供应商名称）。
- 系统提示词构成：角色 + 规则（只回答服饰/门店相关、≤60 字、不承诺价格以外信息）+ 可见服饰精简表（`id/标题≤20字/品牌≤12字/类目/颜色/场景≤3个/折扣≤20字/店铺位置≤20字/套装价`，由服务端按 `visibleGarmentIds ∩ deviceGarments` 截断生成，≤12 行）。服务端不信任设备上报的服饰文字，只信任 ID。
- **输入 token 上界保证（与账本硬预留严格联动）**：构造完最终 `messages + tools` 后、调用 `provider.chat()` 之前，服务端按保守上界函数 `estimateMaxInputTokens(messages, tools)`（中文按 1.5 token/字、ASCII 按 0.4 token/字 + 工具 schema 固定开销 + 15% 安全冗余）计算本轮输入上界，并在预留阶段或进入 `chat` 前保证 `res_in_tokens >= computedUpperBound`（超限则直接拒绝 `AGENT_BUDGET_EXHAUSTED` 且上游调用次数为 0；若实际回报超出预留，立即将当日剩余额度置 0 并写 `exhausted_at` 告警，防止继续发起后续轮次）。

### 2.8 服务端配置（`config.js` → `config.voiceAgent`，仅环境变量，严禁 `VITE_*`）

| 环境变量 | 默认 | 规则 |
|---|---|---|
| `VOICE_AGENT_DEVICE_IDS` | 空 | 同 `CONSUMER_TEST_DEVICE_IDS` 解析；空 = 全部关闭 |
| `VOICE_AGENT_PROVIDER` | `mock` | `mock|dashscope|openai_compat`，其他值启动报错 |
| `VOICE_AGENT_API_KEY` / `VOICE_AGENT_BASE_URL` | 空 | Provider≠mock 时必填，否则启动报错 |
| `VOICE_AGENT_ASR_MODEL` / `VOICE_AGENT_LLM_MODEL` / `VOICE_AGENT_TTS_MODEL` / `VOICE_AGENT_TTS_VOICE` | 空 | Provider≠mock 时必填 |
| `VOICE_AGENT_DEV_TEXT` | `0` | `1` 时白名单设备 `devTextInput=true` |
| `VOICE_AGENT_DEVICE_DAILY_YUAN` / `VOICE_AGENT_GLOBAL_DAILY_YUAN` | `5` / `20` | 正数，换算为 `cost_micro`（1 元 = 1,000,000） |
| `VOICE_AGENT_PRICE_ASR_SEC_MICRO` / `_LLM_IN_1K_MICRO` / `_LLM_OUT_1K_MICRO` / `_TTS_CHAR_MICRO` | `0` | 非负整数；Provider≠mock 时全部必填且 >0（由运维按官方报价填写） |

固定常量（代码内，DEC-4）：1 并发；6 轮/60s；120 轮/日；ASR 1,800s/日；输入 60,000 / 输出 12,000 tokens/日；TTS 100 字/轮、12,000 字/日；单轮预留输入 1,500 tokens、输出 300 tokens；90% 告警、100% 当日关闭。

## 3. Data Model（`027_agent_usage.sql`）

### 3.1 `agent_turn`（每轮一行）

| 列 | 类型 | 约束 / 说明 |
|---|---|---|
| `id` | INTEGER | PK |
| `turn_id` | TEXT | NOT NULL UNIQUE，`at_` + 22 位 |
| `device_id` | INTEGER | NOT NULL REFERENCES `device(id)` |
| `client_turn_id` | TEXT | NOT NULL，`length BETWEEN 8 AND 64` |
| `input_kind` | TEXT | NOT NULL CHECK IN (`'audio'`,`'text'`) |
| `input_sha256` | TEXT | NOT NULL，`length = 64` |
| `usage_date` | TEXT | NOT NULL，`YYYY-MM-DD`（上海时区，取**创建时刻**） |
| `state` | TEXT | NOT NULL CHECK IN (`'running'`,`'done'`,`'failed'`,`'rejected'`) |
| `page` | TEXT | NOT NULL CHECK IN (`home`,`recommend`,`recommend_result`,`tryon`,`other`) |
| `generation` | INTEGER | NOT NULL ≥0 |
| `provider` | TEXT | NOT NULL CHECK IN (`mock`,`dashscope`,`openai_compat`) |
| `transcript` | TEXT | NULL，`length ≤ 200` |
| `reply_text` | TEXT | NULL，`length ≤ 200` |
| `command_id` | TEXT | NULL UNIQUE |
| `command_tool` | TEXT | NULL CHECK IN 4 个工具名 |
| `command_args` | TEXT | NULL，JSON，`length ≤ 512` |
| `command_state` | TEXT | NULL CHECK IN (`accepted`,`completed`,`confirmed_pending`,`busy`,`rejected`,`failed`) |
| `command_reason` | TEXT | NULL，`length ≤ 32` |
| `ack_at` | INTEGER | NULL |
| `res_asr_ms` / `res_in_tokens` / `res_out_tokens` / `res_tts_chars` / `res_cost_micro` | INTEGER | NOT NULL DEFAULT 0 ≥0，本轮预留量 |
| `asr_ms` / `in_tokens` / `out_tokens` / `tts_chars` / `cost_micro` | INTEGER | NOT NULL DEFAULT 0 ≥0，本轮实际量 |
| `tts_state` | TEXT | NOT NULL DEFAULT `'none'` CHECK IN (`none`,`reserved`,`done`,`released`) |
| `error_code` | TEXT | NULL，`length ≤ 32` |
| `created_at` | INTEGER | NOT NULL（ms） |
| `finished_at` | INTEGER | NULL |
| `settled_at` | INTEGER | NULL（ASR/LLM 结算时刻） |

约束与索引：
- `UNIQUE (device_id, client_turn_id)` —— 幂等键。
- `INDEX idx_agent_turn_device_time ON agent_turn (device_id, created_at)` —— 频率限制与并发检查。
- `INDEX idx_agent_turn_open ON agent_turn (created_at) WHERE state = 'running' OR tts_state = 'reserved'` —— 过期清扫。
- 不保存音频字节；`transcript` / `reply_text` 7 天后置 NULL，整行 30 天后删除（随创建新轮次时批量清理，每次 ≤200 行）。

### 3.2 `agent_daily_usage`（按日 × 设备累计，`device_id = 0` 为全局行）

| 列 | 类型 | 约束 |
|---|---|---|
| `usage_date` | TEXT | NOT NULL |
| `device_id` | INTEGER | NOT NULL ≥0（0 = 全局，不设外键） |
| `turns` / `asr_ms` / `in_tokens` / `out_tokens` / `tts_chars` / `cost_micro` | INTEGER | NOT NULL DEFAULT 0 ≥0 |
| `warn_at` | INTEGER | NULL，首次任一指标 ≥90% 的时刻（只告警一次） |
| `exhausted_at` | INTEGER | NULL，首次预留失败或达到 100% 的时刻 |
| `updated_at` | INTEGER | NOT NULL |

`PRIMARY KEY (usage_date, device_id)`。

### 3.3 账本不变量与规则

- **计数口径 = 已结算实际量 + 未结算预留量**。任何时刻 `agent_daily_usage` 的值 ≥ 当日真实消耗，因此进程重启或崩溃只会“多算”不会“少算”。
- **原子预留**：同一个同步 SQLite 事务内依次：①清扫本设备过期轮次；②并发检查（本设备存在 `state='running'` 且 `created_at > now-90s` → 忙）；③频率检查（近 60s 本设备轮次 ≥6 → 限流）；④对设备行与全局行各执行一次条件累加（`UPSERT` 后 `UPDATE … WHERE` 每个指标 `当前 + 预留 ≤ 上限`），任一行影响行数为 0 → 整个事务回滚并返回 `AGENT_BUDGET_EXHAUSTED`；⑤插入 `agent_turn(state='running', tts_state='reserved')`。预留量：`turns=1`、`asr_ms=实测音频时长`（文本轮次为 0）、`in_tokens=1500`、`out_tokens=300`、`tts_chars=100`、`cost_micro=按价格表对上述量的估算`。
- **结算**：`done` 时用 Provider 实际 `usage` 与音频时长替换 ASR/LLM 预留（按差值回写两行，差值可为负，但结果不小于 0）；TTS 部分在 `/speech` 成功后按实际字数结算，或在 120s 过期、回复为空、合成失败时释放（`tts_state='released'`）。Provider 未返回 `usage` 时按预留量计入（保守口径）。
- **重启恢复**：服务启动时把 `state='running'` 的轮次一律记 `failed`/`error_code='RESTART'`，ASR/LLM 按预留量计入（不释放）；`tts_state='reserved'` 的轮次释放 TTS 预留。
- **跨零点**：轮次的预留、结算、释放始终落在创建时刻的 `usage_date` 行；23:59 开始、00:00 结束的轮次计入前一日，新一日从 0 开始。`/device/config` 的 `enabled` 判定使用请求时刻的上海日期。
- **告警**：任一指标首次 ≥90% 时写 `warn_at` 并 `log.warn({ deviceId, usageDate, metric }, 'voice agent budget warn')`；≥100% 时写 `exhausted_at`，当天 `/device/config` 返回 `enabled:false`，`done.budget='exhausted'`。
- **幂等**：重放不触碰 `agent_daily_usage`；`ack` 只写 `agent_turn` 的指令字段。

## 4. Key Decisions（仅展开 2 个争议点；其余见 research.md DEC-1 / DEC-3 / DEC-5）

### KD-1 音频与协议：前端 16kHz PCM WAV + 单次 POST/SSE，而不是 WebM/Opus 或 WebSocket（对应 DEC-2）

- **问题**：顾客说话 → 设备上传一段音频 → 若格式由浏览器默认的 MediaRecorder 决定（WebM/Opus），服务端要么引入 FFmpeg 解码才能得到可靠时长并喂给 ASR，要么只能相信客户端自报时长；后者会让“15 秒上限”与“ASR 每日 1,800 秒”这两个计费硬上限可被绕过。若改用 WebSocket 常驻连接，浏览器 WebSocket 不能带 `Authorization` 头，令牌只能放在 URL 或首帧里，且 Fastify 当前没有 WS 插件，Nginx 也要为长连接另配升级与超时。
- **方案**：设备端自己把麦克风采样编码成固定格式（16kHz、单声道、16 位 PCM、标准 44 字节头），服务端只需读几十个字节就能精确算出时长并拒绝超限；一轮只发一次普通 POST，响应用流式文本事件逐段返回，播报音频另走一次带令牌的普通请求。
- **代价**：WAV 未压缩，15 秒约 470 KiB（Opus 约 30 KiB），在门店弱网下上传多 0.3~1 秒；没有“说话中途打断”能力，只能用屏上“停止”替代；设备端要自己写采样与编码代码，并在 Electron 1.0.8 真机核验 16kHz 采样上下文是否可用（**需真机核验**）。
- **为何不选其他**：WebM/Opus —— 需要服务端解码依赖、时长不可在信任边界内精确验证；WebSocket / Realtime 全双工 —— 商场背景人声会频繁误触发服务端 VAD，且按分钟计费、与现有声网视频频道并存的关闭时序未经验证（research Option B，列为后续对照实验）；原生 EventSource —— 只支持 GET 且不能带鉴权头；**什么都不做（只给文字输入）** —— 无法回答 R-1 “带麦克风的摄像头 + 小型智能体测试”的诉求，也无法评估真实拾音质量。

### KD-2 风险隔离：首次进试穿屏上确认 + 试穿中 5 秒节流 + 独立 `VOICE_AGENT_DEVICE_IDS`（对应 DEC-1 / DEC-4）

- **问题**：语音识别会出错（“试试这件”可能来自旁边路人的对话）→ 若语音指令直接进入试穿，`tryonEntry` 上屏即开始向商家计费，会产生商家没有预期的扣费与客诉；试穿中若每句话都触发换衣，连续切换会放大上游会话负载并让计费分段碎片化；若复用 `CONSUMER_TEST_DEVICE_IDS`，6/14/15 号营业测试机会被同时打开语音，与正在进行的角色体验计费测试相互污染，且无法单独回收。
- **方案**：把“开始计费”这一步留给顾客的手——从非试穿页发起的试穿只弹出大按钮确认；已经在试穿中时，切换的是同一会话内的服饰（计费已在进行，由顾客主动进入），因此允许直接切换，但两次语音切换至少间隔 5 秒；拍留念因为涉及上传照片与领券，语音只打开确认层。灰度名单使用一个全新的、默认为空的环境变量，再叠加设备设置页的本地开关（默认关）与每日硬预算，三者全部满足才会出现悬浮球。
- **代价**：从首页说“我要试这件”多一次点击，削弱“免走动”的体验；5 秒节流在顾客快速连说时会回答“稍等一下”；运维需要额外维护一个名单与一组价格环境变量。
- **为何不选其他**：语音直接进试穿 —— 误识别即扣商家费用，不可接受；试穿中也每次确认 —— 失去“站在原地换衣”的核心价值；只靠服务端名单、不设本地开关 —— 门店现场无法在不改服务器的情况下临时关闭；复用现有测试名单 —— 见上文污染问题；**什么都不做（不设隔离，全量开放）** —— 违反 DEC-4 的硬预算与灰度前提，且云费用无上限。

## 5. Migration / Compatibility

- `027_agent_usage.sql` 只新增两张表与索引，不改动既有表；旧代码在新库上运行不受影响，回滚服务端版本无需回滚数据库。
- `/device/config` 只追加字段；旧版设备前台忽略 `voiceAgent`，新版前台在旧服务端上得到缺省值 `enabled:false`。
- Electron 1.0.8 不改、不发 1.0.9；试点设备部署前须人工核验 Windows“设置 → 隐私 → 麦克风”允许桌面应用访问（`camera-control.cjs` 只管 `ConsentStore\webcam`）。
- 买断版构建（`PRODUCT_EDITION=buyout` + 独立 `FRONTEND_OUT_DIR`，对应 `packages/shared/buildEdition.ts` 与 `scripts/package_buyout.py` 约定，构建时由 `vite.config.js` 注入 `VITE_PRODUCT_EDITION`）在编译期剔除语音模块，新建的隔离买断产物中不应出现语音模块代码或字符串；服务端侧不新增买断识别逻辑，开关仍只由 `VOICE_AGENT_DEVICE_IDS` 决定（买断设备不在名单中即为关闭）。
- Nginx 新 location 须完整显式声明 `proxy_pass`、HTTP/1.1、空 `Connection`、可信转发头、`client_max_body_size 3m`、两项 `buffering off`、`gzip off`、`proxy_read_timeout 90s` 与安全响应头（不依赖兄弟 `/sl/api/` 继承）；若经旧站二跳则同步核对 `deploy/nginx/legacy-forward.conf`。现有 `/sl/api/` 的 210m 上传与 300s 超时保持不变。
