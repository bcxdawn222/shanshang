package top.ntylxxgc.shanshang.kiosk.ota

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.content.FileProvider
import top.ntylxxgc.shanshang.kiosk.BuildConfig
import top.ntylxxgc.shanshang.kiosk.MainActivity
import top.ntylxxgc.shanshang.kiosk.config.KioskPrefs
import top.ntylxxgc.shanshang.kiosk.kiosk.KioskController
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean

sealed class OtaCheckOutcome {
    data object UpToDate : OtaCheckOutcome()
    data class Ready(val manifest: OtaManifest, val apkFile: File, val silentTriggered: Boolean) : OtaCheckOutcome()
    data class Deferred(val manifest: OtaManifest, val apkFile: File) : OtaCheckOutcome()
    data class Failed(val reason: String) : OtaCheckOutcome()
}

data class ApkArchiveMeta(val packageName: String, val versionCode: Long)

class OtaInstallCoordinator(
    private val expectedPackageName: String,
    private val currentVersionCode: Long,
    private val currentSdkInt: Int,
    private val allowCleartext: Boolean,
    private val storageDir: File,
    private val fetchManifestText: (String) -> String,
    private val downloadApk: (apkUrl: String, dest: File, maxBytes: Long) -> Unit,
    private val inspectArchive: (File) -> ApkArchiveMeta?,
    private val dispatchInstall: (OtaManifest, File) -> Boolean,
    private val deferredExecutor: Executor = Executor { it.run() },
    private val onDeferredError: (Throwable) -> Unit = {},
) {
    private val stateLock = Any()
    private var idle: Boolean = true
    private var pendingInstall: Pair<OtaManifest, File>? = null

    fun setIdle(isIdle: Boolean) {
        val queued = synchronized(stateLock) {
            idle = isIdle
            if (isIdle) {
                pendingInstall.also { pendingInstall = null }
            } else {
                null
            }
        } ?: return
        try {
            deferredExecutor.execute {
                val shouldInstall = synchronized(stateLock) {
                    if (idle) {
                        true
                    } else {
                        if (pendingInstall == null) {
                            pendingInstall = queued
                        }
                        false
                    }
                }
                if (!shouldInstall) return@execute
                runCatching { dispatchInstall(queued.first, queued.second) }
                    .onFailure { onDeferredError(it) }
            }
        } catch (e: RejectedExecutionException) {
            synchronized(stateLock) {
                if (pendingInstall == null) {
                    pendingInstall = queued
                }
            }
            onDeferredError(e)
        }
    }

    fun hasPendingDeferredInstall(): Boolean = synchronized(stateLock) { pendingInstall != null }

    fun checkAndStage(manifestUrl: String, manual: Boolean): OtaCheckOutcome {
        val jsonText = fetchManifestText(manifestUrl)
        val manifest = OtaManifestValidator.parseAndValidate(
            rawJson = jsonText,
            manifestUrl = manifestUrl,
            currentVersionCode = currentVersionCode,
            currentSdkInt = currentSdkInt,
            allowCleartext = allowCleartext,
        ) ?: return OtaCheckOutcome.UpToDate

        storageDir.mkdirs()
        val targetApk = File(storageDir, "update-${manifest.versionCode}-${manifest.sha256.take(8)}.apk")
        val tempApk = File(storageDir, "update-${manifest.versionCode}-${System.nanoTime()}.tmp")
        try {
            downloadApk(manifest.apkUrl, tempApk, manifest.sizeBytes)
            val archiveMeta = inspectArchive(tempApk)
                ?: throw SecurityException("无法解析下载的安装包信息")
            OtaManifestValidator.verifyDownloadedApk(
                file = tempApk,
                expectedSha256 = manifest.sha256,
                expectedSizeBytes = manifest.sizeBytes,
                actualPackageName = archiveMeta.packageName,
                expectedPackageName = expectedPackageName,
                actualVersionCode = archiveMeta.versionCode,
                expectedVersionCode = manifest.versionCode,
            )
            if (targetApk.exists()) {
                val existingVerified = runCatching {
                    val existingMeta = inspectArchive(targetApk) ?: return@runCatching false
                    OtaManifestValidator.verifyDownloadedApk(
                        file = targetApk,
                        expectedSha256 = manifest.sha256,
                        expectedSizeBytes = manifest.sizeBytes,
                        actualPackageName = existingMeta.packageName,
                        expectedPackageName = expectedPackageName,
                        actualVersionCode = existingMeta.versionCode,
                        expectedVersionCode = manifest.versionCode,
                    )
                    true
                }.getOrDefault(false)
                if (existingVerified) {
                    tempApk.delete()
                } else {
                    targetApk.delete()
                    if (!tempApk.renameTo(targetApk)) {
                        throw IllegalStateException("无法保存安装包")
                    }
                }
            } else if (!tempApk.renameTo(targetApk)) {
                throw IllegalStateException("无法保存安装包")
            }
        } catch (e: Exception) {
            tempApk.delete()
            throw e
        }

        val shouldDefer = synchronized(stateLock) {
            if (!idle && !manual) {
                pendingInstall = manifest to targetApk
                true
            } else {
                false
            }
        }
        if (shouldDefer) {
            return OtaCheckOutcome.Deferred(manifest, targetApk)
        }
        val silent = dispatchInstall(manifest, targetApk)
        return OtaCheckOutcome.Ready(manifest, targetApk, silent)
    }
}

class PackageReplacedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        Log.i("ShanshangOta", "Package replaced, relaunching MainActivity")
        val launch = Intent(context, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        try {
            context.startActivity(launch)
        } catch (e: Exception) {
            Log.w("ShanshangOta", "Failed to relaunch after update", e)
        }
    }
}

class OtaInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val status = intent?.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
            ?: PackageInstaller.STATUS_FAILURE
        val message = intent?.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE).orEmpty()
        when (status) {
            PackageInstaller.STATUS_SUCCESS -> {
                Log.i("ShanshangOta", "PackageInstaller succeeded")
            }
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent?.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent?.getParcelableExtra(Intent.EXTRA_INTENT)
                }
                if (confirm != null) {
                    confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    runCatching { context.startActivity(confirm) }
                        .onFailure { Log.e("ShanshangOta", "Failed to start pending install prompt", it) }
                } else {
                    Log.w("ShanshangOta", "Pending user action without confirm intent")
                }
            }
            else -> {
                Log.e("ShanshangOta", "PackageInstaller failed status=$status message=$message")
            }
        }
    }
}

class OtaUpdater(
    private val context: Context,
    private val prefs: KioskPrefs,
    private val kioskController: KioskController,
    private val onReadyForPrompt: (OtaManifest, File) -> Unit,
) {
    companion object {
        private const val TAG = "ShanshangOta"
        private const val CONNECT_TIMEOUT_MS = 10_000
        private const val READ_TIMEOUT_MS = 30_000
        const val MAX_MANIFEST_BYTES = 64 * 1024

        internal fun readBoundedUtf8(input: InputStream, maxBytes: Int = MAX_MANIFEST_BYTES): String {
            val out = ByteArrayOutputStream()
            val buf = ByteArray(4096)
            var total = 0
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                total += read
                if (total > maxBytes) {
                    throw IllegalStateException("更新清单体积超限")
                }
                out.write(buf, 0, read)
            }
            return out.toString(Charsets.UTF_8.name())
        }
    }

    private val executor = Executors.newSingleThreadExecutor()
    private val checking = AtomicBoolean(false)

    private val coordinator = OtaInstallCoordinator(
        expectedPackageName = context.packageName,
        currentVersionCode = BuildConfig.VERSION_CODE.toLong(),
        currentSdkInt = Build.VERSION.SDK_INT,
        allowCleartext = BuildConfig.DEBUG,
        storageDir = File(context.filesDir, "ota"),
        fetchManifestText = ::fetchTextStrict,
        downloadApk = ::downloadFileStrict,
        inspectArchive = { apkFile ->
            val pkgInfo = readArchivePackageInfo(apkFile) ?: return@OtaInstallCoordinator null
            val actualVersion = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                pkgInfo.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                pkgInfo.versionCode.toLong()
            }
            ApkArchiveMeta(
                packageName = pkgInfo.packageName.orEmpty(),
                versionCode = actualVersion,
            )
        },
        dispatchInstall = ::dispatchInstall,
        deferredExecutor = executor,
        onDeferredError = { Log.w(TAG, "Deferred OTA install failed", it) },
    )

    fun setIdle(isIdle: Boolean) {
        coordinator.setIdle(isIdle)
    }

    fun checkAsync(manual: Boolean, onOutcome: (OtaCheckOutcome) -> Unit = {}) {
        if (!checking.compareAndSet(false, true)) {
            onOutcome(OtaCheckOutcome.Failed("正在检查更新，请稍候"))
            return
        }
        try {
            executor.execute {
                val outcome = try {
                    coordinator.checkAndStage(prefs.otaManifestUrl, manual)
                } catch (e: Exception) {
                    Log.w(TAG, "OTA check failed", e)
                    OtaCheckOutcome.Failed(e.message ?: "检查更新失败")
                } finally {
                    checking.set(false)
                }
                onOutcome(outcome)
            }
        } catch (e: RejectedExecutionException) {
            checking.set(false)
            Log.w(TAG, "OTA executor already shut down", e)
            onOutcome(OtaCheckOutcome.Failed("更新服务已停止"))
        }
    }

    private fun dispatchInstall(manifest: OtaManifest, apkFile: File): Boolean {
        return if (kioskController.isDeviceOwner()) {
            installSilentlyAsDeviceOwner(apkFile)
            true
        } else {
            onReadyForPrompt(manifest, apkFile)
            false
        }
    }

    fun launchInteractiveInstall(apkFile: File) {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apkFile)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(intent)
    }

    private fun installSilentlyAsDeviceOwner(apkFile: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        val sessionId = installer.createSession(params)
        var committed = false
        try {
            installer.openSession(sessionId).use { session ->
                session.openWrite("base.apk", 0, apkFile.length()).use { out ->
                    FileInputStream(apkFile).use { input -> input.copyTo(out) }
                    session.fsync(out)
                }
                val intent = Intent(context, OtaInstallReceiver::class.java)
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
                val pending = PendingIntent.getBroadcast(context, sessionId, intent, flags)
                session.commit(pending.intentSender)
                committed = true
            }
        } catch (e: Exception) {
            if (!committed) {
                runCatching { installer.abandonSession(sessionId) }
            }
            throw e
        }
    }

    @Suppress("DEPRECATION")
    private fun readArchivePackageInfo(apkFile: File) =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.packageManager.getPackageArchiveInfo(
                apkFile.absolutePath,
                PackageManager.PackageInfoFlags.of(0),
            )
        } else {
            context.packageManager.getPackageArchiveInfo(apkFile.absolutePath, 0)
        }

    private fun fetchTextStrict(urlStr: String): String {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            instanceFollowRedirects = false
            connectTimeout = CONNECT_TIMEOUT_MS
            readTimeout = READ_TIMEOUT_MS
            setRequestProperty("Cache-Control", "no-cache")
        }
        try {
            val code = conn.responseCode
            if (code != HttpURLConnection.HTTP_OK) {
                throw IllegalStateException("获取更新清单失败（HTTP $code）")
            }
            val contentLength = conn.contentLengthLong
            if (contentLength > MAX_MANIFEST_BYTES) {
                throw IllegalStateException("更新清单体积超限")
            }
            return conn.inputStream.use { readBoundedUtf8(it, MAX_MANIFEST_BYTES) }
        } finally {
            conn.disconnect()
        }
    }

    private fun downloadFileStrict(urlStr: String, dest: File, maxBytes: Long) {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            instanceFollowRedirects = false
            connectTimeout = CONNECT_TIMEOUT_MS
            readTimeout = READ_TIMEOUT_MS
        }
        try {
            val code = conn.responseCode
            if (code != HttpURLConnection.HTTP_OK) {
                throw IllegalStateException("下载安装包失败（HTTP $code）")
            }
            var total = 0L
            conn.inputStream.use { input ->
                FileOutputStream(dest).use { out ->
                    val buf = ByteArray(16 * 1024)
                    while (true) {
                        val read = input.read(buf)
                        if (read <= 0) break
                        total += read
                        if (total > maxBytes) {
                            throw SecurityException("安装包实际体积超过清单声明大小")
                        }
                        out.write(buf, 0, read)
                    }
                    out.fd.sync()
                }
            }
        } catch (e: Exception) {
            dest.delete()
            throw e
        } finally {
            conn.disconnect()
        }
    }

    fun shutdown() {
        executor.shutdownNow()
    }
}
