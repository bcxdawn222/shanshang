package top.ntylxxgc.shanshang.kiosk.hardware

import android.webkit.WebView

data class WebViewInfo(
    val packageName: String,
    val versionName: String,
    val majorVersion: Int?,
    val outdated: Boolean,
)

object WebViewDiagnostics {
    fun parseChromiumMajor(versionName: String?): Int? {
        val raw = versionName?.trim().orEmpty()
        if (raw.isEmpty()) return null
        val match = Regex("^(\\d+)\\.").find(raw) ?: return null
        return match.groupValues[1].toIntOrNull()
    }

    fun isOutdated(majorVersion: Int?, minRecommendedMajor: Int): Boolean {
        return majorVersion != null && majorVersion < minRecommendedMajor
    }

    fun inspect(minRecommendedMajor: Int): WebViewInfo {
        val pkg = WebView.getCurrentWebViewPackage()
        val name = pkg?.packageName ?: "unknown"
        val version = pkg?.versionName ?: "unknown"
        val major = parseChromiumMajor(version)
        return WebViewInfo(
            packageName = name,
            versionName = version,
            majorVersion = major,
            outdated = isOutdated(major, minRecommendedMajor),
        )
    }
}
