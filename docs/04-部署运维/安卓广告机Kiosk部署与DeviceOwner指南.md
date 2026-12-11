# 闪裳Live 安卓广告机 Kiosk 部署与 Device Owner 运维指南

## 1. 适用硬件与系统基线
- **最低系统**：Android 10（API 29）及以上，推荐 RK3568 / RK3588 商显安卓板卡或安卓平板（ARM64 / ARMv7 通用）。
- **System WebView 要求**：建议 **Chromium 105+**（应用启动时会自动检测版本，低于 105 会在顶部提示升级 Android System WebView）。
- **默认生产地址**：`https://ntylxxgc.top/mc/`（与 Windows 1.0.8 设备端共享同一套合作版网页，零改动网页即可使用全部实时试穿、推荐、角色与语音功能）。
- **应用包名**：`top.ntylxxgc.shanshang.kiosk`（Debug 联调包为 `top.ntylxxgc.shanshang.kiosk.debug`）。

## 2. 本地测试与签名构建（开发机）
- 运行单元测试与 Android Lint：
  ```powershell
  python scripts/manage.py android-test
  ```
- 打出 Debug 与 Release APK：
  ```powershell
  python scripts/manage.py android-build
  ```
- **正式发布签名（严禁将 keystore 提交进仓库）**：在终端设置环境变量后再运行 `android-build`：
  ```powershell
  $env:ANDROID_KEYSTORE_PATH='D:\keys\shanshang-android-release.jks'
  $env:ANDROID_KEYSTORE_PASS='<keystore-password>'
  $env:ANDROID_KEY_ALIAS='shanshang'
  $env:ANDROID_KEY_PASS='<key-password>'
  python scripts/manage.py android-build
  ```
  产物位于 `apps/android/app/build/outputs/apk/release/`，混淆映射表位于 `apps/android/app/build/outputs/mapping/release/mapping.txt`。

## 3. 两种装机模式

### 3.1 标准模式（免 Root / 免电脑，即装即用）
1. 将签名后的 Release APK 拷贝至安卓广告机直接安装并打开。
2. 首次启动授予「摄像头」与「麦克风」权限；如需在应用内查看附近 Wi-Fi 列表，可一并授予位置权限。
3. 在系统「设置 → 应用 → 默认应用 → 主屏幕应用（桌面）」中将「闪裳Live」设为默认桌面，即可开机自动拉起并防止按 Home 键退出。

### 3.2 Device Owner 强管控模式（门店推荐，免 Root）
激活后自动解锁 **Lock Task 强锁屏（防顾客划出状态栏/多任务）**、**网页设置页远程重启**与**试穿空闲时无人值守静默 OTA 更新**。

**前置条件**：设备未登录任何 Google/厂商系统账号（新机或恢复出厂后最佳），已开启 USB 调试。
1. 安装正式签名 APK：
   ```powershell
   adb install -r apps/android/app/build/outputs/apk/release/app-release.apk
   ```
2. 执行一次 Device Owner 激活：
   ```powershell
   adb shell dpm set-device-owner top.ntylxxgc.shanshang.kiosk/.kiosk.KioskDeviceAdminReceiver
   ```
3. 如需解除（仅开发测试机，Release 正式机可先通过维护面板退出 Lock Task）：
   ```powershell
   adb shell dpm remove-active-admin top.ntylxxgc.shanshang.kiosk/.kiosk.KioskDeviceAdminReceiver
   ```

## 4. 隐藏维护面板与排障
- **呼出方式**：在屏幕**左上角 120dp×120dp 区域内 2.5 秒连续点击 5 次**，输入 6 位运维 PIN 码（初始默认 `886629`，连续输错 5 次锁定 60 秒；**门店交付前务必在面板内修改为门店专用 PIN**）。
- **面板功能**：
  - 查看固定设备 `shellCode`、版本、Device Owner 状态、System WebView 版本、摄像头/麦克风授权状态；
  - 切换加载地址（Release 仅允许 `https://`，Debug 包可填局域网 `http://` 测试地址）；
  - 切换屏幕方向（默认锁定竖屏 / 跟随系统 / 横屏）；
  - 指定首选摄像头（兼容前后双摄与外接 USB UVC 摄像头，免改网页即生效）与试穿清晰度档位（标准 `720×1280@24fps` / 低配流畅 `540×960@20fps`）；
  - 一键打开系统 Wi-Fi 面板、手动检查 OTA 更新、临时退出 Lock Task 强锁屏。

## 5. OTA 自更新发布与回滚
复用现网 Nginx 的 `/mc/download/` 托管目录（零 Nginx 改动）：
1. 构造新版本 `versionCode` 递增的签名 Release APK，计算 SHA-256 与字节大小：
   ```powershell
   python -c "import hashlib,os,sys; p=sys.argv[1]; print('sha256:', hashlib.sha256(open(p,'rb').read()).hexdigest()); print('sizeBytes:', os.path.getsize(p))" <path-to-apk>
   ```
2. 参照 `deploy/download/android/latest.json.example` 生成 `latest.json`，将 APK 与 `latest.json` 上传至服务器 `/opt/shanshang/downloads/current/android/`。
3. 客户端每 30 分钟（或在维护面板点手动检查）拉取 `https://ntylxxgc.top/mc/download/android/latest.json`，校验同源 HTTPS、版本号、SHA-256 与包名后，**仅在网页试穿空闲时**执行安装（Device Owner 静默安装并自动拉起，普通安装弹系统确认）。
4. **回滚**：将服务器 `android/latest.json` 恢复为上一版本或临时移除即可停止推送；已升级设备可通过 `adb install -r -d <old.apk>` 或卸载重装回退。
