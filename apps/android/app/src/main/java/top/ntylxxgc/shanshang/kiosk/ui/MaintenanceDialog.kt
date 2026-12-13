package top.ntylxxgc.shanshang.kiosk.ui

import android.app.Activity
import android.text.InputFilter
import android.text.InputType
import android.widget.ArrayAdapter
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import top.ntylxxgc.shanshang.kiosk.BuildConfig
import top.ntylxxgc.shanshang.kiosk.config.KioskPrefs
import top.ntylxxgc.shanshang.kiosk.config.OrientationMode
import top.ntylxxgc.shanshang.kiosk.config.TryonProfile
import top.ntylxxgc.shanshang.kiosk.hardware.CameraPreferenceHint
import top.ntylxxgc.shanshang.kiosk.hardware.HardwareAdapter
import top.ntylxxgc.shanshang.kiosk.hardware.WebViewDiagnostics
import top.ntylxxgc.shanshang.kiosk.kiosk.KioskController
import top.ntylxxgc.shanshang.kiosk.ota.OtaCheckOutcome
import top.ntylxxgc.shanshang.kiosk.ota.OtaUpdater
import top.ntylxxgc.shanshang.kiosk.security.IdentityStore
import top.ntylxxgc.shanshang.kiosk.security.OriginPolicy
import top.ntylxxgc.shanshang.kiosk.security.PinCheckResult
import top.ntylxxgc.shanshang.kiosk.security.PinManager

class MaintenanceDialog(
    private val activity: Activity,
    private val prefs: KioskPrefs,
    private val pinManager: PinManager,
    private val identityStore: IdentityStore,
    private val hardware: HardwareAdapter,
    private val kioskController: KioskController,
    private val otaUpdater: OtaUpdater,
    private val onSettingsApplied: () -> Unit,
) {
    fun showPinGate() {
        val input = EditText(activity).apply {
            hint = "请输入 6 位运维 PIN 码"
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            filters = arrayOf(InputFilter.LengthFilter(6))
        }
        val container = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            val pad = dp(20)
            setPadding(pad, dp(12), pad, 0)
            addView(input)
        }
        AlertDialog.Builder(activity)
            .setTitle("运维维护入口")
            .setView(container)
            .setNegativeButton("取消", null)
            .setPositiveButton("验证") { _, _ ->
                when (val result = pinManager.verify(input.text?.toString().orEmpty())) {
                    PinCheckResult.Success -> showPanel()
                    is PinCheckResult.Wrong ->
                        toast("PIN 码错误，还可尝试 ${result.remainingAttempts} 次")
                    is PinCheckResult.Locked ->
                        toast("输错次数过多，请 ${result.remainingSeconds} 秒后再试")
                }
            }
            .show()
    }

    private fun showPanel() {
        val wvInfo = WebViewDiagnostics.inspect(BuildConfig.MIN_RECOMMENDED_WEBVIEW_MAJOR)
        val cameras = hardware.listCameras()
        val shellCode = runCatching { identityStore.currentShellCode() }.getOrElse { "读取失败" }
        val networks = hardware.getNetworkConnections()
            .joinToString(" / ") { "${it.type}:${it.name}" }
            .ifEmpty { "未连接" }

        val summaryText = buildString {
            appendLine("设备标识 (shellCode)：$shellCode")
            appendLine("应用版本：${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})")
            appendLine("管控模式：${if (kioskController.isDeviceOwner()) "Device Owner（强锁+静默升级）" else "标准安装"}")
            appendLine("System WebView：${wvInfo.packageName} ${wvInfo.versionName}${if (wvInfo.outdated) " [建议升级]" else ""}")
            appendLine("当前网络：$networks")
            appendLine("权限状态：摄像头=${if (hardware.hasCameraPermission()) "已授权" else "未授权"} · 麦克风=${if (hardware.hasAudioPermission()) "已授权" else "未授权"}")
            appendLine("检测到镜头：${if (cameras.isEmpty()) "无" else cameras.joinToString("、") { it.name }}")
        }

        val urlInput = EditText(activity).apply {
            setText(prefs.targetUrl)
            hint = BuildConfig.DEFAULT_KIOSK_URL
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        }

        val orientationSpinner = Spinner(activity).apply {
            val items = OrientationMode.entries.map { it.label }
            adapter = ArrayAdapter(activity, android.R.layout.simple_spinner_dropdown_item, items)
            setSelection(OrientationMode.entries.indexOf(prefs.orientationMode).coerceAtLeast(0))
        }

        val cameraHints = mutableListOf(Triple("自动（优先前置/默认）", CameraPreferenceHint.AUTO, null as String?))
        cameras.forEach { cam ->
            cameraHints.add(Triple(cam.name, CameraPreferenceHint.encode(cam), cam.id))
        }
        cameraHints.add(Triple("优先外接 USB（按关键词 usb / external 匹配）", CameraPreferenceHint.KEYWORD_USB, null))
        val cameraSpinner = Spinner(activity).apply {
            adapter = ArrayAdapter(activity, android.R.layout.simple_spinner_dropdown_item, cameraHints.map { it.first })
            val idx = cameraHints.indexOfFirst { (_, value, camId) ->
                CameraPreferenceHint.matchesSavedPreference(prefs.preferredCameraHint, value, camId)
            }.coerceAtLeast(0)
            setSelection(idx)
        }

        val profileSpinner = Spinner(activity).apply {
            val items = TryonProfile.entries.map { it.label }
            adapter = ArrayAdapter(activity, android.R.layout.simple_spinner_dropdown_item, items)
            setSelection(TryonProfile.entries.indexOf(prefs.tryonProfile).coerceAtLeast(0))
        }

        val newPinInput = EditText(activity).apply {
            hint = "留空不修改；填 6 位数字更新维护 PIN"
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            filters = arrayOf(InputFilter.LengthFilter(6))
        }

        val content = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            val pad = dp(18)
            setPadding(pad, dp(12), pad, dp(12))
            addView(TextView(activity).apply { text = summaryText; textSize = 13f })
            addView(label("加载地址（生产仅允许 https://）"))
            addView(urlInput)
            addView(label("屏幕方向"))
            addView(orientationSpinner)
            addView(label("首选摄像头（免改网页生效）"))
            addView(cameraSpinner)
            addView(label("试穿推流清晰度"))
            addView(profileSpinner)
            addView(label("修改运维 PIN 码（可选）"))
            addView(newPinInput)
        }
        val scroll = ScrollView(activity).apply { addView(content) }

        AlertDialog.Builder(activity)
            .setTitle("闪裳Live 安卓维护面板")
            .setView(scroll)
            .setNeutralButton("系统工具…") { _, _ -> showQuickTools() }
            .setNegativeButton("关闭", null)
            .setPositiveButton("保存并刷新") { _, _ ->
                try {
                    val rawUrl = urlInput.text?.toString().orEmpty()
                    val validatedUrl = OriginPolicy.validateTargetUrl(rawUrl, BuildConfig.DEBUG)
                    val selectedOrientation = OrientationMode.entries[orientationSpinner.selectedItemPosition]
                    val selectedCameraHint = cameraHints[cameraSpinner.selectedItemPosition].second
                    val selectedProfile = TryonProfile.entries[profileSpinner.selectedItemPosition]
                    val pinCandidate = newPinInput.text?.toString().orEmpty().trim()
                    if (pinCandidate.isNotEmpty()) {
                        pinManager.validatePinFormat(pinCandidate)
                    }
                    prefs.targetUrl = validatedUrl
                    prefs.orientationMode = selectedOrientation
                    prefs.preferredCameraHint = selectedCameraHint
                    prefs.tryonProfile = selectedProfile
                    if (pinCandidate.isNotEmpty()) {
                        pinManager.updatePin(pinCandidate)
                    }
                    toast("配置已保存，正在刷新页面")
                    onSettingsApplied()
                } catch (e: Exception) {
                    toast(e.message ?: "保存失败")
                }
            }
            .show()
    }

    private fun showQuickTools() {
        val actions = mutableListOf(
            "打开系统 Wi-Fi / 网络设置" to { hardware.openSystemNetworkPanel() },
            "手动检查 APK 更新" to { triggerManualOta() },
            "恢复默认生产地址 (${BuildConfig.DEFAULT_KIOSK_URL})" to {
                prefs.targetUrl = BuildConfig.DEFAULT_KIOSK_URL
                onSettingsApplied()
            },
        )
        if (kioskController.isDeviceOwner()) {
            if (kioskController.isLockTaskMaintenanceBypassActive()) {
                actions.add("立即恢复 Lock Task 强锁屏" to {
                    kioskController.resumeLockTaskAfterMaintenance(activity)
                    toast("已恢复强锁屏")
                })
            } else {
                actions.add("临时退出 Lock Task 强锁屏（10 分钟）" to {
                    val exited = kioskController.stopLockTaskForMaintenance(activity)
                    toast(if (exited) "已临时退出强锁屏（10 分钟内不会自动重锁）" else "退出强锁屏失败，请重试")
                })
            }
            actions.add("立即重启广告机" to {
                runCatching { kioskController.rebootDevice() }
                    .onFailure { toast(it.message ?: "重启失败") }
            })
        }
        AlertDialog.Builder(activity)
            .setTitle("运维工具")
            .setItems(actions.map { it.first }.toTypedArray()) { _, which ->
                actions[which].second.invoke()
            }
            .setNegativeButton("返回", null)
            .show()
    }

    private fun triggerManualOta() {
        toast("正在检查更新…")
        otaUpdater.checkAsync(manual = true) { outcome ->
            activity.runOnUiThread {
                when (outcome) {
                    OtaCheckOutcome.UpToDate -> toast("当前已是最新版本 (${BuildConfig.VERSION_NAME})")
                    is OtaCheckOutcome.Deferred -> toast("已下载 v${outcome.manifest.versionName}，空闲后自动安装")
                    is OtaCheckOutcome.Ready -> {
                        if (outcome.silentTriggered) {
                            toast("正在静默安装 v${outcome.manifest.versionName}，稍后自动重启")
                        } else {
                            toast("发现新版本 v${outcome.manifest.versionName}")
                        }
                    }
                    is OtaCheckOutcome.Failed -> toast("更新检查失败：${outcome.reason}")
                }
            }
        }
    }

    private fun label(text: String): TextView = TextView(activity).apply {
        this.text = text
        textSize = 12f
        setPadding(0, dp(10), 0, dp(2))
    }

    private fun dp(value: Int): Int = (value * activity.resources.displayMetrics.density).toInt()

    private fun toast(msg: String) {
        Toast.makeText(activity, msg, Toast.LENGTH_LONG).show()
    }
}
