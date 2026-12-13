package top.ntylxxgc.shanshang.kiosk.ui

class CornerTapDetector(
    private val requiredTaps: Int = 5,
    private val windowMs: Long = 2_500L,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
) {
    private val timestamps = ArrayDeque<Long>()

    fun recordTap(x: Float, y: Float, cornerSizePx: Float): Boolean =
        recordTap(x, y, cornerSizePx, cornerSizePx)

    fun recordTap(x: Float, y: Float, cornerWidthPx: Float, cornerHeightPx: Float): Boolean {
        if (x < 0f || y < 0f || x > cornerWidthPx || y > cornerHeightPx) {
            timestamps.clear()
            return false
        }
        val now = nowMs()
        while (timestamps.isNotEmpty() && now - timestamps.first() > windowMs) {
            timestamps.removeFirst()
        }
        timestamps.addLast(now)
        if (timestamps.size >= requiredTaps) {
            timestamps.clear()
            return true
        }
        return false
    }

    fun reset() {
        timestamps.clear()
    }
}
