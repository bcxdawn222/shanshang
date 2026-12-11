# 主智能体本地检查记录

日期：2026-11-17。不是独立审计，未发布本项修改。

## 原版与候选保存

- 留存源码及相关记录22项，逐项回读一致：D:\Desktop\赛博换装\shanshang\deploy\out\rejected-ui-candidate-20261117-021134.zip；日志D:\Desktop\赛博换装\shanshang\logs\ui-candidate-backup-20261117-021134.log。
- 手工恢复本次涉及的原版文件，没有git reset/checkout，没有覆盖其他历史未提交工作。旧副本作为参考，补齐已上线的11月13日凭证并行修改。
- 重建基准D:\Desktop\赛博换装\shanshang\logs\build-20261117-021742-851544.log，30个构建文件集合及SHA256与D:\Desktop\赛博换装\shanshang\deploy\out\device-20261113-061908-home-settings-only.tar.gz完全一致，差异0。不是仅以肉眼相似宣称恢复原版。
- 被否定的四个新布局模块已退出活动源码，副本留在上述ZIP；没有在分栏版本上叠加本项。

## 先失败后修正

新增专门用例先检出旧版额外衣型分组：D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-023102-884220.log。

只修改分类页及对应样式后通过：D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-023231-159120.log。覆盖1080×1920、390×844，两个分组及七个按钮严格断言、默认收起、反复展开/收起、Logo图片实际解码、选择品牌、六个分类真实过滤、衣服图片节点不重建、右侧内容宽度不变、无横向溢出，无相机或生成请求。

类型检查通过：D:\Desktop\赛博换装\shanshang\logs\typecheck-20261117-023234-954828.log。

构建检查通过：D:\Desktop\赛博换装\shanshang\logs\build-20261117-023654-191640.log。只构建本地，没有运行发布或修改生产配置。

## 实际网页查看

使用浏览器打开实际页面，依次点击首页、男装、全部品牌；不是只阅读代码。实际服装资料由服务器只读SELECT取得，图片以GET读取，任何注册/统计只在本地预览返回，临时密钥端点固定拒绝云生成。没有新增生产设备、修改生产账户或触发收费。

实际网页操作与图片尺寸对照：D:\Desktop\赛博换装\shanshang\logs\original-browser-20261117-023651-210092.log。原版和小改的首张图片均为253.328125×337.765625，完全一致。Logo资料数量实查为0；缺失状态明确显示，没有拿其他图冒充。展开/收起和真实网页未处理异常检查通过。

已实际查看的截图：D:\Desktop\赛博换装\shanshang\logs\original-live\collapsed-real.png；D:\Desktop\赛博换装\shanshang\logs\original-live\expanded-real.png。测试Logo分支使用测试图，不能当成实际商家已有Logo。

本地预览地址：http://127.0.0.1:18320/preview；原版对照以original=1保留。为用户边看边改而保留预览服务，不再把本地修改自动发到线上。

当前保留的本地服务：只读预览PID423752、Vite源码热更新PID432880、独立浏览器PID419040。它们是应用户要求保留的可操作预览，不是现场广告机连接；均可经项目停止入口按对应动作和PID关闭。

## 新视频

D:\wx\Documents\xwechat_files\wxid_6ecmfwcn1rg911_d17b\msg\video\2026-11\2f8a6cc8d9249aa85dbe4c999c4496d2.mp4已在本机提取音频和65张关键帧，时长257.38秒，已查看画面。音频采样峰值与RMS均为0，确属静音，未编造语音转写。主要画面是对先前线框图的指点，需求再由本轮明确截图和原话收敛。

证据目录D:\Desktop\赛博换装\shanshang\discuss\video-review\2f8a6cc8d9249aa85dbe4c999c4496d2；日志D:\Desktop\赛博换装\shanshang\logs\video-review-20261117-014950.log。没有将视频或音频上传到外部服务。

## 2026-11-17 追加图片需求的主智能体自检

用户明确批准补齐图片要求后上线。本段记录与上方早期预览阶段分开保留。全程由主智能体执行，独立审计未运行。

先写临时校验，检出原版缺少加入试衣柜动作，退出1。证据为D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-030444-776563.log。新增六件选择、相机交接和入口迁移后通过。

一次新增计时断言在恰好1000毫秒时读取仍为01:00，原因是既有250毫秒刷新和向上取整，最后一轮刷新可能落在满一秒前。将测试推进到1300毫秒后断言00:59，保留业务计时实现。失败保留于D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-031102-382146.log。

### 最终构建产物的隔离检查

- 五尺寸1080×1920、1440×900、768×1024、390×844、320×740通过。选衣提前准备不申请生成凭证，点图交接同一视频和相机，六件可见可触摸，满柜不覆盖，返回保留并可移除，首帧前保持01:00，换衣不重置剩余时间，结束恢复原始流，退出释放。1080使用浏览器真实getUserMedia接口及虚拟设备。另测隐藏/恢复、权限拒绝、迟到相机释放。日志D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-031843-806394.log，退出0。生成接口使用隔离模拟。
- 品牌/分类、真实筛选、Logo解码、反复折叠时图片节点和宽度不变、长名称24品牌/24商品及空态通过。日志D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-031858-094058.log，退出0。
- 九入口、十二星座、连续轮盘、每日建议和滚动后返回五尺寸通过。日志D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-031902-868478.log，退出0。
- 六种参考图读取和缓存分支通过。日志D:\Desktop\赛博换装\shanshang\logs\tryon-reference-check-20261117-031455-761973.log，退出0。包含独立参考读取失败不会改传展示图片。
- 实际商品本地网页逐处核对、展开/收起和图片大小对照通过。日志D:\Desktop\赛博换装\shanshang\logs\original-browser-20261117-031317-942012.log。服装图片仍为253.328125×337.765625，实际Logo数量0。
- 设置内Wi-Fi扫描、连接、失败、超时和离页，关机确认/取消/失败、后台与返回通过。日志D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-031215-840265.log及D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-031215-835224.log，均退出0。客户端网络和关机接口使用模拟，未实际切网或关机。
- 真实SDK本地媒体适配通过，56帧约20.25fps，同一复制轨道、原始流存活、关闭释放正确。日志D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-030929-798365.log，退出0。所有外部RTC日志请求拦截，未连接生成服务，该帧率仅代表本机虚拟媒体适配。
- 诊断默认关闭、开启后最新样本和离页迟到丢弃通过。日志D:\Desktop\赛博换装\shanshang\logs\identity-check-20261117-031321-953208.log，退出0。

结构、长内容、空态和可见文案截图见D:\Desktop\赛博换装\shanshang\spec\changes\original-brand-category\screens.md。未恢复旧分栏工作区。原型中六件侧栏通过通用服饰网格复用，照片按钮和立即试穿进入同一已选流程。

### 仍需现场核验

品牌Logo缺少真实素材。广告机真人人脸方框、身份保真、云端生成速度和新衣实际内容变化均未以本机检查代替验收。冷启动仍受摄像头授权、驱动和网络影响。正常启动提示已移除，真实权限、硬件和服务错误仍显示。

## 2026-11-17 正式发布与交付

最终类型检查通过，日志D:\Desktop\赛博换装\shanshang\logs\typecheck-20261117-032556-138459.log。最终构建通过，日志D:\Desktop\赛博换装\shanshang\logs\build-20261117-032137-216472.log。构建后重新运行五尺寸相机和试衣柜、品牌及压力用例，退出0，日志D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-032216-513029.log与D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-032228-948804.log。

发布脚本离线回归首次失败于旧网络替身缺少HTTP响应头，以及新预检使原有故障注入发生在上传前。补齐测试响应头，将发布后故障准确注入到切换后，另加上传前网络失败禁止发布的断言。实际脚本检查保持严格。12项离线回归通过，失败和最终成功均保留于D:\Desktop\赛博换装\shanshang\logs\test-deploy-admin.log，最终退出0。

通过D:\Desktop\赛博换装\shanshang\scripts\deploy_admin.py发布设备静态前端，目标版本20261117-032415-picture-wardrobe。发布日志D:\Desktop\赛博换装\shanshang\logs\deploy-device-20261117-032415-picture-wardrobe.log，退出0。发布包D:\Desktop\赛博换装\shanshang\deploy\out\device-20261117-032415-picture-wardrobe.tar.gz，SHA256为ca464d2a11f6508a9727ed8176faf59755e0f3afd5e5e146186bb812d2c8fa7e。旧版目录继续保留。

只读核验通过，设备30资源和后台97资源的文件集合及SHA256完全一致，公网104个HTML/JS/CSS均通过。服务工作目录为/opt/shanshang/releases/20261110-045125-device-sync/apps/server，数据库完整性、外键、014/015/016及录像转换和未知领取令牌404路径通过。日志D:\Desktop\赛博换装\shanshang\logs\device-release-check-20261117-032442.log，退出0。未请求生成密钥或产生付费试穿。

正式HTTPS证书和首页、JS、CSS经过本机绑定正常出口的curl核对，资源与最终构建SHA256相同。日志D:\Desktop\赛博换装\shanshang\logs\picture-release-https-20261117.log及D:\Desktop\赛博换装\shanshang\logs\picture-release-https-assets-20261117.log。TLS校验正常启用。

发布前后服务PID均195667，环境文件与Nginx配置SHA256相同，后台和后端目录逐文件比较差异0。证据D:\Desktop\赛博换装\shanshang\logs\picture-release-before-20261117.log及D:\Desktop\赛博换装\shanshang\logs\picture-release-after-20261117.log。通用核验输出configUnchanged为false，表示未使用其backup-version选项；配置一致性已由这两份前后哈希单独证明。Nginx语法检查通过，日志沿用已有重复text/html MIME警告。

本轮两份临时UI校验脚本和对应管理分支已按用户要求清理。日志、截图、既有回归和预览入口保留。本地预览服务继续用于用户查看，线上设备需要刷新页面载入新版。

## 2026-11-17 分类Logo与女装启动后续修复

本轮仍由主智能体执行。两段新视频已在本机提取关键帧、音频及本地small模型转写，核对结果分别位于D:\Desktop\赛博换装\shanshang\discuss\video-review\f9040999dc5cb8fd5e28eeca38392854\requirements.md和D:\Desktop\赛博换装\shanshang\discuss\video-review\e9ffa06a2275140d5bb6dba66dc787de\requirements.md。

### 需求纠正

最初将分类折叠解释为全部分类入口，在本地生成了错误候选。用户用截图和两条文字明确纠正后，已恢复原六分类并将每个分类接入右侧原品牌Logo折叠。该错误候选退出发布流程，最新构建采用纠正后的源码。

当前点击同一分类只改变Logo区域显隐，服装图片节点和宽高保持；切换分类正常筛选并更新标题。原版与当前真实商品图片宽高均253.328125×337.765625。实际网页及真实女装图已查看，日志D:\Desktop\赛博换装\shanshang\logs\original-browser-20261117-040611-809103.log，退出0。

### 取得的错误和实际代码行为

设备6的实际错误为CAMERA_START_TIMEOUT、AbortError、camera_capture。证据D:\Desktop\赛博换装\shanshang\logs\device-performance-20261117-034405.log，数据来自只读性能表和固定字段的应用日志。硬件超时的完整触发条件仍需现场复核。

修复前分别复现了失败状态点击其他服饰被忽略、RTC关闭挂起时复制轨道保持live、模拟设备尚在释放期时立即默认重试再次失败。三个失败记录分别为D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-034742-033992.log、D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-034742-046526.log和D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-034742-258840.log。

已修正失败状态可直接点衣服重新启动，断开时立即停止SDK复制轨道，保留本地原始流；既有可恢复采集错误只做一次延后250毫秒的默认规格重试，离开后跳过第二次申请。250毫秒为本轮有限重试间隔，实际设备所需恢复时间仍需核对。正常成功路径沿用直接采集。

复制轨道与源共享的释放约定已查阅W3C标准及MDN文档。相关资料支持停止仍持有同一媒体源的轨道，实际驱动恢复时间需要设备证据。[W3C媒体采集标准](https://www.w3.org/TR/mediacapture-streams/)、[MDN轨道停止说明](https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamTrack/stop)。

### 检查和发布

源码检查涵盖五尺寸的失败后选另一件女装、RTC关闭未完成时输入复制轨道已停止而原始流存活、男装退出后女装重开、六分类逐项Logo展开/收起、图片节点/大小保持、24品牌长名称、多商品和空态。1080的退出重开使用浏览器原生接口及虚拟摄像头，云生成接口隔离。日志D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-040611-700332.log，退出0。

首次构建产物用例在直接导入开发源码路径处失败，记录D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-035702-114421.log及D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-035922-982844.log。构建验证改由正常选衣/试穿入口触发相机恢复，保留同等重试次数、间隔和释放断言。最终构建产物26项通过，日志D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-040912-712238.log，退出0。离页取消延后重试另在源码入口通过。

角色录像播放专项1440与390通过，包含采集超时、编码器失败、真实MediaRecorder、MP4转换、领取与释放，SDK和后台为隔离夹具。日志D:\Desktop\赛博换装\shanshang\logs\video-ui-check-20261117-035613-201548.log，退出0。录像全部中断专项未在本轮重跑。

九入口五尺寸、参考图六分支及真实SDK本地适配分别通过，日志D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-035339-176543.log、D:\Desktop\赛博换装\shanshang\logs\tryon-reference-check-20261117-035407-283126.log、D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-035339-229120.log。真实SDK采样56帧约20.00fps，仅代表本机虚拟媒体适配。

最终类型检查和构建通过，日志D:\Desktop\赛博换装\shanshang\logs\typecheck-20261117-040702-572507.log及D:\Desktop\赛博换装\shanshang\logs\build-20261117-040704-226161.log。发布版本20261117-041124-category-logo-camera，日志D:\Desktop\赛博换装\shanshang\logs\deploy-device-20261117-041124-category-logo-camera.log，退出0。发布包D:\Desktop\赛博换装\shanshang\deploy\out\device-20261117-041124-category-logo-camera.tar.gz，SHA256为e8e007fb597d812847fca61544070a8ffc237b9232dea91b1d7f81a236bb2010。

发布核对设备30资源、后台97资源及公网104个HTML/JS/CSS通过，包含数据库完整性、外键、迁移及既有录像/下载路由。日志D:\Desktop\赛博换装\shanshang\logs\device-release-check-20261117-041221.log，退出0。正式HTTPS首页、JS、CSS与本地SHA256相同，证据D:\Desktop\赛博换装\shanshang\logs\camera-recovery-https-20261117.log。一次公网连接中断由原脚本有限重试后通过。

发布前后PID195667，环境与Nginx配置哈希相同，后台和后端逐文件比较差异0。证据D:\Desktop\赛博换装\shanshang\logs\camera-recovery-before-20261117.log及D:\Desktop\赛博换装\shanshang\logs\camera-recovery-after-20261117.log。

本轮临时UI检查脚本及其管理入口已清理，证据保留。发布后已请求用户在广告机刷新后重试。D:\Desktop\赛博换装\shanshang\logs\device-performance-20261117-041324.log显示设备尚未回传新版试穿数据，旧样本已过期；保持实机恢复任务未勾选。

## 2026-11-17 按用户要求重新上线

用户明确指令“重新上线”。沿用已核验构建重新发布版本20261117-042622-category-logo-republish，发布日志D:\Desktop\赛博换装\shanshang\logs\deploy-device-20261117-042622-category-logo-republish.log，退出0。类型检查日志D:\Desktop\赛博换装\shanshang\logs\typecheck-20261117-042620-789537.log，退出0。

设备30资源、后台97资源及104个公网HTML/JS/CSS再次核对通过，健康、录像路由和下载入口检查通过。日志D:\Desktop\赛博换装\shanshang\logs\device-release-check-20261117-042651.log，退出0。正式HTTPS入口带v=20261117-042622时返回200，首页SHA256与本地构建一致，Cache-Control为no-cache。证据D:\Desktop\赛博换装\shanshang\logs\republish-https-20261117.log及D:\Desktop\赛博换装\shanshang\logs\republish-https-20261117.headers。

服务PID195667、环境及Nginx配置哈希前后一致，后台和后端逐文件比较差异0。证据D:\Desktop\赛博换装\shanshang\logs\republish-before-20261117.log及D:\Desktop\赛博换装\shanshang\logs\republish-after-20261117.log。设备端女装实际恢复仍待刷新重试确认。

## 2026-11-17 当前版本预检查

用户要求“预检查一下问题”。主智能体对当前构建产物按正常界面入口复现三项问题，分别为下装品类生成指令不一致、连续换衣忙时点击被丢弃、返回首页后旧相机错误持续上报。完整检查记录位于D:\Desktop\赛博换装\shanshang\discuss\original-brand-category\preflight-20261117.md。

三项复现日志D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-050548-724534.log，退出1，表示检查发现问题。设备、后台、服务端类型检查通过，服务端179项测试通过。线上30设备资源、97后台资源及104个公网HTML/JS/CSS通过。女装实机结果继续保留待验收状态。本轮临时预检代码已清理，复现证据保留。

故障类型残留另补相机已经恢复、随后出现独立服务错误的场景。原始视频正常出帧且轨道live，心跳依旧记录旧camera错误，证据D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-051059-515048.log，退出1；该项临时脚本及入口也已清理。服务端179项测试针对本地源码，线上核验单独检查运行服务和发布资源。
