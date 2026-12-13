# 需求接入与只读核对记录

日期：2026-11-16（America/New_York）。执行者：主智能体。不是独立审计，不是本次功能验收通过。

## 已执行

1. 接入脚本inspect确认主应用为D:\Desktop\赛博换装\shanshang；原有可识别记录7份。父目录D:\Desktop\赛博换装的11份记录属于另外的调研/热键主题，未将其当主应用范围。
2. 已读取现有规格与代码，未覆盖工作树历史修改，未改D:\Desktop\赛博换装\shanshang\spec\changes\.current，未提交、推送或创建子智能体。
3. 执行D:\Desktop\赛博换装\shanshang\scripts\review_video.py，带--interval 4 --transcribe --model small，退出0。证据日志D:\Desktop\赛博换装\shanshang\logs\video-review-20261116-234432.log；27张截图、本地音频与small模型转写完成，实际查看了拼图和用户流程总图；视频及音频没有上传在线服务。
4. 执行D:\Desktop\赛博换装\shanshang\scripts\inspect_device_performance.py，只读退出0。日志D:\Desktop\赛博换装\shanshang\logs\device-performance-20261116-234621.log。当前版本20261113-061908-home-settings-only；“公司”新鲜idle、最近角色render约11fps异常，与普通换装必须区分。
5. 接入脚本register检测到工作台正在运行，按技能返回3。没有直接覆盖运行中软件持有的项目列表；转用桌面“添加本地项目”并选择D:\Desktop\赛博换装\shanshang，已看到工作区切至shanshang，原规格仍可见。新增记录的工作台识别另行核对后追加结论。

接入脚本及日志：C:\Users\22812\.codex\skills\spec-ui-connect\scripts\manage.py；C:\Users\22812\.codex\skills\spec-ui-connect\logs\connect.log。

## 本轮未执行

- 没有修改业务源码、数据库或部署配置，没有新增依赖、启动业务服务、真实相机采集或触发付费生成/支付。
- 没有声称实现六件试衣柜、修复白屏或达到实机流畅目标；方案仍待流程核对，没有新增批准标记。
- 没有把上次上线核验写成本次新界面的验收。

## 接入核对完成

桌面添加成功后再次执行inspect，识别D:\Desktop\赛博换装\shanshang\spec下13份Markdown；再次register返回0并明确“项目已在列表中”，没有重复注册。

实际查看运行中的工作台：当前工作区shanshang，新增“原始摄像头预览与六件试衣柜方案草稿”显示待审批，需求、调研、任务、架构、方案、验收记录均被识别。原角色切换/文件夹上传规格仍在，旧当前变更不变。工作台完成度只统计已识别任务，不表示整个换装系统已完成的比例。

已读取C:\Users\22812\AppData\Roaming\Spec UI Desktop\settings.json，原项目和light主题保留，新增项目路径D:\Desktop\赛博换装\shanshang；项目id为e1da183a-8ff2-4d38-92be-e27d913cfb57。软件运行中通过正式UI添加，没有直接覆写其设置。

结论仅限资料识别与项目注册；业务实施和性能验收仍未完成。

conclusion: pass

补充资料自检：6份新记录存在，任务为5项已完成、9项待办，工作台同步显示本主题5/14；草稿没有批准标记，旧当前变更指针保留。客户说明已导出并核对UTF-8 BOM和CRLF，日志D:\Desktop\赛博换装\shanshang\logs\export-docs-20261116-235337-035334.log；说明文件D:\Desktop\赛博换装\shanshang\docs\05-项目状态\2026-11-16-原始预览与试衣柜需求接入.txt。本轮没有一次性测试源码、模拟上传数据或临时业务服务需清理，视频核对证据保留。

## 2026-11-17 用户确认后的实施

用户回复“是”，确认进入普通选衣就开本地相机、立即试穿才生成，以及已复述的品牌、试衣柜和设置调整。当前变更切至本项，旧规格、批准与数据未覆盖。以下均为主智能体实施和自检，未进行独立审计。

### 实施范围

- 普通男女童装、精选试穿、热门榜进入持有一个原始流的工作区；推荐/轮盘结果主动选衣也进入同一工作区。轮盘本身、角色、线上款式、后台与首页不因此新增采集。
- 本地首帧就绪后再预载大型SDK，目录加载与本地相机互不等待。选衣、柜内换衣与结束生成保留原始video及流；离开工作区、页面隐藏或卸载仍释放，快速重进保留等待旧RTC清理的占用保护。
- 新目录是顶部品牌折叠、侧边分类/衣型、独立滚动卡片与两种动作。本次选择最多6件；重复添加不重复，第7件明确提示；添加/移除只更新按钮，不重建整个图片列表和重新计入展示。
- 保留店铺、领券、剩余、结束；时长设置和取景入口收进设备设置，普通上限仍60秒。修正子设置弹层被父层遮挡的问题，依据现有80层级设置子层在其上方，而非强制点击穿透。
- 本地video和普通生成SDK渲染都使用全幅适配；已读取安装的SDK声明及实现，fit对应完整等比显示，fill会裁切且内部写inline objectFit。新增仅内部contentMode选项，普通明确fit，角色未传时仍fill，未修改生成模型和身份参数。
- 数据更新仍使用中延后，退出到安全页后拉取；不因原始预览增加上传、录制或生成。未新增数据库、服务端接口、依赖或收费规则。

### 先失败再修正的证据

| 检查 | 日志完整路径 | 处理 |
| --- | --- | --- |
| 进入目录没有原始相机 | D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-001507-178018.log | 新工作区先采集，生成由主动操作触发 |
| 时长/取景从设置打开后遮挡保存 | D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-002731-138074.log | 核对glass-modal基础80与旧子层58，按实际层级修正；没有force点击 |
| SDK仍为fill，CSS不能保证真实未裁切 | D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-003919-859383.log | 普通会话明确fit，并对真实SDK的objectFit断言 |
| 加入试衣柜重建图片列表 | D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-004200-048919.log | 保留图片与展示节点，只更新按钮状态 |
| 窄屏筛选按钮超出列宽 | D:\Desktop\赛博换装\shanshang\logs\experience-ui-check-20261117-004758-659359.log | 按实际截图补最小宽度与边界断言，不放宽溢出要求 |

计时专项最初在整秒读取到00:51，是250ms刷新与ceil取整的采样位置问题；将测量推进到10.25秒并继续严格检查00:50和到时停止，未更改生产计时上限。慢目录测试改在首次请求前挂起，因为正常清单有60秒缓存；未为测试删除业务缓存。

### 已通过的可复核检查

- 服务端179/179：D:\Desktop\赛博换装\shanshang\logs\test-20261117-003612-473432.log。服务端业务本次未修改。
- 类型检查：D:\Desktop\赛博换装\shanshang\logs\typecheck-20261117-004313-417433.log。
- 构建：D:\Desktop\赛博换装\shanshang\logs\build-20261117-004315-379469.log。保留SDK大包提示；随后仅调整窄屏CSS，最终构建及回归在发布节追加。
- 源码五尺寸工作区、重复/满额/移除、初始不生成、同流同任务、定时、失败/隐藏/迟到、慢清单、横竖源真实JPEG四角：D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-004235-143994.log。
- 正式构建同项：D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-004324-668308.log。
- 正式构建五尺寸首页、圆轮盘、日期推荐、SDK生命周期、原脸恢复参数、同视频换衣、失败与释放：D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-004359-684074.log。
- 真实SDK本地媒体：D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-004034-318269.log，56帧约20fps，原始/复制轨道所有权与实际contain断言通过；所有外部RTC请求已隔离，非广告机性能或云生成实测。
- 正式构建同步：D:\Desktop\赛博换装\shanshang\logs\video-ui-check-20261117-004501-176248.log。用真实页面返回安全页验证延后更新，不再人为移除忙碌类绕过本地相机工作区。
- 正式构建六个参考图输入反例：D:\Desktop\赛博换装\shanshang\logs\tryon-reference-check-20261117-004509-206410.log。
- 正式构建目录/热门/推荐长名称、图片比例、空态和返回：D:\Desktop\赛博换装\shanshang\logs\experience-ui-check-20261117-004515-259961.log；窄屏横向裁切另修正后有追加结果。
- 正式构建Wi-Fi：D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-003748-317226.log；未切换真实网络。
- 正式构建设备控制：D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-003753-517740.log；未实际关机。
- 录像播放专项：D:\Desktop\赛博换装\shanshang\logs\video-ui-check-20261117-004655-678199.log。两尺寸真实MediaRecorder、实际20秒MP4、503/422上传失败后重试、领取与离页释放通过，云SDK模拟，未支付或调用付费生成。

### 未通过和外部待验

完整角色错误专项没有全通过：D:\Desktop\赛博换装\shanshang\logs\video-ui-check-20261117-002953-868608.log在等待返回角色列表超时；补阶段日志复跑D:\Desktop\赛博换装\shanshang\logs\video-ui-check-20261117-004052-696008.log，1440宽度一轮通过，390宽度连续中断后等待录制进度超时。本轮未修改角色业务，也不据此推定是既有缺陷、环境问题或本次回归；保留待复核。不能把播放专项的成功写成所有错误反例通过。

最新服务器只读记录：D:\Desktop\赛博换装\shanshang\logs\device-performance-20261117-004528.log。公司设备心跳现已过期，最新可见记录是旧版idle；最近角色渲染约11fps仍只是历史异常。没有本次普通工作区的广告机输入/输出对照，不声称现场流畅、人脸方框或原脸保真已验收。

已实际查看1080和390宽度的选衣/试穿截图，位置：D:\Desktop\赛博换装\shanshang\logs\tryon-workspace；图中灰块、RESULT和彩色四角来自隔离夹具，不是顾客真实换装效果。发现窄筛选裁切后按实际边界修正。

当前普通布局与首帧验收入口为D:\Desktop\赛博换装\shanshang\scripts\ui-tryon-workspace.mjs，Python/shell统一入口已接入。旧版全屏cover几何脚本保留作历史，不作为新全幅布局的通过证据；参考图输入和SDK生命周期仍分别执行原有专门用例。正式发布包仅含前端构建，不包含测试或客户视频。

## 最终构建、发布与清理

1. 窄屏修正后源码检查通过：D:\Desktop\赛博换装\shanshang\logs\experience-ui-check-20261117-004826-064047.log。最终前端构建D:\Desktop\赛博换装\shanshang\logs\build-20261117-004831-598511.log退出0，后续未改业务源码。
2. 最终正式构建工作区全套通过：D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-004839-705606.log。已核对真实SDK的fit、图片节点不重建与无“null”占位文字，横竖源领取JPEG保留四角；源码真实SDK本地媒体的contain断言也通过。
3. 最终目录/热门/推荐及窄屏边界通过：D:\Desktop\赛博换装\shanshang\logs\experience-ui-check-20261117-004915-582781.log。最终触摸/设置/模拟关机及后台返回通过：D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-004920-256780.log。
4. 最后类型与发布脚本编译检查通过：D:\Desktop\赛博换装\shanshang\logs\typecheck-20261117-005645-881047.log。没有残留新增any或DEVLOG标记；主智能体按功能、结构、隐私和性能做源码自检，不冒称独立审计。

### 发布网络问题的实际处理

第一次发布D:\Desktop\赛博换装\shanshang\logs\deploy-device-20261117-005036-raw-preview-wardrobe.log在本机公网GET收到RemoteDisconnected，自动恢复旧版。第二次D:\Desktop\赛博换装\shanshang\logs\deploy-device-20261117-005214-raw-preview-wardrobe.log在复用既有有限重试后仍失败，同样恢复旧版。均未关闭校验或保留未核验版本。

只读对照D:\Desktop\赛博换装\shanshang\logs\public-network-inspect-20261117.log：本机默认路径HTTP空回应、HTTPS握手失败，域名解析到198.18地址；服务器访问正式HTTPS正常。本机仅将核验请求绑定192.168.31.93后，HTTP得到200；curl固定已知服务器IP但保留正式域名SNI及证书验证，也得到200。没有修改系统代理、VPN、DNS、hosts或证书设置。

复用SSH已有出口参数到本进程的HTTP核验，使用标准HTTPConnection的source_address，保留HTML/资源校验、有限重试和条件回退；发布前先检查公网可读，避免再次先切换再发现本机传输问题。没有用容错返回假HTML或绕过TLS。

### 已发布版本

- 设备前端：20261117-005648-raw-preview-wardrobe；上一版20261113-061908-home-settings-only保留。发布日志D:\Desktop\赛博换装\shanshang\logs\deploy-device-20261117-005648-raw-preview-wardrobe.log退出0。
- 发布包D:\Desktop\赛博换装\shanshang\deploy\out\device-20261117-005648-raw-preview-wardrobe.tar.gz；SHA256为9d7aaccd0d695d16998b81ac261881d855665c3203b98ef66a705800ce00b9b1。只包含前端构建及已有运行时静态配置，不含测试、原视频、数据库或密钥。
- 全量只读核验D:\Desktop\赛博换装\shanshang\logs\device-release-check-20261117-005725.log通过：设备30个、后台97个完整资源集合和SHA256一致，无旧资源；104个公网HTML/JS/CSS哈希与MIME、健康、下载与安装包、数据库完整性/外键及014/015/016、服务账户转码检查通过。
- 后端仍在/opt/shanshang/releases/20261110-045125-device-sync/apps/server运行，没有重启后端。环境与Nginx配置和原备份逐字节一致；Nginx仍有既有重复text/html MIME警告，语法与reload成功。
- 正式HTTPS证书、健康和未知领取/录像文件路由404检查通过。另用本机正式域名及正常证书验证下载HTML，与最终构建SHA256相同，证据D:\Desktop\赛博换装\shanshang\logs\device-release-20261117-005648-https.log，HTML证据D:\Desktop\赛博换装\shanshang\logs\device-release-20261117-005648-https.html。没有生产录像、付费生成或真实支付。

本轮本地开发服务PID362644已通过项目停止入口关闭；模拟录像临时目录D:\Desktop\赛博换装\shanshang\logs\experience-import-recording已清理。保留长期回归、有效日志与原素材；既有工作树修改未还原，没有commit、push或归档。买断副本与安装包没有覆盖或重打。

以上仅证明普通工作区实现、已列检查及上线核验完成。公司设备目前没有新版运行样本；任务12.2完整角色异常与13实机流畅度继续保持未完成。

交付说明已导出：D:\Desktop\赛博换装\shanshang\docs\05-项目状态\2026-11-17-选衣原始预览与六件试衣柜更新.txt；导出日志D:\Desktop\赛博换装\shanshang\logs\export-docs-20261117-010023-624263.log。临时录像清理日志D:\Desktop\赛博换装\shanshang\logs\clean-experience-20261117-005835.log。

## 当前整项验收结论

程序侧普通流程与上线检查通过，但完整角色异常专项实际有未通过检查，且“必须流畅”的广告机实测尚无新版样本，因此整项验收不能记为通过。此结论不否认已完成的功能与发布，也不覆盖前文2026-11-16仅资料注册的通过记录。

conclusion: fail

## 用户要求恢复原版：已执行，优先级高于本地显示候选

用户在发图否定分栏后又明确说“你先回到原来那一版再改，你别瞎改”。已立即停止继续发布本地候选，没有将其作为新的已完成修复。

- 回退前实查线上为20261117-005648-raw-preview-wardrobe，原版20261113-061908-home-settings-only仍保留。
- 使用D:\Desktop\赛博换装\shanshang\scripts\rollback_device.py及对应shell入口，对照本机原包D:\Desktop\赛博换装\shanshang\deploy\out\device-20261113-061908-home-settings-only.tar.gz读取清单，与服务器目标device全部30项字节哈希一致后切换。
- 首次检查因错误使用后端物理路径相同作为条件而拒绝，尚未切换；实际各前端发布有自己的后端文件副本。改为后台、后端完整文件集合与哈希一致，并检查服务PID保持不变，没有放弃后端一致性保护。
- 成功日志D:\Desktop\赛博换装\shanshang\logs\rollback-device-20261117-013237.log：线上当前已恢复20261113-061908-home-settings-only，后台与后端文件一致、后端PID未变，服务健康正常，公网原版HTML和入口JS/CSS哈希一致。
- 仅恢复网页发布指针，没有恢复旧数据库、修改订单、积分、商户归属、图片/服装资料、支付配置或重启后端。
- 本地显示修订的源码五尺寸检查D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-012453-319464.log，正式构建及回归D:\Desktop\赛博换装\shanshang\logs\build-20261117-012639-370911.log、D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-012648-564378.log、D:\Desktop\赛博换装\shanshang\logs\home-entry-check-20261117-012721-617391.log仅是留存的未发布候选证据，不能说这就是在原版基础上的新修复，也不能再发布该分支。

已按用户要求将该方案标为暂停发布；原版基础的小改尚未完成。前述整体未验收结论仍成立，回退成功不等于所有现场问题解决。

回退后正式HTTPS首页与原包逐字节核对通过，未关闭证书验证：D:\Desktop\赛博换装\shanshang\logs\rollback-original-20261117-https.log。说明已导出并核对UTF-8 BOM/CRLF，日志D:\Desktop\赛博换装\shanshang\logs\export-docs-20261117-013509-699273.log。本轮本地开发服务PID416172已停止，未保留运行中的候选预览服务。

## 继续条件

确认本次流程后，先补失败回归再实施。以既有脚本完成隔离验证，再做有条件的实机对照；新增视频、相机持有范围或收费的实质变化均不能由接入动作代为批准。
