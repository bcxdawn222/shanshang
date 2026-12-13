# Tasks: android-device-kiosk

> 依据 `proposal.md`（已于 2026-11-29 08:46 批准）与 `design.md`。所有验证优先通过 `scripts/manage.py` 执行；`apps/device`、`apps/server`、`deploy/nginx` 保持零改动。

## Group 1 工程底座、安全配置与数据层

- [x] 1.1 创建 `apps/android/` Gradle 8.13 + Kotlin 2.2 工程骨架（`settings.gradle.kts`、`build.gradle.kts`、`gradle.properties`、本地缓存 Gradle 8.13、`app/build.gradle.kts`：`applicationId = "top.ntylxxgc.shanshang.kiosk"`、`minSdk = 29`、`targetSdk = 34`、`compileSdk = 36`、R8 Release 混淆、环境变量驱动 Release 签名）。 | deps: — | 验收：JDK 17 + `ANDROID_HOME` 下构建与任务执行退出 0。
- [x] 1.2 配置 `AndroidManifest.xml`（`HOME` 默认桌面、竖屏默认、`BOOT_COMPLETED`、`MY_PACKAGE_REPLACED`、`DeviceAdminReceiver`、`FileProvider`、`CAMERA`/`RECORD_AUDIO`/`ACCESS_NETWORK_STATE`/`ACCESS_WIFI_STATE`/`ACCESS_FINE_LOCATION`/`ACCESS_COARSE_LOCATION`/`REQUEST_INSTALL_PACKAGES`）、`src/release/res/xml/network_security_config.xml`、`src/debug/res/xml/network_security_config.xml`、`proguard-rules.pro` 与中文应用名/图标资源。 | deps: 1.1 | 验收：`assembleRelease` 与 `aapt2` 清单/资源树核验通过，无明文放行且仅信任 `system` CA。
- [x] 1.3 实现 `OriginPolicy.kt`（受信任同源白名单、Release 禁明文 URL 校验）、`KioskPrefs.kt`（加载地址、方向、镜头偏好、清晰度档位、PIN 盐值哈希与 5 错 60s 锁定，配合 `PinManager.kt`）与 `IdentityStore.kt`（Keystore AES-GCM 持久化 `token` + 10 位 `shellCode`，支持迁入合法 `previous.token`、原子写入、损坏显式报错）。 | deps: 1.1 | 验收：JVM 单测 `OriginPolicyTest`、`PinAndCornerTapTest`、`IdentityStoreTest` 全部通过。

## Group 2 Kiosk 管控、硬件适配与 JS 兼容桥

- [x] 2.1 实现 `KioskDeviceAdminReceiver.kt`、`BootReceiver.kt`（同时承接 `BOOT_COMPLETED` / `LOCKED_BOOT_COMPLETED` / `MY_PACKAGE_REPLACED`）、`KioskController.kt`（沉浸全屏、屏幕常亮、方向切换、Device Owner 探测、Lock Task 启停、空闲重启）。 | deps: 1.2, 1.3 | 验收：构建、Lint 与契约单测验证 Device Owner 能力门控（非 Device Owner 不挂载/执行 `reboot`）。
- [x] 2.2 实现 `HardwareAdapter.kt`（`CameraManager` 枚举前后/外接 USB 摄像头与权限/开关状态、`ConnectivityManager` 网络状态、`WifiManager` 扫描与系统网络面板/Device Owner 建议连接）与 `WebViewDiagnostics.kt`（Chromium 版本号解析与 <105 升级预警）。 | deps: 1.3 | 验收：JVM 单测覆盖 `CameraStatus` 5 字段结构、Wi-Fi 安全映射、WebView 版本解析边界（104/105/120）。
- [x] 2.3 实现 `KioskJsBridge.kt` 与 `assets/kiosk_bridge.js`：注入冻结版 `window.MagicMirrorKiosk` 异步 Promise 包装（严格对齐 `design.md §2.1` 全部方法，非 Device Owner 不挂载 `restartWindowsComputer`）、主线程同源校验、可选首选镜头 `getUserMedia` 包装与页面跳转清理悬挂 Promise。 | deps: 2.1, 2.2 | 验收：`KioskBridgeContractTest` 全部通过，覆盖桥接 JSON 契约、同源拦截与非 Device Owner 隐藏重启方法。

## Group 3 WebView 宿主、离线兜底、维护面板与 OTA

- [x] 3.1 实现 `MainActivity.kt`（含内置 `WebViewClient` / `WebChromeClient`）：硬件加速 WebView、`setWebContentsDebuggingEnabled(BuildConfig.DEBUG)`、`mediaPlaybackRequiresUserGesture = false`、启动申请 `CAMERA`+`RECORD_AUDIO`、同源自动放行 `onPermissionRequest`、外链拦截、品牌原生断网兜底页（指数退避重连 + `NetworkCallback` 恢复即重连）。 | deps: 2.3 | 验收：单测与 `lintDebug`、`assembleRelease` 全部通过。
- [x] 3.2 实现 `CornerTapDetector.kt`（左上角 120×120dp 2.5s 内 5 连点不阻塞普通单击）与 `MaintenanceDialog.kt`（PIN 验证、设备身份与 WebView 诊断、测试地址/方向/首选镜头/清晰度设置、打开系统网络、手动更新、临时退出 Lock Task、修改 PIN）。 | deps: 1.3, 2.2, 3.1 | 验收：`PinAndCornerTapTest` 验证 5 连点窗口与误触重置、PIN 验证/锁定/修改流程。
- [x] 3.3 实现 `OtaManifest.kt` 与 `OtaUpdater.kt`（解析校验 `latest.json`：schemaVersion/versionCode/minAndroidSdk/同源 HTTPS/sizeBytes/SHA-256/APK 包名与版本；监听 `setUpdateInstallIdle` 空闲信号；Device Owner 走 `PackageInstaller.Session` 静默提交，普通安装经 `FileProvider` 提示确认安装）。 | deps: 1.3, 2.1 | 验收：`OtaAndDiagnosticsTest` 覆盖清单解析、降级拒装、明文/跨站 URL 拒装、SHA-256 校验与空闲门控。

## Group 4 构建脚本、交付模板、文档与全量验收

- [x] 4.1 在 `scripts/manage.py` 增加 `android-test`（设置 JDK 17 + `ANDROID_HOME` 跑 `testDebugUnitTest lintDebug`）与 `android-build`（跑 `assembleDebug assembleRelease`），不改其他既有动作。 | deps: 3.3 | 验收：`python scripts/manage.py android-test`（21/21 单测 + Lint）、`android-build` 与 `typecheck` 均退出 0。
- [x] 4.2 新增 `deploy/download/android/latest.json.example` 模板与 `docs/04-部署运维/安卓广告机Kiosk部署与DeviceOwner指南.md`（覆盖标准 APK 安装、Device Owner `adb` 一键激活与解除、外接 USB 摄像头/带麦摄像头排障、OTA 发布与 SHA-256 生成、维护 PIN 与回滚步骤）。 | deps: 3.3 | 验收：文档与模板路径完整、命令与工程配置逐字一致。
- [x] 4.3 最终打包与静态安全核验：核验生成的 Debug/Release APK 包名、SDK 版本、`debuggable=false`、`network_security_config`（`res/8G.xml`：`cleartextTrafficPermitted=false` + 仅 `system` CA）、R8 `mapping.txt` 存在、`DEVLOG:` 命中 0；核验 `apps/device`、`apps/server`、`apps/admin`、`deploy/nginx`、`magicmirror-dual` 零改动；`pending live checks`（真机 WebRTC、外接 USB 摄像头、带麦语音与 Device Owner 现场验收）与独立 `$spec-verify`（待用户授权）已记录。 | deps: 4.1, 4.2 | 验收：主 Agent 自检全部退出 0，等待用户授权独立验证或真机实测。
