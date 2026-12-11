package top.ntylxxgc.shanshang.kiosk.bridge

import android.content.pm.ActivityInfo
import android.webkit.PermissionRequest
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertThrows
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import top.ntylxxgc.shanshang.kiosk.config.BridgePrefs
import top.ntylxxgc.shanshang.kiosk.config.OrientationMode
import top.ntylxxgc.shanshang.kiosk.config.TryonProfile
import top.ntylxxgc.shanshang.kiosk.hardware.BridgeHardware
import top.ntylxxgc.shanshang.kiosk.hardware.CameraDeviceItem
import top.ntylxxgc.shanshang.kiosk.hardware.CameraPreferenceHint
import top.ntylxxgc.shanshang.kiosk.hardware.CameraStatusPayload
import top.ntylxxgc.shanshang.kiosk.hardware.CellularAdapter
import top.ntylxxgc.shanshang.kiosk.hardware.CellularSimulation
import top.ntylxxgc.shanshang.kiosk.hardware.HardwareAdapter
import top.ntylxxgc.shanshang.kiosk.hardware.MainFrameLoadGuard
import top.ntylxxgc.shanshang.kiosk.hardware.NetworkConnection
import top.ntylxxgc.shanshang.kiosk.hardware.WebViewPermissionPolicy
import top.ntylxxgc.shanshang.kiosk.hardware.VendorCellularStubAdapter
import top.ntylxxgc.shanshang.kiosk.hardware.WifiNetworkEntry
import top.ntylxxgc.shanshang.kiosk.kiosk.BridgeKioskState
import top.ntylxxgc.shanshang.kiosk.kiosk.KioskController
import top.ntylxxgc.shanshang.kiosk.security.IdentityStore
import top.ntylxxgc.shanshang.kiosk.security.SecretBox
import java.io.File
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.TimeUnit

class KioskBridgeContractTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private class DirectExecutorService : AbstractExecutorService() {
        private var shutdown = false
        override fun shutdown() { shutdown = true }
        override fun shutdownNow(): MutableList<Runnable> { shutdown = true; return mutableListOf() }
        override fun isShutdown(): Boolean = shutdown
        override fun isTerminated(): Boolean = shutdown
        override fun awaitTermination(timeout: Long, unit: TimeUnit): Boolean = true
        override fun execute(command: Runnable) { command.run() }
    }

    private class PassthroughSecretBox : SecretBox {
        override fun encrypt(plainText: ByteArray): ByteArray = plainText
        override fun decrypt(cipherBlob: ByteArray): ByteArray = cipherBlob
    }

    private class FakeBridgePrefs(
        override var targetUrl: String = "https://ntylxxgc.top/mc/",
        override var cameraDisabled: Boolean = false,
        override var tryonProfile: TryonProfile = TryonProfile.STANDARD,
    ) : BridgePrefs

    private class FakeBridgeKioskState(
        var owner: Boolean = false,
    ) : BridgeKioskState {
        var rebootCalls = 0
        override fun isDeviceOwner(): Boolean = owner
        override fun rebootDevice(): Boolean {
            if (!owner) throw SecurityException("重启需要激活 Device Owner 权限")
            rebootCalls++
            return true
        }
    }

    private class FakeBridgeHardware(
        private val prefs: FakeBridgePrefs,
        private val cellularAdapter: CellularAdapter = VendorCellularStubAdapter(),
    ) : BridgeHardware {
        var openPanelCalls = 0
        var lastConnectArgs: Triple<String, String, Boolean>? = null

        override fun getCameraStatus(): CameraStatusPayload = CameraStatusPayload(
            enabled = !prefs.cameraDisabled,
            userDenied = false,
            desktopDenied = false,
            systemDenied = false,
            devices = listOf(
                CameraDeviceItem("0", "后置摄像头 (0)", "back", prefs.cameraDisabled),
                CameraDeviceItem("2", "外接 USB 摄像头 (2)", "external", prefs.cameraDisabled),
            ),
        )

        override fun getNetworkStatusJson(): JSONObject = HardwareAdapter.buildNetworkStatusJson(
            listOf(
                NetworkConnection(type = "ethernet", name = "有线网络"),
                NetworkConnection(type = "wifi", name = "Store-5G"),
            ),
        )

        override fun getCellularStatusJson(): JSONObject = cellularAdapter.status()

        override fun connectCellular(options: JSONObject): JSONObject = cellularAdapter.connect(options)

        override fun listWifiNetworksJson(): JSONObject = HardwareAdapter.buildWifiListJson(
            listOf(
                WifiNetworkEntry(ssid = "Store-5G", security = "wpa2", encryption = "AES"),
                WifiNetworkEntry(ssid = "Store-5G", security = "wpa2", encryption = "AES"),
                WifiNetworkEntry(ssid = "Guest-Open", security = "open", encryption = "NONE"),
            ),
            emptyMessage = "请打开系统网络设置切换 Wi-Fi",
        )

        override fun connectWifi(ssid: String, security: String, password: String, isDeviceOwner: Boolean): JSONObject {
            lastConnectArgs = Triple(ssid, security, isDeviceOwner)
            return if (isDeviceOwner) {
                JSONObject().put("started", true)
            } else {
                openPanelCalls++
                JSONObject()
                    .put("started", false)
                    .put("message", "已打开系统网络面板，请在系统界面完成 Wi-Fi 连接")
            }
        }

        override fun openSystemNetworkPanel() {
            openPanelCalls++
        }
    }

    private class FakeBridgeHost(
        private val prefs: FakeBridgePrefs,
        private val hardware: FakeBridgeHardware,
    ) : BridgeHost {
        val idleUpdates = mutableListOf<Boolean>()
        var cameraEnableRequests = 0
        var retryNetworkCalls = 0

        override fun onUpdateIdleChanged(isIdle: Boolean) { idleUpdates.add(isIdle) }
        override fun requestCameraEnableFromBridge(onComplete: (JSONObject) -> Unit) {
            cameraEnableRequests++
            prefs.cameraDisabled = false
            onComplete(hardware.getCameraStatus().toJson())
        }
        override fun onRetryNetwork() { retryNetworkCalls++ }
    }

    private fun createFixture(
        deviceOwner: Boolean = false,
        cellularAdapter: CellularAdapter = VendorCellularStubAdapter(),
    ): Fixture {
        val prefs = FakeBridgePrefs()
        val hardware = FakeBridgeHardware(prefs, cellularAdapter)
        val kiosk = FakeBridgeKioskState(owner = deviceOwner)
        val host = FakeBridgeHost(prefs = prefs, hardware = hardware)
        val store = IdentityStore(
            directory = tempFolder.newFolder(),
            androidIdProvider = { "android-kiosk-test-id" },
            secretBox = PassthroughSecretBox(),
        )
        val dispatcher = KioskBridgeDispatcher(
            identityStore = store,
            hardware = hardware,
            prefs = prefs,
            kioskController = kiosk,
            allowCleartext = false,
            host = host,
        )
        val loggedWarnings = mutableListOf<String>()
        val bridge = KioskJsBridge(
            dispatcher = dispatcher,
            host = host,
            isDeviceOwnerProvider = { kiosk.isDeviceOwner() },
            preferredCameraHintProvider = { "id:2:external" },
            mainThreadRunner = { it.run() },
            workerExecutor = DirectExecutorService(),
            onWarnLog = { msg, _ -> loggedWarnings.add(msg) },
        )
        return Fixture(prefs, hardware, kiosk, host, dispatcher, bridge, loggedWarnings)
    }

    private data class Fixture(
        val prefs: FakeBridgePrefs,
        val hardware: FakeBridgeHardware,
        val kiosk: FakeBridgeKioskState,
        val host: FakeBridgeHost,
        val dispatcher: KioskBridgeDispatcher,
        val bridge: KioskJsBridge,
        val loggedWarnings: MutableList<String>,
    )

    private fun loadProjectFile(relativePath: String): String {
        val candidates = listOf(
            File(relativePath),
            File("app", relativePath),
        )
        val file = candidates.firstOrNull { it.isFile }
            ?: error("Cannot find project file: $relativePath from ${File(".").absolutePath}")
        return file.readText(Charsets.UTF_8)
    }

    @Test
    fun bridgeTemplateMatchesWebContractGatesRestartAndRejectsCorruptJsonLoudly() {
        val template = loadProjectFile("src/main/assets/kiosk_bridge.js")
        assertTrue(template.contains("Object.defineProperty(window, 'MagicMirrorKiosk'"))
        assertTrue(template.contains("Object.freeze(bridge)"))
        assertTrue(template.contains("getShanshangIdentity"))
        assertTrue(template.contains("getCameraStatus"))
        assertTrue(template.contains("setCameraEnabled"))
        assertTrue(template.contains("getNetworkStatus"))
        assertTrue(template.contains("listWifiNetworks"))
        assertTrue(template.contains("connectWifi"))
        assertTrue(template.contains("getCellularStatus"))
        assertTrue(template.contains("connectCellular"))
        assertTrue(template.contains("setUpdateInstallIdle"))
        assertTrue(template.contains("getTryonSdkSettings"))
        assertTrue(template.contains("getShellAppVersion"))
        assertTrue(template.contains("if (cfg && cfg.allowRestart === true)"))
        assertFalse(template.contains("shutdownWindowsComputer"))
        assertTrue(template.contains("matchPreferredVideoDevice"))
        assertTrue(template.contains("Failed to parse native bridge payload"))
        assertFalse(template.contains("catch { parsed = null; }"))
        assertTrue(template.contains("_ShanshangNativePort"))
        assertFalse(template.contains("_ShanshangNative.invoke"))
        assertFalse(template.contains("__shanshangBridgeResolve"))

        val mainActivitySrc = loadProjectFile("src/main/java/top/ntylxxgc/shanshang/kiosk/MainActivity.kt")
        assertTrue(mainActivitySrc.contains("WebViewCompat.addWebMessageListener"))
        assertFalse(mainActivitySrc.contains("addJavascriptInterface"))
        val jsBridgeSrc = loadProjectFile("src/main/java/top/ntylxxgc/shanshang/kiosk/bridge/KioskJsBridge.kt")
        assertFalse(jsBridgeSrc.contains("@JavascriptInterface"))
        assertFalse(jsBridgeSrc.contains("android.webkit.JavascriptInterface"))

        val nonOwnerJson = JSONObject().put("allowRestart", false).put("preferredCameraHint", "id:2:external").toString()
        val rendered = template.replace("__KIOSK_ANDROID_CONFIG__", nonOwnerJson)
        assertTrue(rendered.contains("\"allowRestart\":false"))
        assertTrue(rendered.contains("\"preferredCameraHint\":\"id:2:external\""))
    }

    @Test
    fun dispatcherExecutesDeviceContractsAndEnforcesOriginAndDeviceOwnerGuards() {
        val fx = createFixture(deviceOwner = false)
        val trusted = "https://ntylxxgc.top/mc/"

        val identity = fx.dispatcher.dispatch("getShanshangIdentity", "{}", trusted)
        assertTrue(Regex("^[A-Za-z0-9_-]{43,128}$").matches(identity.getString("token")))
        assertTrue(Regex("^[A-F0-9]{10}$").matches(identity.getString("shellCode")))

        val camStatus = fx.dispatcher.dispatch("getCameraStatus", "{}", trusted)
        assertTrue(camStatus.getBoolean("enabled"))
        assertFalse(camStatus.getBoolean("userDenied"))
        assertFalse(camStatus.getBoolean("desktopDenied"))
        assertFalse(camStatus.getBoolean("systemDenied"))
        assertEquals(2, camStatus.getJSONArray("devices").length())

        val netStatus = fx.dispatcher.dispatch("getNetworkStatus", "{}", trusted)
        val connections = netStatus.getJSONArray("connections")
        assertEquals(2, connections.length())
        assertEquals("ethernet", connections.getJSONObject(0).getString("type"))
        assertEquals("wifi", connections.getJSONObject(1).getString("type"))
        assertEquals("Store-5G", connections.getJSONObject(1).getString("name"))

        val wifiList = fx.dispatcher.dispatch("listWifiNetworks", "{}", trusted)
        val networks = wifiList.getJSONArray("networks")
        assertEquals(2, networks.length())
        assertEquals("Store-5G", networks.getJSONObject(0).getString("ssid"))
        assertEquals("wpa2", networks.getJSONObject(0).getString("security"))
        assertEquals("AES", networks.getJSONObject(0).getString("encryption"))
        assertEquals("", wifiList.getString("message"))

        val connectNonOwner = fx.dispatcher.dispatch(
            "connectWifi",
            """{"ssid":"Store-5G","security":"wpa2","password":"secret"}""",
            trusted,
        )
        assertFalse(connectNonOwner.getBoolean("started"))
        assertTrue(connectNonOwner.getString("message").contains("系统网络面板"))
        assertEquals(1, fx.hardware.openPanelCalls)

        try {
            fx.dispatcher.dispatch("connectWifi", """{"ssid":"  "}""", trusted)
            fail("Expected IllegalArgumentException for blank SSID")
        } catch (_: IllegalArgumentException) {
            // expected
        }

        val disabledStatus = fx.dispatcher.dispatch("setCameraEnabled", """{"enabled":false}""", trusted)
        assertTrue(fx.prefs.cameraDisabled)
        assertFalse(disabledStatus.getBoolean("enabled"))

        val tryon = fx.dispatcher.dispatch("getTryonSdkSettings", "{}", trusted)
        assertEquals(720, tryon.getInt("width"))
        assertEquals(1280, tryon.getInt("height"))
        assertEquals(24, tryon.getInt("fps"))
        assertEquals(3000, tryon.getInt("maxKbps"))

        val idleRes = fx.dispatcher.dispatch("setUpdateInstallIdle", """{"isIdle":false}""", trusted)
        assertTrue(idleRes.getBoolean("ok"))
        assertEquals(listOf(false), fx.host.idleUpdates)

        val versionRes = fx.dispatcher.dispatch("getShellAppVersion", "{}", trusted)
        assertEquals("android", versionRes.getString("platform"))
        assertFalse(versionRes.getBoolean("deviceOwner"))

        try {
            fx.dispatcher.dispatch("restartWindowsComputer", "{}", trusted)
            fail("Expected SecurityException when non-Device-Owner invokes restartWindowsComputer")
        } catch (_: SecurityException) {
            assertEquals(0, fx.kiosk.rebootCalls)
        }

        try {
            fx.dispatcher.dispatch("getShanshangIdentity", "{}", "https://evil.example/mc/")
            fail("Expected SecurityException for untrusted origin")
        } catch (_: SecurityException) {
            // expected
        }

        try {
            fx.dispatcher.dispatch("getCameraStatus", "{}", "http://ntylxxgc.top/mc/")
            fail("Expected SecurityException for cleartext HTTP in release")
        } catch (_: SecurityException) {
            // expected
        }

        fx.kiosk.owner = true
        val restartOk = fx.dispatcher.dispatch("restartWindowsComputer", "{}", trusted)
        assertTrue(restartOk.getBoolean("restart"))
        assertEquals(1, fx.kiosk.rebootCalls)
    }

    @Test
    fun cellularDefaultDispatchReportsUnintegratedVendorWithoutClaimingConnection() {
        val fx = createFixture()
        val trusted = "https://ntylxxgc.top/mc/"
        val status = fx.dispatcher.dispatch("getCellularStatus", "{}", trusted)
        assertEquals(
            setOf("supported", "vendorIntegrated", "state", "operator", "signalLevel", "simulated", "message"),
            status.keys().asSequence().toSet(),
        )
        assertTrue(status.getBoolean("supported"))
        assertFalse(status.getBoolean("vendorIntegrated"))
        assertEquals("disconnected", status.getString("state"))
        assertEquals(JSONObject.NULL, status.get("operator"))
        assertEquals(JSONObject.NULL, status.get("signalLevel"))
        assertFalse(status.getBoolean("simulated"))
        val result = fx.dispatcher.dispatch("connectCellular", "{}", trusted)
        assertEquals(setOf("ok", "state", "code", "message", "simulated"), result.keys().asSequence().toSet())
        assertFalse(result.getBoolean("ok"))
        assertEquals("unavailable", result.getString("state"))
        assertEquals("VENDOR_NOT_INTEGRATED", result.getString("code"))
        assertFalse(result.getBoolean("simulated"))
        assertEquals("厂家流量卡接口尚未接入 / Vendor cellular interface not yet integrated", result.getString("message"))
        assertEquals(result.getString("message"), status.getString("message"))
        for (method in listOf("getCellularStatus", "connectCellular")) {
            assertThrows(SecurityException::class.java) {
                fx.dispatcher.dispatch(method, "{}", "https://evil.example/mc/")
            }
        }
    }

    @Test
    fun cellularSimulationsReturnExplicitResultsThroughDispatchAndWebMessages() {
        for (simulation in listOf(CellularSimulation.CONNECTED, CellularSimulation.NO_SIM)) {
            val fx = createFixture(cellularAdapter = VendorCellularStubAdapter(simulation))
            val connected = simulation == CellularSimulation.CONNECTED
            val expectedState = if (connected) "connected" else "error"
            val status = fx.dispatcher.dispatch("getCellularStatus", "{}", "https://ntylxxgc.top/mc/")
            assertTrue(status.getBoolean("supported"))
            assertFalse(status.getBoolean("vendorIntegrated"))
            assertTrue(status.getBoolean("simulated"))
            assertEquals(if (connected) "disconnected" else "error", status.getString("state"))
            val result = fx.dispatcher.dispatch("connectCellular", "{}", "https://ntylxxgc.top/mc/")
            assertEquals(connected, result.getBoolean("ok"))
            assertEquals(expectedState, result.getString("state"))
            assertEquals(if (connected) "CONNECTED" else "NO_SIM", result.getString("code"))
            assertTrue(result.getBoolean("simulated"))
            val afterConnect = fx.dispatcher.dispatch("getCellularStatus", "{}", "https://ntylxxgc.top/mc/")
            assertEquals(expectedState, afterConnect.getString("state"))

            val replies = mutableListOf<JSONObject>()
            for (method in listOf("getCellularStatus", "connectCellular")) {
                val envelope = JSONObject().put("callId", "cellular_$method").put("method", method).put("argsJson", "{}")
                fx.bridge.handleWebMessage(envelope.toString(), "https://ntylxxgc.top", true) {
                    replies.add(JSONObject(it))
                }
            }
            assertEquals(2, replies.size)
            assertTrue(replies.all { it.getBoolean("ok") })
            val statusAfterConnect = JSONObject(replies[0].getString("payload"))
            assertTrue(statusAfterConnect.getBoolean("simulated"))
            assertEquals(expectedState, statusAfterConnect.getString("state"))
            val repeated = JSONObject(replies[1].getString("payload"))
            assertEquals(if (connected) "ALREADY_CONNECTED" else "NO_SIM", repeated.getString("code"))
            assertEquals(connected, repeated.getBoolean("ok"))
            assertTrue(repeated.getBoolean("simulated"))
            fx.bridge.shutdown()
        }
    }

    @Test
    fun cellularDispatchValidatesApnAndTimeoutAtTheBoundary() {
        val fx = createFixture()
        val trusted = "https://ntylxxgc.top/mc/"
        for (timeoutMs in listOf(5000, 30000, 60000)) {
            val options = JSONObject().put("apn", "a".repeat(64)).put("timeoutMs", timeoutMs)
            val result = fx.dispatcher.dispatch("connectCellular", options.toString(), trusted)
            assertEquals("VENDOR_NOT_INTEGRATED", result.getString("code"))
        }
        val invalidOptions = listOf(
            JSONObject().put("apn", "a".repeat(65)),
            JSONObject().put("apn", 123),
            JSONObject().put("apn", JSONObject.NULL),
            JSONObject().put("timeoutMs", 4999),
            JSONObject().put("timeoutMs", 60001),
            JSONObject().put("timeoutMs", "30000"),
            JSONObject().put("timeoutMs", JSONObject.NULL),
        )
        for (options in invalidOptions) {
            assertThrows(IllegalArgumentException::class.java) {
                fx.dispatcher.dispatch("connectCellular", options.toString(), trusted)
            }
        }
    }

    @Test
    fun webMessageBridgeBlocksSubframesUntrustedOriginAndMalformedJson() {
        val fx = createFixture(deviceOwner = false)
        fx.prefs.cameraDisabled = true
        val replies = mutableListOf<JSONObject>()
        val msg = { id: String, method: String, argsJson: String ->
            JSONObject().put("callId", id).put("method", method).put("argsJson", argsJson).toString()
        }

        // Subframe calls must be rejected without executing or replying
        fx.bridge.handleWebMessage(
            rawMessage = msg("call_subframe", "setCameraEnabled", """{"enabled":true}"""),
            sourceOrigin = "https://ntylxxgc.top",
            isMainFrame = false,
            reply = { replies.add(JSONObject(it)) },
        )
        assertEquals(0, fx.host.cameraEnableRequests)
        assertTrue(fx.prefs.cameraDisabled)
        assertEquals(0, replies.size)
        assertTrue(fx.loggedWarnings.any { it.contains("non-main-frame") })

        // Untrusted origin in main frame must be rejected with ok=false
        fx.bridge.handleWebMessage(
            rawMessage = msg("call_untrusted", "setCameraEnabled", """{"enabled":true}"""),
            sourceOrigin = "https://evil.example",
            isMainFrame = true,
            reply = { replies.add(JSONObject(it)) },
        )
        assertEquals(0, fx.host.cameraEnableRequests)
        assertTrue(fx.prefs.cameraDisabled)
        assertEquals(1, replies.size)
        assertEquals("call_untrusted", replies[0].getString("callId"))
        assertFalse(replies[0].getBoolean("ok"))

        // Malformed argsJson on trusted main frame rejected cleanly
        fx.bridge.handleWebMessage(
            rawMessage = msg("call_bad_json", "setCameraEnabled", "{not-valid-json"),
            sourceOrigin = "https://ntylxxgc.top",
            isMainFrame = true,
            reply = { replies.add(JSONObject(it)) },
        )
        assertEquals(0, fx.host.cameraEnableRequests)
        assertTrue(fx.prefs.cameraDisabled)
        assertEquals(2, replies.size)
        assertEquals("call_bad_json", replies[1].getString("callId"))
        assertFalse(replies[1].getBoolean("ok"))

        // Missing boolean flag rejected
        fx.bridge.handleWebMessage(
            rawMessage = msg("call_missing_flag", "setCameraEnabled", "{}"),
            sourceOrigin = "https://ntylxxgc.top",
            isMainFrame = true,
            reply = { replies.add(JSONObject(it)) },
        )
        assertEquals(0, fx.host.cameraEnableRequests)
        assertTrue(fx.prefs.cameraDisabled)
        assertEquals(3, replies.size)
        assertEquals("call_missing_flag", replies[2].getString("callId"))
        assertFalse(replies[2].getBoolean("ok"))

        // Trusted main frame with valid payload succeeds
        fx.bridge.handleWebMessage(
            rawMessage = msg("call_trusted_enable", "setCameraEnabled", """{"enabled":true}"""),
            sourceOrigin = "https://ntylxxgc.top",
            isMainFrame = true,
            reply = { replies.add(JSONObject(it)) },
        )
        assertEquals(1, fx.host.cameraEnableRequests)
        assertFalse(fx.prefs.cameraDisabled)
        assertEquals(4, replies.size)
        assertEquals("call_trusted_enable", replies[3].getString("callId"))
        assertTrue(replies[3].getBoolean("ok"))
    }

    @Test
    fun webViewPermissionPolicyAndMainFrameLoadGuardEnforceSecurityAndOfflineRecovery() {
        val requested = arrayOf(
            PermissionRequest.RESOURCE_VIDEO_CAPTURE,
            PermissionRequest.RESOURCE_AUDIO_CAPTURE,
            "android.webkit.resource.PROTECTED_MEDIA_ID",
        )

        val grantedAll = WebViewPermissionPolicy.filterGrantableResources(
            originUrl = "https://ntylxxgc.top",
            configuredTargetUrl = "https://ntylxxgc.top/mc/",
            allowCleartext = false,
            requestedResources = requested,
            hasCameraPermission = true,
            cameraDisabled = false,
            hasAudioPermission = true,
        )
        assertEquals(
            listOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE, PermissionRequest.RESOURCE_AUDIO_CAPTURE),
            grantedAll,
        )

        val grantedAudioOnly = WebViewPermissionPolicy.filterGrantableResources(
            originUrl = "https://ntylxxgc.top",
            configuredTargetUrl = "https://ntylxxgc.top/mc/",
            allowCleartext = false,
            requestedResources = requested,
            hasCameraPermission = true,
            cameraDisabled = true,
            hasAudioPermission = true,
        )
        assertEquals(listOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE), grantedAudioOnly)

        val deniedUntrusted = WebViewPermissionPolicy.filterGrantableResources(
            originUrl = "https://evil.example",
            configuredTargetUrl = "https://ntylxxgc.top/mc/",
            allowCleartext = false,
            requestedResources = requested,
            hasCameraPermission = true,
            cameraDisabled = false,
            hasAudioPermission = true,
        )
        assertTrue(deniedUntrusted.isEmpty())

        val guard = MainFrameLoadGuard()
        guard.onLoadRequested()
        guard.onPageStarted(isTrustedOrigin = true)
        guard.onMainFrameError()
        assertFalse(guard.shouldClearOfflineOnPageFinished(isTrustedOrigin = true))
        guard.onPageStarted(isTrustedOrigin = false)
        assertFalse(guard.shouldClearOfflineOnPageFinished(isTrustedOrigin = false))
        guard.onLoadRequested()
        guard.onPageStarted(isTrustedOrigin = true)
        assertTrue(guard.shouldClearOfflineOnPageFinished(isTrustedOrigin = true))
    }

    @Test
    fun cameraPreferenceHintEncodesStructuredIdAndMatchesLegacyValues() {
        val usbCam = CameraDeviceItem(id = "2", name = "外接 USB 摄像头 (2)", facing = "external", disabled = false)
        assertEquals("id:2:external", CameraPreferenceHint.encode(usbCam))
        assertTrue(CameraPreferenceHint.matchesSavedPreference("id:2:external", "id:2:external", "2"))
        assertTrue(CameraPreferenceHint.matchesSavedPreference("2", "id:2:external", "2"))
        assertTrue(CameraPreferenceHint.matchesSavedPreference("usb", CameraPreferenceHint.KEYWORD_USB))
        assertFalse(CameraPreferenceHint.matchesSavedPreference("id:0:back", "id:2:external", "2"))
    }

    @Test
    fun manifestAndReleaseNetworkSecurityConfigMeetKioskSecurityContract() {
        val manifest = loadProjectFile("src/main/AndroidManifest.xml")
        assertTrue(manifest.contains("android.intent.category.HOME"))
        assertTrue(manifest.contains("android.intent.category.DEFAULT"))
        assertTrue(manifest.contains("android.permission.RECEIVE_BOOT_COMPLETED"))
        assertTrue(manifest.contains("android.intent.action.BOOT_COMPLETED"))
        assertTrue(manifest.contains("android.permission.BIND_DEVICE_ADMIN"))
        assertTrue(manifest.contains("android.permission.CAMERA"))
        assertTrue(manifest.contains("android.permission.RECORD_AUDIO"))
        assertTrue(manifest.contains("android.settings.panel.action.INTERNET_CONNECTIVITY"))
        assertTrue(manifest.contains("android:usesCleartextTraffic=\"false\""))
        assertTrue(manifest.contains("android:allowBackup=\"false\""))

        val releaseNetCfg = loadProjectFile("src/release/res/xml/network_security_config.xml")
        assertTrue(releaseNetCfg.contains("cleartextTrafficPermitted=\"false\""))
        assertTrue(releaseNetCfg.contains("certificates src=\"system\""))
        assertFalse(releaseNetCfg.contains("certificates src=\"user\""))
    }

    @Test
    fun orientationModeMapsToExpectedAndroidConstants() {
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT, KioskController.toAndroidScreenOrientation(OrientationMode.PORTRAIT))
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE, KioskController.toAndroidScreenOrientation(OrientationMode.LANDSCAPE))
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED, KioskController.toAndroidScreenOrientation(OrientationMode.AUTO))
    }

    @Test
    fun jsBridgeDropsStaleEpochResponsesAndIgnoresCallsAfterShutdown() {
        val prefs = FakeBridgePrefs()
        val hardware = FakeBridgeHardware(prefs)
        val kiosk = FakeBridgeKioskState(owner = false)
        val host = FakeBridgeHost(prefs = prefs, hardware = hardware)
        val store = IdentityStore(
            directory = tempFolder.newFolder(),
            androidIdProvider = { "android-kiosk-epoch-test" },
            secretBox = PassthroughSecretBox(),
        )
        val dispatcher = KioskBridgeDispatcher(
            identityStore = store,
            hardware = hardware,
            prefs = prefs,
            kioskController = kiosk,
            allowCleartext = false,
            host = host,
        )
        val queuedWorkerTasks = mutableListOf<Runnable>()
        val manualWorker = object : AbstractExecutorService() {
            private var shut = false
            override fun shutdown() { shut = true }
            override fun shutdownNow(): MutableList<Runnable> { shut = true; return mutableListOf() }
            override fun isShutdown(): Boolean = shut
            override fun isTerminated(): Boolean = shut
            override fun awaitTermination(timeout: Long, unit: TimeUnit): Boolean = true
            override fun execute(command: Runnable) {
                if (shut) throw java.util.concurrent.RejectedExecutionException("shut down")
                queuedWorkerTasks.add(command)
            }
        }
        val bridge = KioskJsBridge(
            dispatcher = dispatcher,
            host = host,
            isDeviceOwnerProvider = { false },
            preferredCameraHintProvider = { "" },
            mainThreadRunner = { it.run() },
            workerExecutor = manualWorker,
            onWarnLog = { _, _ -> },
        )
        val replies = mutableListOf<String>()
        val msg = { id: String ->
            JSONObject().put("callId", id).put("method", "getShellAppVersion").put("argsJson", "{}").toString()
        }

        bridge.handleWebMessage(msg("call_stale"), "https://ntylxxgc.top", true) { replies.add(it) }
        assertEquals(1, queuedWorkerTasks.size)
        bridge.advanceDocumentEpoch()
        queuedWorkerTasks.removeAt(0).run()
        assertTrue(replies.isEmpty())

        bridge.shutdown()
        bridge.handleWebMessage(msg("call_after_close"), "https://ntylxxgc.top", true) { replies.add(it) }
        assertTrue(replies.isEmpty())
    }
}
