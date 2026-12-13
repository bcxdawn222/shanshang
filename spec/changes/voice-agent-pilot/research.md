# Research: voice-agent-pilot

> 综合 2026-11-28 三模型只读研讨会结论（硬件与语音路线调研 + 产品交互设计 + Electron/工程风险审查），无源码修改。

## Practices

- **Option A（串行轻量半双工：PTT → 16kHz PCM WAV → 后端代理云 ASR → 小模型 FC → 流式 TTS）**：
  - 亮点：每步独立可观测日志、可控白名单工具调用、点击/按住说话在嘈杂商场误触发接近 0、按次计费成本极低（单轮几分钱级）、不动现有视频/Agora 链路；前端直接编码 16kHz 单声道 16-bit PCM WAV（15 秒固定 ≤480 KiB）使服务端零 FFmpeg 依赖且按精确字节数验证时长。
  - 代价：端到端首字延迟约 1.2~2.5s；不支持说话中途语音打断（由屏上“停止”按钮替代）。
  - 候选理由：测试试点阶段变量最少，能把“麦克风拾音质量”和“智能体工具准确率”解耦验证。
- **Option B（端到端实时语音大模型 Realtime：阿里云 Qwen-Omni-Realtime / 豆包 Seeduplex / 声网对话式 AI）**：
  - 亮点：延迟更低（声网自测中位数 650ms），原生全双工与智能打断。
  - 已知问题：开放商场环境下服务端 VAD 极易被路人对话与外放背景音误触发/误打断；常开连接按分钟计费（声网 2025-03 国内公开报价 0.098 元/分钟 + 智能打断 0.042 元/分钟）；豆包 3.0 仍处邀测且未公开单价；与现有 `xmaxSession.ts` 声网视频频道并存需额外排查关闭时序。
  - 候选理由：适合作为 Phase 2 体验对照实验，不适合 Phase 0/1 首选。
- **硬件采购路线（竖屏广告机 1.0~1.8m 拾音）**：
  - 摄像头自带单麦仅适合桌面 0.5m 联调；自带横向双麦阵列若将摄像头物理旋转 90° 装竖屏会破坏波束成形方向；门店稳定档推荐“1080p30/4K 自动对焦 UVC 摄像头（FOV 78°~90°、MJPEG）+ 独立 USB 指向/窄波束阵列麦”（或支持竖屏正装不转麦阵列的一体机），摄像头与麦分接主板不同 USB 控制器（避开无源 Hub，线长 >5m 用有源延长线）。
- **通信协议（POST + fetch 读取 SSE vs WebSocket）**：
  - 现有 Nginx 已配 `proxy_buffering off` / `proxy_request_buffering off`，Fastify 无 WS 插件，单轮半双工场景用 `POST` 上传音频 + `fetch` `ReadableStream` 解析 SSE 改造成本最低且天然支持自定义 `Authorization: Bearer` 头（原生 `EventSource` 和浏览器 `WebSocket` 均无法直接带自定义 Authorization 头）。
- Key references:
  - 阿里云百炼 Realtime 文档：https://help.aliyun.com/zh/model-studio/realtime
  - 豆包语音文档：https://www.volcengine.com/docs/6561
  - 声网对话式 AI 计费文档：https://docs.agora.io/en/conversational-ai/overview/pricing

## Constraints

- **Electron 1.0.8 权限与隐私边界**：`magicmirror-dual/electron/main.cjs`（1092/1508/1726/1839 行）已对允许来源放行 `media` 权限与 `autoplay-policy=no-user-gesture-required`，但 `camera-control.cjs` 仅读写 `ConsentStore\webcam` 与 `Camera/Image` 设备 | 违背后果：误以为“摄像头开启=麦克风可用”会导致门店机 `NotAllowedError`；但无须仅因采麦/TTS 提前发 1.0.9。
- **视频与音频轨道绝对隔离**：`tryonCamera.ts`（三处 `audio: false`）、`cameraFrameSource.ts`、`xmaxSession.ts`（Agora external video frame source）、`characterRecording.ts`（克隆远端视频轨）均不采麦 | 违背后果：若将音频轨并入视频流，试穿退出或异常重试会误停语音，或语音故障拖垮试穿主画面。
- **试穿上屏即计费与拍留念人工确认**：`tryon.js` 进入 `tryonEntry` 即触发 `/device/tryon/segments` 幂等扣商家费；`snapshot.js` 上传生成二维码前须人工确认 | 违背后果：语音误识别直接进试穿或自动上传照片会引发商家客诉与隐私风险。
- **空闲倒计时与广告静音冲突**：`idle.js` 仅监听 `pointer*/key*/wheel/scroll`，语音不会重置空闲计时；当前待机/悬浮广告默认静音，Chromium AEC 只能消除同一 Electron 进程播放的声音 | 违背后果：说话中途被踢回待机广告；若 TTS 期间继续收音会触发自说自听死循环。
- **灰度与安全中心边界**：现有 `CONSUMER_TEST_DEVICE_IDS` 控制 `6/14/15` 计费测试机；`security/gate.ts` 当前将未列出的 `/api/device/agent/*` 归入 D 组；全局 JSON `bodyLimit` 仅 64 KiB；`WindowLimiter` 重启丢失，`rt_session_usage` 仅记试穿秒数 | 违背后果：复用名单会污染 6/14/15 营业/测试数据；不归 E 组会误触发安全降级；内存限流重启清零会导致测试 API 费用失控；密钥若经 `VITE_*` 泄露会破坏零泄露门禁。
- **交付验证通道预检**：`python scripts/manage.py test`（245 项）、`typecheck`、`security-frontend-check`（17 项）、`ai-guard-check`（30 项）均可真跑（无 skipTests）；当前无新带麦摄像头与付费云账号，阶段 0 需用离线 Mock Provider + 开发机麦 + `?home=demo` 先验证全链路。

## Open [TBD]

（已由用户于 2026-11-28 回复「看你选择」全部授权落定，详见下方 `## Decided`。）

## Decided

- [DEC-1] **MVP 交互与工具范围：全局悬浮球（点击/按住说话 PTT、半双工）+ 4 个核心受控工具（`recommend_garments` 含换一批、`try_on_garment`、`tryon_step`、`take_snapshot`）+ 只读门店/穿搭简答** | source [用户授权: 看你选择] | 既覆盖首页“一句话筛选推荐”与试穿页“免走动换衣/拍照”两大高频亮点，又把所有工具严格锚定在现有 `recommend()`、`tryonEntry/selectGarment`、`snap` 闭环内；首次进试穿强制屏上大按钮确认，试穿中切换限 5 秒/次，拍留念仅打开确认层，红线能力（计费/后台/设置/电源/外链）物理不注册。
- [DEC-2] **音频格式与通信协议：前端独立 `VoiceSession` 采集 16kHz 单声道 16-bit PCM WAV（≤15s / ≤480 KiB），经 `POST /sl/api/device/agent/turns` 上传 + `fetch` 流式读取 SSE，TTS 经鉴权端点拉取 Blob 播放** | source [用户授权: 看你选择] | 服务端零 FFmpeg/外部解码依赖、按精确字节校验 15 秒时长、天然支持 Bearer 头且不改 Nginx 现有 WS 配置与全局 64 KiB JSON 限制。
- [DEC-3] **云厂商与 Provider 抽象：后端抽象极薄 `VoiceProvider`，默认生产实现对接阿里云百炼（DashScope：Paraformer ASR + Qwen-Flash/Turbo FC + CosyVoice TTS）并兼容 OpenAI-compatible 切换，内置零费用 `mock` Provider 供本地与单测回归** | source [用户授权: 看你选择] | 国内直连低延迟、一把服务端 Key 覆盖 ASR/LLM/TTS 全部环节、密钥绝不下发前端，且无付费账号时也能完整跑通开发与 CI 回归。
- [DEC-4] **灰度隔离、安全中心与硬预算：独立 `VOICE_AGENT_DEVICE_IDS`（默认空，不动 6/14/15）+ 设置页本地开关（默认关）+ 前端懒加载；`/api/device/agent/` 归入安全中心 E 组；新增 `027_agent_usage.sql` SQLite 原子预留/结算账本** | source [用户授权: 看你选择] | 单设备硬上限：1 并发、6 轮/分、120 轮/日、ASR 1,800s/日、输入 60k / 输出 12k tokens/日、TTS 100 字/轮 & 12k 字/日、金额 ¥5/台/日 & 全局 ¥20/日（90% 告警、100% 隐藏悬浮球当天），跨重启不超支。
- [DEC-5] **Electron 壳与硬件基线：本轮保持 Electron 1.0.8 不变（不发 1.0.9），部署时核验 Windows 麦克风隐私开关；硬件到货前用开发机麦 + `?home=demo` + 开发态文字输入完成 Phase 0 验收** | source [用户授权: 看你选择] | 1.0.8 已放行同源 `media` 与 `autoplay`，无需等待新硬件或重发安装包即可进入试点验证。
