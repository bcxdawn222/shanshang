package top.ntylxxgc.shanshang.kiosk.ota

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import top.ntylxxgc.shanshang.kiosk.hardware.CameraDeviceItem
import top.ntylxxgc.shanshang.kiosk.hardware.CameraStatusPayload
import top.ntylxxgc.shanshang.kiosk.hardware.WebViewDiagnostics
import top.ntylxxgc.shanshang.kiosk.hardware.WifiNetworkEntry
import top.ntylxxgc.shanshang.kiosk.hardware.WifiSecurityMapper
import java.io.File

class OtaAndDiagnosticsTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private val manifestUrl = "https://ntylxxgc.top/mc/download/android/latest.json"
    private val validSha = "a".repeat(64)

    private fun manifestJson(
        versionCode: Long = 10002,
        apkUrl: String = "https://ntylxxgc.top/mc/download/android/app.apk",
        sha256: String = validSha,
        sizeBytes: Long = 2_000_000L,
        minSdk: Int = 29,
    ): String = JSONObject().apply {
        put("schemaVersion", 1)
        put("versionCode", versionCode)
        put("versionName", "1.0.2")
        put("minAndroidSdk", minSdk)
        put("apkUrl", apkUrl)
        put("sha256", sha256)
        put("sizeBytes", sizeBytes)
        put("mandatory", false)
        put("releaseNotes", "更新测试")
    }.toString()

    @Test
    fun parsesValidManifestAndSkipsSameOrLowerVersionAndUnsupportedSdk() {
        val parsed = OtaManifestValidator.parseAndValidate(
            manifestJson(),
            manifestUrl,
            currentVersionCode = 10000,
            currentSdkInt = 30,
            allowCleartext = false,
        )
        assertNotNull(parsed)
        assertEquals(10002L, parsed!!.versionCode)

        assertNull(
            OtaManifestValidator.parseAndValidate(
                manifestJson(versionCode = 10000),
                manifestUrl,
                currentVersionCode = 10000,
                currentSdkInt = 30,
                allowCleartext = false,
            ),
        )
        assertNull(
            OtaManifestValidator.parseAndValidate(
                manifestJson(versionCode = 9999),
                manifestUrl,
                currentVersionCode = 10000,
                currentSdkInt = 30,
                allowCleartext = false,
            ),
        )
        assertNull(
            OtaManifestValidator.parseAndValidate(
                manifestJson(minSdk = 33),
                manifestUrl,
                currentVersionCode = 10000,
                currentSdkInt = 29,
                allowCleartext = false,
            ),
        )
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsHttpApkUrlInRelease() {
        OtaManifestValidator.parseAndValidate(
            manifestJson(apkUrl = "http://ntylxxgc.top/mc/download/android/app.apk"),
            manifestUrl,
            currentVersionCode = 10000,
            currentSdkInt = 30,
            allowCleartext = false,
        )
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsCrossOriginApkUrl() {
        OtaManifestValidator.parseAndValidate(
            manifestJson(apkUrl = "https://evil.example/mc/download/android/app.apk"),
            manifestUrl,
            currentVersionCode = 10000,
            currentSdkInt = 30,
            allowCleartext = false,
        )
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsSizeBytesBelowMinimum() {
        OtaManifestValidator.parseAndValidate(
            manifestJson(sizeBytes = OtaManifestValidator.MIN_APK_BYTES - 1L),
            manifestUrl,
            currentVersionCode = 10000,
            currentSdkInt = 30,
            allowCleartext = false,
        )
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsSizeBytesAboveMaximum() {
        OtaManifestValidator.parseAndValidate(
            manifestJson(sizeBytes = OtaManifestValidator.MAX_APK_BYTES + 1L),
            manifestUrl,
            currentVersionCode = 10000,
            currentSdkInt = 30,
            allowCleartext = false,
        )
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsBadSha256Format() {
        OtaManifestValidator.parseAndValidate(
            manifestJson(sha256 = "not-a-sha256"),
            manifestUrl,
            currentVersionCode = 10000,
            currentSdkInt = 30,
            allowCleartext = false,
        )
    }

    @Test
    fun verifiesDownloadedApkSha256SizePackageAndVersion() {
        val file = tempFolder.newFile("sample.apk").apply { writeBytes(ByteArray(2048) { (it % 251).toByte() }) }
        val sha = OtaManifestValidator.computeSha256(file)

        OtaManifestValidator.verifyDownloadedApk(
            file = file,
            expectedSha256 = sha,
            expectedSizeBytes = 2048L,
            actualPackageName = "top.ntylxxgc.shanshang.kiosk",
            expectedPackageName = "top.ntylxxgc.shanshang.kiosk",
            actualVersionCode = 10002L,
            expectedVersionCode = 10002L,
        )
    }

    @Test(expected = SecurityException::class)
    fun rejectsTamperedApkHash() {
        val file = tempFolder.newFile("tampered.apk").apply { writeBytes(ByteArray(2048) { 1 }) }
        OtaManifestValidator.verifyDownloadedApk(
            file = file,
            expectedSha256 = "0".repeat(64),
            expectedSizeBytes = 2048L,
            actualPackageName = "top.ntylxxgc.shanshang.kiosk",
            expectedPackageName = "top.ntylxxgc.shanshang.kiosk",
            actualVersionCode = 10002L,
            expectedVersionCode = 10002L,
        )
    }

    @Test(expected = SecurityException::class)
    fun rejectsDownloadedApkSizeMismatch() {
        val file = tempFolder.newFile("wrong-size.apk").apply { writeBytes(ByteArray(2048) { 2 }) }
        val sha = OtaManifestValidator.computeSha256(file)
        OtaManifestValidator.verifyDownloadedApk(
            file = file,
            expectedSha256 = sha,
            expectedSizeBytes = 4096L,
            actualPackageName = "top.ntylxxgc.shanshang.kiosk",
            expectedPackageName = "top.ntylxxgc.shanshang.kiosk",
            actualVersionCode = 10002L,
            expectedVersionCode = 10002L,
        )
    }

    @Test(expected = SecurityException::class)
    fun rejectsMismatchedPackageName() {
        val file = tempFolder.newFile("wrong-pkg.apk").apply { writeBytes(ByteArray(2048) { 3 }) }
        val sha = OtaManifestValidator.computeSha256(file)
        OtaManifestValidator.verifyDownloadedApk(
            file = file,
            expectedSha256 = sha,
            expectedSizeBytes = 2048L,
            actualPackageName = "com.attacker.fakekiosk",
            expectedPackageName = "top.ntylxxgc.shanshang.kiosk",
            actualVersionCode = 10002L,
            expectedVersionCode = 10002L,
        )
    }

    @Test
    fun coordinatorNeverInvokesInstallerOnVerificationFailureAndDeletesInvalidApk() {
        val payload = ByteArray(OtaManifestValidator.MIN_APK_BYTES.toInt()) { (it % 127).toByte() }
        val tempFile = tempFolder.newFile("source-valid.apk").apply { writeBytes(payload) }
        val realSha = OtaManifestValidator.computeSha256(tempFile)
        val otaDir = tempFolder.newFolder("ota-fail")
        var installerCalls = 0

        val wrongPkgCoordinator = OtaInstallCoordinator(
            expectedPackageName = "top.ntylxxgc.shanshang.kiosk",
            currentVersionCode = 10000L,
            currentSdkInt = 30,
            allowCleartext = false,
            storageDir = otaDir,
            fetchManifestText = { manifestJson(sha256 = realSha, sizeBytes = payload.size.toLong()) },
            downloadApk = { _, dest, _ -> dest.writeBytes(payload) },
            inspectArchive = { ApkArchiveMeta("com.other.app", 10002L) },
            dispatchInstall = { _, _ -> installerCalls++; true },
        )

        try {
            wrongPkgCoordinator.checkAndStage(manifestUrl, manual = false)
            fail("Expected SecurityException on mismatched APK package name")
        } catch (_: SecurityException) {
            assertEquals(0, installerCalls)
            assertFalse(File(otaDir, "update-10002.apk").exists())
        }

        val badShaCoordinator = OtaInstallCoordinator(
            expectedPackageName = "top.ntylxxgc.shanshang.kiosk",
            currentVersionCode = 10000L,
            currentSdkInt = 30,
            allowCleartext = false,
            storageDir = otaDir,
            fetchManifestText = { manifestJson(sha256 = "f".repeat(64), sizeBytes = payload.size.toLong()) },
            downloadApk = { _, dest, _ -> dest.writeBytes(payload) },
            inspectArchive = { ApkArchiveMeta("top.ntylxxgc.shanshang.kiosk", 10002L) },
            dispatchInstall = { _, _ -> installerCalls++; true },
        )

        try {
            badShaCoordinator.checkAndStage(manifestUrl, manual = false)
            fail("Expected SecurityException on tampered SHA-256")
        } catch (_: SecurityException) {
            assertEquals(0, installerCalls)
            assertFalse(File(otaDir, "update-10002.apk").exists())
        }
    }

    @Test
    fun coordinatorDefersAutomaticInstallWhileBusyAndTriggersWhenIdle() {
        val payload = ByteArray(OtaManifestValidator.MIN_APK_BYTES.toInt()) { (it % 97).toByte() }
        val tempFile = tempFolder.newFile("source-idle.apk").apply { writeBytes(payload) }
        val realSha = OtaManifestValidator.computeSha256(tempFile)
        val otaDir = tempFolder.newFolder("ota-idle")
        var installerCalls = 0

        val coordinator = OtaInstallCoordinator(
            expectedPackageName = "top.ntylxxgc.shanshang.kiosk",
            currentVersionCode = 10000L,
            currentSdkInt = 30,
            allowCleartext = false,
            storageDir = otaDir,
            fetchManifestText = { manifestJson(sha256 = realSha, sizeBytes = payload.size.toLong()) },
            downloadApk = { _, dest, _ -> dest.writeBytes(payload) },
            inspectArchive = { ApkArchiveMeta("top.ntylxxgc.shanshang.kiosk", 10002L) },
            dispatchInstall = { _, _ -> installerCalls++; true },
        )

        coordinator.setIdle(false)
        val deferred = coordinator.checkAndStage(manifestUrl, manual = false)
        assertTrue(deferred is OtaCheckOutcome.Deferred)
        assertTrue(coordinator.hasPendingDeferredInstall())
        assertEquals(0, installerCalls)

        coordinator.setIdle(true)
        assertFalse(coordinator.hasPendingDeferredInstall())
        assertEquals(1, installerCalls)

        coordinator.setIdle(false)
        val manualOutcome = coordinator.checkAndStage(manifestUrl, manual = true)
        assertTrue(manualOutcome is OtaCheckOutcome.Ready)
        assertEquals(2, installerCalls)
    }

    @Test
    fun backoffAndDiagnosticsAndHardwareContractsMatchFrontendParsers() {
        assertEquals(3_000L, BackoffSchedule.delayMs(0))
        assertEquals(6_000L, BackoffSchedule.delayMs(1))
        assertEquals(12_000L, BackoffSchedule.delayMs(2))
        assertEquals(30_000L, BackoffSchedule.delayMs(3))
        assertEquals(30_000L, BackoffSchedule.delayMs(10))

        assertEquals(104, WebViewDiagnostics.parseChromiumMajor("104.0.5112.97"))
        assertTrue(WebViewDiagnostics.isOutdated(104, 105))
        assertFalse(WebViewDiagnostics.isOutdated(120, 105))

        val cameraJson = CameraStatusPayload(
            enabled = true,
            userDenied = false,
            desktopDenied = false,
            systemDenied = false,
            devices = listOf(CameraDeviceItem("0", "外接 USB 摄像头 (0)", "external", false)),
        ).toJson()
        assertEquals(true, cameraJson.getBoolean("enabled"))
        assertEquals(false, cameraJson.getBoolean("userDenied"))
        assertEquals(false, cameraJson.getBoolean("desktopDenied"))
        assertEquals(false, cameraJson.getBoolean("systemDenied"))
        assertEquals(1, cameraJson.getJSONArray("devices").length())
        assertEquals("外接 USB 摄像头 (0)", cameraJson.getJSONArray("devices").getJSONObject(0).getString("name"))

        assertEquals("wpa3" to "SAE", WifiSecurityMapper.mapCapabilities("[WPA3-SAE-CCMP][ESS]"))
        assertEquals("wpa2" to "AES", WifiSecurityMapper.mapCapabilities("[WPA2-PSK-CCMP][ESS]"))
        assertEquals("open" to "NONE", WifiSecurityMapper.mapCapabilities("[ESS]"))
        val deduped = WifiSecurityMapper.deduplicateNetworks(
            listOf(
                WifiNetworkEntry("Store-5G", "wpa2", "AES"),
                WifiNetworkEntry("Store-5G", "wpa2", "AES"),
                WifiNetworkEntry("  ", "open", "NONE"),
            ),
        )
        assertEquals(1, deduped.size)
        assertEquals("Store-5G", deduped[0].ssid)
    }

    @Test
    fun deferredInstallRequeuesWhenBusyBeforeExecutionAndManifestReadIsBounded() {
        val payload = ByteArray(OtaManifestValidator.MIN_APK_BYTES.toInt()) { (it % 89).toByte() }
        val tempFile = tempFolder.newFile("source-race.apk").apply { writeBytes(payload) }
        val realSha = OtaManifestValidator.computeSha256(tempFile)
        val otaDir = tempFolder.newFolder("ota-race")
        val deferredQueue = mutableListOf<Runnable>()
        var installerCalls = 0

        val coordinator = OtaInstallCoordinator(
            expectedPackageName = "top.ntylxxgc.shanshang.kiosk",
            currentVersionCode = 10000L,
            currentSdkInt = 30,
            allowCleartext = false,
            storageDir = otaDir,
            fetchManifestText = { manifestJson(sha256 = realSha, sizeBytes = payload.size.toLong()) },
            downloadApk = { _, dest, _ -> dest.writeBytes(payload) },
            inspectArchive = { ApkArchiveMeta("top.ntylxxgc.shanshang.kiosk", 10002L) },
            dispatchInstall = { _, _ -> installerCalls++; true },
            deferredExecutor = { deferredQueue.add(it) },
        )

        coordinator.setIdle(false)
        val outcome = coordinator.checkAndStage(manifestUrl, manual = false)
        assertTrue(outcome is OtaCheckOutcome.Deferred)
        coordinator.setIdle(true)
        assertEquals(1, deferredQueue.size)
        // 顾客在延迟安装线程真正执行前开始试穿，必须重新排队而不是打断试穿
        coordinator.setIdle(false)
        deferredQueue.removeAt(0).run()
        assertEquals(0, installerCalls)
        assertTrue(coordinator.hasPendingDeferredInstall())

        coordinator.setIdle(true)
        deferredQueue.removeAt(0).run()
        assertEquals(1, installerCalls)
        assertFalse(coordinator.hasPendingDeferredInstall())

        val okStream = "hello-manifest".byteInputStream()
        assertEquals("hello-manifest", OtaUpdater.readBoundedUtf8(okStream, 64))
        try {
            val oversized = ByteArray(65 * 1024) { 'a'.code.toByte() }.inputStream()
            OtaUpdater.readBoundedUtf8(oversized, OtaUpdater.MAX_MANIFEST_BYTES)
            fail("Expected IllegalStateException on oversized manifest")
        } catch (_: IllegalStateException) {
            // expected
        }
    }
}
