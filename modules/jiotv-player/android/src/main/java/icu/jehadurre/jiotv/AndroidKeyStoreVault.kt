package icu.jehadurre.jiotv

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.core.util.AtomicFile
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.KeyStore
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

interface VaultCryptoBackend {
  val keyAlias: String
  fun encrypt(plaintext: ByteArray, aad: ByteArray): EncryptedPayload
  fun decrypt(payload: EncryptedPayload, aad: ByteArray): ByteArray
  fun deleteKey()
}

data class EncryptedPayload(
  val iv: ByteArray,
  val ciphertext: ByteArray
)

/**
 * Hardware/OS-backed AES-256-GCM Keystore backend.
 * Zero plaintext fallback: throws if Android Keystore cannot generate or access the key.
 */
class AndroidKeyStoreBackend(
  override val keyAlias: String = DEFAULT_KEY_ALIAS
) : VaultCryptoBackend {

  private fun getOrCreateKey(): SecretKey {
    val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
    val existing = ks.getKey(keyAlias, null) as? SecretKey
    if (existing != null) return existing

    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
    val spec = KeyGenParameterSpec.Builder(
      keyAlias,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    )
      .setKeySize(256)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setRandomizedEncryptionRequired(true)
      .build()
    generator.init(spec)
    return generator.generateKey()
  }

  override fun encrypt(plaintext: ByteArray, aad: ByteArray): EncryptedPayload {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
    cipher.updateAAD(aad)
    val ciphertext = cipher.doFinal(plaintext)
    return EncryptedPayload(iv = cipher.iv, ciphertext = ciphertext)
  }

  override fun decrypt(payload: EncryptedPayload, aad: ByteArray): ByteArray {
    val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
    val key = ks.getKey(keyAlias, null) as? SecretKey
      ?: throw KeyPermanentlyInvalidatedException("Keystore alias missing")
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, payload.iv))
    cipher.updateAAD(aad)
    return cipher.doFinal(payload.ciphertext)
  }

  override fun deleteKey() {
    try {
      val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
      if (ks.containsAlias(keyAlias)) {
        ks.deleteEntry(keyAlias)
      }
    } catch (_: Exception) {
      // Best-effort cleanup during self-heal
    }
  }

  companion object {
    const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    const val DEFAULT_KEY_ALIAS = "doggytv_jiotv_vault_v1"
    const val TRANSFORMATION = "AES/GCM/NoPadding"
    const val GCM_TAG_BITS = 128
  }
}

/**
 * Encrypted token vault using AES-256-GCM (12-byte IV, 128-bit tag, AAD),
 * AtomicFile in noBackupFilesDir, and monotonic sessionEpoch fencing.
 */
class AndroidKeyStoreVault(
  storageDir: File,
  private val crypto: VaultCryptoBackend = AndroidKeyStoreBackend(),
  private val diagnostics: JioDiagnosticsRing = JioDiagnosticsRing()
) {
  private val lock = Any()
  private val atomicFile = AtomicFile(File(storageDir, VAULT_FILE_NAME))
  private val sessionEpoch = AtomicLong(0L)

  @Volatile
  private var cachedTokens: JioAuthTokens? = null

  @Volatile
  var authState: JioAuthState = JioAuthState.LOGGED_OUT
    private set

  fun currentEpoch(): Long = sessionEpoch.get()

  private fun aad(): ByteArray = "$SCHEMA_VERSION|${crypto.keyAlias}".toByteArray(Charsets.UTF_8)

  fun load(): JioAuthTokens? = synchronized(lock) {
    val file = atomicFile.baseFile
    if (!file.exists()) {
      cachedTokens = null
      if (authState != JioAuthState.VAULT_UNAVAILABLE) {
        authState = JioAuthState.LOGGED_OUT
      }
      return null
    }
    return try {
      val rawBytes = atomicFile.readFully()
      val envelope = JSONObject(String(rawBytes, Charsets.UTF_8))
      val version = envelope.optInt("schemaVersion", -1)
      val ivB64 = envelope.optString("iv", "")
      val ctB64 = envelope.optString("ct", "")
      val epoch = envelope.optLong("epoch", -1L)
      if (version != SCHEMA_VERSION || ivB64.isBlank() || ctB64.isBlank() || epoch < 0L) {
        selfHeal("corrupt_envelope")
        return null
      }
      val iv = Base64.decode(ivB64, Base64.NO_WRAP)
      val ct = Base64.decode(ctB64, Base64.NO_WRAP)
      if (iv.size != IV_BYTES || ct.size < TAG_BYTES) {
        selfHeal("invalid_iv_or_tag")
        return null
      }
      val plain = crypto.decrypt(EncryptedPayload(iv, ct), aad())
      val tokens = deserializeTokens(plain)
      if (tokens == null) {
        selfHeal("corrupt_payload")
        return null
      }
      if (epoch > sessionEpoch.get()) {
        sessionEpoch.set(epoch)
      }
      cachedTokens = tokens
      authState = JioAuthState.LOGGED_IN
      tokens
    } catch (e: KeyPermanentlyInvalidatedException) {
      selfHeal("key_invalidated")
      null
    } catch (e: AEADBadTagException) {
      selfHeal("bad_tag")
      null
    } catch (e: Exception) {
      if (e is IllegalArgumentException || e is org.json.JSONException) {
        selfHeal("malformed_blob")
        null
      } else {
        cachedTokens = null
        authState = JioAuthState.VAULT_UNAVAILABLE
        null
      }
    }
  }

  /**
   * Persists tokens ONLY if `expectedEpoch == currentEpoch()`.
   * Returns false when a logout/account-switch invalidated this in-flight operation.
   */
  fun saveIfEpochMatches(tokens: JioAuthTokens, expectedEpoch: Long): Boolean = synchronized(lock) {
    if (sessionEpoch.get() != expectedEpoch) {
      return false
    }
    return try {
      val plain = serializeTokens(tokens)
      val encrypted = try {
        crypto.encrypt(plain, aad())
      } finally {
        plain.fill(0)
      }
      val envelope = JSONObject().apply {
        put("schemaVersion", SCHEMA_VERSION)
        put("iv", Base64.encodeToString(encrypted.iv, Base64.NO_WRAP))
        put("ct", Base64.encodeToString(encrypted.ciphertext, Base64.NO_WRAP))
        put("epoch", expectedEpoch)
      }.toString().toByteArray(Charsets.UTF_8)

      val stream = atomicFile.startWrite()
      try {
        stream.write(envelope)
        atomicFile.finishWrite(stream)
      } catch (io: IOException) {
        atomicFile.failWrite(stream)
        throw io
      }
      cachedTokens = tokens
      authState = JioAuthState.LOGGED_IN
      true
    } catch (_: Exception) {
      cachedTokens = null
      authState = JioAuthState.VAULT_UNAVAILABLE
      throw JioCodedException(JioErrorCode.JIO_VAULT_UNAVAILABLE)
    }
  }

  fun getCachedTokens(): JioAuthTokens? = cachedTokens

  fun logout(): Long = synchronized(lock) {
    val nextEpoch = sessionEpoch.incrementAndGet()
    cachedTokens = null
    authState = JioAuthState.LOGGED_OUT
    atomicFile.delete()
    nextEpoch
  }

  fun markReauthRequired(): Long = synchronized(lock) {
    val nextEpoch = sessionEpoch.incrementAndGet()
    cachedTokens = null
    authState = JioAuthState.REAUTH_REQUIRED
    atomicFile.delete()
    nextEpoch
  }

  private fun selfHeal(@Suppress("UNUSED_PARAMETER") reason: String) {
    sessionEpoch.incrementAndGet()
    cachedTokens = null
    crypto.deleteKey()
    atomicFile.delete()
    authState = JioAuthState.LOGGED_OUT
    diagnostics.record(JioDiagEventCode.KEYSTORE_SELF_HEAL)
  }

  private fun serializeTokens(t: JioAuthTokens): ByteArray = JSONObject().apply {
    put("ssoToken", t.ssoToken)
    put("accessToken", t.accessToken)
    put("refreshToken", t.refreshToken)
    put("crmId", t.crmId)
    put("uniqueId", t.uniqueId)
    put("deviceId", t.deviceId)
    put("userId", t.userId)
    put("maskedMobile", t.maskedMobile)
    put("expSec", t.accessTokenExpiryEpochSec)
  }.toString().toByteArray(Charsets.UTF_8)

  private fun deserializeTokens(bytes: ByteArray): JioAuthTokens? {
    return try {
      val o = JSONObject(String(bytes, Charsets.UTF_8))
      val sso = o.optString("ssoToken", "")
      val access = o.optString("accessToken", "")
      if (sso.isBlank() && access.isBlank()) return null
      JioAuthTokens(
        ssoToken = sso,
        accessToken = access,
        refreshToken = o.optString("refreshToken", ""),
        crmId = o.optString("crmId", ""),
        uniqueId = o.optString("uniqueId", ""),
        deviceId = o.optString("deviceId", ""),
        userId = o.optString("userId", ""),
        maskedMobile = o.optString("maskedMobile", ""),
        accessTokenExpiryEpochSec = o.optLong("expSec", 0L)
      )
    } finally {
      bytes.fill(0)
    }
  }

  companion object {
    const val VAULT_FILE_NAME = "jiotv_auth_vault.bin"
    const val SCHEMA_VERSION = 1
    const val IV_BYTES = 12
    const val TAG_BYTES = 16

    private val INDIAN_MOBILE_RE = Regex("^[6-9]\\d{9}$")

    fun normalizeAndValidateIndianMobile(raw: String): String? {
      var cleaned = raw.trim().replace(" ", "").replace("-", "")
      if (cleaned.startsWith("+91")) {
        cleaned = cleaned.removePrefix("+91")
      } else if (cleaned.length == 12 && cleaned.startsWith("91")) {
        cleaned = cleaned.removePrefix("91")
      }
      return cleaned.takeIf { INDIAN_MOBILE_RE.matches(it) }
    }

    fun maskIndianMobile(digits: String): String {
      val ten = digits.filter { it.isDigit() }.takeLast(10)
      return if (ten.length == 10) "+91 ••••••${ten.takeLast(4)}" else ""
    }

    fun randomIv(): ByteArray = ByteArray(IV_BYTES).also { SecureRandom().nextBytes(it) }
  }
}
