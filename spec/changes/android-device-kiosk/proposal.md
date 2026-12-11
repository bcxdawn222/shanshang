# Proposal: android-device-kiosk

## Why

当前「闪裳Live」线下立式广告机只有 Windows Electron 1.0.8 外壳（`magicmirror-dual`），用户需要同步支持现代商显安卓板卡与安卓平板（Android 10+ / API 29+）作为设备端（R-1、R-3）。通过 `/grill-me` 8 轮需求对齐（A1–A8），双方确认采用**原生 Kotlin 单应用 WebView Kiosk 壳**，在**不改动 `apps/device` 网页源码与服务端代码**的前提下，完整复用现网合作版 `/mc/` 的实时试穿、AI 智趣推荐、角色体验与语音智能体，并对齐现网反逆向防抓包水位与轻量 OTA 升级能力。

全仓检索（A-7）确认仓库内尚无任何 Android/Kotlin/Gradle 工程；本机已具备 JDK 17、Android SDK（API 34/36）与 Gradle 8.13 缓存，可直接在 `apps/android/` 构建、单元测试、Lint 并产出签名 APK。

## What

**安卓工程骨架与构建配置**
- 新增 `apps/android/`（Gradle 8.13 + AGP 8.7 + Kotlin 2.0，包名 `top.ntylxxgc.shanshang.kiosk`，应用名「闪裳Live」，`minSdk = 29`、`targetSdk = 34`、`compileSdk = 34`），包含完整 `debug` / `release` 构建类型、R8 混淆与收缩、以及 `scripts/manage.py` 的 `android-test` / `android-build` 动作。 | refs: R-1, R-2, R-3, R-8 | verify: `python scripts/manage.py android-test`（执行 `testDebugUnitTest` + `lintDebug`）与 `python scripts/manage.py android-build`（执行 `assembleDebug` + `assembleRelease`）均退出 0；断言生成的 APK 包名为 `top.ntylxxgc.shanshang.kiosk`、`minSdk=29`、`targetSdk=34`，且 `git status` 显示 `apps/device/`、`apps/server/`、`deploy/nginx/` 零改动。

**WebView Kiosk 宿主、硬件权限与离线兜底**
- 实现 `MainActivity`、`KioskWebView`、`KioskController`、`KioskDeviceAdminReceiver`、`BootReceiver`：默认在线加载 `https://ntylxxgc.top/mc/`，默认锁定竖屏并支持维护面板切换方向，沉浸全屏、屏幕常亮、支持设为默认桌面（HOME）与开机自启；自动探测 Device Owner 并在生效时启用 Lock Task 强锁屏；启动检测 System WebView 版本（Chromium < 105 展示升级提示）；对可信同源自动放行摄像头与麦克风权限（`RESOURCE_VIDEO_CAPTURE` / `RESOURCE_AUDIO_CAPTURE` + `mediaPlaybackRequiresUserGesture = false`）；断网/加载失败展示品牌离线兜底页并按指数退避 + 网络恢复监听自动重连；拦截非受信任外链跳转。 | refs: R-2, R-3, R-4, R-5, R-6 | verify: JVM 单测覆盖 URL 同源白名单校验（放行 `https://ntylxxgc.top/mc/`，拦截 `http://` 与第三方域名）、WebView 版本号解析（104 触发告警、120 放行）、指数退避重连序列与权限资源过滤；`AndroidManifest.xml` 静态断言包含 `HOME`/`DEFAULT`、`RECEIVE_BOOT_COMPLETED`、`BIND_DEVICE_ADMIN` 与 `CAMERA`/`RECORD_AUDIO` 权限声明。

**`window.MagicMirrorKiosk` 完整兼容桥与持久化身份**
- 实现 `IdentityStore`（Keystore AES-GCM 持久化 `token` + 基于 `ANDROID_ID` 派生的 10 位大写十六进制 `shellCode`，原子写文件、损坏显式报错）与 `KioskJsBridge`（`_ShanshangNative` + 注入冻结版 `window.MagicMirrorKiosk` 异步 Promise 包装），严格对齐 `apps/device` 的 9 项方法契约（`getShanshangIdentity`、`getCameraStatus`、`setCameraEnabled`、`getNetworkStatus`、`listWifiNetworks`、`connectWifi`、`setUpdateInstallIdle`、`getTryonSdkSettings`、`getShellAppVersion`，仅 Device Owner 挂载 `restartWindowsComputer`，绝不挂载 `shutdownWindowsComputer`）；支持维护面板首选镜头注入包装（不改网页即可在前后摄/外接 USB 摄像头间切换）。 | refs: R-2, R-4, R-6, R-8 | verify: JVM 单测验证 `IdentityStore` 生成的 `token` 100% 匹配 `/^[A-Za-z0-9_-]{43,128}$/`、`shellCode` 匹配 `/^[A-F0-9]{10}$/`、重启读取一致、旧合法 `previous.token` 可迁入、损坏密文显式抛错；验证 `KioskJsBridge` 返回 JSON 结构严格通过 `apps/device` 对应的正则/字段断言（`deviceCamera` 5 字段、`deviceWifi` 连接与列表结构）、非白名单 origin 调用全部被拒、非 Device Owner 时不暴露 `restartWindowsComputer`。

**安全防逆向、隐藏维护面板与轻量 OTA 更新**
- 实现 `src/release/res/xml/network_security_config.xml`（禁明文 HTTP、仅信系统根证书拒用户代理 CA）、`src/debug/res/xml/network_security_config.xml`（允许本地联调）、Release 关闭 `WebView.setWebContentsDebuggingEnabled(false)` 与 R8 混淆规则；实现左上角 120×120dp 区域 2.5s 内 5 连点触发 + 6 位盐值哈希 PIN 验证（连错 5 次锁 60s）的原生维护面板（配置加载地址、屏幕方向、首选镜头、试穿清晰度、系统网络设置、手动检查更新、临时退出 Lock Task、修改 PIN）；实现 `OtaUpdater` + `PackageReplacedReceiver`（按 `design.md §2.2` 校验同源 HTTPS、`versionCode`、SHA-256、包名，尊重 `setUpdateInstallIdle` 空闲时机，Device Owner 静默安装并重启、普通安装引导确认）及 `deploy/download/android/latest.json.example` 模板与运维文档 `docs/04-部署运维/安卓广告机Kiosk部署与DeviceOwner指南.md`。 | refs: R-4, R-6, R-7 | verify: JVM 单测覆盖 5 连点时间窗口判定、PIN 盐值哈希校验与 5 次错输 60s 锁定、OTA 清单与校验链（降级版本/明文 HTTP/跨站 URL/超限大小/SHA-256 不匹配/包名不符均拒绝且不调用安装器、非空闲推迟安装）；静态核验 Release APK 产物包含 `network_security_config`（`cleartextTrafficPermitted="false"`、无 `user` 证书）、`debuggable=false` 与 R8 mapping 文件生成；运维文档包含标准装机、Device Owner 激活、OTA 发布与回滚完整命令。

### Not in this change

- 任何 `apps/device/`、`apps/admin/`、`apps/server/`、`deploy/nginx/` 与 `magicmirror-dual/` 文件改动；
- 双应用架构与悬浮球切应用（Windows `magicmirror-dual` 的第二套应用/购物 webview）；
- 买断版离线内置前端包与 Android 7/8/9 老旧板卡独立浏览器内核（GeckoView/Crosswalk）；
- 依赖 Root 或特定主板厂商私有 SDK 的定时开关机/系统级静默切 Wi-Fi 密码；
- 线上服务器实际部署 APK 或修改现有 Windows `MagicMirrorDual-Setup-1.0.8.exe` 下载入口；
- 归档现有 `security-monitor-hardening` 与 `voice-agent-pilot` 变更。

## How

**已定决策与理由（实施者无需重查 research.md）**
- **DEC-1 单应用 Kotlin WebView 壳 + 网页零改动**：在 `apps/android/` 建独立工程（包名 `top.ntylxxgc.shanshang.kiosk`，名「闪裳Live」），通过注入完全兼容的 `window.MagicMirrorKiosk` 异步桥复用 `apps/device` 全部能力，避免双端 UI 分裂。
- **DEC-2 Android 10+ 基线（minSdk 29 / targetSdk 34）**：用系统 WebView 并启动检测 Chromium 版本（<105 提示升级），兼容现代 RK3568/RK3588 板卡与平板，APK 轻量化。
- **DEC-3 标准安装 + Device Owner 双态自适应**：免 Root 即装即用（HOME 默认桌面/开机自启/沉浸常亮/确认装包），探测到 Device Owner 时自动解锁 Lock Task 强锁屏、静默重启与静默 OTA 升级。
- **DEC-4 在线加载现网 `/mc/` + 原生断网兜底**：默认指向 `https://ntylxxgc.top/mc/`（实查 `/sl/device/` 为 410），内置品牌断网页与指数退避重连，维护面板支持切测试地址。
- **DEC-5 竖屏默认 + 全音视频权限 + 镜头选择**：默认锁定竖屏且可切方向，对可信同源自动授权摄像头与麦克风，通过维护面板首选镜头约束包装支持外接 USB UVC 与双摄切换。
- **DEC-6 安全防逆向与隐藏维护入口**：Release 关 WebView 调试、禁明文与用户代理 CA、开 R8 混淆；左上角 5 连点 + 6 位盐值哈希 PIN（5 错锁 60s）进维护面板。
- **DEC-7 轻量 OTA 复用 `/mc/download/`**：读取 `latest.json`，强制同源 HTTPS + SHA-256 + 包名 + 递增 `versionCode` 校验，仅在网页报告空闲时安装。

**Carrier 对应（`index.md` C-1~C-7）**
- C-1 → `apps/android/` Gradle 工程；C-2 → `KioskJsBridge` + `kiosk_bridge.js`；C-3 → `IdentityStore` + `KioskPrefs`；C-4 → `KioskController` + `KioskDeviceAdminReceiver` + `BootReceiver`；C-5 → `MaintenanceDialog` + `network_security_config.xml` + `proguard-rules.pro`；C-6 → `OtaUpdater` + `PackageReplacedReceiver` + `deploy/download/android/latest.json.example`；C-7 → `scripts/manage.py` 新增 `android-test` / `android-build`。

**新增文件**
- 安卓工程：`apps/android/{settings.gradle.kts, build.gradle.kts, gradle.properties, gradlew, gradlew.bat, gradle/wrapper/gradle-wrapper.properties, app/build.gradle.kts, app/proguard-rules.pro, app/src/main/AndroidManifest.xml, app/src/main/java/top/ntylxxgc/shanshang/kiosk/**, app/src/main/res/**, app/src/release/res/xml/network_security_config.xml, app/src/debug/res/xml/network_security_config.xml, app/src/test/java/top/ntylxxgc/shanshang/kiosk/**}`
- 发布模板与文档：`deploy/download/android/latest.json.example`、`docs/04-部署运维/安卓广告机Kiosk部署与DeviceOwner指南.md`

**修改文件**
- 仅 `scripts/manage.py`（新增 `android-test` / `android-build` 动作，不改已有动作）

## Risk

- **影响范围**：`apps/device/`、`apps/server/`、`apps/admin/`、`deploy/nginx/` 全部零改动，对现网线上服务与 Windows 广告机零回归风险。
- **外接 USB UVC 摄像头 / 商显板卡 WebView 兼容**：不同主板 HAL 对 USB 摄像头 `facingMode` 映射不一致，部分板卡预装低版本 WebView。缓解：启动检测 WebView 版本并明确提示升级；提供维护面板“首选镜头”与“低配 540×960 清晰度”开关；采购样机前在真机实测（列入 `pending live checks`）。
- **Android 10+ 音频自动播放与外置麦克风**：WebView 若未关手势限制或未授 `RECORD_AUDIO` 会导致实时试穿/语音失败。缓解：显式 `mediaPlaybackRequiresUserGesture = false`，启动即申请 `CAMERA` + `RECORD_AUDIO`，`onPermissionRequest` 按可信同源自动放行并输出清晰权限诊断状态。
- **JS 桥越权或凭证损坏**：若非本站页面调用 `_ShanshangNative` 会泄露 `installationToken`；若身份文件损坏时静默重建会导致门店设备掉绑。缓解：桥接入口强制主线程同源校验；身份文件原子写入 + Keystore AES-GCM 加密，损坏显式报错保留原文件。
- **Release 签名密钥管理**：正式 APK 签名 keystore 绝不能提交进仓库。缓解：`app/build.gradle.kts` 通过环境变量（`ANDROID_KEYSTORE_PATH` / `ANDROID_KEYSTORE_PASS` / `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASS`）读取正式签名，未设置时 `assembleRelease` 产出未签名包或测试签名包并在日志明确提示，不把任何密钥写进代码库。
- **回滚方案**：安卓 APK 独立分发，卸载或装回上一版本即可；仓库侧删除 `apps/android/` 与 `scripts/manage.py` 新增动作即可完全回滚。


<!-- APPROVED: 2026-11-29 08:46 -->
