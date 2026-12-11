package top.ntylxxgc.shanshang.kiosk.config

import android.content.Context
import android.content.SharedPreferences
import top.ntylxxgc.shanshang.kiosk.BuildConfig
import top.ntylxxgc.shanshang.kiosk.security.OriginPolicy
import top.ntylxxgc.shanshang.kiosk.security.PinStore

enum class OrientationMode(val value: String, val label: String) {
    PORTRAIT("portrait", "锁定竖屏（默认）"),
    AUTO("auto", "跟随系统"),
    LANDSCAPE("landscape", "锁定横屏");

    companion object {
        fun fromValue(raw: String?): OrientationMode =
            entries.firstOrNull { it.value == raw } ?: PORTRAIT
    }
}

enum class TryonProfile(
    val value: String,
    val label: String,
    val width: Int,
    val height: Int,
    val fps: Int,
    val maxKbps: Int,
) {
    STANDARD("standard", "标准（720×1280 @ 24fps）", 720, 1280, 24, 3000),
    LITE("lite", "流畅省流（540×960 @ 20fps）", 540, 960, 20, 1800);

    companion object {
        fun fromValue(raw: String?): TryonProfile =
            entries.firstOrNull { it.value == raw } ?: STANDARD
    }
}

interface BridgePrefs {
    val targetUrl: String
    var cameraDisabled: Boolean
    val tryonProfile: TryonProfile
}

class KioskPrefs(context: Context) : PinStore, BridgePrefs {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("kiosk_prefs", Context.MODE_PRIVATE)

    companion object {
        private const val KEY_TARGET_URL = "target_url"
        private const val KEY_ORIENTATION = "orientation_mode"
        private const val KEY_CAMERA_DISABLED = "camera_disabled"
        private const val KEY_PREFERRED_CAMERA = "preferred_camera_label"
        private const val KEY_TRYON_PROFILE = "tryon_profile"
        private const val KEY_OTA_MANIFEST_URL = "ota_manifest_url"
        private const val KEY_PIN_SALT = "pin_salt"
        private const val KEY_PIN_HASH = "pin_hash"
        private const val KEY_PIN_FAIL_COUNT = "pin_fail_count"
        private const val KEY_PIN_LOCK_UNTIL = "pin_lock_until_ms"
    }

    override var targetUrl: String
        get() = prefs.getString(KEY_TARGET_URL, BuildConfig.DEFAULT_KIOSK_URL)
            ?.takeIf { it.isNotBlank() } ?: BuildConfig.DEFAULT_KIOSK_URL
        set(value) {
            val validated = OriginPolicy.validateTargetUrl(value, BuildConfig.DEBUG)
            prefs.edit().putString(KEY_TARGET_URL, validated).apply()
        }

    var otaManifestUrl: String
        get() = prefs.getString(KEY_OTA_MANIFEST_URL, BuildConfig.DEFAULT_OTA_MANIFEST_URL)
            ?.takeIf { it.isNotBlank() } ?: BuildConfig.DEFAULT_OTA_MANIFEST_URL
        set(value) {
            val validated = OriginPolicy.validateTargetUrl(value, BuildConfig.DEBUG)
            prefs.edit().putString(KEY_OTA_MANIFEST_URL, validated).apply()
        }

    var orientationMode: OrientationMode
        get() = OrientationMode.fromValue(prefs.getString(KEY_ORIENTATION, OrientationMode.PORTRAIT.value))
        set(value) {
            prefs.edit().putString(KEY_ORIENTATION, value.value).apply()
        }

    override var cameraDisabled: Boolean
        get() = prefs.getBoolean(KEY_CAMERA_DISABLED, false)
        set(value) {
            prefs.edit().putBoolean(KEY_CAMERA_DISABLED, value).apply()
        }

    var preferredCameraHint: String
        get() = prefs.getString(KEY_PREFERRED_CAMERA, "").orEmpty()
        set(value) {
            prefs.edit().putString(KEY_PREFERRED_CAMERA, value.trim()).apply()
        }

    override var tryonProfile: TryonProfile
        get() = TryonProfile.fromValue(prefs.getString(KEY_TRYON_PROFILE, TryonProfile.STANDARD.value))
        set(value) {
            prefs.edit().putString(KEY_TRYON_PROFILE, value.value).apply()
        }

    override fun getSalt(): String? = prefs.getString(KEY_PIN_SALT, null)
    override fun getHash(): String? = prefs.getString(KEY_PIN_HASH, null)
    override fun saveCredentials(salt: String, hash: String) {
        prefs.edit().putString(KEY_PIN_SALT, salt).putString(KEY_PIN_HASH, hash).apply()
    }

    override fun getFailCount(): Int = prefs.getInt(KEY_PIN_FAIL_COUNT, 0)
    override fun getLockUntilMs(): Long = prefs.getLong(KEY_PIN_LOCK_UNTIL, 0L)
    override fun saveLockState(failCount: Int, lockUntilMs: Long) {
        prefs.edit().putInt(KEY_PIN_FAIL_COUNT, failCount).putLong(KEY_PIN_LOCK_UNTIL, lockUntilMs).apply()
    }
}
