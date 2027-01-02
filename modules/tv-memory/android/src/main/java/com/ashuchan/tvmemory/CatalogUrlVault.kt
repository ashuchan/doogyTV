package com.ashuchan.tvmemory

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import com.ashuchan.tvmemory.epg.EpgCodedException
import com.ashuchan.tvmemory.epg.EpgErrorCode
import java.security.KeyStore
import java.security.SecureRandom
import java.util.Arrays
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

interface CatalogCryptoBackend {
  val keyAlias: String
  val isFallbackMemoryOnly: Boolean
  fun ensurePersistentKeyAvailable(): Boolean
  fun encrypt(plaintext: ByteArray, aad: ByteArray): ByteArray
  fun decrypt(envelope: ByteArray, aad: ByteArray): ByteArray
}

class AndroidKeystoreCatalogBackend(
  override val keyAlias: String = CatalogUrlVault.KEY_ALIAS,
  private val secureRandom: SecureRandom = SecureRandom()
) : CatalogCryptoBackend {

  @Volatile
  private var fallbackKey: SecretKey? = null

  override val isFallbackMemoryOnly: Boolean
    get() = fallbackKey != null

  override fun ensurePersistentKeyAvailable(): Boolean {
    return try {
      getOrCreateKey()
      !isFallbackMemoryOnly
    } catch (_: Throwable) {
      false
    }
  }

  private fun getOrCreateKey(): SecretKey {
    fallbackKey?.let { return it }

    return try {
      val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
      val existing = ks.getKey(keyAlias, null) as? SecretKey
      if (existing != null) {
        return existing
      }

      val keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
      val spec = KeyGenParameterSpec.Builder(
        keyAlias,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
      )
        .setKeySize(CatalogUrlVault.KEY_SIZE_BITS)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setRandomizedEncryptionRequired(true)
        .build()

      keyGen.init(spec)
      keyGen.generateKey()
    } catch (t: Throwable) {
      Log.e(TAG, "AndroidKeyStore init failed; failing closed to ephemeral memory-only key", t)
      synchronized(this) {
        fallbackKey ?: run {
          val kg = KeyGenerator.getInstance("AES")
          kg.init(CatalogUrlVault.KEY_SIZE_BITS, secureRandom)
          val key = kg.generateKey()
          fallbackKey = key
          key
        }
      }
    }
  }

  override fun encrypt(plaintext: ByteArray, aad: ByteArray): ByteArray {
    val key = getOrCreateKey()
    val cipher = Cipher.getInstance(CatalogUrlVault.TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, key)
    cipher.updateAAD(aad)
    val ciphertext = cipher.doFinal(plaintext)
    val iv = cipher.iv
    require(iv.size == CatalogUrlVault.IV_BYTES) { "Invalid IV length: ${iv.size}" }

    val envelope = ByteArray(1 + iv.size + ciphertext.size)
    envelope[0] = CatalogUrlVault.SCHEMA_VERSION
    System.arraycopy(iv, 0, envelope, 1, iv.size)
    System.arraycopy(ciphertext, 0, envelope, 1 + iv.size, ciphertext.size)
    return envelope
  }

  override fun decrypt(envelope: ByteArray, aad: ByteArray): ByteArray {
    require(envelope.size >= CatalogUrlVault.MIN_ENVELOPE_BYTES) {
      "Encrypted envelope too small: ${envelope.size}"
    }
    require(envelope[0] == CatalogUrlVault.SCHEMA_VERSION) {
      "Unsupported schema version: ${envelope[0]}"
    }

    val iv = envelope.copyOfRange(1, 1 + CatalogUrlVault.IV_BYTES)
    val ciphertext = envelope.copyOfRange(1 + CatalogUrlVault.IV_BYTES, envelope.size)

    val key = getOrCreateKey()
    val cipher = Cipher.getInstance(CatalogUrlVault.TRANSFORMATION)
    val spec = GCMParameterSpec(CatalogUrlVault.GCM_TAG_BITS, iv)
    cipher.init(Cipher.DECRYPT_MODE, key, spec)
    cipher.updateAAD(aad)
    return cipher.doFinal(ciphertext)
  }

  companion object {
    private const val TAG = "CatalogKeystoreBackend"
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
  }
}

/**
 * Memory-only backend for testing or isolated environments.
 */
class InMemoryCatalogCryptoBackend(
  override val keyAlias: String = "in_memory_test_key",
  seed: ByteArray = ByteArray(32).also { SecureRandom().nextBytes(it) },
  override val isFallbackMemoryOnly: Boolean = true
) : CatalogCryptoBackend {
  private val secretKey: SecretKey = SecretKeySpec(seed, "AES")

  override fun ensurePersistentKeyAvailable(): Boolean = !isFallbackMemoryOnly

  override fun encrypt(plaintext: ByteArray, aad: ByteArray): ByteArray {
    val iv = ByteArray(CatalogUrlVault.IV_BYTES).also { SecureRandom().nextBytes(it) }
    val cipher = Cipher.getInstance(CatalogUrlVault.TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, secretKey, GCMParameterSpec(CatalogUrlVault.GCM_TAG_BITS, iv))
    cipher.updateAAD(aad)
    val ciphertext = cipher.doFinal(plaintext)

    val envelope = ByteArray(1 + iv.size + ciphertext.size)
    envelope[0] = CatalogUrlVault.SCHEMA_VERSION
    System.arraycopy(iv, 0, envelope, 1, iv.size)
    System.arraycopy(ciphertext, 0, envelope, 1 + iv.size, ciphertext.size)
    return envelope
  }

  override fun decrypt(envelope: ByteArray, aad: ByteArray): ByteArray {
    require(envelope.size >= CatalogUrlVault.MIN_ENVELOPE_BYTES) {
      "Encrypted envelope too small: ${envelope.size}"
    }
    require(envelope[0] == CatalogUrlVault.SCHEMA_VERSION) {
      "Unsupported schema version: ${envelope[0]}"
    }

    val iv = envelope.copyOfRange(1, 1 + CatalogUrlVault.IV_BYTES)
    val ciphertext = envelope.copyOfRange(1 + CatalogUrlVault.IV_BYTES, envelope.size)

    val cipher = Cipher.getInstance(CatalogUrlVault.TRANSFORMATION)
    val spec = GCMParameterSpec(CatalogUrlVault.GCM_TAG_BITS, iv)
    cipher.init(Cipher.DECRYPT_MODE, secretKey, spec)
    cipher.updateAAD(aad)
    return cipher.doFinal(ciphertext)
  }
}

/**
 * Field-level AES-256-GCM URL vault ensuring zero plaintext streaming URLs on disk.
 * Uses canonical domain-bound AAD to prevent ciphertext transplant attacks.
 */
class CatalogUrlVault(
  private val backend: CatalogCryptoBackend = AndroidKeystoreCatalogBackend()
) {

  val isMemoryOnly: Boolean
    get() = backend.isFallbackMemoryOnly

  fun ensurePersistentKeyAvailable(): Boolean = backend.ensurePersistentKeyAvailable()

  fun encryptStreamUrl(streamUrl: String, channelId: String): ByteArray {
    if (streamUrl.isEmpty()) return ByteArray(0)
    val aad = streamUrlAad(channelId)
    val plainBytes = streamUrl.toByteArray(Charsets.UTF_8)
    return try {
      backend.encrypt(plainBytes, aad)
    } finally {
      Arrays.fill(plainBytes, 0.toByte())
    }
  }

  fun decryptStreamUrl(blob: ByteArray?, channelId: String): String? {
    if (blob == null || blob.size < MIN_ENVELOPE_BYTES) return null
    val aad = streamUrlAad(channelId)
    return try {
      val plainBytes = backend.decrypt(blob, aad)
      try {
        String(plainBytes, Charsets.UTF_8)
      } finally {
        Arrays.fill(plainBytes, 0.toByte())
      }
    } catch (t: Throwable) {
      Log.w(TAG, "Failed to decrypt stream URL for channel $channelId: ${t.message}")
      null
    }
  }

  fun encryptPlaylistUrl(playlistUrl: String, playlistId: String): ByteArray {
    if (playlistUrl.isEmpty()) return ByteArray(0)
    val aad = playlistUrlAad(playlistId)
    val plainBytes = playlistUrl.toByteArray(Charsets.UTF_8)
    return try {
      backend.encrypt(plainBytes, aad)
    } finally {
      Arrays.fill(plainBytes, 0.toByte())
    }
  }

  fun decryptPlaylistUrl(blob: ByteArray?, playlistId: String): String? {
    if (blob == null || blob.size < MIN_ENVELOPE_BYTES) return null
    val aad = playlistUrlAad(playlistId)
    return try {
      val plainBytes = backend.decrypt(blob, aad)
      try {
        String(plainBytes, Charsets.UTF_8)
      } finally {
        Arrays.fill(plainBytes, 0.toByte())
      }
    } catch (t: Throwable) {
      Log.w(TAG, "Failed to decrypt playlist URL for playlist $playlistId: ${t.message}")
      null
    }
  }

  fun encryptEpgSourceUrl(url: String, sourceId: String, context: Context? = null): ByteArray {
    if (isMemoryOnly) {
      if (context != null) {
        TvMemoryGovernor.recordSubsystemEvent(
          context = context,
          eventType = GovernorEventType.VAULT_FALLBACK,
          source = GovernorEventSource.IPTV_EPG,
          level = 0,
          summary = "CatalogUrlVault is in memory-only fallback mode; persisting EPG source URL is forbidden"
        )
      }
      throw EpgCodedException(
        EpgErrorCode.EPG_VAULT_UNAVAILABLE,
        "CatalogUrlVault is in memory-only fallback mode; persisting EPG source URL is forbidden"
      )
    }
    if (url.isEmpty()) return ByteArray(0)
    val aad = epgSourceUrlAad(sourceId)
    val plainBytes = url.toByteArray(Charsets.UTF_8)
    val encrypted = try {
      backend.encrypt(plainBytes, aad)
    } finally {
      Arrays.fill(plainBytes, 0.toByte())
    }
    if (isMemoryOnly) {
      if (context != null) {
        TvMemoryGovernor.recordSubsystemEvent(
          context = context,
          eventType = GovernorEventType.VAULT_FALLBACK,
          source = GovernorEventSource.IPTV_EPG,
          level = 0,
          summary = "CatalogUrlVault fell back to memory-only mode during encryption"
        )
      }
      throw EpgCodedException(
        EpgErrorCode.EPG_VAULT_UNAVAILABLE,
        "CatalogUrlVault fell back to memory-only mode during encryption"
      )
    }
    return encrypted
  }

  fun decryptEpgSourceUrl(blob: ByteArray?, sourceId: String): String? {
    if (blob == null || blob.size < MIN_ENVELOPE_BYTES) return null
    val aad = epgSourceUrlAad(sourceId)
    return try {
      val plainBytes = backend.decrypt(blob, aad)
      try {
        String(plainBytes, Charsets.UTF_8)
      } finally {
        Arrays.fill(plainBytes, 0.toByte())
      }
    } catch (t: Throwable) {
      Log.w(TAG, "Failed to decrypt EPG source URL for source $sourceId: ${t.message}")
      null
    }
  }

  companion object {
    private const val TAG = "CatalogUrlVault"
    const val KEY_ALIAS = "doggytv_catalog_url_v1"
    const val KEY_SIZE_BITS = 256
    const val IV_BYTES = 12
    const val TAG_BYTES = 16
    const val GCM_TAG_BITS = 128
    const val SCHEMA_VERSION: Byte = 0x01
    const val MIN_ENVELOPE_BYTES = 1 + IV_BYTES + TAG_BYTES // 29 bytes
    const val TRANSFORMATION = "AES/GCM/NoPadding"

    fun streamUrlAad(channelId: String): ByteArray =
      "channels|$channelId|stream_url".toByteArray(Charsets.UTF_8)

    fun playlistUrlAad(playlistId: String): ByteArray =
      "playlists|$playlistId|url".toByteArray(Charsets.UTF_8)

    fun epgSourceUrlAad(sourceId: String): ByteArray =
      "epg_sources|$sourceId|url".toByteArray(Charsets.UTF_8)

    fun maskUrlForDisplay(rawUrl: String): String {
      if (rawUrl.isBlank()) return ""
      return try {
        val uri = java.net.URI(rawUrl)
        val scheme = uri.scheme?.lowercase() ?: return ""
        if (scheme != "http" && scheme != "https") return ""
        val host = uri.host ?: return ""
        val portPart = if (uri.port != -1 && uri.port != 80 && uri.port != 443) ":${uri.port}" else ""
        val rawPath = uri.rawPath ?: "/"
        val truncatedPath = if (rawPath.length > 64) rawPath.substring(0, 64) + "..." else rawPath
        val pathOut = if (truncatedPath.isEmpty()) "/" else truncatedPath
        "$scheme://$host$portPart$pathOut"
      } catch (_: Throwable) {
        val qIdx = rawUrl.indexOf('?')
        val hIdx = rawUrl.indexOf('#')
        val cut = when {
          qIdx != -1 && hIdx != -1 -> minOf(qIdx, hIdx)
          qIdx != -1 -> qIdx
          hIdx != -1 -> hIdx
          else -> rawUrl.length
        }
        val truncated = rawUrl.substring(0, minOf(cut, 64))
        if (truncated.length < rawUrl.length) "$truncated..." else truncated
      }
    }
  }
}
