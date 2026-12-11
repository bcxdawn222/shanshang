package top.ntylxxgc.shanshang.kiosk.bridge

import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.WebView
import org.json.JSONObject
import top.ntylxxgc.shanshang.kiosk.BuildConfig
import top.ntylxxgc.shanshang.kiosk.config.BridgePrefs
import top.ntylxxgc.shanshang.kiosk.hardware.BridgeHardware
import top.ntylxxgc.shanshang.kiosk.kiosk.BridgeKioskState
import top.ntylxxgc.shanshang.kiosk.security.IdentityStore
import top.ntylxxgc.shanshang.kiosk.security.OriginPolicy
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

interface BridgeHost {
    fun onUpdateIdleChanged(isIdle: Boolean)
    fun requestCameraEnableFromBridge(onComplete: (JSONObject) -> Unit)
    fun onRetryNetwork()
}

class KioskBridgeDispatcher(
    private val identityStore: IdentityStore,
    private val hardware: BridgeHardware,
    private val prefs: BridgePrefs,
    private val kioskController: BridgeKioskState,
    private val allowCleartext: Boolean,
    private val host: BridgeHost,
) {
    fun requireTrustedOrigin(currentUrl: String?) {
        if (!OriginPolicy.isTrustedBridgeOrigin(currentUrl, prefs.targetUrl, allowCleartext)) {
            throw SecurityException("当前页面来源不在受信任白名单内，拒绝调用原生桥接")
        }
    }

    fun parseArgsStrict(argsJson: String): JSONObject {
        return if (argsJson.isBlank()) JSONObject() else JSONObject(argsJson)
    }

    fun parseCameraEnabledArg(argsJson: String): Boolean {
        val args = parseArgsStrict(argsJson)
        if (!args.has("enabled") || args.isNull("enabled")) {
            throw IllegalArgumentException("setCameraEnabled 缺少布尔参数 enabled")
        }
        val raw = args.get("enabled")
        if (raw !is Boolean) {
            throw IllegalArgumentException("setCameraEnabled 参数 enabled 必须为布尔值")
        }
        return raw
    }

    fun dispatch(method: String, argsJson: String, currentUrl: String?): JSONObject {
        requireTrustedOrigin(currentUrl)
        val args = parseArgsStrict(argsJson)
        return when (method) {
            "getShanshangIdentity" -> {
                val previous = args.optJSONObject("previous")
                val previousToken = previous?.optString("token", "")?.takeIf { it.isNotBlank() }
                val id = identityStore.loadOrCreate(previousToken)
                JSONObject().apply {
                    put("token", id.token)
                    put("shellCode", id.shellCode)
                }
            }
            "getCameraStatus" -> hardware.getCameraStatus().toJson()
            "setCameraEnabled" -> {
                val enabled = parseCameraEnabledArg(argsJson)
                prefs.cameraDisabled = !enabled
                hardware.getCameraStatus().toJson()
            }
            "getCellularStatus" -> hardware.getCellularStatusJson()
            "connectCellular" -> hardware.connectCellular(args)
            "getNetworkStatus" -> hardware.getNetworkStatusJson()
            "listWifiNetworks" -> hardware.listWifiNetworksJson()
            "connectWifi" -> {
                val ssid = args.optString("ssid", "").trim()
                val security = args.optString("security", "open").trim()
                val password = args.optString("password", "")
                if (ssid.isEmpty()) throw IllegalArgumentException("Wi-Fi 名称不能为空")
                hardware.connectWifi(ssid, security, password, kioskController.isDeviceOwner())
            }
            "openNetworkSettings" -> {
                hardware.openSystemNetworkPanel()
                JSONObject().put("ok", true)
            }
            "retryNetwork" -> {
                host.onRetryNetwork()
                JSONObject().put("ok", true)
            }
            "setUpdateInstallIdle" -> {
                val idle = args.optBoolean("isIdle", false)
                host.onUpdateIdleChanged(idle)
                JSONObject().put("ok", true)
            }
            "getTryonSdkSettings" -> {
                val profile = prefs.tryonProfile
                JSONObject().apply {
                    put("width", profile.width)
                    put("height", profile.height)
                    put("fps", profile.fps)
                    put("maxKbps", profile.maxKbps)
                }
            }
            "getShellAppVersion" -> JSONObject().apply {
                put("version", BuildConfig.VERSION_NAME)
                put("versionCode", BuildConfig.VERSION_CODE)
                put("platform", "android")
                put("deviceOwner", kioskController.isDeviceOwner())
            }
            "restartWindowsComputer" -> {
                if (!kioskController.isDeviceOwner()) {
                    throw SecurityException("重启需要激活 Device Owner 权限")
                }
                kioskController.rebootDevice()
                JSONObject().put("restart", true)
            }
            else -> throw IllegalArgumentException("不支持的客户端指令: $method")
        }
    }
}

class KioskJsBridge(
    private val dispatcher: KioskBridgeDispatcher,
    private val host: BridgeHost,
    private val isDeviceOwnerProvider: () -> Boolean,
    private val preferredCameraHintProvider: () -> String,
    private val mainThreadRunner: (Runnable) -> Unit = defaultMainThreadRunner(),
    private val workerExecutor: ExecutorService = Executors.newSingleThreadExecutor(),
    private val onWarnLog: (String, Throwable) -> Unit = { msg, err -> Log.w(TAG, msg, err) },
) {
    companion object {
        private const val TAG = "ShanshangBridge"
        const val WEB_MESSAGE_OBJECT_NAME = "_ShanshangNativePort"
        private val CALL_ID_REGEX = Regex("^[A-Za-z0-9_-]{1,64}$")

        private fun defaultMainThreadRunner(): (Runnable) -> Unit {
            val handler = Handler(Looper.getMainLooper())
            return { task -> handler.post(task) }
        }
    }

    private val closed = AtomicBoolean(false)
    private val documentEpoch = AtomicLong(0L)

    fun advanceDocumentEpoch(): Long = documentEpoch.incrementAndGet()

    fun handleWebMessage(
        rawMessage: String?,
        sourceOrigin: String?,
        isMainFrame: Boolean,
        reply: (String) -> Unit,
    ) {
        if (closed.get()) return
        if (!isMainFrame) {
            onWarnLog(
                "Rejected non-main-frame WebMessage from $sourceOrigin",
                SecurityException("子帧无权调用原生桥接"),
            )
            return
        }
        val envelope = try {
            if (rawMessage.isNullOrBlank()) null else JSONObject(rawMessage)
        } catch (e: Exception) {
            onWarnLog("Rejected malformed WebMessage JSON", e)
            return
        } ?: return

        val callId = envelope.optString("callId", "")
        val method = envelope.optString("method", "")
        val argsJson = if (envelope.has("argsJson") && !envelope.isNull("argsJson")) {
            envelope.optString("argsJson", "{}")
        } else {
            "{}"
        }
        if (!CALL_ID_REGEX.matches(callId) || method.isBlank()) {
            onWarnLog(
                "Rejected WebMessage with invalid callId or method",
                IllegalArgumentException("invalid bridge call envelope"),
            )
            return
        }

        mainThreadRunner {
            if (closed.get()) return@mainThreadRunner
            val callEpoch = documentEpoch.get()
            try {
                dispatcher.requireTrustedOrigin(sourceOrigin)
                if (method == "setCameraEnabled") {
                    val enabled = dispatcher.parseCameraEnabledArg(argsJson)
                    if (enabled) {
                        host.requestCameraEnableFromBridge { statusJson ->
                            sendReply(reply, callId, ok = true, payload = statusJson.toString(), expectedEpoch = callEpoch)
                        }
                        return@mainThreadRunner
                    }
                }
            } catch (e: Exception) {
                onWarnLog("Bridge call rejected before dispatch: $method", e)
                val err = JSONObject().put("message", e.message ?: "客户端操作失败").toString()
                sendReply(reply, callId, ok = false, payload = err, expectedEpoch = callEpoch)
                return@mainThreadRunner
            }

            try {
                workerExecutor.execute {
                    if (closed.get() || documentEpoch.get() != callEpoch) return@execute
                    try {
                        val result = dispatcher.dispatch(method, argsJson, sourceOrigin)
                        sendReply(reply, callId, ok = true, payload = result.toString(), expectedEpoch = callEpoch)
                    } catch (e: Exception) {
                        onWarnLog("Bridge call failed: $method", e)
                        val err = JSONObject().put("message", e.message ?: "客户端操作失败").toString()
                        sendReply(reply, callId, ok = false, payload = err, expectedEpoch = callEpoch)
                    }
                }
            } catch (e: RejectedExecutionException) {
                onWarnLog("Bridge worker already shut down: $method", e)
            }
        }
    }

    fun buildBootstrapScript(template: String): String {
        val config = JSONObject().apply {
            put("allowRestart", isDeviceOwnerProvider())
            put("preferredCameraHint", preferredCameraHintProvider())
        }
        return template.replace("__KIOSK_ANDROID_CONFIG__", config.toString())
    }

    fun injectInto(webView: WebView, template: String) {
        if (closed.get()) return
        webView.evaluateJavascript(buildBootstrapScript(template), null)
    }

    private fun sendReply(
        reply: (String) -> Unit,
        callId: String,
        ok: Boolean,
        payload: String,
        expectedEpoch: Long,
    ) {
        if (closed.get() || documentEpoch.get() != expectedEpoch) return
        val responseJson = JSONObject().apply {
            put("callId", callId)
            put("ok", ok)
            put("payload", payload)
        }.toString()
        mainThreadRunner {
            if (!closed.get() && documentEpoch.get() == expectedEpoch) {
                runCatching { reply(responseJson) }
                    .onFailure { onWarnLog("Bridge reply delivery failed: $callId", it) }
            }
        }
    }

    fun shutdown() {
        closed.set(true)
        documentEpoch.incrementAndGet()
        workerExecutor.shutdownNow()
    }
}
