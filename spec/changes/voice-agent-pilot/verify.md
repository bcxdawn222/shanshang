# Verification Ledger: voice-agent-pilot

## Round 0 (stage: propose — Critique Panel)

- Date: 2026-11-28
- Reviewer: Codex (`gpt-6.1-sol`, independent fresh context; lenses: `reuse + fidelity + compat`)
- Source report: `C:\Users\22812\AppData\Local\Temp\tri\20261128-0951\out-critic.md`
- Adjudication mode: workflow internal adjudication — all 6 valid findings (`V-01`..`V-06`) and all 3 compat landing step groups (`L-01`..`L-03`) absorbed into `design.md`, `proposal.md`, and `tasks.md` prior to HARD GATE.

| ID | Lens | Severity | Finding Summary | Resolution | Status |
|---|---|---|---|---|---|
| V-01 | reuse | major | `design.md` 原写三参数 `tryonEntry(items, id, 'voice')` 漏传第 5 参数 `wardrobe`，点击移除/清空会抛 `TypeError`。 | 改为复用 `browse.js`/`tryonWardrobe.ts` 完整参数（含 `warmup.take()`、`wardrobe`、`sequence`），并补充确认入试穿后移出/清空回归用例。 | `fixed(r0)` |
| V-02 | reuse | major | 原方案仅扩充 `antiAiDecoys.mjs` 诱饵关键词，无法拦截真实懒加载业务 chunk 中的供应商泄露。 | 改为扩展 `packages/shared/viteObfuscator.mjs` 混淆前业务 chunk 门禁与 `scripts/ai-guard-assets-check.mjs` 全分块遍历，并新增注入供应商名必须失败的负例测试。 | `fixed(r0)` |
| V-03 | reuse | minor | 原设计将 `occasionKeys`/`feelingKeys` 限制为 24 字符，窄于既有 `adminFun.js` 允许的 `^[a-z][a-z0-9_]{0,31}$`。 | 协议正则与校验统一对齐 `^[a-z][a-z0-9_]{0,31}$`（32 字符），并补 25/32 字符回归用例。 | `fixed(r0)` |
| V-04 | fidelity | major | 原设计固定预留 1,500 输入 tokens，但 12 件长文案商品可能令实际输入超过预留并突破 60,000 硬上限。 | 提示词截断商品字段并增加 `estimateMaxInputTokens(messages, tools)` 保守上界，确保 `res_in_tokens >= computedUpperBound` 且剩余不足时在调用供应商前直接拒绝。 | `fixed(r0)` |
| V-05 | fidelity | major | `design.md` `/ack` 状态机禁止 `null -> completed`，与 `recommend_garments` 同步直报 `completed` 冲突（会返 409）。 | 状态机显式允许同步工具从 `null -> completed`，并补充推荐首次 `completed` 联合验收用例。 | `fixed(r0)` |
| V-06 | fidelity | minor | 原方案用普通 `build admin device` 扫描旧 `dist-buyout` 且将变量名误写为 `VITE_PRODUCT_EDITION=buyout`，存在验假风险。 | 修正为按 `buildEdition.ts` / `package_buyout.py` 约定设置 `PRODUCT_EDITION=buyout` 与独立 `FRONTEND_OUT_DIR` 产出新鲜买断产物后扫描源码内容。 | `fixed(r0)` |

### Compat Landing Steps Absorbed (r0)
- **L-01**：补充悬浮球完整销毁生命周期（响应开关变更、预算耗尽、跨日恢复、解绑/停用、身份变更、页面隐藏）；保留 `api.js` 原 `request()` 语义并让流式客户端处理 `403 DEVICE_NOT_BOUND`；语音开始忙时同步中止在途 `deviceSync.pull()`。
- **L-02**：保留 `tryon.js` 原 `running` 时 `billing.open()` 计费时机；`recommend` 受控入口处理省略 `occasion/feeling` 并解析完整配置对象；`snapshot` 区分 `canSnapshot`（`preview` 有结果时可用）与 `isBusy`。
- **L-03**：复用 `apps/server/src/lib/stats.js:shanghaiDay`；E 组测试覆盖 `/turns`、`/turns/:id/ack`、`/turns/:id/speech`、查询串与非匹配邻近路径；应用关闭中止在途 Provider 调用；Nginx 新 location 显式声明全量 `proxy_pass` 与转发头并核对 `legacy-forward.conf`。

## Round 1 (stage: verify)

- Date: 2026-11-28
- Reviewer: Claude（Opus 5.5，`$spec-verify` 独立核验；纯非实施者，本变更代码由 `codex` 实现；未修改任何业务源码/测试/配置，仅写本文件）
- Scope: `proposal.md`（`<!-- APPROVED: 2026-11-28 10:09 -->` 已确认）全部 What 条目的 `refs:`/`verify:`、`Not in this change`、`design.md §0–§5`、`tasks.md` Group 1–4、Round 0 的 V-01..V-06 / L-01..L-03
- 方法：亲自执行下列命令并检查退出码；逐文件阅读核心实现（文件与行号见 Findings / 复核表）。工作区存在大量与本变更无关的历史未提交改动，`git diff` 无法单独隔离本变更，故边界判断以文件内容与 mtime（本变更 spec 起始于 2026-11-28 09:41）为依据。

### Verdict

| 维度 | 判定 | 依据摘要 |
|---|---|---|
| Completeness | pass with notes | 提案 What 7 条与 `tasks.md` 1.1–4.5 均有对应实现与测试；`tasks.md` 4.4 仍未勾选（本轮已代为执行全栈回归，结果见 Evidence）；`device-ui-check` 因既有夹具缺口失败（V-08） |
| Correctness | pass | WAV 七步解析、账本原子预留/结算/恢复、输入上界与 `res_in_tokens` 联动、ack 状态机、`/speech` 一次合成、设备端第二道校验均与 `design.md §2–§3` 一致；287/287 + 15/15 测试通过 |
| Coherence（含 Coding Charter 与 Not-in-this-change） | pass with notes | Electron 壳 / `CONSUMER_TEST_DEVICE_IDS` / 买断版均未越界；无 `DEVLOG:` 残留；`providerHttp.ts` 与 `/speech` 的 catch 均为错误码转换而非静默吞错；DashScope 实际模型族与 DEC-3 文字不一致且未回写设计文档（V-07） |
| Reuse & Conformance | pass | 复用 `shanghaiDay`、`deviceAuthFor`+`requireBound`、`deviceGarments`、`redact`、`garmentGrid`/`enterGarmentTryon` 完整衣柜交接、`recommend()`/`nextBatch` 与 `ai_recommend` 埋点、`api.js` 抽出的 `prepareDeviceRequest`/`notifyDeviceAccessDenied`；Nginx 新 location 与既有 `/sl/api/` 写法一致 |
| **Overall** | **pass with notes** | 无 blocker / major；新增 2 条 minor（V-07、V-08）；上线前现场核验项见 pending live checks |

### Evidence（均在 `D:\Desktop\赛博换装\shanshang` 亲自执行）

| # | 命令 | 退出码 | 关键结果 | 日志 |
|---|---|---|---|---|
| 1 | `python scripts/manage.py typecheck` | 0 | 通过 | `D:\Desktop\赛博换装\shanshang\logs\typecheck-20261128-103640-213926.log` |
| 2 | `python scripts/manage.py test` | 0 | `# tests 287 / pass 287 / fail 0 / cancelled 0 / skipped 0 / todo 0` | `D:\Desktop\赛博换装\shanshang\logs\test-20261128-103651-666686.log` |
| 3 | `python scripts/manage.py voice-agent-check` | 0 | `# tests 15 / pass 15 / fail 0 / skipped 0`（含 V-01/V-02/V-03/V-05/V-06 专项与买断隔离构建用例） | `D:\Desktop\赛博换装\shanshang\logs\voice-agent-check-20261128-103719-508227.log` |
| 4 | `python scripts/manage.py security-frontend-check` | 0 | `# tests 17 / pass 17 / fail 0` | `D:\Desktop\赛博换装\shanshang\logs\security-frontend-check-20261128-103802-957143.log` |
| 5 | `python scripts/manage.py build admin device` | 0 | 两个应用均 `built` | `D:\Desktop\赛博换装\shanshang\logs\build-20261128-103807-598623.log` |
| 6 | `python scripts/manage.py ai-guard-check` | 0 | `[ai-guard] 全部通过`；`全部文本分块通过零泄露检查 · 18 个文件` 与 `· 60 个文件` | `D:\Desktop\赛博换装\shanshang\logs\ai-guard-check-20261128-103847-585103.log` |
| 7 | `python scripts/manage.py voice-ui-check` | 0 | `PASS 1920x1080: 7 turns; no snapshot upload; no page errors`；`PASS 1080x1920` 同上 | `D:\Desktop\赛博换装\shanshang\logs\voice-ui-check-20261128-103850-308139.log` |
| 8 | `PRODUCT_EDITION=buyout FRONTEND_OUT_DIR=D:\Desktop\赛博换装\shanshang\logs\verify-buyout-tmp DISABLE_OBFUSCATION=1 python scripts/manage.py build device` | 0 | 产物 32 个文件；项目语音标记（`VoiceAgentWidget`、`voiceSession`、`voice-agent-enabled`、`device/agent/turns`、`voice-mic`、`语音助手`、`正在聆听`、`shanshang:voice`、`voice-confirm`、`AGENT_BAD_RESPONSE`、`开始试穿「`）命中 0；供应商词（dashscope/bailian/aliyuncs/cosyvoice/paraformer/qwen）命中 0；宽泛词 `echoCancellation`/`createScriptProcessor` 仅命中既有 RTC 第三方 SDK chunk。检查后已删除 `D:\Desktop\赛博换装\shanshang\logs\verify-buyout-tmp` | `D:\Desktop\赛博换装\shanshang\logs\build-20261128-104122-752168.log` |
| 9a | `grep -rnE "audio: ?true" apps/device/src/views` | — | 0 命中；`tryonCamera.ts:165,180` 仍为 `audio: false`；唯一麦克风采集为 `voice/voiceSession.ts:78`（`video: false`） | — |
| 9b | 扫描 `apps/device` 的 `VITE_VOICE`，以及 `apps/device/src`、`index.html`、`vite.config.js` 的供应商关键词 | — | 均 0 命中 | — |
| 9c | `D:\Desktop\赛博换装\magicmirror-dual\electron\{main.cjs,camera-control.cjs}`、`package.json` | — | mtime 均为 2026-11-27（早于本变更），`version` 仍为 `1.0.8` | — |
| 9d | `CONSUMER_TEST_DEVICE_IDS` | — | `config.js:12-16` 解析独立于 `VOICE_AGENT_DEVICE_IDS`（`:17-21`）；`consumer/testAccess.ts` 无 voice/agent 引用（mtime 04:59，属 `security-monitor-hardening`）；`voiceAgentConfig.test.js:15,21` 断言 6/14/15 不开语音 | — |
| 9e | `grep -rn DEVLOG` 于 `apps/server/src`、`apps/device/src`、`packages/shared`、`scripts`、`deploy` | — | 0 命中 | — |
| 10 | `python scripts/manage.py device-ui-check` | 1 / 1 | 首次：脚本不自启 dev 服务，`ERR_CONNECTION_REFUSED`；随后 `python scripts/manage.py device --background` 起服务重跑：`Unexpected API call: device/consumer-catalog`（`scripts/ui-device-demo.mjs:132`），之后已 `python scripts/manage.py stop device`。判定为既有夹具缺口，非语音回归（见 V-08） | `D:\Desktop\赛博换装\shanshang\logs\device-ui-check-20261128-104424-178861.log`、`D:\Desktop\赛博换装\shanshang\logs\device-ui-check-20261128-104455-659119.log` |
| 11 | 截图抽查 `screens/confirmation-1080.png`、`screens/snapshot-confirm-1920.png` | — | 确认层“开始试穿「搭配 8」？”与快照确认层（未上传）可见，悬浮球不遮挡试穿 rail；`screens/` 共 16 张（8 状态 × 2 尺寸） | — |

**Pending live checks（本地无法验证，需上线前现场核验）**
- 真实带麦 USB 摄像头的声学表现（拾音、回声/尾音自激、300ms 尾音保护是否足够）及摄像头与麦克风 USB 并发带宽。
- Electron 1.0.8 真机 `AudioContext({ sampleRate: 16000 })` 可用性（代码已有回退重采样，`voiceSession.ts:86-87`）。
- Windows `ConsentStore\microphone` 与“设置 → 隐私和安全性 → 麦克风 → 允许桌面应用”逐台核验。
- 实网 `nginx -t` 与 reload（本地无 nginx，仅静态契约测试）；若经旧站转发需核对 `legacy-forward.conf`。
- 真实付费云模型（DashScope / OpenAI-compatible）端点、模型名、返回结构与价格表人工核对；本轮仅有假 `fetchImpl` 测试。

### Findings

| ID | Lens | Severity | 位置 | 场景 / 说明 | 建议 | Status |
|---|---|---|---|---|---|---|
| V-07 | coherence | minor | `apps/server/src/agent/providerHttp.ts:102-108,132-134,205-207` | DEC-3 写明 DashScope 生产实现为“Paraformer ASR + Qwen FC + CosyVoice TTS”，实现改为经 `multimodal-generation` 的 Qwen-ASR / Qwen-TTS（注释称 CosyVoice 仅 WebSocket）。DEC-3 允许实施时按官方文档核实，属有据偏离，但 `design.md §2.7` / DEC-3 未回写；运维若按设计文档填 Paraformer/CosyVoice 模型名，上线即 `AGENT_ASR_FAILED`/`AGENT_TTS_FAILED`。 | 在 `design.md` DEC-3/§2.7 与 `docs/05-项目状态/2026-11-28-语音智能体试点运维说明.md` 写明实际模型族与端点；开通时再按官方文档核实（本轮未联网核验）。 | open |
| V-08 | completeness | minor | `scripts/ui-device-demo.mjs:107-132`；`proposal.md` 设备前台第 2 条 verify | 提案 verify 要求 `device-ui-check` 回归通过，实测失败：脚本不自启 dev 服务，且 API mock 未覆盖 `device/consumer-catalog`（`apps/device/src/consumerApi.ts:42`，mtime 2026-11-26，早于本变更；脚本 mtime 2026-11-06）。失败与语音无关，但该 verify 子句当前无法满足，`tasks.md` 4.4 亦未勾选。 | 另起变更为 `ui-device-demo.mjs` 补 `device/consumer-catalog` mock（可顺带自启/复用 dev 服务）后重跑；或由用户确认本次豁免该子句。 | open |

### Round 0 复核（最终代码）

| ID | 复核证据 | 结论 |
|---|---|---|
| V-01 | `apps/device/src/views/browse.js:231-243` `enterGarmentTryon` 传 `warmup.take()`、`wardrobe`、`sequence`；`:245-258` `enterHomeTryon` 传第 5 参 `wardrobe`；`registerBrowseControl.enter` 走 `open()` 同一路径（`:309-312`）；“browse受控入口…移出和清空可执行”用例与 `voice-ui-check` 移出/清空截图通过 | confirmed closed |
| V-02 | `packages/shared/viteObfuscator.mjs:56-58` 新增 `VOICE_VENDOR_RE` 并入 `FORBIDDEN_CONTENT_RE`，混淆前门禁生效；`scripts/ai-guard-assets-check.mjs:61-75` `checkAllTextChunks` 遍历全部文本产物；负例 `scripts/voice-agent.test.mjs:425-447` 通过 | confirmed closed |
| V-03 | 服务端 `agent/tools.ts` 与设备端 `voice/agentTools.ts` 均为 `/^[a-z][a-z0-9_]{0,31}$/`；“V-03 25/32字符键”用例通过 | confirmed closed |
| V-04 | `routes/deviceAgent.ts:199-201` 以 200 字最坏转写估算上界后预留；`agent/budget.ts:91-92` `in_tokens=max(1500, upperBound)`，条件 UPDATE（`:113-118`）要求全指标 ≤ 上限；进入 `chat` 前再断言 `estimate ≤ res_in_tokens`（`deviceAgent.ts:127`）；实际超预留写 `exhausted_at`（`budget.ts:153-155`）；`voiceAgentBudget.test.js:56` “输入上界1501不能用剩余1500”通过 | confirmed closed |
| V-05 | `routes/deviceAgent.ts:213-217` `null → completed` 仅允许 `recommend_garments`；`confirmed_pending → rejected` 仅 `USER_CANCELLED/CONFIRM_TIMEOUT`；“V-05推荐直接completed”用例通过 | confirmed closed |
| V-06 | 本轮亲自以 `PRODUCT_EDITION=buyout` + 隔离 `FRONTEND_OUT_DIR` 构建并扫描（Evidence #8）；`main.js:67`、`browse.js:309`、`tryon.js:602`、`recommend.js:167`、`deviceSettings.ts:111` 均以 `VITE_PRODUCT_EDITION` 编译期剔除 | confirmed closed |
| L-01 | `main.js:61-84` 统一创建/更新/销毁（开关、`enabled`、`exhaustedDay` 跨日、`voiceOwner` 身份、隐藏、`pagehide`、解绑 `:328`）；`isVoiceActive()` 纳入 `sync.busy()`（`:121`）与 `goIdle()`（`:159`），语音忙时派发 `shanshang:navigation` 中止拉取（`:142-147`）；`api.js:15-28` 抽出 Bearer 准备层，`request()` 语义保持；`agentApi.ts:296-305` 处理 `403 DEVICE_NOT_BOUND` 与 503 | confirmed landed |
| L-02 | `tryon.js:317-320` `present()` 仍在 `running && remoteReady` 时 `billing.open()`；受控入口 `:602-615` 不改手点路径；`recommend.js:91-114` 省略场合/感觉按“不限”解析完整对象；`snapshot.js:339-340` 区分 `canSnapshot` 与 `isBusy`，`openConfirmation`（`:261-266`）只开确认层 | confirmed landed |
| L-03 | `budget.ts:3` 复用 `shanghaiDay`；`gate.ts:14` E 组正则（`classifyPath` 先剥离查询串）；`app.js:91,101,125,128` 关闭时 `closeController.abort()`，`runTurn` 与 `/speech` 监听 `closeSignal`；`deploy/nginx/shanshang.conf:57-82` 显式声明全量代理指令且位于 `/sl/api/`（`:85`）之前 | confirmed landed |

### Notes（非缺陷）
- `routes/deviceAgent.ts:251` 与 `agent/providerHttp.ts` 的 catch 均把异常转换为契约错误码并释放 TTS 预留或记日志，属 Charter 允许的“转换为调用方要求的错误类型”，不是静默吞错。
- `rejected` 轮次（工具被拒并下发兜底话术）在 `budget.ts:161` 释放 TTS 预留，`done.speech=false`，兜底话术只显示字幕不播报，与 `design.md §2.4` 前置 `state='done'` 一致。
- Nginx 新 location 与上游都会设置 `X-Content-Type-Options` / `X-Frame-Options`（同值重复），与既有 `/sl/api/` 写法一致，未列为缺陷。
