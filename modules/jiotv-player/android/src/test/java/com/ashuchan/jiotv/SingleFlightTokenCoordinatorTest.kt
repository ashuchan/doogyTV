package com.ashuchan.jiotv

import androidx.media3.common.util.UnstableApi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@UnstableApi
class SingleFlightTokenCoordinatorTest {

  @get:Rule
  val tmpDir = TemporaryFolder()

  private class TestAesGcmBackend(
    override val keyAlias: String = "token_test_alias"
  ) : VaultCryptoBackend {
    var key: SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()

    override fun encrypt(plaintext: ByteArray, aad: ByteArray): EncryptedPayload {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, key)
      cipher.updateAAD(aad)
      return EncryptedPayload(cipher.iv, cipher.doFinal(plaintext))
    }

    override fun decrypt(payload: EncryptedPayload, aad: ByteArray): ByteArray {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, payload.iv))
      cipher.updateAAD(aad)
      return cipher.doFinal(payload.ciphertext)
    }

    override fun deleteKey() {}
  }

  private lateinit var vault: AndroidKeyStoreVault
  private val wall = AtomicLong(1_700_000_000_000L)
  private val elapsed = AtomicLong(100_000L)

  @Before
  fun setUp() {
    vault = AndroidKeyStoreVault(tmpDir.newFolder("token_coord_vault"), TestAesGcmBackend())
  }

  private fun sampleDescriptor(channelId: String, expiresAtElapsed: Long) = JioStreamDescriptor(
    channelId = channelId,
    streamUrl = "https://stream.jio.com/$channelId/master.m3u8",
    hdneaToken = "st=1~exp=9999~hmac=abc",
    expiresAtElapsedMs = expiresAtElapsed,
    sessionEpoch = 1L
  )

  @Test
  fun testPutStreamDescriptorBoundedCapsAt64() {
    val coord = SingleFlightTokenCoordinator(
      vault = vault,
      wallClockMs = wall::get,
      elapsedRealtimeMs = elapsed::get,
      streamFetcher = { ch, _ -> sampleDescriptor(ch, elapsed.get() + 60_000L) },
      tokenRefresher = { null }
    )

    // Insert 70 distinct unexpired descriptors with varying expirations
    for (i in 1..70) {
      val exp = elapsed.get() + (i * 1000L)
      coord.putStreamDescriptorBounded("channel_$i", sampleDescriptor("channel_$i", exp))
    }

    // Size must be clamped to MAX_CACHE_ENTRIES = 64
    assertTrue("Cached stream count must not exceed 64", coord.cachedStreamCount() <= 64)
    assertEquals(64, coord.cachedStreamCount())
  }

  @Test
  fun testPutStreamDescriptorEvictsExpiredFirst() {
    val coord = SingleFlightTokenCoordinator(
      vault = vault,
      wallClockMs = wall::get,
      elapsedRealtimeMs = elapsed::get,
      streamFetcher = { ch, _ -> sampleDescriptor(ch, elapsed.get() + 60_000L) },
      tokenRefresher = { null }
    )

    // Insert 64 items, 5 of which are expired
    for (i in 1..64) {
      val exp = if (i <= 5) elapsed.get() - 5000L else elapsed.get() + (i * 10_000L)
      coord.putStreamDescriptorBounded("channel_$i", sampleDescriptor("channel_$i", exp))
    }
    assertEquals(64, coord.cachedStreamCount())

    // Insert one more fresh descriptor -> expired items should be purged
    coord.putStreamDescriptorBounded("channel_new", sampleDescriptor("channel_new", elapsed.get() + 60_000L))
    assertEquals(60, coord.cachedStreamCount()) // 5 expired removed, 1 added = 60
  }

  @Test
  fun testTrimCachesCriticalAndNonCritical() {
    val coord = SingleFlightTokenCoordinator(
      vault = vault,
      wallClockMs = wall::get,
      elapsedRealtimeMs = elapsed::get,
      streamFetcher = { ch, _ -> sampleDescriptor(ch, elapsed.get() + 60_000L) },
      tokenRefresher = { null }
    )

    // Insert 50 descriptors, 10 expired, 40 unexpired
    for (i in 1..50) {
      val exp = if (i <= 10) elapsed.get() - 5000L else elapsed.get() + (i * 10_000L)
      coord.putStreamDescriptorBounded("channel_$i", sampleDescriptor("channel_$i", exp))
    }
    assertEquals(50, coord.cachedStreamCount())

    // Non-critical trim: removes expired and trims excess > 32 (50 - 10 expired = 40; 40 - 32 = 8 oldest evicted -> 32 remain)
    coord.trimCaches(critical = false)
    assertEquals(32, coord.cachedStreamCount())

    // Critical trim: clears all cached stream descriptors
    coord.trimCaches(critical = true)
    assertEquals(0, coord.cachedStreamCount())
  }
}
