package top.ntylxxgc.shanshang.kiosk.hardware

import org.json.JSONObject

interface CellularAdapter {
    fun status(): JSONObject
    fun connect(options: JSONObject): JSONObject
}

enum class CellularSimulation { OFF, CONNECTED, NO_SIM }

class VendorCellularStubAdapter(
    private val simulation: CellularSimulation = CellularSimulation.OFF,
) : CellularAdapter {
    private var connected = false
    private val message = when (simulation) {
        CellularSimulation.OFF -> "厂家流量卡接口尚未接入 / Vendor cellular interface not yet integrated"
        CellularSimulation.CONNECTED -> "流量卡已连接（模拟） / Cellular connected (simulated)"
        CellularSimulation.NO_SIM -> "未检测到 SIM 卡（模拟） / No SIM card detected (simulated)"
    }

    override fun status(): JSONObject = JSONObject().apply {
        put("supported", true)
        put("vendorIntegrated", false)
        put("state", when (simulation) {
            CellularSimulation.OFF -> "disconnected"
            CellularSimulation.CONNECTED -> if (connected) "connected" else "disconnected"
            CellularSimulation.NO_SIM -> "error"
        })
        put("operator", JSONObject.NULL)
        put("signalLevel", JSONObject.NULL)
        put("simulated", simulation != CellularSimulation.OFF)
        put("message", if (simulation == CellularSimulation.CONNECTED && !connected)
            "流量卡未连接（模拟） / Cellular disconnected (simulated)" else message)
    }

    override fun connect(options: JSONObject): JSONObject {
        if (options.has("apn")) {
            val apn = options.get("apn")
            require(apn is String && apn.length <= 64) {
                "APN 必须为不超过 64 字符的字符串 / APN must be a string of at most 64 characters"
            }
        }
        val timeoutMs = if (options.has("timeoutMs")) options.get("timeoutMs") else 30000
        require(timeoutMs is Number && timeoutMs.toDouble().isFinite() && timeoutMs.toDouble() in 5000.0..60000.0) {
            "连接超时必须在 5000..60000 毫秒之间 / Timeout must be between 5000 and 60000 ms"
        }
        val code = when (simulation) {
            CellularSimulation.OFF -> "VENDOR_NOT_INTEGRATED"
            CellularSimulation.NO_SIM -> "NO_SIM"
            CellularSimulation.CONNECTED -> if (connected) "ALREADY_CONNECTED" else {
                connected = true
                "CONNECTED"
            }
        }
        return JSONObject().apply {
            put("ok", simulation == CellularSimulation.CONNECTED)
            put("state", when (simulation) {
                CellularSimulation.OFF -> "unavailable"
                CellularSimulation.CONNECTED -> "connected"
                CellularSimulation.NO_SIM -> "error"
            })
            put("code", code)
            put("message", message)
            put("simulated", simulation != CellularSimulation.OFF)
        }
    }
}
