package top.ntylxxgc.shanshang.kiosk.ota

import org.json.JSONObject
import top.ntylxxgc.shanshang.kiosk.security.OriginPolicy
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest
import java.util.Locale

data class OtaManifest(
    val schemaVersion: Int,
    val versionCode: Long,
    val versionName: String,
    val minAndroidSdk: Int,
    val apkUrl: String,
    val sha256: String,
    val sizeBytes: Long,
    val mandatory: Boolean,
    val releaseNotes: String,
)

object BackoffSchedule {
    private val DELAYS_MS = longArrayOf(3_000L, 6_000L, 12_000L, 30_000L)

    fun delayMs(attemptIndex: Int): Long {
        val safe = attemptIndex.coerceAtLeast(0)
        return DELAYS_MS[safe.coerceAtMost(DELAYS_MS.lastIndex)]
    }
}

object OtaManifestValidator {
    const val MIN_APK_BYTES: Long = 100L * 1024L
    const val MAX_APK_BYTES: Long = 150L * 1024L * 1024L
    private val SHA256_REGEX = Regex("^[a-f0-9]{64}$")

    fun parseAndValidate(
        rawJson: String,
        manifestUrl: String,
        currentVersionCode: Long,
        currentSdkInt: Int,
        allowCleartext: Boolean,
    ): OtaManifest? {
        val obj = try {
            JSONObject(rawJson)
        } catch (e: Exception) {
            throw IllegalArgumentException("更新清单 JSON 解析失败", e)
        }
        val schemaVersion = obj.optInt("schemaVersion", -1)
        if (schemaVersion != 1) throw IllegalArgumentException("不支持的更新清单版本: $schemaVersion")

        val versionCode = obj.optLong("versionCode", -1L)
        if (versionCode <= 0L) throw IllegalArgumentException("更新清单缺少有效 versionCode")
        if (versionCode <= currentVersionCode) return null

        val minAndroidSdk = obj.optInt("minAndroidSdk", 29)
        if (minAndroidSdk > currentSdkInt) return null

        val versionName = obj.optString("versionName", "").trim()
        if (versionName.isEmpty() || versionName.length > 64) {
            throw IllegalArgumentException("更新清单缺少有效 versionName")
        }

        val apkUrlRaw = obj.optString("apkUrl", "").trim()
        val apkUrl = OriginPolicy.validateOtaApkUrl(apkUrlRaw, manifestUrl, allowCleartext)

        val sha256 = obj.optString("sha256", "").trim().lowercase(Locale.US)
        if (!SHA256_REGEX.matches(sha256)) {
            throw IllegalArgumentException("更新清单 sha256 格式不正确")
        }

        val sizeBytes = obj.optLong("sizeBytes", -1L)
        if (sizeBytes !in MIN_APK_BYTES..MAX_APK_BYTES) {
            throw IllegalArgumentException("更新包大小超出允许范围: $sizeBytes")
        }

        return OtaManifest(
            schemaVersion = schemaVersion,
            versionCode = versionCode,
            versionName = versionName,
            minAndroidSdk = minAndroidSdk,
            apkUrl = apkUrl,
            sha256 = sha256,
            sizeBytes = sizeBytes,
            mandatory = obj.optBoolean("mandatory", false),
            releaseNotes = obj.optString("releaseNotes", "").trim().take(500),
        )
    }

    fun computeSha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buf = ByteArray(16 * 1024)
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    fun verifyDownloadedApk(
        file: File,
        expectedSha256: String,
        expectedSizeBytes: Long,
        actualPackageName: String,
        expectedPackageName: String,
        actualVersionCode: Long,
        expectedVersionCode: Long,
    ) {
        if (!file.exists() || !file.isFile) {
            throw IllegalStateException("安装包文件不存在")
        }
        if (file.length() != expectedSizeBytes) {
            throw SecurityException("安装包大小校验失败（期望 $expectedSizeBytes，实际 ${file.length()}）")
        }
        val actualHash = computeSha256(file)
        if (actualHash != expectedSha256.lowercase(Locale.US)) {
            throw SecurityException("安装包 SHA-256 校验失败，已中止安装")
        }
        if (actualPackageName != expectedPackageName) {
            throw SecurityException("安装包应用 ID 不匹配: $actualPackageName")
        }
        if (actualVersionCode != expectedVersionCode) {
            throw SecurityException("安装包版本号与清单不一致: $actualVersionCode != $expectedVersionCode")
        }
    }
}
