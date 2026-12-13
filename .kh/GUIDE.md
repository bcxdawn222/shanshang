# kamioj-harness 日常使用说明（shanshang）

> 由 kamioj-harness 0.4.1 生成，升级时会重新生成。这份是给人看的；agent 读的是 `AGENTS.md` 和 `.agents/skills/`。

## 平时怎么用

直接用中文说需求就行。每个不是三两下就能改完的任务，agent 都会先读 `kh-start`（开工），由它挑一份「做法」照着走，并用一句话告诉你走的是哪份。你不用记技能名；想知道有哪些做法、该用哪个，说「kh 里该用哪个」（`kh-map`，地图）。下面这些说法最好用：

| 你想做什么 | 可以这样说 | 走的做法或技能 |
|---|---|---|
| 离开一阵回来，想知道进展 | 「汇报一下」「我回来了」 | kh-start → kh-ketchup |
| 嫌慢、想换更快的做法 | 「太慢了」「能提速吗」（不说它也会在同类操作第三次时停下来先造工具） | kh-start |
| 做新需求、对接别的系统 | 「有方案吗？先别写代码」 | 做法 feature |
| 同一个改动要改很多处 | 「把所有 X 改成 Y」（先造工具一次改完，不逐处手改） | 做法 mechanical-change |
| 换库、换框架 | 「把 MySQL 换成 PostgreSQL」（先划范围、跑转换工具，再处理残余） | 做法 migration |
| 活多，想同时开几路 | 「拆成几路并行做」 | 做法 parallel-work |
| 推送、长任务收尾 | 「推一下」「接着上次做」 | 做法 shipping / session-pickup |
| 门禁变红 | 「lint 红了，看一下」（先用修复器，残余才手改） | 做法 gate-red |
| 验收 | 「真的好了吗？验证一下」「证据呢」 | 原则 prove-it-works，项目的验证技能 |
| 性能数据 | 「快了多少？压一下」 | 做法 perf-issue，kh-perf |
| 看不懂的老代码 | 「这块为什么这么写」 | 做法 investigation，kh-why |
| 立规矩、同一个错第二次出现 | 「以后都要……」「这个错又犯了」 | kh-rule |
| 只能在网页上操作的系统 | 「查一下线上日志」「提个 DBA 工单」（第一次需要你授权，并提供登录状态或账号） | kh-protocol |
| 让验证流程真能用、或检查它还准不准 | 「把验证技能做实」「验证技能还准吗」（会真的启动应用跑一遍） | kh-verify |
| 方案拿不准 | 「这个方案可行吗？写个小代码试试」（先跑一个一次性的小实验，用结果说话） | 做法 prototype |
| 换技术栈、重写，行为不能变 | 「新旧对比一下」（同一份功能地图在新旧两版各跑一遍逐项对比） | kh-old-vs-new |
| 改了技能想知道有没有用 | 「新旧技能对比一下」（盲测） | kh-skill-test |
| 子代理太贵或太弱 | 「切到省钱」「切到宽裕」「配置模型」 | kh-models |
| 让 agent 记住你个人的习惯 | 「按我的习惯生成一个技能」（放进项目给团队用，或存在你自己电脑上，由你选） | kh-my-style |
| 画图 | 「画一张分层架构图」「这个流程画个图」「文档里的图太丑了，重画」（画完会检查字号、遮挡、线穿字，看过 PNG 再给你） | kh-diagram |
| 状态流转会不会出错 | 「画一下状态图，看哪里会出错」 | kh-state-diagram |
| 关键规则要严格保证 | 「证明这个规则不会被打破」 | kh-prove-rules |
| 复盘这次会话 | 「复盘一下」（只在你点名时运行） | kh-review |
| 升级 kit | 「用 kh 升级这个项目」 | kh-init |

## 这个项目自己的技能

- `shanshang-build`：How to build, test, push, and release shanshang: local commands, which checks must pass before pushing, where CI is, whe
- `shanshang-frontend`：How to write the shanshang frontend (Vue / TypeScript): where pages and components go, naming, UI library, state managem
- `shanshang-verify`：How to run shanshang like a user and leave evidence: environment, credentials, start and doctor through scripts/dev/veri

其中还标着 [CONFIRM] 或 [TODO] 的地方，第一次用到时 agent 会补完整，补完它会告诉你。

## 门禁（lint）

- 推送前跑：`python scripts/check-lint.py --ci`
- 只跑某一条规则：`python scripts/lint/lintctl.py run <规则名>`
- 已启用的规则：`agent_docs`、`conflict_markers`、`debug_output`、`env_files`、`file_size`、`kit_sync`、`mechanical_tool`、`skill_descriptions`、`skill_refs`、`verify_map`
- 存量问题已经冻结进基线：新增的问题马上报红，存量只能减少。
- 修掉一批存量后，运行 `python scripts/check-lint.py --save` 收紧基线，再把基线文件一起提交。
- 所有规则说明：`.kh/LINT-CATALOG.md`

## 文件放哪

- 一次性的脚本、日志、截图：放 `.kh/tmp/`，不进 git。
- 以后还会用的验证脚本：整理进项目，并登记到 `shanshang-verify`。
- 启动、自检、停止应用：`python scripts/dev/verify.py up | doctor | down`（服务和检查写在 `scripts/verify/control.json`；
  `down` 只停它自己启动的进程）。验证证据在 `.kh/tmp/evidence/`。

## 几个提问习惯

- 说目标，再加一个能判断成败的检查：「订单列表加按客户筛选，用 ACME 筛出来只剩它的单子就算好」。
  不用告诉它用哪个技能。

## 几个好习惯

- agent 说"做完了"时，问一句"证据呢"。它应该给出跑过的命令和真实结果，而不是"应该没问题"。
- 同一个错第二次出现，就说"以后都要……"。它会用 kh-rule 把规则写进技能或变成检查，而不是只记在这次对话里。
- 可撤销的事和对外操作 agent 直接做；只有强推共享分支、部署、删数据、给客户发消息之前会先问你。

## 完整指南

上面是日常用的速查。完整的十页指南在这个项目的 `.kh/guide/`，按顺序读第一遍，之后每页都能单独看：

1. `01-setup.md` 安装 kh：接入、选模型、验证技能、控制成本、第一个任务。
2. `02-kh-start.md` 通过 `kh-start` 路由任务：给它目标和检查方式，看它挑做法。
3. `03-understand.md` 先弄懂代码：只读调查，`/kh-how`、`/kh-why`、`/kh-teach`、`/kh-recall`。
4. `04-design.md` 设计改动：`/kh-architect`、`/kh-arena`、`/kh-swarm`、`/kh-interrogate`、原型和计划。
5. `05-build-and-clean.md` 构建与清理：各份构建做法、`/kh-tdd`、`/kh-unslop`、`/kh-no-comments`。
6. `06-verify-and-ship.md` 验证与交付：验证技能、形式化验证、`/kh-perf`、开 PR、盯到合并。
7. `07-overnight.md` 无人值守：先挣得信任、过夜约定、决策日志、一队 PR 与并行项目、自动化。
8. `08-principles.md` 用原则的名字掌舵：26 条原则。
9. `09-make-it-yours.md` 做成你自己的：`/kh-my-style`、`/kh-review`、`/kh-rule`、盲测技能改动。
10. `10-recipes-and-pitfalls.md` 配方与坑：可以照抄的提示和要躲开的错误。

只记一件事的话：给 agent 一个目标和一个检查它的办法，用你自己的话说。比如：

> 导出在重试到一半时会写出重复的行。先复现，再修，再验证。

不用点名做法或列技能。「先复现」加一个能检验的结果，就是 `kh-start` 路由所需要的全部信号。它会匹配 bug-fix 做法，把步骤抄进待办清单，在每一步需要时调用对应的技能。

卡住了、不知道该用哪个技能时，说 `/kh-map` 加你的问题。
