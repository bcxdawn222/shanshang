package top.ntylxxgc.shanshang.kiosk.security

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OriginPolicyTest {
    private val prod = "https://ntylxxgc.top/mc/"

    @Test
    fun parseOriginNormalizesDefaultPortsAndRejectsInvalidUrls() {
        assertEquals("https://ntylxxgc.top", OriginPolicy.parseOrigin("https://ntylxxgc.top:443/mc/"))
        assertEquals("http://192.168.1.10:15190", OriginPolicy.parseOrigin("http://192.168.1.10:15190/?home=demo"))
        assertNull(OriginPolicy.parseOrigin("javascript:alert(1)"))
        assertNull(OriginPolicy.parseOrigin("file:///etc/passwd"))
        assertNull(OriginPolicy.parseOrigin("https://user:pass@ntylxxgc.top/mc/"))
    }

    @Test
    fun trustedOriginAndNavigationEnforceHttpsAndAllowlistInRelease() {
        assertTrue(OriginPolicy.isTrustedBridgeOrigin("https://ntylxxgc.top/mc/?home=demo", prod, allowCleartext = false))
        assertTrue(OriginPolicy.isTrustedBridgeOrigin("https://www.ntylxxgc.top/mc/", prod, allowCleartext = false))
        assertFalse(OriginPolicy.isTrustedBridgeOrigin("http://ntylxxgc.top/mc/", prod, allowCleartext = false))
        assertFalse(OriginPolicy.isTrustedBridgeOrigin("https://evil.example/mc/", prod, allowCleartext = false))

        assertTrue(OriginPolicy.isAllowedNavigation("https://ntylxxgc.top/mc/", prod, allowCleartext = false))
        assertFalse(OriginPolicy.isAllowedNavigation("https://baidu.com/", prod, allowCleartext = false))
        assertTrue(
            OriginPolicy.isAllowedNavigation(
                "http://192.168.1.50:15190/mc/",
                "http://192.168.1.50:15190/mc/",
                allowCleartext = true,
            ),
        )
    }

    @Test(expected = IllegalArgumentException::class)
    fun validateTargetUrlRejectsCleartextInRelease() {
        OriginPolicy.validateTargetUrl("http://192.168.1.50/mc/", allowCleartext = false)
    }

    @Test(expected = IllegalArgumentException::class)
    fun validateTargetUrlRejectsUntrustedHttpsOriginInRelease() {
        OriginPolicy.validateTargetUrl("https://evil.example/mc/", allowCleartext = false)
    }

    @Test
    fun releaseAllowedOriginsIgnoreTamperedTargetUrl() {
        assertFalse(
            OriginPolicy.isTrustedBridgeOrigin(
                "https://evil.example/mc/",
                configuredTargetUrl = "https://evil.example/mc/",
                allowCleartext = false,
            ),
        )
        assertTrue(
            OriginPolicy.isTrustedBridgeOrigin(
                "http://192.168.1.50:15190/mc/",
                configuredTargetUrl = "http://192.168.1.50:15190/mc/",
                allowCleartext = true,
            ),
        )
    }

    @Test
    fun validateOtaApkUrlRequiresSameOriginHttps() {
        val manifest = "https://ntylxxgc.top/mc/download/android/latest.json"
        val ok = OriginPolicy.validateOtaApkUrl(
            "https://ntylxxgc.top/mc/download/android/ShanshangLive-1.0.1.apk",
            manifest,
            allowCleartext = false,
        )
        assertTrue(ok.startsWith("https://ntylxxgc.top/"))
    }

    @Test(expected = IllegalArgumentException::class)
    fun validateOtaApkUrlRejectsCrossHost() {
        OriginPolicy.validateOtaApkUrl(
            "https://attacker.example/fake.apk",
            "https://ntylxxgc.top/mc/download/android/latest.json",
            allowCleartext = false,
        )
    }
}
