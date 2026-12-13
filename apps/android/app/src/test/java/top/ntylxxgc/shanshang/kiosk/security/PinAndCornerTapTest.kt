package top.ntylxxgc.shanshang.kiosk.security

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import top.ntylxxgc.shanshang.kiosk.ui.CornerTapDetector

private class FakePinStore : PinStore {
    var storedSalt: String? = null
    var storedHash: String? = null
    var fails: Int = 0
    var lockUntil: Long = 0L

    override fun getSalt(): String? = storedSalt
    override fun getHash(): String? = storedHash
    override fun saveCredentials(salt: String, hash: String) {
        this.storedSalt = salt
        this.storedHash = hash
    }

    override fun getFailCount(): Int = fails
    override fun getLockUntilMs(): Long = lockUntil
    override fun saveLockState(failCount: Int, lockUntilMs: Long) {
        this.fails = failCount
        this.lockUntil = lockUntilMs
    }
}

class PinAndCornerTapTest {
    @Test
    fun pinVerifiesLocksAfterFiveWrongAttemptsAndUpdatesCleanly() {
        var clock = 1_000_000L
        val store = FakePinStore()
        val pin = PinManager(store, "886629", nowMs = { clock })

        assertEquals(PinCheckResult.Success, pin.verify("886629"))
        assertFalse(store.storedHash.orEmpty().contains("886629"))

        for (i in 1..4) {
            assertEquals(PinCheckResult.Wrong(5 - i), pin.verify("000000"))
        }
        val locked = pin.verify("000000")
        assertTrue(locked is PinCheckResult.Locked)
        assertTrue(pin.verify("886629") is PinCheckResult.Locked)

        clock += PinManager.LOCK_DURATION_MS + 1L
        assertEquals(PinCheckResult.Success, pin.verify("886629"))

        pin.updatePin("123456")
        assertTrue(pin.verify("886629") is PinCheckResult.Wrong)
        assertEquals(PinCheckResult.Success, pin.verify("123456"))
    }

    @Test(expected = IllegalArgumentException::class)
    fun pinRejectsNonSixDigitUpdate() {
        val pin = PinManager(FakePinStore(), "886629")
        pin.updatePin("12ab")
    }

    @Test
    fun cornerTapRequiresFiveTapsWithinWindowAndResetsOutsideCorner() {
        var clock = 10_000L
        val detector = CornerTapDetector(requiredTaps = 5, windowMs = 2_500L, nowMs = { clock })

        assertFalse(detector.recordTap(20f, 30f, 120f))
        clock += 300
        assertFalse(detector.recordTap(25f, 40f, 120f))
        clock += 300
        assertFalse(detector.recordTap(300f, 300f, 120f))
        for (i in 1..4) {
            clock += 200
            assertFalse(detector.recordTap(10f, 10f, 120f))
        }
        clock += 200
        assertTrue(detector.recordTap(10f, 10f, 120f))

        clock += 5_000
        assertFalse(detector.recordTap(10f, 10f, 120f))
        clock += 3_000
        assertFalse(detector.recordTap(10f, 10f, 120f))
    }
}
