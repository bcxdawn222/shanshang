# Research: body-posture-sizing

调研日期：2026-11-30。素材来自本次 tri-agent 双独立调研：
- Grok 外部开源、协议与精度实查：[out-grok-research.md](file:///C:/Users/22812/AppData/Local/Temp/tri/20261130-0720/out-grok-research.md)
- Claude 本仓现状审计与架构分析：[out-claude-plan.md](file:///C:/Users/22812/AppData/Local/Temp/tri/20261130-0720/out-claude-plan.md)

## Practices & Evidence

1. **开源全景与商用红线（2026-11-30 GitHub API 与 LICENSE 实查）**：
   - GitHub 无可直接商用、开箱即用的「USB RGB 摄像头 → 品牌尺码」整包项目。可用底座是 MediaPipe（`google-ai-edge/mediapipe`，37954★，Apache-2.0，2026-11 活跃）与 ANSUR II 公开人体测量数据集（美陆军 4082 男 + 1986 女、93 项毫米测量，美国国防部 Unlimited Public Release，可商用拟合统计回归先验）。
   - MediaPipe Pose Landmarker 官方基准：lite PDJ@0.05 = 87.0、full = 91.8、heavy = 94.2；Pixel 3 CPU 帧率 lite ≈44 fps、full ≈18 fps、heavy ≈4 fps。预览可用 lite 或 full，静态抓拍合并多帧可用 full。
   - **商用禁区**：SMPL / SMPL-X / SMPLify-X / STAR / SHAPY / 4D-Humans / OSX（马普所非商用研究许可，且 Meshcapade 已于 2026-04-18 关站）；Ultralytics YOLO Pose（AGPL-3.0 强传染）；Meta Sapiens 与 BodyM 数据集（CC-BY-NC-4.0）；PyMAF-X（清华 NC）；batesposture（PolyForm NC）；EasyMocap（需登记且依赖 SMPL）；CameraHMR（无 LICENSE）。
2. **单目 RGB 物理边界与行业成熟做法**：
   - 单目 RGB 存在尺度模糊：SHAPY 在野外测试集 HBW 的 MAE 仍为身高 5.1 cm、胸 6.5 cm、腰 6.9 cm、臀 5.7 cm。
   - 衣物厚度显著放大轮廓误差：Size Stream SOC（2025，3DBODY.TECH）报告专业 3D 扫描在宽松衣物下精度退化 44%–48%，经衣物补偿后男性样本降到约 10%。商场外套松量通常 10–20 cm。
   - 3DLOOK、UNIQLO MySize CAMERA、Size Stream、Bold Metrics 均组合「视觉特征 + 身高/体重统计先验 + 衣着厚薄降权 + 软打分尺码与置信度」，不承诺纯视觉厘米真值。
3. **本仓现状诊断（已读代码核实）**：
   - 现有量体入口 `openSizing` 已于 2026-11-07 从设备首页撤下，从未做真人软尺对照（`docs/06-使用说明/体型尺码与顾客付费功能说明.md:10,30-32`）。
   - 现有 `sizing.ts` / `bodySizing.ts` / `bodyPose.worker.ts` 存在 4 类缺陷：① 强依赖手输身高 + 正侧面各站稳 5 秒且无引导框/骨骼叠加；② 单帧 2D 掩码固定比例切片（0.35/0.75/1.0）+ 无厚度补偿 + 无透视标定 + `pose_landmarker_lite` CPU `IMAGE` 模式；③ `matchSize` 要求四维同时落入同一行闭区间，跨码或行间空隙直接返回空；④ 无下装品类、无性别/版型/成衣尺寸支持、无商家尺码表管理、零体型特征输出。
   - 设备外壳 `magicmirror-dual`（Electron 37，v1.0.8）与 `apps/android`（WebView）共用 `https://ntylxxgc.top/mc/`，且 `apps/device/public/head-runtime/` 已本地托管 MediaPipe WASM 运行时与模型，无需改外壳或走外网 CDN。

## Constraints

- 广告机无独立 GPU，后端为 2C2G 无 GPU Node.js + SQLite，视觉推理必须全部留在设备浏览器 WebWorker，严禁在服务端跑视觉。
- 国内广告机不能依赖 Google CDN，新增模型文件（如 `pose_landmarker_full.task`）必须同源本地托管并走 gzip 静态分发。
- 隐私底线：原始图像帧与具体围度值严禁离机上传或落盘（含 `localStorage` 与 `diagnosticQueue.ts`）。
- 向前兼容：已有 `size_chart` / `size_chart_row` / `garment.size_chart_id` 数据与现有 206+ 自动化测试不得被破坏；上线默认关闭新功能开关，按单台设备灰度开放。

## Decided

- DEC-1（user, Q1）：定位为升级闪裳Live广告机体型尺码功能，对外只承诺带置信度的推荐衣码和穿搭体型参考，不承诺厘米级精确量体。
- DEC-2（user, Q2）：零加硬件，基于现有普通 RGB 摄像头在浏览器端升级 MediaPipe 链路，支持可选地面站位贴一次性机位标定，天然兼容 Windows 与 Android 广告机。
- DEC-3（user, Q3）：体态识别聚焦穿搭体型特征（肩型、腰臀比、上下身比、H/X/A/O/V 身形分类及版型/选款建议），不做健康/医疗体态诊断。
- DEC-4（user, Q4）：固定机位标定自动估身高并允许一键微调，配合 2–3 步触屏快捷点选性别、体重档位与当前衣着厚薄，全程免键盘打字。
- DEC-5（user, Q5）：默认单正面 1–2 秒多帧（如 8–12 帧中位数）抓拍直接出尺码与体型结果，画面叠加站位框与骨骼引导，并保留可选转身补拍侧面按钮以提升置信度。
- DEC-6（user, Q6）：首期覆盖成人男女上衣、外套、连衣裙并补齐裤装、半身裙品类；暂不对儿童做视觉量体，童装仅支持手选身高查表。
- DEC-7（user, Q7）：同时支持净体身体尺码表（`body`）与成衣平铺尺码表（`garment`）加版型松量换算；未关联品牌尺码表时明确提示暂不给确定码，不以通用表冒充品牌尺码。
- DEC-8（user, Q8）：平台总后台管理全部品牌尺码表；同时开放商家分后台维护和关联自己品牌的尺码表，服务端按登录商家 `account.id` / `brand_name` 强制隔离校验。
- DEC-9（user, Q9）：在设备首页恢复「体型尺码」独立入口并受总后台单台设备开关控制；测完后展示推荐码与体型标签，推荐适配款式并支持一键跳转试穿，且在试穿页带出当前会话的推荐码提示。
- DEC-10（user, Q10）：在设备维护设置（已受维护 PIN 保护）内提供傻瓜式标定向导：店员输入已知身高并在地贴处站立 2 秒自动保存单机标定参数；未标定设备自动降级为触屏快选身高档位，不阻断使用。
- DEC-11（user, Q11）：人体图像与具体围度绝不上传不落盘，仅在当前顾客会话内存保留且待机/离开超时自动清空；服务端仅上报完全匿名的汇总埋点（设备、品类、推荐码、置信度、体型分类、是否人工微调等）供后台看门店尺码需求分布。
- DEC-12（user, Q12）：共创款与买断款都包含该能力，上线默认关闭（`device.sizing_enabled = 0`），通过总后台单台设备开关先在测试机灰度开放，完成实机与 30–50 人真人软尺+试穿对照达标后再对门店开放。
- DEC-13（auto, reversible）：MediaPipe 模型优先本地托管 `pose_landmarker_full.task` 用于抓拍，预览/弱机超时或加载失败时自动回退现有 `pose_landmarker_lite.task`，避免老旧广告机卡死。
- DEC-14（auto, reversible）：融合估算采用「公开 ANSUR II 身高/体重/性别线性回归先验 + 视觉局部极值切片轮廓校正」的加权融合，衣物越厚（常规/厚外套）视觉轮廓不确定度 σ 越大、统计先验权重越高，输出置信度自动降档（高/中/低）。

## Open [TBD]

（无 — 全部关键决策已在 `/grill-me` 12 轮访谈中由用户逐项确认，剩余纯工程实现默认值已记入 `## Decided`。）
