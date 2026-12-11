# Design: android-device-kiosk

> 输入：`index.md`（R-1..R-8 / A-1..A-7 / E-1..E-2 / C-1..C-7）、`research.md`（DEC-1..DEC-8）。
> 约束：`apps/device/` 零改动；`apps/server/` 零改动；`deploy/nginx/shanshang.conf` 零改动（复用现有 `/mc/download/`）。

## 1. Architecture

### 1.1 系统结构图

```mermaid
flowchart TB
  subgraph AND[安卓 Kiosk 外壳 apps/android · Kotlin · minSdk 29 / targetSdk 34]
    ACT[MainActivity<br/>全屏沉浸 · 常亮 · 方向控制 · 5连点维护触发]
    WV[KioskWebView<br/>硬件加速 · 同源导航守卫 · 自动放行音视频权限]
    BR[KioskJsBridge<br/>_ShanshangNative ↔ window.MagicMirrorKiosk]
    ID[IdentityStore<br/>Keystore AES-GCM 持久化 token + shellCode]
    HW[HardwareAdapter<br/>Camera2 列表/开关 · Connectivity/Wi-Fi 面板]
    KIO[KioskController + DeviceAdminReceiver<br/>标准桌面模式 / Device Owner 强锁 & 静默重启]
    OTA[OtaUpdater<br/>空闲检测 · SHA-256/包名校验 · 静默/引导安装]
    MNT[MaintenanceDialog<br/>PIN 校验 · 地址/方向/镜头/WebView诊断/手动更新]
  end

  subgraph WEB[既有设备网页 apps/device · 零改动]
    DEV[https://ntylxxgc.top/mc/<br/>试穿 · 推荐 · 角色 · 语音智能体]
  end

  subgraph SRV[既有线上托管 deploy/nginx]
    DL[https://ntylxxgc.top/mc/download/android/latest.json + .apk]
  end

  ACT --> WV --> DEV
  DEV <-->|window.MagicMirrorKiosk Promise| BR
  BR --> ID
  BR --> HW
  BR --> KIO
  BR -->|setUpdateInstallIdle| OTA
  ACT -->|左上角5连点+PIN| MNT
  MNT --> HW
  MNT --> KIO
  MNT --> OTA
  OTA -->|HTTPS + SHA-256| DL
```

### 1.2 启动、鉴权与空闲 OTA 时序

```mermaid
sequenceDiagram
  autonumber
  actor OP as 运维/开机启动
  participant A as MainActivity / KioskController
  participant W as KioskWebView
  participant B as KioskJsBridge / IdentityStore
  participant D as 闪裳Live 网页(/mc/)
  participant O as OtaUpdater
  OP->>A: 开机自启 / 启动应用
  A->>A: 应用竖屏锁定 + 沉浸全屏 + 常亮；若为 Device Owner 启动 Lock Task
  A->>A: 检查 System WebView 版本（<105 显示升级提示横幅）并申请 CAMERA/RECORD_AUDIO 权限
  A->>W: 加载目标 URL（默认 https://ntylxxgc.top/mc/）
  W->>B: 校验 origin 属于允许白名单 → 注入 window.MagicMirrorKiosk
  D->>B: getShanshangIdentity(previous)
  B->>B: 校验当前 WebView URL 同源；从 Keystore 读或首次生成 43位 token + 10位 shellCode
  B-->>D: Promise resolve { token, shellCode }
  D->>D: POST /sl/api/device/register 完成固定身份注册
  D->>B: 试穿中 setUpdateInstallIdle(false) / 空闲后 setUpdateInstallIdle(true)
  B->>O: 通知空闲状态
  O->>O: 定时或手动拉取 latest.json → 校验同源 HTTPS / versionCode / SHA-256 / 包名
  alt Device Owner 且空闲
    O->>O: PackageInstaller 静默安装 → MY_PACKAGE_REPLACED 自动重启
  else 普通安装且空闲
    O->>A: 显示“发现新版本”轻提示或维护面板点击安装 → 系统安装确认
  end
```

## 2. Interfaces（桥接与更新契约）

### 2.1 `window.MagicMirrorKiosk` 兼容桥契约（与 `apps/device` 严格逐字对齐）

原生通过 `WebView.addJavascriptInterface(KioskJsBridge, "_ShanshangNative")` 暴露底层异步分发器 `invoke(callId, method, argsJson)`；页面加载时（`onPageStarted` 注入，且幂等防重复）挂载 `window.MagicMirrorKiosk`（`Object.freeze`），将每个方法包装为标准 `Promise`，由原生通过主线程 `evaluateJavascript("window.__shanshangBridgeResolve(callId, ok, payloadJson)")` 回传结果。**原生入口第一行必须在主线程校验 `webView.url` 属于允许来源（见 §2.4），非允许来源直接拒绝并返回错误，绝不触碰 `IdentityStore` 或系统能力。**

| 方法 | 入参 | 返回 Promise 结构（严格匹配 `apps/device` 解析器） | 安卓实现细节 |
|---|---|---|---|
| `getShanshangIdentity(previous)` | `previous?: { token?: string } \| null` | `{ token: string, shellCode: string }`（`token` 匹配 `/^[A-Za-z0-9_-]{43,128}$/`，`shellCode` 匹配 `/^[A-F0-9]{10}$/`） | `shellCode` = `SHA-256("shanshang-android-v1:" + ANDROID_ID)` 前 10 位大写十六进制；`token` = 首次优先迁移合法 `previous.token`，否则 `SecureRandom(32)` base64url（43 字符），写入 Keystore AES-GCM 加密文件，文件损坏抛明确中文错误（不静默重置导致设备掉绑） |
| `getCameraStatus()` | 无 | `{ enabled: boolean, userDenied: boolean, desktopDenied: boolean, systemDenied: boolean, devices: Array<{ name: string, disabled: boolean }> }` | 枚举 `CameraManager.cameraIdList`（按 `LENS_FACING_FRONT/BACK/EXTERNAL` 命名，如 `前置摄像头 (0)`、`外接 USB 摄像头 (2)`）；`userDenied = !hasCameraPerm`、`desktopDenied = false`、`systemDenied = !hasCameraFeature`、`enabled = hasCameraPerm && !prefs.cameraDisabled && devices.isNotEmpty()` |
| `setCameraEnabled(enabled)` | `boolean` | 同 `getCameraStatus()` | `enabled=false` 时置 `prefs.cameraDisabled = true` 并拒绝后续 WebView 视频授权；`enabled=true` 时置 `false`，若未获系统 `CAMERA` 权限则唤起系统权限弹窗并在回调后返回最新状态 |
| `getNetworkStatus()` | 无 | `{ connections: Array<{ type: 'wifi' \| 'ethernet', name: string }> }` | 读取 `ConnectivityManager.activeNetwork` 与 `NetworkCapabilities`；识别 `TRANSPORT_WIFI`（取当前 SSID 或 `"Wi-Fi"`）和 `TRANSPORT_ETHERNET`（`"以太网"`） |
| `listWifiNetworks()` | 无 | `{ networks: Array<{ ssid: string, security: 'open'\|'wpa'\|'wpa2'\|'wpa3'\|'other', encryption: string }>, message: string }` | 若已授 `ACCESS_FINE_LOCATION` 且 Wi-Fi 开启，返回 `WifiManager.scanResults` 去重映射结果；否则返回空列表 + `message: "请在维护面板或系统网络设置中切换 Wi-Fi"` |
| `connectWifi(network)` | `{ ssid, security, encryption, password }` | `{ started: boolean, message?: string }` | 若为 Device Owner 则通过 `WifiManager.addNetworkSuggestions` 添加配置并返 `{ started: true }`；普通安装唤起 `Settings.Panel.ACTION_INTERNET_CONNECTIVITY`（或 `ACTION_WIFI_SETTINGS`）并返 `{ started: false, message: "已打开系统网络设置，请在面板中完成连接" }` |
| `setUpdateInstallIdle(isIdle)` | `boolean` | `{ ok: true }` | 更新 `OtaUpdater.setIdle(isIdle)`；仅空闲时执行静默装包或弹窗提示 |
| `getTryonSdkSettings()` | 无 | `{ width: number, height: number, fps: number, maxKbps: number }` | 默认 `{ width: 720, height: 1280, fps: 24, maxKbps: 3000 }`，可在维护面板下调（如 `540×960@20fps` 适配低配板卡） |
| `getShellAppVersion()` | 无 | `{ version: string, versionCode: number, platform: 'android', deviceOwner: boolean }` | 返回 `BuildConfig.VERSION_NAME`、`VERSION_CODE` 与当前管控模式 |
| `restartWindowsComputer()` | 无 | `{ restart: true }` | **仅在 `isDeviceOwner == true` 时挂载到 `window.MagicMirrorKiosk`**，内部调用 `DevicePolicyManager.reboot(admin)`；非 Device Owner 时不挂载该方法，网页 `deviceSettings.ts:36` 自动隐藏重启按钮。**不挂载 `shutdownWindowsComputer`** |

> **镜头选择与网页兼容（DEC-5）**：维护面板支持选择“默认前置/自动”或指定摄像头 ID（如外接 USB UVC 摄像头），通过拦截/包装注入脚本（在 `navigator.mediaDevices.getUserMedia` 请求 `video` 且未指定 `deviceId` 时按维护面板选定的 `preferredCameraLabel` / `facingMode` 补充首选约束，失败自动回退原始约束），做到**无需修改 `apps/device` 源码即可在平板/USB 双摄上切镜头**。

### 2.2 OTA 清单契约（`https://ntylxxgc.top/mc/download/android/latest.json`）

```json
{
  "schemaVersion": 1,
  "versionCode": 10002,
  "versionName": "1.0.2",
  "minAndroidSdk": 29,
  "apkUrl": "https://ntylxxgc.top/mc/download/android/ShanshangLive-Android-1.0.2.apk",
  "sha256": "64位小写十六进制SHA-256摘要",
  "sizeBytes": 4194304,
  "mandatory": false,
  "releaseNotes": "优化外接 USB 摄像头识别与语音回声稳定性"
}
```

**OTA 强校验规则（任一不通过即丢弃并记录错误，绝不调用安装器）**：
1. `schemaVersion === 1`、`versionCode > BuildConfig.VERSION_CODE`、`minAndroidSdk <= Build.VERSION.SDK_INT`。
2. `apkUrl` 必须为 `https://` 且 host 与清单 host 一致（生产仅限 `ntylxxgc.top` / `www.ntylxxgc.top`），禁止明文 HTTP 与跨站重定向（`followRedirects = false` 或每跳校验同源 HTTPS）。
3. `sizeBytes` 处于 `100 KiB .. 150 MiB`，实际下载流实时计数超限即中止。
4. 下载完成后逐字节计算 SHA-256，必须严格等于 `sha256`（64 位小写 hex）。
5. 调用 `PackageManager.getPackageArchiveInfo` 校验下载 APK 的 `packageName == BuildConfig.APPLICATION_ID` 且 `longVersionCode == versionCode`。
6. 安装时机：仅当 `OtaUpdater.isIdle == true` 时触发；Device Owner 走 `PackageInstaller.Session` 静默提交，配合 `PackageReplacedReceiver`（`MY_PACKAGE_REPLACED`）自动拉起 `MainActivity`；普通安装仅在用户/运维主动确认后经 `FileProvider` 拉起系统安装界面。

### 2.3 原生维护面板与防误触门禁

- **触发方式**：屏幕左上角 `120dp × 120dp` 透明监听热区（不消费单次点击，不影响页面原有左上角返回按钮），在 `2500ms` 内连续点击 **5 次**弹出 PIN 验证框。
- **PIN 安全**：6 位数字；本地仅存 `salt(16B) + PBKDF2/SHA-256` 哈希，初始默认 PIN 由构建配置注入（默认 `886629`，运维首次进入可修改，文档写明修改方法）；连续输错 5 次锁定 `60s`（时间戳持久化，杀进程不绕过）。
- **维护面板功能**：
  1. 设备身份只读信息：`shellCode`、应用版本、Device Owner 状态、System WebView 版本、当前网络 IP/类型；
  2. 加载地址配置：预设 `生产地址 (https://ntylxxgc.top/mc/)` 与自定义测试地址（Release 仅允许 `https://`；Debug 允许局域网 `http://`）；
  3. 屏幕方向切换：竖屏（默认）/ 跟随系统 / 横屏；
  4. 音视频与清晰度设置：摄像头列表、首选镜头选择、麦克风权限状态、试穿清晰度档位（标准 720×1280@24 / 低配 540×960@20）；
  5. 系统操作：打开系统 Wi-Fi 设置、手动检查/安装更新、重新加载网页、临时退出 Lock Task 回到系统桌面（运维排障用，仅 PIN 验证通过后可用）；
  6. 修改维护 PIN 码。

### 2.4 WebView 安全与网络白名单边界

- **允许来源（Trusted Origin）**：生产默认 `https://ntylxxgc.top` 与 `https://www.ntylxxgc.top`（外加维护面板显式保存的受信任测试源，Release 要求 HTTPS）；页面内请求接口 `/sl/api/*` 同属同源。
- **导航拦截**：`shouldOverrideUrlLoading` 仅放行允许来源内的导航（避免点击未知外链跳出 Kiosk）；主文档加载网络错误时（`onReceivedError` / `onReceivedHttpError`）展示原生内置断网兜底页（品牌 Logo + 离线原因 + “打开 Wi-Fi” + 自动指数退避重试 `3s → 6s → 12s → 30s`），恢复联网（`ConnectivityManager.NetworkCallback`）后立即自动重连。
- **反逆向与防抓包配置**：
  - `src/release/res/xml/network_security_config.xml`：`cleartextTrafficPermitted="false"`，`<trust-anchors><certificates src="system" /></trust-anchors>`（明确排除 `user`，阻断代理抓包）。
  - `src/debug/res/xml/network_security_config.xml`：允许本地调试明文与用户证书。
  - `WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)`（Release 严格为 `false`）。
  - `minifyEnabled = true` + `shrinkResources = true`（R8 混淆与收缩），proguard 仅保留 `@JavascriptInterface` 与 `DeviceAdminReceiver` 入口类。
  - 禁止 `allowFileAccessFromFileURLs`、`allowUniversalAccessFromFileURLs`、`allowContentAccess`（默认关，仅经明确安全路径使用）。

## 3. Data Model（本地持久化结构）

无远端数据库变更；所有状态保存在 App 私有目录（`Context.filesDir`）：
1. **`identity.enc`**（`IdentityStore`，Android Keystore `AES/GCM/NoPadding` 加密 JSON）：
   - `{ "version": 1, "androidIdHash": "<64-hex>", "shellCode": "<10-HEX>", "token": "<43-128 base64url>" }`
   - 原子写入（`.tmp` → `fsync` → `rename`），损坏时显式报错不静默覆盖。
2. **`kiosk_prefs`**（`SharedPreferences`，`MODE_PRIVATE`）：
   - `target_url`（默认 `https://ntylxxgc.top/mc/`）
   - `orientation_mode`（`portrait` | `auto` | `landscape`，默认 `portrait`）
   - `camera_disabled`（boolean，默认 `false`）
   - `preferred_camera_id`（string，默认空 = 自动）
   - `tryon_profile`（`standard` 720×1280@24/3000 | `lite` 540×960@20/1800）
   - `pin_salt` / `pin_hash` / `pin_fail_count` / `pin_lock_until_ms`
   - `ota_manifest_url`（默认 `https://ntylxxgc.top/mc/download/android/latest.json`）

## 4. Key Decisions

### KD-1 零改动网页接入：通过完整 `window.MagicMirrorKiosk` 异步兼容桥，而不是另写安卓专用前端分支（对应 DEC-1）
- **问题**：`apps/device` 已有 5 个文件直接依赖 `window.MagicMirrorKiosk` 的精确字段与 Promise 返回值（如 `api.js:71-78` 校验 10 位 `shellCode` 与 43–128 位 `token`）。若安卓发明一套新桥名（如 `window.AndroidKiosk`），就必须修改前端代码并长期维护双端分支判断。
- **方案**：安卓壳注入与 Windows Electron 完全同名的 `window.MagicMirrorKiosk` 异步桥（以 `_ShanshangNative` + `callId` Promise 队列承载异步操作），对不支持的能力（如非 Device Owner 重启、非 Root 关机）遵循前端既有特性探测规则（不挂载方法即自动隐藏按钮）。
- **代价**：部分方法名沿用历史命名（如 `restartWindowsComputer`）；JS 注入层需妥善处理页面刷新时的悬挂 Promise 清理与同源校验。
- **为何不选其他**：修改 `apps/device` 加平台分支 —— 违背用户 A8 零改动要求并扩大回归面；什么都不注入（裸套 WebView） —— 设备无法获得跨缓存清理稳定的硬件身份、无法自动放行摄像头/麦克风权限、无法在试穿空闲时触发 OTA。

### KD-2 标准安装 + Device Owner 双态自适应，而不是强绑定 Root 或商显主板私有 SDK（对应 DEC-3）
- **问题**：线下商显安卓板卡型号繁杂（RK3568、RK3588、安卓平板等），每家厂商的私有静默升级/开关机 SDK 都不兼容；若依赖 Root，采购和售后运维成本极高。
- **方案**：用 Android 官方公开 API 实现双态自适应：普通安装立即可用（HOME 默认桌面 + 沉浸全屏 + 常亮 + 开机自启 + 确认式更新）；出厂装机时只需执行一条标准 `adb shell dpm set-device-owner` 即可无 Root 解锁 Lock Task 强锁屏、静默重启与无人值守静默 OTA 升级。
- **代价**：普通安装下顾客仍可能通过特定系统手势或断电重进系统设置，且更新需要人手点一次确认；不做非 Root 定时关机（依赖商显板卡自身定时开关机设置）。
- **为何不选其他**：绑定特定板卡 SDK —— 换一批广告机主板即失效；放弃 Device Owner 支持 —— 门店正式部署无法实现无人值守静默升级与防顾客退出。

## 5. Migration / Compatibility

- **服务端与数据库**：零改动、无新迁移。
- **设备端网页 `apps/device`**：零改动，继续使用现有生产构建。
- **Nginx 与下载站**：复用 `deploy/nginx/shanshang.conf` 现有 `location ^~ /mc/download/`，只需按运维文档将 `latest.json` 与签名 APK 放入 `/opt/shanshang/downloads/current/android/` 即可提供下载与 OTA，零影响现有 Windows `MagicMirrorDual-Setup-1.0.8.exe`。
- **回滚方案**：安卓 APK 独立于线上服务，随时可卸载或覆盖安装旧版；删除 `apps/android/` 与 `scripts/manage.py` 新增的两个动作即彻底回退仓库改动。
