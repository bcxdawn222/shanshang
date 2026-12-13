package top.ntylxxgc.shanshang.kiosk.kiosk

import android.app.Activity
import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.pm.ActivityInfo
import android.os.Build
import android.util.Log
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import top.ntylxxgc.shanshang.kiosk.config.OrientationMode

interface BridgeKioskState {
    fun isDeviceOwner(): Boolean
    fun rebootDevice(): Boolean
}

class KioskController(private val context: Context) : BridgeKioskState {
    companion object {
        private const val TAG = "ShanshangKioskCtrl"
        const val DEFAULT_MAINTENANCE_BYPASS_MS = 10 * 60 * 1000L

        fun toAndroidScreenOrientation(mode: OrientationMode): Int = when (mode) {
            OrientationMode.PORTRAIT -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            OrientationMode.LANDSCAPE -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            OrientationMode.AUTO -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
    }

    private val dpm: DevicePolicyManager? =
        context.getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager

    @Volatile
    private var maintenanceBypassUntilMs: Long = 0L

    fun isLockTaskMaintenanceBypassActive(nowMs: Long = System.currentTimeMillis()): Boolean =
        nowMs < maintenanceBypassUntilMs

    override fun isDeviceOwner(): Boolean =
        dpm?.isDeviceOwnerApp(context.packageName) == true

    fun applyOrientation(activity: Activity, mode: OrientationMode) {
        val desired = toAndroidScreenOrientation(mode)
        if (activity.requestedOrientation != desired) {
            activity.requestedOrientation = desired
        }
    }

    fun applyImmersiveAndKeepScreenOn(activity: Activity) {
        activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            activity.window.setDecorFitsSystemWindows(false)
            activity.window.insetsController?.let { controller ->
                controller.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                controller.systemBarsBehavior =
                    WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            @Suppress("DEPRECATION")
            activity.window.decorView.systemUiVisibility = (
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_FULLSCREEN
                )
        }
    }

    fun startLockTaskIfDeviceOwner(activity: Activity) {
        if (!isDeviceOwner()) return
        if (isLockTaskMaintenanceBypassActive()) return
        val admin = KioskDeviceAdminReceiver.componentName(context)
        try {
            dpm?.setLockTaskPackages(admin, arrayOf(context.packageName))
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            if (am?.lockTaskModeState == ActivityManager.LOCK_TASK_MODE_NONE) {
                activity.startLockTask()
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed to enter Lock Task mode", e)
        }
    }

    fun stopLockTaskForMaintenance(
        activity: Activity,
        bypassDurationMs: Long = DEFAULT_MAINTENANCE_BYPASS_MS,
    ): Boolean {
        maintenanceBypassUntilMs = System.currentTimeMillis() + bypassDurationMs.coerceAtLeast(0L)
        return try {
            activity.stopLockTask()
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            am == null || am.lockTaskModeState == ActivityManager.LOCK_TASK_MODE_NONE
        } catch (e: Exception) {
            Log.w(TAG, "Failed to exit Lock Task mode", e)
            false
        }
    }

    fun resumeLockTaskAfterMaintenance(activity: Activity) {
        maintenanceBypassUntilMs = 0L
        startLockTaskIfDeviceOwner(activity)
    }

    override fun rebootDevice(): Boolean {
        if (!isDeviceOwner()) {
            throw SecurityException("重启设备需要先通过 adb 激活 Device Owner 管控权限")
        }
        val admin = KioskDeviceAdminReceiver.componentName(context)
        dpm?.reboot(admin) ?: throw IllegalStateException("系统不支持 DevicePolicyManager 重启")
        return true
    }
}
