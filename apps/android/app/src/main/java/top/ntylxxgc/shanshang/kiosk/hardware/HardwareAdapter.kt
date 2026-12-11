package top.ntylxxgc.shanshang.kiosk.hardware

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.net.wifi.WifiNetworkSuggestion
import android.provider.Settings
import android.util.Log
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import top.ntylxxgc.shanshang.kiosk.config.KioskPrefs

data class CameraDeviceItem(val id: String, val name: String, val facing: String, val disabled: Boolean)

object CameraPreferenceHint {
    const val AUTO = ""
    const val KEYWORD_USB = "keyword:usb"

    fun encode(camera: CameraDeviceItem): String = "id:${camera.id}:${camera.facing}"

    fun matchesSavedPreference(savedHint: String, optionValue: String, cameraId: String? = null): Boolean {
        val normalized = savedHint.trim()
        if (normalized == optionValue) return true
        if (optionValue == KEYWORD_USB && normalized.equals("usb", ignoreCase = true)) return true
        if (cameraId != null && normalized == cameraId) return true
        return false
    }
}

interface BridgeHardware {
    fun getCameraStatus(): CameraStatusPayload
    fun getNetworkStatusJson(): JSONObject
    fun listWifiNetworksJson(): JSONObject
    fun getCellularStatusJson(): JSONObject
    fun connectCellular(options: JSONObject): JSONObject
    fun connectWifi(ssid: String, security: String, password: String, isDeviceOwner: Boolean): JSONObject
    fun openSystemNetworkPanel()
}

data class CameraStatusPayload(
    val enabled: Boolean,
    val userDenied: Boolean,
    val desktopDenied: Boolean,
    val systemDenied: Boolean,
    val devices: List<CameraDeviceItem>,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("enabled", enabled)
        put("userDenied", userDenied)
        put("desktopDenied", desktopDenied)
        put("systemDenied", systemDenied)
        put("devices", JSONArray().apply {
            devices.forEach { d ->
                put(JSONObject().apply {
                    put("name", d.name)
                    put("disabled", d.disabled)
                })
            }
        })
    }
}

data class NetworkConnection(val type: String, val name: String)
data class WifiNetworkEntry(val ssid: String, val security: String, val encryption: String)

object WifiSecurityMapper {
    fun mapCapabilities(capabilities: String?): Pair<String, String> {
        val caps = capabilities.orEmpty().uppercase()
        return when {
            caps.contains("SAE") || caps.contains("WPA3") -> "wpa3" to "SAE"
            caps.contains("WPA2") || caps.contains("RSN") -> "wpa2" to "AES"
            caps.contains("WPA") -> "wpa" to "TKIP"
            caps.contains("WEP") -> "other" to "WEP"
            else -> "open" to "NONE"
        }
    }

    fun deduplicateNetworks(entries: List<WifiNetworkEntry>): List<WifiNetworkEntry> {
        val seen = LinkedHashSet<String>()
        val result = ArrayList<WifiNetworkEntry>()
        for (item in entries) {
            val ssid = item.ssid.trim()
            if (ssid.isNotEmpty() && seen.add(ssid)) {
                result.add(item.copy(ssid = ssid))
            }
        }
        return result
    }
}

class HardwareAdapter(
    private val context: Context,
    private val prefs: KioskPrefs,
    private val cellularAdapter: CellularAdapter = VendorCellularStubAdapter(),
) : BridgeHardware {
    companion object {
        private const val TAG = "ShanshangHardware"

        fun buildNetworkStatusJson(connections: List<NetworkConnection>): JSONObject = JSONObject().apply {
            put("connections", JSONArray().apply {
                connections.forEach { c ->
                    put(JSONObject().apply {
                        put("type", c.type)
                        put("name", c.name)
                    })
                }
            })
        }

        fun buildWifiListJson(entries: List<WifiNetworkEntry>, emptyMessage: String): JSONObject {
            val deduped = WifiSecurityMapper.deduplicateNetworks(entries)
            return JSONObject().apply {
                put("networks", JSONArray().apply {
                    deduped.forEach { n ->
                        put(JSONObject().apply {
                            put("ssid", n.ssid)
                            put("security", n.security)
                            put("encryption", n.encryption)
                        })
                    }
                })
                put("message", if (deduped.isEmpty()) emptyMessage else "")
            }
        }
    }

    fun hasCameraPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    fun hasAudioPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    fun listCameras(): List<CameraDeviceItem> {
        val manager = context.getSystemService(Context.CAMERA_SERVICE) as? CameraManager ?: return emptyList()
        val disabled = prefs.cameraDisabled
        return try {
            manager.cameraIdList.map { id ->
                val chars = manager.getCameraCharacteristics(id)
                val facing = chars.get(CameraCharacteristics.LENS_FACING)
                val (facingKey, label) = when (facing) {
                    CameraCharacteristics.LENS_FACING_FRONT -> "front" to "前置摄像头 ($id)"
                    CameraCharacteristics.LENS_FACING_BACK -> "back" to "后置摄像头 ($id)"
                    CameraCharacteristics.LENS_FACING_EXTERNAL -> "external" to "外接 USB 摄像头 ($id)"
                    else -> "other" to "摄像头 ($id)"
                }
                CameraDeviceItem(id = id, name = label, facing = facingKey, disabled = disabled)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed to enumerate Android cameras", e)
            emptyList()
        }
    }

    override fun getCameraStatus(): CameraStatusPayload {
        val hasPerm = hasCameraPermission()
        val pm = context.packageManager
        val hasHardware = pm.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) ||
            pm.hasSystemFeature(PackageManager.FEATURE_CAMERA_EXTERNAL)
        val devices = listCameras()
        val enabled = hasPerm && !prefs.cameraDisabled && devices.isNotEmpty()
        return CameraStatusPayload(
            enabled = enabled,
            userDenied = !hasPerm,
            desktopDenied = false,
            systemDenied = !hasHardware && devices.isEmpty(),
            devices = devices,
        )
    }

    fun getNetworkConnections(): List<NetworkConnection> {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return emptyList()
        val active = cm.activeNetwork ?: return emptyList()
        val caps = cm.getNetworkCapabilities(active) ?: return emptyList()
        val connections = mutableListOf<NetworkConnection>()
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) {
            connections.add(NetworkConnection(type = "ethernet", name = "有线网络"))
        }
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
            val ssid = readCurrentWifiSsid()
            connections.add(NetworkConnection(type = "wifi", name = ssid))
        }
        return connections
    }

    override fun getNetworkStatusJson(): JSONObject =
        buildNetworkStatusJson(getNetworkConnections())

    override fun getCellularStatusJson(): JSONObject = cellularAdapter.status()

    override fun connectCellular(options: JSONObject): JSONObject = cellularAdapter.connect(options)

    @Suppress("DEPRECATION")
    private fun readCurrentWifiSsid(): String {
        val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            ?: return "Wi-Fi"
        val raw = try {
            wifi.connectionInfo?.ssid?.trim()?.removeSurrounding("\"")
        } catch (_: Exception) {
            null
        }
        return if (raw.isNullOrBlank() || raw == "<unknown ssid>") "Wi-Fi" else raw
    }

    @Suppress("DEPRECATION")
    override fun listWifiNetworksJson(): JSONObject {
        val hasLocation = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_FINE_LOCATION,
        ) == PackageManager.PERMISSION_GRANTED
        val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        if (!hasLocation || wifi == null || !wifi.isWifiEnabled) {
            return buildWifiListJson(emptyList(), "请在维护面板中打开系统网络设置连接 Wi-Fi")
        }
        val rawList = try {
            wifi.scanResults.orEmpty().map { scan ->
                val (sec, enc) = WifiSecurityMapper.mapCapabilities(scan.capabilities)
                WifiNetworkEntry(ssid = scan.SSID.orEmpty(), security = sec, encryption = enc)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Wi-Fi scan list unavailable", e)
            emptyList()
        }
        return buildWifiListJson(rawList, "请打开系统网络设置切换 Wi-Fi")
    }

    override fun connectWifi(ssid: String, security: String, password: String, isDeviceOwner: Boolean): JSONObject {
        if (isDeviceOwner) {
            val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            if (wifi != null) {
                val builder = WifiNetworkSuggestion.Builder().setSsid(ssid)
                when (security) {
                    "wpa3" -> builder.setWpa3Passphrase(password)
                    "wpa2", "wpa" -> builder.setWpa2Passphrase(password)
                    "open" -> Unit
                    else -> return JSONObject().put("started", false).put("message", "暂不支持该认证方式")
                }
                val status = wifi.addNetworkSuggestions(listOf(builder.build()))
                if (status == WifiManager.STATUS_NETWORK_SUGGESTIONS_SUCCESS) {
                    return JSONObject().put("started", true)
                }
            }
        }
        openSystemNetworkPanel()
        return JSONObject().apply {
            put("started", false)
            put("message", "已打开系统网络面板，请在系统界面完成 Wi-Fi 连接")
        }
    }

    override fun openSystemNetworkPanel() {
        val intent = Intent(Settings.Panel.ACTION_INTERNET_CONNECTIVITY).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val fallback = Intent(Settings.ACTION_WIFI_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try {
            if (intent.resolveActivity(context.packageManager) != null) {
                context.startActivity(intent)
            } else {
                context.startActivity(fallback)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Unable to open system network settings", e)
        }
    }
}
