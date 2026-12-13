package top.ntylxxgc.shanshang.kiosk.security

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

interface PinStore {
    fun getSalt(): String?
    fun getHash(): String?
    fun saveCredentials(salt: String, hash: String)
    fun getFailCount(): Int
    fun getLockUntilMs(): Long
    fun saveLockState(failCount: Int, lockUntilMs: Long)
}

sealed class PinCheckResult {
    data object Success : PinCheckResult()
    data class Locked(val remainingSeconds: Long) : PinCheckResult()
    data class Wrong(val remainingAttempts: Int) : PinCheckResult()
}

class PinManager(
    private val store: PinStore,
    private val initialPin: String,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    private val random: SecureRandom = SecureRandom(),
) {
    companion object {
        private val PIN_REGEX = Regex("^\\d{6}$")
        const val MAX_ATTEMPTS = 5
        const val LOCK_DURATION_MS = 60_000L
        private const val PBKDF2_ITERATIONS = 10_000
        private const val HASH_BITS = 256
    }

    init {
        require(PIN_REGEX.matches(initialPin)) { "初始维护 PIN 必须为 6 位数字" }
        ensureInitialized()
    }

    private fun ensureInitialized() {
        if (store.getSalt().isNullOrEmpty() || store.getHash().isNullOrEmpty()) {
            writePin(initialPin)
        }
    }

    fun verify(candidate: String): PinCheckResult {
        ensureInitialized()
        val now = nowMs()
        val lockUntil = store.getLockUntilMs()
        if (lockUntil > now) {
            val seconds = ((lockUntil - now) + 999L) / 1000L
            return PinCheckResult.Locked(seconds)
        }
        val salt = store.getSalt().orEmpty()
        val expectedHash = store.getHash().orEmpty()
        if (PIN_REGEX.matches(candidate) && constantTimeEquals(hashPin(candidate, salt), expectedHash)) {
            store.saveLockState(0, 0L)
            return PinCheckResult.Success
        }
        val nextFails = store.getFailCount() + 1
        return if (nextFails >= MAX_ATTEMPTS) {
            store.saveLockState(0, now + LOCK_DURATION_MS)
            PinCheckResult.Locked(LOCK_DURATION_MS / 1000L)
        } else {
            store.saveLockState(nextFails, 0L)
            PinCheckResult.Wrong(MAX_ATTEMPTS - nextFails)
        }
    }

    fun validatePinFormat(candidate: String) {
        require(PIN_REGEX.matches(candidate)) { "维护 PIN 必须为 6 位数字" }
    }

    fun updatePin(newPin: String) {
        validatePinFormat(newPin)
        writePin(newPin)
        store.saveLockState(0, 0L)
    }

    private fun writePin(pin: String) {
        val saltBytes = ByteArray(16)
        random.nextBytes(saltBytes)
        val salt = Base64.getEncoder().encodeToString(saltBytes)
        val hash = hashPin(pin, salt)
        store.saveCredentials(salt, hash)
    }

    private fun hashPin(pin: String, saltBase64: String): String {
        val salt = Base64.getDecoder().decode(saltBase64)
        val spec = PBEKeySpec(pin.toCharArray(), salt, PBKDF2_ITERATIONS, HASH_BITS)
        val factory = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
        return try {
            Base64.getEncoder().encodeToString(factory.generateSecret(spec).encoded)
        } finally {
            spec.clearPassword()
        }
    }

    private fun constantTimeEquals(a: String, b: String): Boolean {
        val ab = a.toByteArray(Charsets.UTF_8)
        val bb = b.toByteArray(Charsets.UTF_8)
        return MessageDigest.isEqual(ab, bb)
    }
}
