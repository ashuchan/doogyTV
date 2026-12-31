package com.ashuchan.tvmemory

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class CatalogUrlVaultTest {

  @Test
  fun testEncryptAndDecryptStreamUrlWithInMemoryBackend() {
    val backend = InMemoryCatalogCryptoBackend()
    val vault = CatalogUrlVault(backend)
    assertTrue(vault.isMemoryOnly)

    val url = "https://live.example.com/stream.m3u8"
    val channelId = "ch-1dvoqxs3j3va7"

    val encrypted = vault.encryptStreamUrl(url, channelId)
    assertTrue(encrypted.size >= CatalogUrlVault.MIN_ENVELOPE_BYTES)
    assertEquals(CatalogUrlVault.SCHEMA_VERSION, encrypted[0])

    val decrypted = vault.decryptStreamUrl(encrypted, channelId)
    assertEquals(url, decrypted)
  }

  @Test
  fun testEncryptAndDecryptPlaylistUrl() {
    val backend = InMemoryCatalogCryptoBackend()
    val vault = CatalogUrlVault(backend)

    val url = "https://iptv-org.github.io/iptv/index.m3u"
    val playlistId = "pl-default-1"

    val encrypted = vault.encryptPlaylistUrl(url, playlistId)
    assertTrue(encrypted.size >= CatalogUrlVault.MIN_ENVELOPE_BYTES)

    val decrypted = vault.decryptPlaylistUrl(encrypted, playlistId)
    assertEquals(url, decrypted)
  }

  @Test
  fun testCanonicalAadTamperRejection() {
    val backend = InMemoryCatalogCryptoBackend()
    val vault = CatalogUrlVault(backend)

    val url = "https://live.example.com/stream.m3u8"
    val channel1 = "ch-1"
    val channel2 = "ch-2"

    val enc = vault.encryptStreamUrl(url, channel1)

    // Decrypting with wrong channel ID must fail (AAD mismatch)
    val tamperedChannel = vault.decryptStreamUrl(enc, channel2)
    assertNull(tamperedChannel)

    // Decrypting with wrong entity type (playlist vs channel) must fail
    val tamperedEntity = vault.decryptPlaylistUrl(enc, channel1)
    assertNull(tamperedEntity)
  }

  @Test
  fun testRandomIvUniqueness() {
    val backend = InMemoryCatalogCryptoBackend()
    val vault = CatalogUrlVault(backend)

    val url = "https://live.example.com/stream.m3u8"
    val channelId = "ch-1"

    val enc1 = vault.encryptStreamUrl(url, channelId)
    val enc2 = vault.encryptStreamUrl(url, channelId)

    // Different IVs even for identical inputs
    assertFalse(enc1.contentEquals(enc2))
    assertEquals(url, vault.decryptStreamUrl(enc1, channelId))
    assertEquals(url, vault.decryptStreamUrl(enc2, channelId))
  }

  @Test
  fun testEmptyAndNullHandling() {
    val backend = InMemoryCatalogCryptoBackend()
    val vault = CatalogUrlVault(backend)

    val emptyEnc = vault.encryptStreamUrl("", "ch-1")
    assertEquals(0, emptyEnc.size)

    assertNull(vault.decryptStreamUrl(null, "ch-1"))
    assertNull(vault.decryptStreamUrl(ByteArray(10), "ch-1")) // too small
    assertNull(vault.decryptPlaylistUrl(null, "pl-1"))
    assertNull(vault.decryptPlaylistUrl(ByteArray(5), "pl-1"))
  }

  @Test
  fun testCorruptedPayloadHandling() {
    val backend = InMemoryCatalogCryptoBackend()
    val vault = CatalogUrlVault(backend)

    val url = "https://live.example.com/stream.m3u8"
    val channelId = "ch-corrupt"
    val enc = vault.encryptStreamUrl(url, channelId)

    // Tamper with version byte
    val badVersion = enc.clone()
    badVersion[0] = 0x99.toByte()
    assertNull(vault.decryptStreamUrl(badVersion, channelId))

    // Tamper with ciphertext byte
    val badCt = enc.clone()
    badCt[enc.size - 1] = (badCt[enc.size - 1].toInt() xor 0xFF).toByte()
    assertNull(vault.decryptStreamUrl(badCt, channelId))
  }

  @Test
  fun testAndroidKeystoreBackendLifecycle() {
    // In Robolectric environment, AndroidKeystoreCatalogBackend runs and exercises KeyStore / fallback
    val backend = AndroidKeystoreCatalogBackend(keyAlias = "test_catalog_alias")
    val vault = CatalogUrlVault(backend)

    val url = "https://live.example.com/test.m3u8"
    val ch = "ch-keystore-test"

    val encrypted = vault.encryptStreamUrl(url, ch)
    assertNotNull(encrypted)
    val decrypted = vault.decryptStreamUrl(encrypted, ch)
    assertEquals(url, decrypted)
  }
}
