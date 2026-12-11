# Index: android-device-kiosk

Requirement source: 用户 2026-11-29 安卓设备端需求消息与 `/grill-me` 8 轮对齐回答（A1–A8）

## Requirements

- R-1: “对了我还需要个安卓端，你可以做吗 就是设备 /grill-me 按照spec规范做/grill-me” | source: 用户原始需求（2026-11-29）
- R-2: “单应用安卓广告机 Kiosk 外壳（原生 Kotlin 壳 + WebView 加载现有闪裳Live 设备端，复用全部试穿/语音/推荐功能）” | source: `/grill-me` A1
- R-3: “现代商显安卓板卡/平板（Android 10+ / API 29+，如 RK3568/RK3588 等，支持升级新版 System WebView，外接或内置摄像头）” | source: `/grill-me` A2
- R-4: “标准 APK 即装即用 + 自动适配 Device Owner 增强（普通安装支持设默认桌面防退出/开机自启/沉浸全屏/常亮/更新提示；通过 adb 一键设 Device Owner 后自动解锁强锁屏与静默自动升级，不依赖 Root 或特定板卡定制 ROM）” | source: `/grill-me` A3
- R-5: “在线加载现网 https://ntylxxgc.top/sl/（实际设备入口为 /mc/，见 A-4 核实；合作版，支持前端发版秒同步 + 内置断网兜底页与自动重连，并保留设置页可切换测试地址）” | source: `/grill-me` A4
- R-6: “默认锁定竖屏（1080×1920 商显立屏），原生设置页支持切‘跟随系统/横屏’；同时自动放行摄像头+麦克风（兼容内置前/后摄与外置 USB UVC 摄像头，支持手动切镜头）” | source: `/grill-me` A5
- R-7: “首版内置安全防逆向（Release 关 WebView 调试 + 禁用户代理 CA 抓包 + R8 混淆 + 左上角连点 5 次加 PIN 进原生维护面板）+ 轻量 OTA 自更新客户端（读服务端 manifest.json，空闲时检测；普通安装弹确认、Device Owner 静默升级）” | source: `/grill-me` A6
- R-8: “放在 shanshang 仓库内 apps/android/（应用名「闪裳Live」，包名 top.ntylxxgc.shanshang.kiosk）；网页端 apps/device 保持零改动（纯靠安卓壳完整注入 window.MagicMirrorKiosk 兼容桥），现有两个已完成 Spec（security-monitor-hardening、voice-agent-pilot）先保持并行不归档” | source: `/grill-me` A7 & A8

## Assets

- A-1: `apps/device/src/api.js:67-88`（`loadNativeIdentity`）与 `magicmirror-dual/electron/shanshang-identity.cjs:7-108` | use: pattern（零改动 `apps/device`，安卓壳严格对齐契约）
  | impact: 设备端启动时调用 `window.MagicMirrorKiosk.getShanshangIdentity(previous)`，严格校验返回的 `token` 匹配 `/^[A-Za-z0-9_-]{43,128}$/`、`shellCode` 匹配 `/^[A-F0-9]{10}$/`，再提交 `POST /sl/api/device/register`。安卓壳必须原生持久化凭证（独立于 WebView 缓存），保证清 WebView 缓存或升级 APK 后设备码与绑定关系不变。
- A-2: `apps/device/src/views/deviceCamera.ts:6-135`、`deviceWifi.ts:6-217`、`deviceSettings.ts:18-85`、`tryon.js:43-76` | use: pattern（零改动 `apps/device`，安卓壳注入同名 JS 桥）
  | impact: `apps/device` 通过 `window.MagicMirrorKiosk` 调用 7 个方法：`getShanshangIdentity`、`getCameraStatus`、`setCameraEnabled`、`getNetworkStatus`、`listWifiNetworks`、`connectWifi`、`setUpdateInstallIdle`、`getTryonSdkSettings`、以及可选的 `restartWindowsComputer`（仅 Device Owner 暴露，普通安装不暴露以自动隐藏重启按钮）。
- A-3: `apps/device/src/voice/voiceSession.ts:78-88` 与 `apps/device/src/views/tryonCamera.ts:140-181` | use: pattern（零改动 `apps/device`）
  | impact: 实时试穿调用 `getUserMedia({ video: { facingMode: 'user', width: 720, height: 1280, frameRate: 24 }, audio: false })`，语音智能体独立调用 `getUserMedia({ audio: true, video: false })`；安卓 WebView 的 `WebChromeClient.onPermissionRequest` 必须对可信同源自动授予 `RESOURCE_VIDEO_CAPTURE` 与 `RESOURCE_AUDIO_CAPTURE` 并前置申请系统运行时权限。
- A-4: `deploy/nginx/shanshang.conf:180-259` | use: reuse（无需改 Nginx 即可托管安卓 OTA 清单与 APK）
  | impact: 核实线上设备前台真实路径为 `/mc/`（`/sl/device/` 返回 `410`）；`/mc/download/` 已映射到 `/opt/shanshang/downloads/current/` 且带 `Cache-Control: no-cache` 与 `X-Content-Type-Options: nosniff`，可直接放置 `android/latest.json` 与 `ShanshangLive-Android-*.apk`。
- A-5: `deploy/download/index.html` 与 `scripts/manage.py` | use: extend
  | impact: `deploy/download/index.html` 可选展示安卓版下载入口；`scripts/manage.py` 增加 `android-test` / `android-build` 动作，不改变任何现有动作行为。
- A-6: 本机 Android 构建环境核查 | use: verified-env
  | impact: 本机已就绪 JDK `17.0.14`（`C:\Program Files\Java\jdk-17`）、Android SDK（`C:\Users\22812\AppData\Local\Android\Sdk`，含 `platforms/android-34`、`android-36`、`build-tools/34.0.0..37.0.0`、`platform-tools/adb.exe`）与缓存 Gradle `8.13`；当前 `adb devices` 无已连接真机，真机声学/摄像头/Device Owner 现场实测列入 `pending live checks`。
- A-7: 全仓既有安卓代码检索记录 | use: search-verified
  | impact: 已检视 `D:\Desktop\赛博换装\shanshang\apps/`（仅有 `admin`、`device`、`server`）与仓库根目录，无任何既有 Android/Kotlin/Gradle 工程或 OTA 清单规范。

## Exemplars

- E-1: Windows Kiosk 原生桥与设备身份规范 → `D:\Desktop\赛博换装\magicmirror-dual\electron\preload.cjs:32-117`、`shanshang-identity.cjs`
- E-2: 仓库管理脚本动作规范 → `D:\Desktop\赛博换装\shanshang\scripts\manage.py`

## Carriers

- C-1: 安卓工程模块 → 新增 `apps/android/`（Gradle 8.13 + Kotlin + AndroidX + ViewBinding，包名 `top.ntylxxgc.shanshang.kiosk`，应用名 `闪裳Live`） | minting required（全仓无既有安卓工程）
- C-2: 网页兼容桥 → 原生 `@JavascriptInterface`（`_ShanshangNative`）+ 注入到可信同源的 `window.MagicMirrorKiosk` 异步 Promise 包装层 | minting required（零改动 `apps/device` 的唯一桥梁）
- C-3: 持久化原生设备身份与配置存储 → `IdentityStore`（Android Keystore AES-GCM / `EncryptedSharedPreferences` 持久化 `installationToken` + 基于 `ANDROID_ID` 派生的 10 位 `shellCode`）+ `KioskPrefs`（服务器地址、屏幕方向、首选镜头、清晰度覆盖、维护 PIN 盐值哈希） | minting required
- C-4: Kiosk 与 Device Owner 管控器 → `KioskDeviceAdminReceiver`（`DeviceAdminReceiver`）+ `BootReceiver`（开机自启）+ `KioskController`（沉浸全屏、常亮、Lock Task 强锁、空闲重启） | minting required
- C-5: 原生维护面板与安全配置 → 左上角 5 连点 + PIN 验证弹窗（维护地址、方向、镜头、WebView 版本、权限自检、手动更新、退出 Lock Task）+ `network_security_config.xml`（Release 禁明文与用户代理 CA）+ R8 混淆规则 | minting required
- C-6: 轻量 OTA 更新器与服务端静态清单规范 → `OtaUpdater`（HTTPS 同源拉取 `latest.json` → 校验 `versionCode` / `packageName` / SHA-256 → 空闲时 Device Owner 静默安装或普通安装确认）+ `deploy/download/android/latest.json.example` 模板与运维脚本 | minting required
- C-7: 管理脚本构建与测试动作 → 扩展 `scripts/manage.py` 新增 `android-test` / `android-build` 动作 | reuse / extend existing carrier
