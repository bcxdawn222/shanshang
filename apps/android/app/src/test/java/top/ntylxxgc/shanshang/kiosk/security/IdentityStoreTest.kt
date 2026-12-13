package top.ntylxxgc.shanshang.kiosk.security

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

private class InMemoryAesGcmBox : SecretBox {
    private val key = SecretKeySpec(ByteArray(32) { (it * 7 + 3).toByte() }, "AES")
    private val random = SecureRandom()

    override fun encrypt(plaintext: ByteArray): ByteArray {
        val iv = ByteArray(12).also { random.nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
        return iv + cipher.doFinal(plaintext)
    }

    override fun decrypt(ciphertext: ByteArray): ByteArray {
        if (ciphertext.size <= 12) throw IdentityCorruptedException("truncated")
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, ciphertext.copyOfRange(0, 12)))
        return cipher.doFinal(ciphertext.copyOfRange(12, ciphertext.size))
    }
}

class IdentityStoreTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun createsStableValidIdentityMatchingWebContract() {
        val dir = tempFolder.newFolder("id1")
        val box = InMemoryAesGcmBox()
        val store = IdentityStore(dir, { "android-device-001" }, box)

        val first = store.loadOrCreate()
        assertTrue(IdentityStore.TOKEN_REGEX.matches(first.token))
        assertTrue(IdentityStore.SHELL_CODE_REGEX.matches(first.shellCode))

        val second = store.loadOrCreate("should-not-override-existing-token-0123456789abcdef")
        assertEquals(first, second)
    }

    @Test
    fun migratesValidPreviousTokenOnFirstRunAndIgnoresInvalid() {
        val box = InMemoryAesGcmBox()
        val validPrev = "AbCdEf0123456789_AbCdEf0123456789-AbCdEf012345"
        val migrated = IdentityStore(tempFolder.newFolder("id2"), { "dev-a" }, box).loadOrCreate(validPrev)
        assertEquals(validPrev, migrated.token)

        val fresh = IdentityStore(tempFolder.newFolder("id3"), { "dev-b" }, box).loadOrCreate("too-short")
        assertNotEquals("too-short", fresh.token)
        assertTrue(IdentityStore.TOKEN_REGEX.matches(fresh.token))
    }

    @Test(expected = IdentityCorruptedException::class)
    fun throwsLoudlyWhenIdentityFileIsCorrupted() {
        val dir = tempFolder.newFolder("id4")
        val box = InMemoryAesGcmBox()
        val store = IdentityStore(dir, { "dev-c" }, box)
        store.loadOrCreate()

        File(dir, "identity.enc").writeBytes(byteArrayOf(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14))
        store.loadOrCreate()
    }

    @Test(expected = IdentityCorruptedException::class)
    fun throwsLoudlyWhenAndroidIdMismatchesSavedIdentity() {
        val dir = tempFolder.newFolder("id5")
        val box = InMemoryAesGcmBox()
        IdentityStore(dir, { "board-original" }, box).loadOrCreate()
        IdentityStore(dir, { "board-cloned" }, box).loadOrCreate()
    }
}
