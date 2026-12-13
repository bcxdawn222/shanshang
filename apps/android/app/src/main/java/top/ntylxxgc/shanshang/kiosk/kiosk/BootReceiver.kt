package top.ntylxxgc.shanshang.kiosk.kiosk

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import top.ntylxxgc.shanshang.kiosk.MainActivity

class BootReceiver : BroadcastReceiver() {
    companion object {
        private const val TAG = "ShanshangBoot"
    }

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action == Intent.ACTION_BOOT_COMPLETED || action == Intent.ACTION_LOCKED_BOOT_COMPLETED) {
            Log.i(TAG, "Boot completed ($action), launching MainActivity")
            val launch = Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
            try {
                context.startActivity(launch)
            } catch (e: Exception) {
                Log.w(TAG, "Unable to auto-start MainActivity from boot broadcast", e)
            }
        }
    }
}
