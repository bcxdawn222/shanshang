package top.ntylxxgc.shanshang.kiosk

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import top.ntylxxgc.shanshang.kiosk.bridge.BridgeHost
import top.ntylxxgc.shanshang.kiosk.bridge.KioskBridgeDispatcher
import top.ntylxxgc.shanshang.kiosk.bridge.KioskJsBridge
import top.ntylxxgc.shanshang.kiosk.config.KioskPrefs
import top.ntylxxgc.shanshang.kiosk.hardware.HardwareAdapter
import top.ntylxxgc.shanshang.kiosk.hardware.MainFrameLoadGuard
import top.ntylxxgc.shanshang.kiosk.hardware.WebViewDiagnostics
import top.ntylxxgc.shanshang.kiosk.hardware.WebViewPermissionPolicy
import top.ntylxxgc.shanshang.kiosk.kiosk.KioskController
import top.ntylxxgc.shanshang.kiosk.ota.BackoffSchedule
import top.ntylxxgc.shanshang.kiosk.ota.OtaManifest
import top.ntylxxgc.shanshang.kiosk.ota.OtaUpdater
import top.ntylxxgc.shanshang.kiosk.security.AndroidKeystoreBox
import top.ntylxxgc.shanshang.kiosk.security.IdentityStore
import top.ntylxxgc.shanshang.kiosk.security.OriginPolicy
import top.ntylxxgc.shanshang.kiosk.security.PinManager
import top.ntylxxgc.shanshang.kiosk.ui.CornerTapDetector
import top.ntylxxgc.shanshang.kiosk.ui.MaintenanceDialog
import java.io.File

class MainActivity : AppCompatActivity(), BridgeHost {
    companion object {
        private const val TAG = "ShanshangMain"
        private const val REQ_MEDIA_PERMS = 1001
        private const val REQ_CAMERA_FROM_BRIDGE = 1002
        private const val OTA_INTERVAL_MS = 30 * 60 * 1000L
    }

    private lateinit var webView: WebView
    private lateinit var offlineOverlay: LinearLayout
    private lateinit var offlineReason: TextView
    private lateinit var warningBanner: LinearLayout
    private lateinit var warningText: TextView

    private lateinit var prefs: KioskPrefs
    private lateinit var kioskController: KioskController
    private lateinit var hardware: HardwareAdapter
    private lateinit var identityStore: IdentityStore
    private lateinit var pinManager: PinManager
    private lateinit var otaUpdater: OtaUpdater
    private lateinit var jsBridge: KioskJsBridge
    private lateinit var maintenanceDialog: MaintenanceDialog
    private lateinit var bridgeTemplate: String

    private val mainHandler = Handler(Looper.getMainLooper())
    private val cornerTapDetector = CornerTapDetector()
    private val loadGuard = MainFrameLoadGuard()
    private var retryAttempt = 0
    private var retryScheduled = false
    private var webViewReleased = false
    private var pendingCameraBridgeCallback: ((JSONObject) -> Unit)? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    private val retryRunnable = Runnable {
        retryScheduled = false
        if (!isDestroyed && !webViewReleased) {
            loadConfiguredTarget()
        }
    }

    private val periodicOtaRunnable = object : Runnable {
        override fun run() {
            otaUpdater.checkAsync(manual = false)
            mainHandler.postDelayed(this, OTA_INTERVAL_MS)
        }
    }

    @SuppressLint("HardwareIds")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.kioskWebView)
        offlineOverlay = findViewById(R.id.offlineOverlay)
        offlineReason = findViewById(R.id.offlineReason)
        warningBanner = findViewById(R.id.webviewWarningBanner)
        warningText = findViewById(R.id.webviewWarningText)
        val baseBannerTopPad = warningBanner.paddingTop
        val baseBannerLeftPad = warningBanner.paddingLeft
        val baseBannerRightPad = warningBanner.paddingRight
        ViewCompat.setOnApplyWindowInsetsListener(warningBanner) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.statusBars())
            view.setPadding(
                baseBannerLeftPad + safe.left,
                baseBannerTopPad + safe.top,
                baseBannerRightPad + safe.right,
                view.paddingBottom,
            )
            insets
        }

        prefs = KioskPrefs(this)
        kioskController = KioskController(this)
        hardware = HardwareAdapter(this, prefs)
        identityStore = IdentityStore(
            directory = filesDir,
            androidIdProvider = {
                Settings.Secure.getString(contentResolver, Settings.Secure.ANDROID_ID).orEmpty()
            },
            secretBox = AndroidKeystoreBox(),
        )
        pinManager = PinManager(prefs, BuildConfig.INITIAL_MAINTENANCE_PIN)
        bridgeTemplate = assets.open("kiosk_bridge.js").bufferedReader(Charsets.UTF_8).use { it.readText() }

        otaUpdater = OtaUpdater(this, prefs, kioskController) { manifest, apkFile ->
            mainHandler.post { promptInteractiveOtaInstall(manifest, apkFile) }
        }
        val dispatcher = KioskBridgeDispatcher(
            identityStore = identityStore,
            hardware = hardware,
            prefs = prefs,
            kioskController = kioskController,
            allowCleartext = BuildConfig.DEBUG,
            host = this,
        )
        jsBridge = KioskJsBridge(
            dispatcher = dispatcher,
            host = this,
            isDeviceOwnerProvider = { kioskController.isDeviceOwner() },
            preferredCameraHintProvider = { prefs.preferredCameraHint },
        )
        maintenanceDialog = MaintenanceDialog(
            activity = this,
            prefs = prefs,
            pinManager = pinManager,
            identityStore = identityStore,
            hardware = hardware,
            kioskController = kioskController,
            otaUpdater = otaUpdater,
            onSettingsApplied = {
                kioskController.applyOrientation(this, prefs.orientationMode)
                registerWebMessageBridge()
                loadConfiguredTarget()
            },
        )

        findViewById<Button>(R.id.btnOfflineWifi).setOnClickListener { hardware.openSystemNetworkPanel() }
        findViewById<Button>(R.id.btnOfflineRetry).setOnClickListener { onRetryNetwork() }

        kioskController.applyOrientation(this, prefs.orientationMode)
        kioskController.applyImmersiveAndKeepScreenOn(this)
        inspectWebViewVersion()
        configureWebView()
        registerBackGuard()
        registerNetworkRecovery()
        ensureRuntimeMediaPermissions()
        loadConfiguredTarget()
        mainHandler.postDelayed(periodicOtaRunnable, 60_000L)
    }

    override fun onResume() {
        super.onResume()
        kioskController.applyOrientation(this, prefs.orientationMode)
        kioskController.applyImmersiveAndKeepScreenOn(this)
        kioskController.startLockTaskIfDeviceOwner(this)
        if (!webViewReleased) {
            webView.onResume()
        }
    }

    override fun onPause() {
        if (!webViewReleased) {
            webView.onPause()
        }
        super.onPause()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            kioskController.applyImmersiveAndKeepScreenOn(this)
        }
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) {
            val cornerPx = 120f * resources.displayMetrics.density
            val safeInsets = ViewCompat.getRootWindowInsets(window.decorView)
                ?.getInsets(WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.statusBars())
            val cornerWidthPx = cornerPx + (safeInsets?.left ?: 0)
            val cornerHeightPx = cornerPx + (safeInsets?.top ?: 0)
            if (cornerTapDetector.recordTap(ev.rawX, ev.rawY, cornerWidthPx, cornerHeightPx)) {
                maintenanceDialog.showPinGate()
            }
        }
        return super.dispatchTouchEvent(ev)
    }

    private fun inspectWebViewVersion() {
        val info = WebViewDiagnostics.inspect(BuildConfig.MIN_RECOMMENDED_WEBVIEW_MAJOR)
        if (info.outdated) {
            warningText.text =
                "当前 Android System WebView 版本偏低（${info.versionName}），建议升级至 Chromium ${BuildConfig.MIN_RECOMMENDED_WEBVIEW_MAJOR}+ 以保证实时试穿正常"
            warningBanner.visibility = View.VISIBLE
        } else {
            warningBanner.visibility = View.GONE
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = true
            loadWithOverviewMode = true
            allowFileAccess = false
            allowContentAccess = false
            @Suppress("DEPRECATION")
            allowFileAccessFromFileURLs = false
            @Suppress("DEPRECATION")
            allowUniversalAccessFromFileURLs = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        registerWebMessageBridge()

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val target = request.url?.toString()
                val allowed = OriginPolicy.isAllowedNavigation(target, prefs.targetUrl, BuildConfig.DEBUG)
                if (!allowed) {
                    Log.w(TAG, "Blocked external kiosk navigation: $target")
                }
                return !allowed
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (webViewReleased) return
                jsBridge.advanceDocumentEpoch()
                val trusted = OriginPolicy.isTrustedBridgeOrigin(url, prefs.targetUrl, BuildConfig.DEBUG)
                loadGuard.onPageStarted(trusted)
                if (trusted) {
                    jsBridge.injectInto(view, bridgeTemplate)
                }
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                if (webViewReleased) return
                val trusted = OriginPolicy.isTrustedBridgeOrigin(url, prefs.targetUrl, BuildConfig.DEBUG)
                if (loadGuard.shouldClearOfflineOnPageFinished(trusted)) {
                    jsBridge.injectInto(view, bridgeTemplate)
                    retryAttempt = 0
                    mainHandler.removeCallbacks(retryRunnable)
                    retryScheduled = false
                    offlineOverlay.visibility = View.GONE
                }
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                if (!webViewReleased && request.isForMainFrame) {
                    loadGuard.onMainFrameError()
                    showOfflineAndScheduleRetry("无法连接服务（${error.description}）")
                }
            }

            override fun onReceivedHttpError(
                view: WebView,
                request: WebResourceRequest,
                errorResponse: WebResourceResponse,
            ) {
                if (!webViewReleased && request.isForMainFrame && errorResponse.statusCode >= 400) {
                    loadGuard.onMainFrameError()
                    showOfflineAndScheduleRetry("服务暂不可用（HTTP ${errorResponse.statusCode}）")
                }
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                Log.e(TAG, "WebView render process gone (didCrash=${detail.didCrash()}), recreating")
                releaseWebView()
                if (!isFinishing && !isDestroyed) {
                    recreate()
                }
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                mainHandler.post {
                    val originUrl = request.origin?.toString()
                    val granted = WebViewPermissionPolicy.filterGrantableResources(
                        originUrl = originUrl,
                        configuredTargetUrl = prefs.targetUrl,
                        allowCleartext = BuildConfig.DEBUG,
                        requestedResources = request.resources,
                        hasCameraPermission = hardware.hasCameraPermission(),
                        cameraDisabled = prefs.cameraDisabled,
                        hasAudioPermission = hardware.hasAudioPermission(),
                    )
                    if (granted.isEmpty()) {
                        Log.w(TAG, "Denied WebView media permission for origin: $originUrl")
                        request.deny()
                    } else {
                        request.grant(granted.toTypedArray())
                    }
                }
            }
        }
    }

    private fun registerBackGuard() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (!webViewReleased && webView.canGoBack()) {
                    webView.goBack()
                }
            }
        })
    }

    private fun registerNetworkRecovery() {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                mainHandler.post {
                    if (isDestroyed || webViewReleased) return@post
                    if (offlineOverlay.visibility == View.VISIBLE) {
                        retryAttempt = 0
                        mainHandler.removeCallbacks(retryRunnable)
                        retryScheduled = false
                        loadConfiguredTarget()
                    }
                }
            }
        }
        networkCallback = cb
        runCatching { cm.registerDefaultNetworkCallback(cb) }
            .onFailure { Log.w(TAG, "Unable to register NetworkCallback", it) }
    }

    private fun ensureRuntimeMediaPermissions() {
        val needed = listOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)
            .filter { ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
        if (needed.isNotEmpty()) {
            ActivityCompat.requestPermissions(this, needed.toTypedArray(), REQ_MEDIA_PERMS)
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_CAMERA_FROM_BRIDGE) {
            val cb = pendingCameraBridgeCallback
            pendingCameraBridgeCallback = null
            cb?.invoke(hardware.getCameraStatus().toJson())
        }
    }

    private fun loadConfiguredTarget() {
        if (isDestroyed || webViewReleased) return
        val target = prefs.targetUrl
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val caps = cm?.getNetworkCapabilities(cm.activeNetwork)
        val hasInternet = caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) && (
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ||
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
            )
        if (!hasInternet) {
            loadGuard.onMainFrameError()
            showOfflineAndScheduleRetry("当前未连接网络")
            return
        }
        jsBridge.advanceDocumentEpoch()
        loadGuard.onLoadRequested()
        webView.loadUrl(target)
    }

    private fun showOfflineAndScheduleRetry(reason: String) {
        if (isDestroyed || webViewReleased) return
        val delayMs = BackoffSchedule.delayMs(retryAttempt++)
        offlineReason.text = "$reason\n将在 ${delayMs / 1000} 秒后自动重连…"
        offlineOverlay.visibility = View.VISIBLE
        if (!retryScheduled) {
            retryScheduled = true
            mainHandler.postDelayed(retryRunnable, delayMs)
        }
    }

    private fun registerWebMessageBridge() {
        if (webViewReleased) return
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            Log.e(TAG, "WebView does not support WEB_MESSAGE_LISTENER; native bridge disabled")
            warningText.text = "当前 Android System WebView 不支持安全消息桥接，请升级 WebView 后重启"
            warningBanner.visibility = View.VISIBLE
            return
        }
        runCatching { WebViewCompat.removeWebMessageListener(webView, KioskJsBridge.WEB_MESSAGE_OBJECT_NAME) }
        val allowedOriginRules = OriginPolicy.allowedOrigins(prefs.targetUrl, BuildConfig.DEBUG)
        WebViewCompat.addWebMessageListener(
            webView,
            KioskJsBridge.WEB_MESSAGE_OBJECT_NAME,
            allowedOriginRules,
        ) { _, message, sourceOrigin, isMainFrame, replyProxy ->
            jsBridge.handleWebMessage(
                rawMessage = message.data,
                sourceOrigin = sourceOrigin.toString(),
                isMainFrame = isMainFrame,
                reply = { responseJson -> replyProxy.postMessage(responseJson) },
            )
        }
    }

    private fun releaseWebView() {
        if (webViewReleased) return
        webViewReleased = true
        jsBridge.advanceDocumentEpoch()
        runCatching { webView.stopLoading() }
        runCatching { webView.loadUrl("about:blank") }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            runCatching { WebViewCompat.removeWebMessageListener(webView, KioskJsBridge.WEB_MESSAGE_OBJECT_NAME) }
        }
        runCatching { (webView.parent as? ViewGroup)?.removeView(webView) }
        runCatching { webView.destroy() }
    }

    private fun promptInteractiveOtaInstall(manifest: OtaManifest, apkFile: File) {
        if (isFinishing || isDestroyed) return
        AlertDialog.Builder(this)
            .setTitle("发现新版本 v${manifest.versionName}")
            .setMessage(manifest.releaseNotes.ifEmpty { "已完成安装包完整性校验，是否立即更新？" })
            .setNegativeButton("稍后", null)
            .setPositiveButton("立即更新") { _, _ ->
                runCatching { otaUpdater.launchInteractiveInstall(apkFile) }
                    .onFailure { Log.w(TAG, "Interactive OTA install failed", it) }
            }
            .show()
    }

    override fun onUpdateIdleChanged(isIdle: Boolean) {
        otaUpdater.setIdle(isIdle)
    }

    override fun requestCameraEnableFromBridge(onComplete: (JSONObject) -> Unit) {
        prefs.cameraDisabled = false
        if (hardware.hasCameraPermission()) {
            onComplete(hardware.getCameraStatus().toJson())
        } else {
            pendingCameraBridgeCallback = onComplete
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.CAMERA), REQ_CAMERA_FROM_BRIDGE)
        }
    }

    override fun onRetryNetwork() {
        mainHandler.post {
            if (isDestroyed || webViewReleased) return@post
            retryAttempt = 0
            mainHandler.removeCallbacks(retryRunnable)
            retryScheduled = false
            loadConfiguredTarget()
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        networkCallback?.let { cb ->
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            runCatching { cm?.unregisterNetworkCallback(cb) }
        }
        networkCallback = null
        jsBridge.shutdown()
        otaUpdater.shutdown()
        releaseWebView()
        super.onDestroy()
    }
}
