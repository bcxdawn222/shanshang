package top.ntylxxgc.shanshang.kiosk.hardware

import android.webkit.PermissionRequest
import top.ntylxxgc.shanshang.kiosk.security.OriginPolicy

object WebViewPermissionPolicy {
    fun filterGrantableResources(
        originUrl: String?,
        configuredTargetUrl: String,
        allowCleartext: Boolean,
        requestedResources: Array<String>,
        hasCameraPermission: Boolean,
        cameraDisabled: Boolean,
        hasAudioPermission: Boolean,
    ): List<String> {
        if (!OriginPolicy.isTrustedBridgeOrigin(originUrl, configuredTargetUrl, allowCleartext)) {
            return emptyList()
        }
        return requestedResources.filter { res ->
            when (res) {
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> hasCameraPermission && !cameraDisabled
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> hasAudioPermission
                else -> false
            }
        }
    }
}

class MainFrameLoadGuard {
    private var mainFrameLoadFailed: Boolean = false

    fun onLoadRequested() {
        mainFrameLoadFailed = false
    }

    fun onPageStarted(isTrustedOrigin: Boolean) {
        if (isTrustedOrigin) {
            mainFrameLoadFailed = false
        }
    }

    fun onMainFrameError() {
        mainFrameLoadFailed = true
    }

    fun shouldClearOfflineOnPageFinished(isTrustedOrigin: Boolean): Boolean {
        return isTrustedOrigin && !mainFrameLoadFailed
    }

    fun hasMainFrameFailed(): Boolean = mainFrameLoadFailed
}
