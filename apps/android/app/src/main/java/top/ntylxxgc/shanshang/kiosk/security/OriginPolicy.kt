package top.ntylxxgc.shanshang.kiosk.security

import java.net.URI
import java.util.Locale

object OriginPolicy {
    val DEFAULT_PRODUCTION_ORIGINS: Set<String> = setOf(
        "https://ntylxxgc.top",
        "https://www.ntylxxgc.top",
    )

    fun parseOrigin(rawUrl: String?): String? {
        val trimmed = rawUrl?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        val uri = try {
            URI(trimmed)
        } catch (_: Exception) {
            return null
        }
        val scheme = uri.scheme?.lowercase(Locale.US) ?: return null
        if (scheme != "https" && scheme != "http") return null
        if (uri.rawUserInfo != null) return null
        val host = uri.host?.lowercase(Locale.US) ?: return null
        if (host.isEmpty()) return null
        val port = uri.port
        val defaultPort = if (scheme == "https") 443 else 80
        return if (port == -1 || port == defaultPort) {
            "$scheme://$host"
        } else {
            "$scheme://$host:$port"
        }
    }

    fun validateTargetUrl(rawUrl: String, allowCleartext: Boolean): String {
        val trimmed = rawUrl.trim()
        val uri = try {
            URI(trimmed)
        } catch (_: Exception) {
            throw IllegalArgumentException("地址格式不正确，请输入完整网址")
        }
        val scheme = uri.scheme?.lowercase(Locale.US)
            ?: throw IllegalArgumentException("地址必须包含 https://")
        if (scheme != "https" && !(allowCleartext && scheme == "http")) {
            throw IllegalArgumentException("正式版只允许 https:// 地址")
        }
        if (uri.rawUserInfo != null) {
            throw IllegalArgumentException("地址不能包含账号或密码")
        }
        if (uri.host.isNullOrBlank()) {
            throw IllegalArgumentException("地址缺少有效域名或主机")
        }
        val origin = parseOrigin(trimmed)
            ?: throw IllegalArgumentException("地址格式不正确，请输入完整网址")
        if (!allowCleartext && origin !in DEFAULT_PRODUCTION_ORIGINS) {
            throw IllegalArgumentException("正式版仅允许加载受信任的官方生产域名")
        }
        return trimmed
    }

    fun allowedOrigins(configuredTargetUrl: String, allowCleartext: Boolean): Set<String> {
        val result = LinkedHashSet<String>(DEFAULT_PRODUCTION_ORIGINS)
        if (allowCleartext) {
            val configuredOrigin = parseOrigin(configuredTargetUrl)
            if (configuredOrigin != null) {
                result.add(configuredOrigin)
            }
        }
        return result
    }

    fun isTrustedBridgeOrigin(
        currentUrl: String?,
        configuredTargetUrl: String,
        allowCleartext: Boolean,
    ): Boolean {
        val origin = parseOrigin(currentUrl) ?: return false
        return origin in allowedOrigins(configuredTargetUrl, allowCleartext)
    }

    fun isAllowedNavigation(
        targetUrl: String?,
        configuredTargetUrl: String,
        allowCleartext: Boolean,
    ): Boolean {
        val origin = parseOrigin(targetUrl) ?: return false
        if (!allowCleartext && origin.startsWith("http://")) return false
        return origin in allowedOrigins(configuredTargetUrl, allowCleartext)
    }

    fun validateOtaApkUrl(apkUrl: String, manifestUrl: String, allowCleartext: Boolean): String {
        val validatedApk = validateTargetUrl(apkUrl, allowCleartext)
        val apkUri = URI(validatedApk)
        val manifestOrigin = parseOrigin(manifestUrl)
            ?: throw IllegalArgumentException("OTA 清单地址无效")
        val apkOrigin = parseOrigin(validatedApk)
            ?: throw IllegalArgumentException("OTA 安装包地址无效")
        if (!allowCleartext && apkUri.scheme?.lowercase(Locale.US) != "https") {
            throw IllegalArgumentException("OTA 安装包必须使用 HTTPS")
        }
        if (apkOrigin != manifestOrigin) {
            throw IllegalArgumentException("OTA 安装包必须与清单同源")
        }
        return validatedApk
    }
}
