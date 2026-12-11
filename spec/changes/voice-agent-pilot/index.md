# Index: voice-agent-pilot

Requirement source: 用户 2026-11-28 连续需求消息（三模型研讨会与决策授权）

## Requirements

- R-1: “他们已经在群里说了，要找带麦克风的摄像头，到时候我们接入个小型智能体进行一下测试” | source: 用户消息（2026-11-28）
- R-2: “/tri-agent 你们开个会讨论下怎么做” | source: 用户消息（2026-11-28）
- R-3: “看你选择”（授权按三模型会议建议落定 MVP 范围、音频与云厂商方案、灰度隔离与硬预算、Electron 1.0.8 兼容边界，并按 Spec 规范先出设计/提案到 HARD GATE） | source: 用户消息（2026-11-28）

## Assets

- A-1: `apps/device/src/router.js`、`apps/device/src/views/home.js`、`apps/device/src/views/recommend.js`、`packages/shared`（`recommend()`） | use: reuse / extend
  | impact: 页面栈仅支持 `push/replace/back/home/reset/clear`，切页 cleanup 触发试穿断开与计费结算；智能体推荐必须复用现有 `recommend()` 与设备本地 `loadGarments()` 清单，不得直接操作 DOM 或编造服饰 ID。
- A-2: `apps/device/src/views/tryon.js`、`apps/device/src/views/snapshot.js`、`apps/device/src/views/xmaxSession.ts` | use: extend
  | impact: `tryonEntry()` 上屏即计时计费；`selectGarment()` 在 `switching/connecting/reconnecting` 时静默返回，需要抽出一层带明确 `accepted/completed/failed/busy` 状态的受控选衣入口，并保证同一 `commandId` 不重复执行；`snapshot.js` 仅允许语音打开确认层，上传与二维码领券必须人手确认。
- A-3: `apps/device/src/views/tryonCamera.ts`、`cameraFrameSource.ts`、`cameraWarmup.ts`、`characterRecording.ts` | use: pattern（零轨道侵入）
  | impact: 现有相机采集正常/回退路径均为 `audio: false`，RTC 与角色录屏均为纯视频轨道；新增语音采集必须独立于 `VoiceSession` 音频流，严禁并入现有视频流或互相调用 `dispose()`。
- A-4: `apps/device/src/idle.js`、`apps/device/src/main.js`、`apps/device/src/api.js`、`apps/device/src/views/deviceSettings.ts` | use: extend
  | impact: `idle.js` 仅监听触控/键盘事件，语音活跃期必须调用 `resetIdle()` 并纳入 `main.js` busy 守卫避免误进待机或大同步；`api.js` 现有 `request()` 固定解析 JSON 且超时 20s，不能直接读取 SSE，需抽极小公共 Bearer 准备层并新增独立流式客户端；`deviceSettings.ts` 仅当服务端下发 `voiceAgent.enabled === true` 时显示本地实验开关（默认关）。
- A-5: `apps/server/src/app.js`、`apps/server/src/config.js`、`apps/server/src/routes/device.js`、`apps/server/src/lib/deviceGuard.js`、`apps/server/src/lib/garments.js` | use: extend
  | impact: `app.js` 全局 JSON `bodyLimit` 仅 64 KiB，严禁调大全局限制，须在独立 `deviceAgent` 插件内限定 multipart/WAV 上传边界；复用 `deviceAuthFor` + `requireBound` + `deviceGarments()` 过滤口径；`/api/device/config` 对白名单设备返回 `voiceAgent` 能力开关。
- A-6: `apps/server/src/security/gate.ts`、`apps/server/src/consumer/testAccess.ts`、`packages/shared/viteObfuscator.mjs` | use: extend
  | impact: `/api/device/agent/*` 当前会落入 D 组，必须显式归入 E 组；灰度白名单参照 `CONSUMER_TEST_DEVICE_IDS` 模式但使用完全独立的 `VOICE_AGENT_DEVICE_IDS`（6/14/15 默认不开）；前端构建与测试补充新供应商密钥/域名零泄露校验。
- A-7: `deploy/nginx/shanshang.conf`（及可选 `legacy-forward.conf`） | use: extend
  | impact: 现有模板已配置 `proxy_buffering off`，须为 `/sl/api/device/agent/` 新增更具体的 location，限制 3 MiB 总请求体、关闭 gzip、设置 90s 读取超时，不影响既有 200 MB 广告上传路径。
- A-8: `magicmirror-dual/electron/main.cjs` & `camera-control.cjs`（v1.0.8） | use: reuse（不改壳、不发 1.0.9）
  | impact: 1.0.8 已放行同源 `media` 权限与 `autoplay-policy=no-user-gesture-required`；`camera-control.cjs` 仅管 `ConsentStore\webcam`，不含麦克风开关，试点部署时须单独核验 Windows `ConsentStore\microphone`。
- A-9: 全仓等价物检索记录（语音采集 / SSE 客户端 / 语音代理 / Token 成本账本） | use: search-verified
  | impact: 已核查 `apps/device/src/`、`apps/server/src/routes/`、`apps/server/src/migrations/001..026`、`apps/server/src/security/usage.ts`、`apps/server/src/lib/limiter.js`：无音频采集模块、无 SSE 流式客户端、无 LLM/ASR/TTS 代理；`WindowLimiter` 为内存固定窗口重启丢失，`rt_session_usage` 仅记录 RTC 试穿时长，均不能替代跨重启的语音硬预算账本。

## Exemplars

- E-1: 服务端白名单与设备鉴权模式 → `apps/server/src/consumer/testAccess.ts`（环境变量白名单判定）+ `apps/server/src/routes/device.js`（`deviceAuthFor` + `requireBound` + `deviceGarments`）
- E-2: 服务端迁移与测试注入模式 → `apps/server/src/migrations/026_security_monitor.sql` + `apps/server/src/app.js`（`db` / `fetchImpl` / `now` DI）+ `apps/server/test/securityTraps.test.js`
- E-3: 设备端模块化视图与状态清理模式 → `apps/device/src/views/cameraWarmup.ts`（`pagehide`/`visibilitychange` 清理）+ `apps/device/src/views/characterRecording.ts`（独立媒体流所有权）

## Carriers

- C-1: 语音试点灰度白名单 → 新增独立环境变量 `VOICE_AGENT_DEVICE_IDS`（与 `CONSUMER_TEST_DEVICE_IDS` 隔离）并在 `/api/device/config` 下发 `voiceAgent` 状态 | minting required（不可复用 `CONSUMER_TEST_DEVICE_IDS`，避免误开 6/14/15 计费测试机）
- C-2: 设备端本地实验开关 → `localStorage` 新键 `shanshang.voice-agent-enabled.v1`（仅服务端下发启用时在 `deviceSettings.ts` 可见，默认关） | minting required
- C-3: 语音对话与工具执行协议 → 新增 3 个受设备 Bearer 保护端点：`POST /api/device/agent/turns`（音频/开发文字上传 + SSE 流）、`POST /api/device/agent/turns/:id/ack`、`POST /api/device/agent/turns/:id/speech` | minting required（现有 `engineProxy.js` 仅服务 RT 文本转发且固定整包读 `upstream.text()`）
- C-4: 语音硬预算与幂等账本 → 新迁移 `027_agent_usage.sql`（`agent_turn` + `agent_daily_usage` 表，记录预留/结算的轮次、ASR 秒数、LLM tokens、TTS 字符与金额及 `client_turn_id` 幂等键） | minting required（现有 `WindowLimiter` 重启清空，`rt_session_usage` 仅记试穿秒数）
- C-5: 安全中心路径归组 → 扩展 `apps/server/src/security/gate.ts` 将 `/api/device/agent/` 归入 E 组 | reuse / extend existing carrier
- C-6: 语音供应商配置 → 仅服务端环境变量（`VOICE_AGENT_PROVIDER=mock|dashscope|openai_compat`、`VOICE_AGENT_API_KEY`、`VOICE_AGENT_BASE_URL`、模型名及日预算上限） | minting required（严禁使用 `VITE_*` 或下发前端）
