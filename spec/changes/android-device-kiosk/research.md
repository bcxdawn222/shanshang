# Research: android-device-kiosk

> 综合 2026-11-29 源码核查、本机 Android 工具链核验与 `/grill-me` 8 轮用户决策。

## Practices

- **Option A（原生 Kotlin Kiosk 壳 + Android System WebView + 兼容 `window.MagicMirrorKiosk` 桥）**：
  - 亮点：零改动复用 `apps/device` 全部试穿（Agora WebRTC）、AI 智趣推荐、角色体验、语音智能体与反逆向构建产物；APK 体积小（~3–6 MB）；前端热更新秒同步；可充分利用 Android 10+ 系统级硬件解码与 Camera2/USB UVC 能力。
  - 已知注意点：商显板卡若预装过旧 WebView（Chromium < 105）会导致 ES2022 或 `VideoFrame` 异常，需在启动时检测 `WebViewCompat.getCurrentWebViewPackage` 版本并给出明确升级提示；Android `JavascriptInterface` 同步方法不可直接阻塞主线程做 IO/网络，须由 JS 注入层封装 Promise + 原生异步回调（`evaluateJavascript` 回传结果）。
  - 候选理由：A1/A2/A8 已锁定的最优路线。
- **Option B（内置 GeckoView / 独立 Chromium 内核）**：
  - 亮点：不依赖系统 WebView 版本。
  - 代价：APK 膨胀 60–120 MB、Agora WebRTC 与外置 UVC 摄像头兼容性需逐板卡重调、安全补丁需随 APK 频繁重发。
  - 淘汰理由：目标设备为 Android 10+ 现代板卡（A2），可直接升级系统 WebView。
- **Option C（纯原生 Kotlin 重写 UI + Agora Android SDK）**：
  - 代价：双端长期维护两套业务代码，违背网页端零改动诉求（A1/A8）。
- **Android 10+ Kiosk 权限分层实践**：
  - 普通安装（免 Root）：支持 `HOME` 桌面 Intent Filter（设为默认桌面防 Home 退出）、`RECEIVE_BOOT_COMPLETED` 开机自启、`WindowInsetsController` 沉浸全屏、`FLAG_KEEP_SCREEN_ON` 常亮、`FileProvider` + `PackageInstaller` 引导更新。
  - Device Owner（免 Root，出厂前执行一次 `adb shell dpm set-device-owner top.ntylxxgc.shanshang.kiosk/.kiosk.KioskDeviceAdminReceiver`）：解锁 `startLockTask()` 强锁死（禁用导航栏/状态栏/多任务）、`PackageInstaller` 无人值守静默升级（配合 `MY_PACKAGE_REPLACED` 自动拉起）以及 `DevicePolicyManager.reboot()` 静默重启。
- **Android 10+ Wi-Fi 管理边界**：
  - Android 10（API 29）起 `WifiManager.enableNetwork` 对普通 App 废弃，标准安全做法是：展示当前连接状态（`ConnectivityManager`）与扫描列表（有定位权限时），点击连接时优先通过 `Settings.Panel.ACTION_INTERNET_CONNECTIVITY`（系统浮层网络面板，无需跳出 App 桌面）或在 Device Owner 下通过 `WifiManager.addNetworkSuggestions` 处理。

## Constraints

- **真实设备前台路径为 `/mc/` 而非 `/sl/device/`**：`deploy/nginx/shanshang.conf:227-259` 中 `/mc/` 指向 `current/device/`，`/sl/device/` 返回 `410` | 违背后果：加载 `/sl/device/` 直接 410 白屏。默认生产入口必须为 `https://ntylxxgc.top/mc/`。
- **`apps/device` 严格零改动（A8）与强契约校验**：`api.js:71-78` 严格校验 `getShanshangIdentity()` 返回的 `token`（43–128 位 base64url）和 `shellCode`（10 位大写十六进制）；`deviceCamera.ts:22-37` 严格校验 5 字段对象；`deviceWifi.ts:14-40` 严格校验 `{ connections }` 与 `{ networks }` | 违背后果：任一字段缺失或类型不符都会触发前端弹窗报错，导致无法绑定设备或无法打开设置项。
- **JS 桥同源安全边界**：WebView 注入的 `_ShanshangNative` 若不校验当前页面 `origin`，任何跳转出的页面都能窃取 `installationToken` 或触发重启 | 违背后果：设备凭证泄露或被恶意重启。必须在主线程校验 `webView.url` 属于受信任白名单来源（`https://ntylxxgc.top`、`https://www.ntylxxgc.top` 或维护面板配置的测试源）才执行桥接。
- **Android WebView `getUserMedia` 权限与媒体自动播放**：WebView 默认 `mediaPlaybackRequiresUserGesture = true` 且 `onPermissionRequest` 默认拒绝 | 违背后果：实时试穿视频、语音 TTS 播报无法自动播放，摄像头与麦克风直接 `NotAllowedError`。必须显式设置 `mediaPlaybackRequiresUserGesture = false`，并在 `onPermissionRequest` 中校验可信同源后授予 `RESOURCE_VIDEO_CAPTURE` / `RESOURCE_AUDIO_CAPTURE`。
- **Release 防逆向与 OTA 完整性**：必须与现有安全体系对齐 | 违背后果：Release 若开 `setWebContentsDebuggingEnabled` 可直接被 `chrome://inspect` 拖出源码与凭证；未配 `network_security_config` 可被装用户 CA 证书抓包；OTA 若不校验 HTTPS 同源 + SHA-256 + `packageName` + `versionCode` 会引入中间人装包风险。
- **交付验证通道预检**：本机已有 JDK `17.0.14`、Android SDK（`android-34/36`、`build-tools 34–37`）、Gradle `8.13` 缓存，可本地真实执行 `./gradlew testDebugUnitTest lintDebug assembleDebug assembleRelease` 及 APK 静态/清单核验；当前无连接真机（`adb devices` 空），真机 WebRTC/USB 摄像头/麦克风/Device Owner 实测列为 `pending live checks`。

## Open [TBD]

（已通过 `/grill-me` 8 轮提问全部由用户确认，详见 `## Decided`。）

## Decided

- [DEC-1] **产品形态：单应用原生 Kotlin WebView Kiosk 壳（`apps/android/`，应用名「闪裳Live」，包名 `top.ntylxxgc.shanshang.kiosk`），`apps/device` 保持零改动** | source [`/grill-me` A1, A7, A8] | 最大化复用现网试穿/推荐/角色/语音前端，通过注入完全兼容的 `window.MagicMirrorKiosk` 桥实现零改网页接入。
- [DEC-2] **系统基线：Android 10+（`minSdk = 29`、`targetSdk = 34`、`compileSdk = 34`），ARM64/ARMv7 通用（纯 Kotlin/Java 无架构局限），启动检测 System WebView 版本（Chromium < 105 提示升级）** | source [`/grill-me` A2] | 覆盖现代商显板卡（RK3568/RK3588 等）与安卓平板，避免老旧 WebView 静默白屏。
- [DEC-3] **权限分层：标准 APK 即装即用（HOME 默认桌面 + 开机自启 + 沉浸全屏 + 常亮 + 崩溃自拉起）+ 自动探测 Device Owner 增强（Lock Task 强锁屏 + 静默重启 + 无人值守静默 OTA 升级），零 Root / 零厂商私有 SDK** | source [`/grill-me` A3] | 兼顾零门槛测试安装与门店无人值守强管控。
- [DEC-4] **前端加载：默认在线加载合作版 `https://ntylxxgc.top/mc/`，内置原生离线兜底页与指数退避自动重连，维护面板支持切换测试地址（如本地局域网开发机）** | source [`/grill-me` A4] | 保持与现网合作版前端发版秒同步，断网时不露系统默认错误页。
- [DEC-5] **屏幕与音视频：默认锁定竖屏（`SCREEN_ORIENTATION_PORTRAIT`），维护面板支持切“竖屏/跟随系统/横屏”；对可信同源自动放行摄像头+麦克风权限（兼容内置前后摄与外接 USB UVC 摄像头，维护面板支持镜头偏好选择与清晰度覆盖）** | source [`/grill-me` A5] | 适配 1080×1920 竖屏广告机、横屏平板演示及带麦摄像头语音智能体。
- [DEC-6] **安全与维护入口：Release 强制关闭 WebView 调试、禁止明文 HTTP 与用户 CA 抓包、开启 R8 混淆；左上角 120×120dp 区域 2.5s 内连点 5 次 + 6 位盐值哈希 PIN（5 次输错锁 60s）呼出原生维护面板** | source [`/grill-me` A6] | 对齐现网反逆向防抓包水位，防止商场顾客误触退出 Kiosk。
- [DEC-7] **轻量 OTA 自更新：读取 `https://ntylxxgc.top/mc/download/android/latest.json`，尊重网页 `setUpdateInstallIdle` 空闲信号，强制校验同源 HTTPS + SHA-256 + 包名 + 递增 `versionCode`；Device Owner 静默安装并自动重启，普通安装弹系统确认** | source [`/grill-me` A6] | 复用既有 `/mc/download/` 托管目录，零 Nginx 改动即可发布安卓更新。
- [DEC-8] **旧 Spec 处置：保持 `security-monitor-hardening` 与 `voice-agent-pilot` 并行未归档，独立新建 `spec/changes/android-device-kiosk/`** | source [`/grill-me` A8] | 不打断现有两份已验变更的归档节奏。
