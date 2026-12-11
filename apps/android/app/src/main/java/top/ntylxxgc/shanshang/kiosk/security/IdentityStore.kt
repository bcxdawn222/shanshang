package top.ntylxxgc.shanshang.kiosk.security

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.Locale
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class DeviceIdentity(
    val token: String,
    val shellCode: String,
)

class IdentityCorruptedException(message: String, cause: Throwable? = null) : RuntimeException(message, cause)

interface SecretBox {
    fun encrypt(plaintext: ByteArray): ByteArray
    fun decrypt(ciphertext: ByteArray): ByteArray
}

class AndroidKeystoreBox(
    private val alias: String = "shanshang_kiosk_identity_v1",
) : SecretBox {
    companion object {
        private const val PROVIDER = "AndroidKeyStore"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_LEN = 12
        private const val TAG_BITS = 128
    }

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance(PROVIDER).apply { load(null) }
        val existing = keyStore.getKey(alias, null) as? SecretKey
        if (existing != null) return existing
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER)
        val spec = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    override fun encrypt(plaintext: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        require(iv.size == IV_LEN) { "Unexpected GCM IV length: ${iv.size}" }
        val encrypted = cipher.doFinal(plaintext)
        return iv + encrypted
    }

    override fun decrypt(ciphertext: ByteArray): ByteArray {
        if (ciphertext.size <= IV_LEN) {
            throw IdentityCorruptedException("客户端身份文件已损坏，请保留设备信息并联系管理员")
        }
        val iv = ciphertext.copyOfRange(0, IV_LEN)
        val body = ciphertext.copyOfRange(IV_LEN, ciphertext.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(TAG_BITS, iv))
        return cipher.doFinal(body)
    }
}

class IdentityStore(
    private val directory: File,
    private val androidIdProvider: () -> String,
    private val secretBox: SecretBox,
    private val random: SecureRandom = SecureRandom(),
) {
    companion object {
        val TOKEN_REGEX = Regex("^[A-Za-z0-9_-]{43,128}$")
        val SHELL_CODE_REGEX = Regex("^[A-F0-9]{10}$")
        private const val FILE_NAME = "identity.enc"
        private const val SCHEMA_VERSION = 1

        fun sha256Hex(input: String): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
            return digest.joinToString("") { "%02x".format(it) }
        }

        fun deriveShellCode(androidId: String): String {
            val trimmed = androidId.trim()
            require(trimmed.isNotEmpty()) { "无法读取本机固定标识（ANDROID_ID 为空）" }
            return sha256Hex("shanshang-android-v1:$trimmed").substring(0, 10).uppercase(Locale.US)
        }
    }

    private val lock = Any()

    fun currentShellCode(): String = deriveShellCode(androidIdProvider())

    fun loadOrCreate(previousToken: String? = null): DeviceIdentity = synchronized(lock) {
        val androidId = androidIdProvider().trim()
        val androidIdHash = sha256Hex("shanshang-android-v1:$androidId")
        val shellCode = deriveShellCode(androidId)
        val file = File(directory, FILE_NAME)

        if (file.exists()) {
            val saved = readIdentity(file)
            if (saved.shellCode != shellCode || saved.androidIdHash != androidIdHash) {
                throw IdentityCorruptedException("客户端身份标识与本机不一致，请联系管理员核查")
            }
            return DeviceIdentity(token = saved.token, shellCode = shellCode)
        }

        val migrated = previousToken?.trim()?.takeIf { TOKEN_REGEX.matches(it) }
        val token = migrated ?: generateToken()
        writeIdentityAtomically(file, StoredIdentity(SCHEMA_VERSION, androidIdHash, shellCode, token))
        return DeviceIdentity(token = token, shellCode = shellCode)
    }

    private data class StoredIdentity(
        val version: Int,
        val androidIdHash: String,
        val shellCode: String,
        val token: String,
    )

    private fun readIdentity(file: File): StoredIdentity {
        return try {
            val decrypted = secretBox.decrypt(file.readBytes())
            val json = JSONObject(decrypted.toString(Charsets.UTF_8))
            val version = json.optInt("version", -1)
            val androidIdHash = json.optString("androidIdHash", "")
            val shellCode = json.optString("shellCode", "")
            val token = json.optString("token", "")
            if (version != SCHEMA_VERSION ||
                androidIdHash.length != 64 ||
                !SHELL_CODE_REGEX.matches(shellCode) ||
                !TOKEN_REGEX.matches(token)
            ) {
                throw IdentityCorruptedException("客户端身份文件格式不正确，请联系管理员")
            }
            StoredIdentity(version, androidIdHash, shellCode, token)
        } catch (e: IdentityCorruptedException) {
            throw e
        } catch (e: Exception) {
            throw IdentityCorruptedException("客户端身份文件无法解密或已损坏，请联系管理员", e)
        }
    }

    private fun writeIdentityAtomically(file: File, identity: StoredIdentity) {
        directory.mkdirs()
        val payload = JSONObject().apply {
            put("version", identity.version)
            put("androidIdHash", identity.androidIdHash)
            put("shellCode", identity.shellCode)
            put("token", identity.token)
        }.toString().toByteArray(Charsets.UTF_8)
        val encrypted = secretBox.encrypt(payload)
        val temp = File(directory, "$FILE_NAME.tmp.${System.nanoTime()}")
        FileOutputStream(temp).use { fos ->
            fos.write(encrypted)
            fos.fd.sync()
        }
        if (file.exists() && !file.delete()) {
            temp.delete()
            throw IllegalStateException("无法替换身份文件")
        }
        if (!temp.renameTo(file)) {
            temp.delete()
            throw IllegalStateException("无法写入持久化身份文件")
        }
    }

    private fun generateToken(): String {
        val bytes = ByteArray(32)
        random.nextBytes(bytes)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }
}
