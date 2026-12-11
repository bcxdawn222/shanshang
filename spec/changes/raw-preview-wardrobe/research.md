# 现状与证据

日期：2026-11-16。只读代码核对和现场视频核对，不是独立审计，未修改业务实现。

## 已证实的现有流程

| 事实 | 代码来源 |
| --- | --- |
| 首页普通男女童装进入目录；热门、推荐、角色、轮盘各自有不同页面，不能视为一种页面 | D:\Desktop\赛博换装\shanshang\apps\device\src\views\home.js |
| 分类目录只拉清单、绘制筛选和图片，不持有摄像头；品牌列表竖排在侧边；服饰整卡点击直接进入试穿 | D:\Desktop\赛博换装\shanshang\apps\device\src\views\browse.js |
| 目录会预载SDK代码，不申请密钥或启动生成；清单有60秒缓存 | D:\Desktop\赛博换装\shanshang\apps\device\src\views\browse.js；D:\Desktop\赛博换装\shanshang\apps\device\src\garments.js |
| 页面切换先cleanup、再清空根节点和绘制下一页；现有试穿cleanup会关闭相机 | D:\Desktop\赛博换装\shanshang\apps\device\src\router.js；D:\Desktop\赛博换装\shanshang\apps\device\src\views\tryon.js |
| 普通试穿connect等待旧SDK清理，再并行准备凭证和相机；相机首帧后显示camera-ready，远端首帧后才隐藏原始视频 | D:\Desktop\赛博换装\shanshang\apps\device\src\views\tryon.js |
| 相机由试穿页持有，SDK使用复制轨道；结束生成可留原始预览，离开试穿页则dispose；采集请求已有串行和迟到释放 | D:\Desktop\赛博换装\shanshang\apps\device\src\views\tryonCamera.ts；D:\Desktop\赛博换装\shanshang\apps\device\src\views\xmaxSession.ts |
| 试穿页背景与原始首帧前的遮罩是白或浅灰；切到已生成状态才隐藏原始层 | D:\Desktop\赛博换装\shanshang\apps\device\src\views\tryon.css |
| 右侧rail渲染本次传入的所有服饰，不是用户选择的六件试衣柜 | D:\Desktop\赛博换装\shanshang\apps\device\src\views\tryon.js |
| 本轮计时固定60秒；试穿页仍有时长设置按钮，其选项只有1分钟 | D:\Desktop\赛博换装\shanshang\apps\device\src\views\tryonLimit.ts |
| 独立取景按钮使用ScanLine图标，与扫码领券不是同一入口；只改变显示比例，不改变采集分辨率 | D:\Desktop\赛博换装\shanshang\apps\device\src\views\tryonFraming.ts |
| 领券会截取远端生成视频，先确认再保存，不应替换为原始摄像头 | D:\Desktop\赛博换装\shanshang\apps\device\src\views\snapshot.js |

目录和试穿间反复切换会触发当前相机释放与重新申请，符合视频所示“选好衣服之后才等待摄像头”的路径；这能解释部分空白等待，不证明所有停顿都来自这一处。

代码定位先使用了父目录现有CodeGraph。查询命中了主项目清单，也混入买断副本通用类型，未回答相机路径；没有把副本结果当主项目实现。后续读取上表具体文件。未建立新索引。

## 视频所能支持的内容

视频104.68秒，720×1280，约30fps，含AAC音轨。已在本机提取16kHz单声道音频、每4秒截图和small模型中文转写。

- 0–56秒主要是目录与筛选操作；用户口述要求品牌区放上方或点击展开。
- 约60秒抽帧可见白底“正在启动摄像头”状态；64秒抽帧已显示人像。4秒抽帧间隔不能当精确启动耗时。
- 约76–104秒展示另一界面及选衣动作，口述作为流畅参考；不是同一设备、网络、模型、输入条件的性能基准。
- 视频中的人像既可能是原始预览也可能是生成输出，单凭画面不能断言每段云生成是否成功。

来源及转写不确定项见D:\Desktop\赛博换装\shanshang\discuss\video-review\c95d38846137978386e6e5056a077909\requirements.md。

## 本次服务器只读结果

执行D:\Desktop\赛博换装\shanshang\scripts\inspect_device_performance.py，日志D:\Desktop\赛博换装\shanshang\logs\device-performance-20261116-234621.log。

- 线上静态版本仍为20261113-061908-home-settings-only，没有被本轮改动替换。
- 设备“公司”id6本次收到新鲜心跳，最新状态是idle，采集、发送、解码、渲染均无当前样本；不再沿用11月13日“过期”的判断，也不能据idle判定换装正常。
- 最近保留异常是角色场景：采集约26.18fps、发送26fps、render约10.99fps、decode统计0、双向网络Excellent、丢包0。它不是本次普通试衣录屏的对齐样本，不能用来确诊普通试衣卡顿；需核对该SDK统计字段的含义及同一时刻的实际画面。

## 拟验证的判断，不是已完成结论

1. 在普通选衣工作区提前取得并持续持有同一原始流，有望消除内部切页重新开相机的等待；首次驱动和权限等待仍存在。
2. 直接用video呈现本地流、不增加逐帧canvas/人脸算法，可避免额外前端图像处理开销；不会自动提高云推理或远端解码速度。
3. 界面收敛与6件选择可降低页面复杂度；没有实际长列表、触摸滚动和广告机对照前，不称“必须流畅”已验收。

## 沿用的历史记录

- D:\Desktop\赛博换装\shanshang\discuss\shanshang-device-experience-refresh\proposal.md：历史批准的参考图、诊断、录像范围，不挪作本次新工作区的批准。
- D:\Desktop\赛博换装\shanshang\discuss\device-settings-startup-20261113\verify.md：上次首页工具栏、设置与启动更新的真实发布证据；人脸方框、现场卡顿仍未验收。
- D:\Desktop\赛博换装\shanshang\spec\changes\role-switch-folder-upload：旧规格全部原位保留，没有重写既有勾选或批准。
