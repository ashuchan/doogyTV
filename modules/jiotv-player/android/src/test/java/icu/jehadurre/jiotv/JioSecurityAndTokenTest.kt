package icu.jehadurre.jiotv

import android.media.NotProvisionedException
import android.net.Uri
import android.security.keystore.KeyPermanentlyInvalidatedException
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.source.LoadEventInfo
import androidx.media3.exoplayer.source.MediaLoadData
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.IOException
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@UnstableApi
class JioSecurityAndTokenTest {

  @get:Rule
  val tmpDir = TemporaryFolder()

  private class FakeAesGcmBackend(
    override val keyAlias: String = "test_alias"
  ) : VaultCryptoBackend {
    var key: SecretKey? = newKey()
    var failEncrypt = false
    var throwInvalidatedOnDecrypt = false
    var throwBadTagOnDecrypt = false
    var deletedCount = 0

    private fun newKey(): SecretKey =
      KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()

    override fun encrypt(plaintext: ByteArray, aad: ByteArray): EncryptedPayload {
      if (failEncrypt) throw RuntimeException("keystore unavailable")
      val k = key ?: newKey().also { key = it }
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, k)
      cipher.updateAAD(aad)
      return EncryptedPayload(cipher.iv, cipher.doFinal(plaintext))
    }

    override fun decrypt(payload: EncryptedPayload, aad: ByteArray): ByteArray {
      if (throwInvalidatedOnDecrypt) throw KeyPermanentlyInvalidatedException("invalidated")
      if (throwBadTagOnDecrypt) throw AEADBadTagException("tampered")
      val k = key ?: throw KeyPermanentlyInvalidatedException("missing")
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, k, GCMParameterSpec(128, payload.iv))
      cipher.updateAAD(aad)
      return cipher.doFinal(payload.ciphertext)
    }

    override fun deleteKey() {
      deletedCount++
      key = null
    }
  }

  private fun sampleTokens(suffix: String = "1") = JioAuthTokens(
    ssoToken = "sso-$suffix",
    accessToken = "acc-$suffix",
    refreshToken = "ref-$suffix",
    crmId = "crm-$suffix",
    uniqueId = "uniq-$suffix",
    deviceId = "dev-$suffix",
    userId = "usr-$suffix",
    maskedMobile = "+91 ••••••3210",
    accessTokenExpiryEpochSec = 1_800_000_000L
  )

  @Before
  fun resetController() {
    JioTVPlaybackController.clearClaimDigits()
    JioTVPlaybackController.resetQuarantine()
    JioTVPlaybackController.drmController.resetPreference()
    JioTVPlaybackController.diagnostics.clear()
  }

  @Test
  fun vault_encryptsRoundTripEpochFencesSelfHealsAndFailsClosed() {
    val backend = FakeAesGcmBackend()
    val diag = JioDiagnosticsRing()
    val dir = tmpDir.newFolder("vault")
    val vault = AndroidKeyStoreVault(dir, backend, diag)

    assertNull(vault.load())
    assertEquals(JioAuthState.LOGGED_OUT, vault.authState)

    val epoch0 = vault.currentEpoch()
    assertTrue(vault.saveIfEpochMatches(sampleTokens("a"), epoch0))
    assertEquals(JioAuthState.LOGGED_IN, vault.authState)

    val reloaded = AndroidKeyStoreVault(dir, backend, diag).load()
    assertNotNull(reloaded)
    assertEquals("sso-a", reloaded!!.ssoToken)

    // Logout bumps epoch; stale save must be rejected.
    val epoch1 = vault.logout()
    assertTrue(epoch1 > epoch0)
    assertFalse(vault.saveIfEpochMatches(sampleTokens("stale"), epoch0))
    assertNull(vault.getCachedTokens())
    assertEquals(JioAuthState.LOGGED_OUT, vault.authState)

    // Save with current epoch succeeds, then AEADBadTag triggers self-heal.
    assertTrue(vault.saveIfEpochMatches(sampleTokens("b"), epoch1))
    backend.throwBadTagOnDecrypt = true
    assertNull(vault.load())
    assertEquals(1, backend.deletedCount)
    assertEquals(JioAuthState.LOGGED_OUT, vault.authState)
    assertEquals(1L, diag.counterSnapshot()[JioDiagEventCode.KEYSTORE_SELF_HEAL.name])

    // KeyPermanentlyInvalidatedException also self-heals.
    backend.throwBadTagOnDecrypt = false
    assertTrue(vault.saveIfEpochMatches(sampleTokens("c"), vault.currentEpoch()))
    backend.throwInvalidatedOnDecrypt = true
    assertNull(vault.load())
    assertEquals(2, backend.deletedCount)

    // Fail-closed VAULT_UNAVAILABLE when encryption throws.
    backend.throwInvalidatedOnDecrypt = false
    backend.failEncrypt = true
    try {
      vault.saveIfEpochMatches(sampleTokens("d"), vault.currentEpoch())
      fail("Expected JIO_VAULT_UNAVAILABLE")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_VAULT_UNAVAILABLE, e.code)
      assertEquals(JioAuthState.VAULT_UNAVAILABLE, vault.authState)
    }

    // Mobile normalization and masking.
    assertEquals("9876543210", AndroidKeyStoreVault.normalizeAndValidateIndianMobile("+91 98765-43210"))
    assertEquals("9876543210", AndroidKeyStoreVault.normalizeAndValidateIndianMobile("919876543210"))
    assertNull(AndroidKeyStoreVault.normalizeAndValidateIndianMobile("1234567890"))
    assertEquals("+91 ••••••3210", AndroidKeyStoreVault.maskIndianMobile("+919876543210"))
  }

  @Test
  fun singleFlightCoordinator_coalescesConcurrentCallsAndHonorsServerDateTtl() {
    val wall = AtomicLong(1_700_000_000_000L)
    val elapsed = AtomicLong(10_000L)
    val fetchCount = AtomicInteger(0)
    val vault = AndroidKeyStoreVault(tmpDir.newFolder("sf"), FakeAesGcmBackend())
    vault.saveIfEpochMatches(sampleTokens(), vault.currentEpoch())

    val coord = SingleFlightTokenCoordinator(
      vault = vault,
      wallClockMs = wall::get,
      elapsedRealtimeMs = elapsed::get,
      streamFetcher = { ch, _ ->
        fetchCount.incrementAndGet()
        Thread.sleep(60)
        JioStreamDescriptor(
          channelId = ch,
          streamUrl = "https://jiotv.cdn.jio.com/$ch.m3u8?__hdnea__=st=1~exp=1700000090~hmac=abc",
          hdneaToken = "st=1~exp=1700000090~hmac=abc",
          expiresAtElapsedMs = elapsed.get() + 90_000L
        )
      },
      tokenRefresher = { sampleTokens("ref") }
    )

    val pool = Executors.newFixedThreadPool(4)
    try {
      val barrier = CountDownLatch(4)
      val futures = (1..4).map {
        pool.submit(Callable {
          barrier.countDown()
          barrier.await(2, TimeUnit.SECONDS)
          coord.getActiveStreamBlocking("173")
        })
      }
      val results = futures.map { it.get(3, TimeUnit.SECONDS) }
      assertEquals(1, fetchCount.get())
      assertTrue(results.all { it.channelId == "173" })
    } finally {
      pool.shutdown()
    }

    // Second call hits cache.
    val cached = coord.getActiveStreamBlocking("173")
    assertEquals("173", cached.channelId)
    assertEquals(1, fetchCount.get())

    // Monotonic server Date TTL clamping.
    val expElapsed = coord.computeMonotonicExpiryElapsedMs("Tue, 14 Nov 2023 22:13:20 GMT", 1_700_000_090L)
    assertEquals(elapsed.get() + 90_000L, expElapsed)
    val clampedMax = coord.computeMonotonicExpiryElapsedMs("Tue, 14 Nov 2023 22:13:20 GMT", 1_700_005_000L)
    assertEquals(elapsed.get() + SingleFlightTokenCoordinator.MAX_TTL_MS, clampedMax)
    val fallback = coord.computeMonotonicExpiryElapsedMs("not-a-date", 0L)
    assertEquals(elapsed.get() + SingleFlightTokenCoordinator.DEFAULT_TTL_MS, fallback)

    assertEquals("st=1~exp=9~hmac=z", SingleFlightTokenCoordinator.extractHdneaToken("https://a.jio.com/x.m3u8?__hdnea__=st=1~exp=9~hmac=z&b=1"))
    assertEquals(9L, SingleFlightTokenCoordinator.extractExpEpochSec("st=1~exp=9~hmac=z"))
  }

  @Test
  fun singleFlightCoordinator_otpCooldownClockRollbackAttemptCapAnd3012And429() {
    val wall = AtomicLong(1_700_000_000_000L)
    val elapsed = AtomicLong(100_000L)
    val vault = AndroidKeyStoreVault(tmpDir.newFolder("otp"), FakeAesGcmBackend())
    val store = InMemoryOtpThrottleStore()
    val coord = SingleFlightTokenCoordinator(
      vault = vault,
      throttleStore = store,
      wallClockMs = wall::get,
      elapsedRealtimeMs = elapsed::get,
      streamFetcher = { ch, _ ->
        if (ch == "3012") throw JioPlanBlockedException(ch)
        if (ch == "429") throw JioRateLimitedException(5_000L)
        JioStreamDescriptor(ch, "https://jiotv.cdn.jio.com/$ch.m3u8", expiresAtElapsedMs = elapsed.get() + 90_000L)
      },
      tokenRefresher = { null }
    )

    // First two sends: 60s cooldown.
    assertEquals(60, coord.recordOtpSend())
    assertTrue(coord.remainingOtpCooldownSec() in 59..60)
    // Clock rollback must NOT bypass cooldown.
    wall.addAndGet(-300_000L)
    elapsed.addAndGet(10_000L)
    assertTrue(coord.remainingOtpCooldownSec() in 49..50)
    try {
      coord.recordOtpSend()
      fail("Expected OTP cooldown")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_AUTH_OTP_COOLDOWN, e.code)
    }

    // Advance past 60s for send #2 and send #3 (escalates to 5 min).
    elapsed.addAndGet(60_000L)
    wall.addAndGet(60_000L)
    assertEquals(60, coord.recordOtpSend())
    elapsed.addAndGet(61_000L)
    wall.addAndGet(61_000L)
    assertEquals(300, coord.recordOtpSend())

    // 5-attempt cap + CharArray wipe.
    repeat(4) {
      val otp = "123456".toCharArray()
      try {
        coord.verifyOtpWithCap(otp) { null }
        fail("Expected invalid OTP")
      } catch (e: JioCodedException) {
        assertEquals(JioErrorCode.JIO_AUTH_INVALID_OTP, e.code)
        assertTrue(otp.all { it == '\u0000' })
      }
    }
    val fifth = "654321".toCharArray()
    try {
      coord.verifyOtpWithCap(fifth) { null }
      fail("Expected attempts exceeded")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_AUTH_ATTEMPTS_EXCEEDED, e.code)
      assertTrue(fifth.all { it == '\u0000' })
    }

    // Successful verify after reset stores tokens.
    elapsed.addAndGet(301_000L)
    wall.addAndGet(301_000L)
    coord.recordOtpSend()
    val goodOtp = "999999".toCharArray()
    val stored = coord.verifyOtpWithCap(goodOtp) { sampleTokens("verified") }
    assertEquals("sso-verified", stored.ssoToken)
    assertTrue(goodOtp.all { it == '\u0000' })

    // 3012 fail-fast marker.
    try {
      coord.getActiveStreamBlocking("3012")
      fail("Expected JioPlanBlockedException")
    } catch (_: JioPlanBlockedException) {
    }
    assertTrue(store.isChannelBlocked("3012"))

    // 429 rate-limit window.
    try {
      coord.getActiveStreamBlocking("429")
      fail("Expected JioRateLimitedException")
    } catch (_: JioRateLimitedException) {
    }
    assertTrue(coord.activeRateLimitRemainingMs() > 0L)

    // Refresh returning null marks REAUTH_REQUIRED.
    assertFalse(coord.refreshSessionBlocking())
    assertEquals(JioAuthState.REAUTH_REQUIRED, vault.authState)
  }

  @Test
  fun loadErrorPolicy_retryMatrixAndCircuitBreaker() {
    val now = AtomicLong(1_000L)
    val online = booleanArrayOf(true)
    val diag = JioDiagnosticsRing()
    val policy = JioLoadErrorHandlingPolicy(
      clockMs = now::get,
      diagnostics = diag,
      isNetworkAvailable = { online[0] }
    )

    fun info(ex: IOException, count: Int) = LoadErrorHandlingPolicy.LoadErrorInfo(
      LoadEventInfo(1L, DataSpec(Uri.parse("https://jiotv.cdn.jio.com/a.m3u8")), 0L),
      MediaLoadData(C.DATA_TYPE_MEDIA),
      ex,
      count
    )

    val ex500 = HttpDataSource.InvalidResponseCodeException(500, "err", null, emptyMap(), DataSpec(Uri.EMPTY), ByteArray(0))
    assertEquals(500L, policy.getRetryDelayMsFor(info(ex500, 1)))
    assertEquals(1_500L, policy.getRetryDelayMsFor(info(ex500, 2)))
    assertEquals(4_000L, policy.getRetryDelayMsFor(info(ex500, 3)))
    assertEquals(C.TIME_UNSET, policy.getRetryDelayMsFor(info(ex500, 4)))

    val ex401 = HttpDataSource.InvalidResponseCodeException(401, "unauth", null, emptyMap(), DataSpec(Uri.EMPTY), ByteArray(0))
    assertEquals(500L, policy.getRetryDelayMsFor(info(ex401, 1)))
    assertEquals(1_000L, policy.getRetryDelayMsFor(info(ex401, 2)))
    assertEquals(C.TIME_UNSET, policy.getRetryDelayMsFor(info(ex401, 3)))

    val ex429 = HttpDataSource.InvalidResponseCodeException(429, "rl", null, emptyMap(), DataSpec(Uri.EMPTY), ByteArray(0))
    assertEquals(2_000L, policy.getRetryDelayMsFor(info(ex429, 1)))
    assertEquals(C.TIME_UNSET, policy.getRetryDelayMsFor(info(ex429, 3)))

    val ex404 = HttpDataSource.InvalidResponseCodeException(404, "nf", null, emptyMap(), DataSpec(Uri.EMPTY), ByteArray(0))
    assertEquals(C.TIME_UNSET, policy.getRetryDelayMsFor(info(ex404, 1)))

    val ssrf = HttpDataSource.HttpDataSourceException(
      JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT),
      DataSpec(Uri.EMPTY),
      HttpDataSource.HttpDataSourceException.TYPE_OPEN
    )
    assertEquals(C.TIME_UNSET, policy.getRetryDelayMsFor(info(ssrf, 1)))

    assertTrue(policy.allowTokenRefreshForChannel("173"))
    assertTrue(policy.allowTokenRefreshForChannel("173"))
    assertFalse(policy.allowTokenRefreshForChannel("173"))
    now.addAndGet(61_000L)
    assertTrue(policy.allowTokenRefreshForChannel("173"))

    // Offline disables retries.
    online[0] = false
    assertEquals(C.TIME_UNSET, policy.getRetryDelayMsFor(info(ex500, 1)))
    online[0] = true

    // 5 terminal failures in 60s open circuit for 30s.
    repeat(5) { policy.recordTerminalFailure("173", JioErrorCode.JIO_PLAYBACK_ERROR) }
    assertTrue(policy.isCircuitOpen())
    assertEquals(C.TIME_UNSET, policy.getRetryDelayMsFor(info(ex500, 1)))
    now.addAndGet(31_000L)
    assertFalse(policy.isCircuitOpen())
  }

  @Test
  fun drmSessionController_l1ToL3OrderingOwnershipAndDenials() {
    val diag = JioDiagnosticsRing()
    val events = mutableListOf<String>()
    val ctrl = JioDrmSessionController(diag, isOnApplicationLooper = { true })

    assertFalse(ctrl.shouldFallbackToL3(PlaybackException.ERROR_CODE_DRM_PROVISIONING_FAILED, null, httpStatus = 403))
    assertFalse(ctrl.shouldFallbackToL3(PlaybackException.ERROR_CODE_DRM_DISALLOWED_OPERATION, null))
    assertFalse(ctrl.shouldFallbackToL3(PlaybackException.ERROR_CODE_DRM_CONTENT_ERROR, null))
    assertFalse(ctrl.shouldFallbackToL3(PlaybackException.ERROR_CODE_DRM_SYSTEM_ERROR, JioPlanBlockedException("173")))
    assertTrue(ctrl.shouldFallbackToL3(PlaybackException.ERROR_CODE_DRM_SYSTEM_ERROR, NotProvisionedException("np")))

    ctrl.markOwnsMediaDrm(true)
    val ran = ctrl.attemptL3Fallback(
      errorCode = PlaybackException.ERROR_CODE_DRM_PROVISIONING_FAILED,
      cause = null,
      channelId = "173",
      detachPlayer = { events.add("detach") },
      releaseDrmManager = { events.add("releaseManager") },
      releaseDirectMediaDrm = { events.add("releaseDirect") },
      rebuildAndPrepareL3 = { events.add("rebuildL3") }
    )
    assertTrue(ran)
    assertTrue(ctrl.forceWidevineL3)
    assertEquals(listOf("detach", "releaseManager", "releaseDirect", "rebuildL3"), events)

    // Latched: second attempt must return false.
    assertFalse(
      ctrl.attemptL3Fallback(
        errorCode = PlaybackException.ERROR_CODE_DRM_PROVISIONING_FAILED,
        cause = null,
        detachPlayer = {},
        releaseDrmManager = {},
        releaseDirectMediaDrm = {},
        rebuildAndPrepareL3 = {}
      )
    )
  }

  @Test
  fun resolverDiagnosticsAndPlaybackControllerGuards() {
    val resolver = JioResolvingDataSourceResolver(
      channelId = "173",
      allowedHosts = setOf("jio.com"),
      tokenProvider = { ch, _ ->
        JioStreamDescriptor(ch, "https://jiotv.cdn.jio.com/$ch.m3u8", hdneaToken = "NEW_TOKEN")
      }
    )
    val jioSpec = DataSpec.Builder()
      .setUri(Uri.parse("https://jiotv.cdn.jio.com/live/173.m3u8?__hdnea__=OLD&a=1"))
      .setHttpRequestHeaders(mapOf("cookie" to "foo=bar; __hdnea__=OLD"))
      .build()
    val resolved = resolver.resolveDataSpec(jioSpec)
    assertTrue(resolved.uri.toString().contains("__hdnea__=NEW_TOKEN"))
    assertFalse(resolved.uri.toString().contains("OLD"))
    assertEquals("foo=bar; __hdnea__=NEW_TOKEN", resolved.httpRequestHeaders["Cookie"])

    // Non-allowlisted host is untouched.
    val otherSpec = DataSpec(Uri.parse("https://example.com/seg.ts"))
    assertEquals(otherSpec, resolver.resolveDataSpec(otherSpec))

    // Diagnostics ring: 200 FIFO + channelId regex.
    val ring = JioDiagnosticsRing(maxEntries = 200)
    repeat(210) { idx ->
      ring.record(JioDiagEventCode.ZAP_START, channelId = if (idx == 0) "bad/id with spaces" else "$idx")
    }
    val snap = ring.snapshot()
    assertEquals(200, snap.size)
    assertEquals("10", snap.first().channelId)
    ring.record(JioDiagEventCode.ZAP_ERROR, channelId = "invalid;drop")
    assertNull(ring.snapshot().last().channelId)

    // PlaybackController: claimDigits ref-count, 80ms dedupe, 2-in-60s quarantine.
    assertFalse(JioTVPlaybackController.shouldClaimDigits())
    JioTVPlaybackController.acquireClaimDigits("player")
    JioTVPlaybackController.acquireClaimDigits("guide")
    assertTrue(JioTVPlaybackController.shouldClaimDigits())
    JioTVPlaybackController.releaseClaimDigits("player")
    assertTrue(JioTVPlaybackController.shouldClaimDigits())
    JioTVPlaybackController.releaseClaimDigits("guide")
    assertFalse(JioTVPlaybackController.shouldClaimDigits())

    assertTrue(JioTVPlaybackController.shouldDispatchMediaToggle(1_000L))
    assertFalse(JioTVPlaybackController.shouldDispatchMediaToggle(1_040L))
    assertTrue(JioTVPlaybackController.shouldDispatchMediaToggle(1_090L))

    assertFalse(JioTVPlaybackController.recordCrashAndCheckQuarantine(1_000L))
    assertTrue(JioTVPlaybackController.recordCrashAndCheckQuarantine(30_000L))
    assertTrue(JioTVPlaybackController.isQuarantined)
    JioTVPlaybackController.resetQuarantine()
    assertFalse(JioTVPlaybackController.isQuarantined)
  }

  @Test
  fun vault_handlesCorruptEnvelopesMalformedPayloadUnexpectedErrorAndRandomIv() {
    val backend = FakeAesGcmBackend()
    val diag = JioDiagnosticsRing()
    val dir = tmpDir.newFolder("vault_edge")
    val vaultFile = java.io.File(dir, AndroidKeyStoreVault.VAULT_FILE_NAME)
    val vault = AndroidKeyStoreVault(dir, backend, diag)

    // Schema mismatch / missing fields -> self-heal.
    vaultFile.writeText("""{"schemaVersion":99,"iv":"","ct":"","epoch":-1}""")
    assertNull(vault.load())
    assertEquals(JioAuthState.LOGGED_OUT, vault.authState)

    // Invalid IV/tag length -> self-heal.
    val shortIv = android.util.Base64.encodeToString(ByteArray(4), android.util.Base64.NO_WRAP)
    val shortCt = android.util.Base64.encodeToString(ByteArray(8), android.util.Base64.NO_WRAP)
    vaultFile.writeText("""{"schemaVersion":1,"iv":"$shortIv","ct":"$shortCt","epoch":0}""")
    assertNull(vault.load())

    // Corrupt decrypted payload (blank sso & access tokens) -> self-heal.
    backend.key = javax.crypto.KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    val aad = "${AndroidKeyStoreVault.SCHEMA_VERSION}|${backend.keyAlias}".toByteArray()
    val emptyPayload = backend.encrypt("""{"ssoToken":"","accessToken":""}""".toByteArray(), aad)
    vaultFile.writeText(
      """{"schemaVersion":1,"iv":"${android.util.Base64.encodeToString(emptyPayload.iv, android.util.Base64.NO_WRAP)}","ct":"${android.util.Base64.encodeToString(emptyPayload.ciphertext, android.util.Base64.NO_WRAP)}","epoch":2}"""
    )
    assertNull(vault.load())

    // Malformed JSON envelope -> self-heal.
    vaultFile.writeText("not-json-at-all")
    assertNull(vault.load())

    // Non-format decrypt exception -> fail-closed VAULT_UNAVAILABLE.
    val goodVault = AndroidKeyStoreVault(dir, object : VaultCryptoBackend by backend {
      override fun decrypt(payload: EncryptedPayload, aad: ByteArray): ByteArray {
        throw IllegalStateException("hardware failure")
      }
    }, diag)
    val validIv = android.util.Base64.encodeToString(ByteArray(12), android.util.Base64.NO_WRAP)
    val validCt = android.util.Base64.encodeToString(ByteArray(24), android.util.Base64.NO_WRAP)
    vaultFile.writeText("""{"schemaVersion":1,"iv":"$validIv","ct":"$validCt","epoch":0}""")
    assertNull(goodVault.load())
    assertEquals(JioAuthState.VAULT_UNAVAILABLE, goodVault.authState)

    // randomIv returns 12 bytes.
    assertEquals(AndroidKeyStoreVault.IV_BYTES, AndroidKeyStoreVault.randomIv().size)
  }

  @Test
  fun singleFlightCoordinator_edgePathsCancellationTimeoutAndRefreshSuccess() {
    val wall = AtomicLong(1_700_000_000_000L)
    val elapsed = AtomicLong(50_000L)
    val vault = AndroidKeyStoreVault(tmpDir.newFolder("sf_edge"), FakeAesGcmBackend())
    val store = InMemoryOtpThrottleStore()
    val epoch0 = vault.currentEpoch()
    vault.saveIfEpochMatches(sampleTokens("init"), epoch0)

    val coord = SingleFlightTokenCoordinator(
      vault = vault,
      throttleStore = store,
      wallClockMs = wall::get,
      elapsedRealtimeMs = elapsed::get,
      streamFetcher = { ch, _ ->
        when (ch) {
          "slow" -> {
            Thread.sleep(400)
            JioStreamDescriptor(ch, "https://jiotv.cdn.jio.com/$ch.m3u8", expiresAtElapsedMs = elapsed.get() + 90_000L)
          }
          "boom" -> throw RuntimeException("unexpected")
          else -> JioStreamDescriptor(ch, "https://jiotv.cdn.jio.com/$ch.m3u8", expiresAtElapsedMs = elapsed.get() + 90_000L)
        }
      },
      tokenRefresher = { sampleTokens("rotated") }
    )

    // Successful refresh persists new tokens.
    assertTrue(coord.refreshSessionBlocking())
    assertEquals("sso-rotated", vault.getCachedTokens()?.ssoToken)

    // Interrupt before lookup.
    Thread.currentThread().interrupt()
    try {
      coord.getActiveStreamBlocking("173")
      fail("Expected InterruptedException")
    } catch (_: InterruptedException) {
      // flag restored inside getActiveStreamBlocking
      Thread.interrupted()
    }

    // Timeout during slow fetch.
    try {
      coord.getActiveStreamBlocking("slow", budgetMs = 100L)
      fail("Expected JIO_NETWORK_ERROR on timeout")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_NETWORK_ERROR, e.code)
    }

    // Unexpected fetcher exception wraps as JIO_NETWORK_ERROR.
    try {
      coord.getActiveStreamBlocking("boom")
      fail("Expected JIO_NETWORK_ERROR")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_NETWORK_ERROR, e.code)
    }

    // Timeout by one waiter must NOT cancel a shared in-flight Deferred while a peer waiter remains.
    val fetchStarted = CountDownLatch(1)
    val allowFinish = CountDownLatch(1)
    val sharedFetches = AtomicInteger(0)
    val sharedCoord = SingleFlightTokenCoordinator(
      vault = vault,
      throttleStore = store,
      wallClockMs = wall::get,
      elapsedRealtimeMs = elapsed::get,
      streamFetcher = { ch, _ ->
        sharedFetches.incrementAndGet()
        fetchStarted.countDown()
        assertTrue(allowFinish.await(2, TimeUnit.SECONDS))
        JioStreamDescriptor(ch, "https://jiotv.cdn.jio.com/$ch.m3u8", expiresAtElapsedMs = elapsed.get() + 90_000L)
      },
      tokenRefresher = { sampleTokens("rotated") }
    )
    val pool = Executors.newFixedThreadPool(2)
    try {
      val shortWaiter = pool.submit(Callable {
        try {
          sharedCoord.getActiveStreamBlocking("shared", budgetMs = 120L)
          false
        } catch (e: JioCodedException) {
          e.code == JioErrorCode.JIO_NETWORK_ERROR
        }
      })
      assertTrue(fetchStarted.await(2, TimeUnit.SECONDS))
      val longWaiter = pool.submit(Callable {
        sharedCoord.getActiveStreamBlocking("shared", budgetMs = 2_000L)
      })
      assertTrue(shortWaiter.get(2, TimeUnit.SECONDS))
      allowFinish.countDown()
      val result = longWaiter.get(2, TimeUnit.SECONDS)
      assertEquals("shared", result.channelId)
      assertEquals(1, sharedFetches.get())
    } finally {
      allowFinish.countDown()
      pool.shutdown()
    }

    // Cache lifecycle helpers.
    val genBefore = coord.currentZapGeneration()
    coord.invalidateChannel("173")
    coord.clearAllStreams()
    assertTrue(coord.currentZapGeneration() > genBefore)

    // Blocked 3012 fast-fail from store.
    store.addBlockedChannel("999")
    try {
      coord.getActiveStreamBlocking("999")
      fail("Expected JioPlanBlockedException")
    } catch (_: JioPlanBlockedException) {
    }

    // Active 429 rate-limit fast-fail.
    coord.recordRateLimit(10_000L)
    try {
      coord.getActiveStreamBlocking("173")
      fail("Expected JioRateLimitedException")
    } catch (_: JioRateLimitedException) {
    }

    // OTP verify rejects when epoch changed mid-verify and when max attempts already hit.
    try {
      coord.verifyOtpWithCap("111111".toCharArray()) {
        vault.logout()
        sampleTokens("stale")
      }
      fail("Expected JIO_REAUTH_REQUIRED")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_REAUTH_REQUIRED, e.code)
    }
    store.writeInt("otp_verify_attempts", SingleFlightTokenCoordinator.OTP_MAX_VERIFY_ATTEMPTS)
    try {
      coord.verifyOtpWithCap("222222".toCharArray()) { sampleTokens("ignored") }
      fail("Expected JIO_AUTH_ATTEMPTS_EXCEEDED")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_AUTH_ATTEMPTS_EXCEEDED, e.code)
    }
  }

  @Test
  fun loadErrorPolicy_drmAndRateLimitAndResetAndDrmControllerEdges() {
    val now = AtomicLong(1_000L)
    val policy = JioLoadErrorHandlingPolicy(clockMs = now::get)
    fun info(ex: IOException, count: Int) = LoadErrorHandlingPolicy.LoadErrorInfo(
      LoadEventInfo(1L, DataSpec(Uri.parse("https://jiotv.cdn.jio.com/a.m3u8")), 0L),
      MediaLoadData(C.DATA_TYPE_MEDIA),
      ex,
      count
    )

    assertEquals(C.TIME_UNSET, policy.getRetryDelayMsFor(info(JioPlanBlockedException("173"), 1)))
    assertEquals(C.TIME_UNSET, policy.getRetryDelayMsFor(info(JioCodedException(JioErrorCode.JIO_DRM_LICENSE_DENIED), 1)))
    assertEquals(C.TIME_UNSET, policy.getRetryDelayMsFor(info(JioCodedException(JioErrorCode.JIO_DRM_UNSUPPORTED), 1)))
    assertEquals(C.TIME_UNSET, policy.getRetryDelayMsFor(info(JioCodedException(JioErrorCode.JIO_PLAN_3012), 1)))
    assertEquals(5_000L, policy.getRetryDelayMsFor(info(JioRateLimitedException(5_000L), 1)))
    assertEquals(C.TIME_UNSET, policy.getRetryDelayMsFor(info(JioRateLimitedException(5_000L), 3)))
    assertEquals(500L, policy.getRetryDelayMsFor(info(IOException("transient"), 1)))
    assertEquals(JioLoadErrorHandlingPolicy.MAX_SERVER_RETRIES, policy.getMinimumLoadableRetryCount(C.DATA_TYPE_MEDIA))

    // Stale terminal failure pruned after 60s; resetCircuit clears open state.
    repeat(4) { policy.recordTerminalFailure("173", JioErrorCode.JIO_PLAYBACK_ERROR) }
    now.addAndGet(65_000L)
    policy.recordTerminalFailure("173", JioErrorCode.JIO_PLAYBACK_ERROR)
    assertFalse(policy.isCircuitOpen())
    repeat(5) { policy.recordTerminalFailure("173", JioErrorCode.JIO_PLAYBACK_ERROR) }
    assertTrue(policy.isCircuitOpen())
    policy.resetCircuit()
    assertFalse(policy.isCircuitOpen())

    // DrmSessionController: coded denials, generic non-fallback, looper check.
    val ctrl = JioDrmSessionController(isOnApplicationLooper = { true })
    assertFalse(ctrl.shouldFallbackToL3(PlaybackException.ERROR_CODE_DRM_SYSTEM_ERROR, JioCodedException(JioErrorCode.JIO_PLAN_3012)))
    assertFalse(ctrl.shouldFallbackToL3(PlaybackException.ERROR_CODE_DRM_SYSTEM_ERROR, JioCodedException(JioErrorCode.JIO_DRM_LICENSE_DENIED)))
    assertFalse(ctrl.shouldFallbackToL3(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED, null))
    assertTrue(ctrl.shouldFallbackToL3(PlaybackException.ERROR_CODE_DRM_DEVICE_REVOKED, null))
    assertTrue(ctrl.shouldFallbackToL3(PlaybackException.ERROR_CODE_DECODER_INIT_FAILED, null))

    val offLooper = JioDrmSessionController(isOnApplicationLooper = { false })
    try {
      offLooper.attemptL3Fallback(PlaybackException.ERROR_CODE_DRM_SYSTEM_ERROR, null, null, null, {}, {}, {}, {})
      fail("Expected IllegalStateException off applicationLooper")
    } catch (_: IllegalStateException) {
    }
  }

  @Test
  fun resolver_edgeCasesHdntsHdneaBlankInterruptAndErrors() {
    val hdntsResolver = JioResolvingDataSourceResolver(
      channelId = "173",
      tokenProvider = { ch, _ -> JioStreamDescriptor(ch, "https://jiotv.cdn.jio.com/$ch.m3u8", hdneaToken = "TOK_NEW") }
    )
    // hdnts replacement
    val r1 = hdntsResolver.resolveDataSpec(DataSpec(Uri.parse("https://jiotv.cdn.jio.com/a.m3u8?hdnts=OLD")))
    assertTrue(r1.uri.toString().contains("hdnts=TOK_NEW"))
    // hdnea replacement
    val r2 = hdntsResolver.resolveDataSpec(DataSpec(Uri.parse("https://jiotv.cdn.jio.com/a.m3u8?hdnea=OLD")))
    assertTrue(r2.uri.toString().contains("hdnea=TOK_NEW"))
    // append when absent
    val r3 = hdntsResolver.resolveDataSpec(DataSpec(Uri.parse("https://jiotv.cdn.jio.com/a.m3u8")))
    assertTrue(r3.uri.toString().contains("__hdnea__=TOK_NEW"))

    // blank token leaves DataSpec unchanged
    val blankResolver = JioResolvingDataSourceResolver(
      channelId = "173",
      tokenProvider = { ch, _ -> JioStreamDescriptor(ch, "https://jiotv.cdn.jio.com/$ch.m3u8", hdneaToken = "") }
    )
    val base = DataSpec(Uri.parse("https://jiotv.cdn.jio.com/a.m3u8"))
    assertEquals(base, blankResolver.resolveDataSpec(base))

    // Interrupted before resolve.
    Thread.currentThread().interrupt()
    try {
      hdntsResolver.resolveDataSpec(base)
      fail("Expected IOException when interrupted")
    } catch (_: IOException) {
      Thread.interrupted()
    }

    // JioRateLimitedException passthrough & JioCodedException wrapped.
    val rlResolver = JioResolvingDataSourceResolver(
      channelId = "173",
      tokenProvider = { _, _ -> throw JioRateLimitedException(5_000L) }
    )
    try {
      rlResolver.resolveDataSpec(base)
      fail("Expected JioRateLimitedException")
    } catch (_: JioRateLimitedException) {
    }

    val codedResolver = JioResolvingDataSourceResolver(
      channelId = "173",
      tokenProvider = { _, _ -> throw JioCodedException(JioErrorCode.JIO_NETWORK_ERROR) }
    )
    try {
      codedResolver.resolveDataSpec(base)
      fail("Expected IOException wrapping JioCodedException")
    } catch (e: IOException) {
      assertTrue(e.cause is JioCodedException)
    }

    // Invalid URI syntax.
    try {
      hdntsResolver.resolveDataSpec(DataSpec(Uri.parse("https://[invalid uri")))
      fail("Expected IOException on invalid URI")
    } catch (_: IOException) {
    }
  }

  @Test
  fun singleFlightCoordinator_refreshesOnceOnGetUrlReauthAndRespects2Per60sCap() {
    val wall = AtomicLong(1_700_000_000_000L)
    val elapsed = AtomicLong(50_000L)
    val vault = AndroidKeyStoreVault(tmpDir.newFolder("reauth_retry"), FakeAesGcmBackend())
    vault.saveIfEpochMatches(sampleTokens("expired"), vault.currentEpoch())

    val refreshCalls = AtomicInteger(0)
    val fetchCalls = AtomicInteger(0)
    val coord = SingleFlightTokenCoordinator(
      vault = vault,
      wallClockMs = wall::get,
      elapsedRealtimeMs = elapsed::get,
      streamFetcher = { ch, tokens ->
        fetchCalls.incrementAndGet()
        if (tokens.accessToken == "acc-expired") {
          throw JioCodedException(JioErrorCode.JIO_REAUTH_REQUIRED, httpStatus = 401)
        }
        JioStreamDescriptor(ch, "https://jiotv.cdn.jio.com/$ch.m3u8", expiresAtElapsedMs = elapsed.get() + 90_000L)
      },
      tokenRefresher = {
        refreshCalls.incrementAndGet()
        sampleTokens("fresh")
      }
    )

    val stream = coord.getActiveStreamBlocking("173")
    assertEquals("173", stream.channelId)
    assertEquals(1, refreshCalls.get())
    assertEquals(2, fetchCalls.get())
    assertEquals("acc-fresh", vault.getCachedTokens()?.accessToken)

    // When fetch still returns 401 even with refreshed tokens, cap at 2 refreshes / 60s / channel.
    val always401Refreshes = AtomicInteger(0)
    val capVault = AndroidKeyStoreVault(tmpDir.newFolder("reauth_cap"), FakeAesGcmBackend())
    capVault.saveIfEpochMatches(sampleTokens("v0"), capVault.currentEpoch())
    val capCoord = SingleFlightTokenCoordinator(
      vault = capVault,
      wallClockMs = wall::get,
      elapsedRealtimeMs = elapsed::get,
      streamFetcher = { _, _ -> throw JioCodedException(JioErrorCode.JIO_REAUTH_REQUIRED, httpStatus = 401) },
      tokenRefresher = {
        val n = always401Refreshes.incrementAndGet()
        sampleTokens("v$n")
      }
    )
    repeat(3) {
      try {
        capCoord.getActiveStreamBlocking("173")
        fail("Expected JIO_REAUTH_REQUIRED")
      } catch (e: JioCodedException) {
        assertEquals(JioErrorCode.JIO_REAUTH_REQUIRED, e.code)
      }
    }
    assertEquals("Must cap refreshes at 2 per 60s per channel", 2, always401Refreshes.get())

    // After 60s window expires, capCoord allows a refresh again (verifying actual window rollover).
    elapsed.addAndGet(61_000L)
    try {
      capCoord.getActiveStreamBlocking("173")
      fail("Expected JIO_REAUTH_REQUIRED")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_REAUTH_REQUIRED, e.code)
    }
    assertEquals("Refresh must be allowed again after 60s window", 3, always401Refreshes.get())

    // Returning null from tokenRefresher marks REAUTH_REQUIRED.
    val failRefreshVault = AndroidKeyStoreVault(tmpDir.newFolder("reauth_fail"), FakeAesGcmBackend())
    failRefreshVault.saveIfEpochMatches(sampleTokens("stale"), failRefreshVault.currentEpoch())
    val failCoord = SingleFlightTokenCoordinator(
      vault = failRefreshVault,
      wallClockMs = wall::get,
      elapsedRealtimeMs = elapsed::get,
      streamFetcher = { _, _ -> throw JioCodedException(JioErrorCode.JIO_REAUTH_REQUIRED, httpStatus = 403) },
      tokenRefresher = { null }
    )
    try {
      failCoord.getActiveStreamBlocking("173")
      fail("Expected JIO_REAUTH_REQUIRED")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_REAUTH_REQUIRED, e.code)
    }
    assertEquals(JioAuthState.REAUTH_REQUIRED, failRefreshVault.authState)
  }
}
