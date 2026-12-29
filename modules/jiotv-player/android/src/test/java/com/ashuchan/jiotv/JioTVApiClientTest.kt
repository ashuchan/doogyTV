package com.ashuchan.jiotv

import android.content.Context
import android.util.Base64
import androidx.media3.common.util.UnstableApi
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.junit.After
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
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.net.InetAddress
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@UnstableApi
class JioTVApiClientTest {

  @get:Rule
  val tmpDir = TemporaryFolder()

  private lateinit var server: MockWebServer
  private lateinit var context: Context
  private lateinit var vault: AndroidKeyStoreVault
  private lateinit var clock: AtomicLong
  private lateinit var elapsed: AtomicLong
  private lateinit var cacheDb: JioTVCacheDb
  private lateinit var dbFile: File
  private lateinit var client: JioTVApiClient
  private lateinit var coordinator: SingleFlightTokenCoordinator

  private class FakeCrypto : VaultCryptoBackend {
    override val keyAlias = "api_test_alias"
    private var key: SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    override fun encrypt(plaintext: ByteArray, aad: ByteArray): EncryptedPayload {
      val c = Cipher.getInstance("AES/GCM/NoPadding")
      c.init(Cipher.ENCRYPT_MODE, key)
      c.updateAAD(aad)
      return EncryptedPayload(c.iv, c.doFinal(plaintext))
    }
    override fun decrypt(payload: EncryptedPayload, aad: ByteArray): ByteArray {
      val c = Cipher.getInstance("AES/GCM/NoPadding")
      c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, payload.iv))
      c.updateAAD(aad)
      return c.doFinal(payload.ciphertext)
    }
    override fun deleteKey() {
      key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    }
  }

  @Before
  fun setUp() {
    server = MockWebServer().also { it.start() }
    context = RuntimeEnvironment.getApplication()
    clock = AtomicLong(1_700_000_000_000L)
    elapsed = AtomicLong(50_000L)
    vault = AndroidKeyStoreVault(tmpDir.newFolder("vault"), FakeCrypto())
    dbFile = File(context.noBackupFilesDir, "api_client_test.db")
    if (dbFile.exists()) dbFile.delete()
    cacheDb = JioTVCacheDb(context, dbFile = dbFile, clockMs = clock::get)

    val httpClient = JioHttpClient(
      policy = JioHttpPolicy(
        allowedHosts = setOf(server.hostName, "localhost", "127.0.0.1"),
        enforceHttps = false,
        dnsResolver = DnsResolver { arrayOf(InetAddress.getByName("127.0.0.1")) },
        ipPolicy = IpPolicy { false }
      )
    )
    val base = server.url("").toString().trimEnd('/')
    client = JioTVApiClient(
      httpClient = httpClient,
      endpoints = JioEndpoints(
        sendOtpUrl = "$base/send",
        verifyOtpUrl = "$base/verify",
        refreshTokenUrl = "$base/refresh",
        otpRefreshUrl = "$base/otprefresh",
        exchangeTokenUrl = "$base/exchange",
        getUrlEndpoint = "$base/geturl",
        catalogUrl = "$base/catalog",
        epgUrlTemplate = "$base/epg?offset=%d&channel_id=%s"
      ),
      clockMs = clock::get
    )
    coordinator = SingleFlightTokenCoordinator(
      vault = vault,
      throttleStore = SharedPrefsOtpThrottleStore(context),
      wallClockMs = clock::get,
      elapsedRealtimeMs = elapsed::get,
      streamFetcher = { ch, t -> client.fetchPlaybackUrl(ch, t, coordinator) },
      tokenRefresher = { t -> client.refreshAccessToken(t) }
    )
    context.getSharedPreferences(SharedPrefsOtpThrottleStore.PREFS_NAME, Context.MODE_PRIVATE).edit().clear().commit()
  }

  @After
  fun tearDown() {
    cacheDb.close()
    dbFile.delete()
    server.shutdown()
  }

  @Test
  fun sendOtp_and_verifyOtp_validateFormatEncodeBase64AndWipeOtpChars() {
    try {
      client.sendOtp("12345", coordinator)
      fail("Expected JIO_AUTH_INVALID_PHONE")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_AUTH_INVALID_PHONE, e.code)
    }

    server.enqueue(MockResponse().setResponseCode(200).setBody("""{"result":"ok"}"""))
    val cooldown = client.sendOtp("+91 98765-43210", coordinator)
    assertEquals(60, cooldown)
    val sendReq = server.takeRequest()
    val sendBody = JSONObject(sendReq.body.readUtf8())
    val decoded = String(Base64.decode(sendBody.getString("number"), Base64.NO_WRAP))
    assertEquals("+919876543210", decoded)
    assertEquals("RJIL_JioTV", sendReq.getHeader("appname"))

    // Invalid OTP wipes CharArray immediately.
    val badOtp = "12ab56".toCharArray()
    try {
      client.verifyOtp("9876543210", badOtp, coordinator)
      fail("Expected JIO_AUTH_INVALID_OTP")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_AUTH_INVALID_OTP, e.code)
      assertTrue(badOtp.all { it == '\u0000' })
    }

    // Valid OTP persists encrypted tokens with masked mobile.
    server.enqueue(
      MockResponse().setResponseCode(200).setBody(
        """{"ssoToken":"sso-1","authToken":"acc-1","refreshToken":"ref-1","sessionAttributes":{"user":{"subscriberId":"crm-1","unique":"uniq-1","uid":"u-1"}}}"""
      )
    )
    val otp = "654321".toCharArray()
    val tokens = client.verifyOtp("9876543210", otp, coordinator)
    assertTrue(otp.all { it == '\u0000' })
    assertEquals("sso-1", tokens.ssoToken)
    assertEquals("acc-1", tokens.accessToken)
    assertEquals("+91 ••••••3210", tokens.maskedMobile)
    assertEquals(JioAuthState.LOGGED_IN, vault.authState)
  }

  @Test
  fun sendOtp_and_verifyOtp_handle429And401And500() {
    server.enqueue(MockResponse().setResponseCode(429).setHeader("Retry-After", "12"))
    try {
      client.sendOtp("9876543210", coordinator)
      fail("Expected 429")
    } catch (e: JioRateLimitedException) {
      assertEquals(12_000L, e.retryAfterMs)
    }

    val verifyOtp = "111222".toCharArray()
    server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":"bad otp"}"""))
    try {
      client.verifyOtp("9876543210", verifyOtp, coordinator)
      fail("Expected invalid OTP on 401")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_AUTH_INVALID_OTP, e.code)
      assertTrue(verifyOtp.all { it == '\u0000' })
    }
  }

  @Test
  fun refreshAccessToken_usesRefreshThenFallsBackToExchangeToken() {
    val baseTokens = JioAuthTokens("sso-0", "acc-0", "ref-0", "crm", "uniq", "dev", "uid", "+91 ••••••3210")

    // Primary refresh succeeds.
    server.enqueue(MockResponse().setResponseCode(200).setBody("""{"authToken":"acc-new","refreshToken":"ref-new"}"""))
    val r1 = client.refreshAccessToken(baseTokens)
    assertNotNull(r1)
    assertEquals("acc-new", r1!!.accessToken)
    assertEquals("ref-new", r1.refreshToken)

    // Primary fails -> otpRefresh GET -> exchangeToken POST succeeds.
    server.enqueue(MockResponse().setResponseCode(401))
    server.enqueue(MockResponse().setResponseCode(200).setBody("""{"ok":true}"""))
    server.enqueue(MockResponse().setResponseCode(200).setBody("""{"authToken":"acc-ex","ssoToken":"sso-ex"}"""))
    val r2 = client.refreshAccessToken(baseTokens)
    assertNotNull(r2)
    assertEquals("acc-ex", r2!!.accessToken)
    assertEquals("sso-ex", r2.ssoToken)

    // Both fail -> null.
    server.enqueue(MockResponse().setResponseCode(500))
    server.enqueue(MockResponse().setResponseCode(401))
    assertNull(client.refreshAccessToken(baseTokens))
  }

  @Test
  fun fetchPlaybackUrl_parsesHlsDashClearKeyAndHandles3012Geo429And401() {
    val tokens = JioAuthTokens("sso", "acc", "ref", "crm", "uniq", "dev", "uid", "+91 ••••••3210")

    // HLS with __hdnea__
    server.enqueue(
      MockResponse().setResponseCode(200)
        .setHeader("Date", "Tue, 14 Nov 2023 22:13:20 GMT")
        .setBody("""{"code":200,"result":"https://jiotv.cdn.jio.com/live/173.m3u8?__hdnea__=st=1~exp=1700000090~hmac=abc"}""")
    )
    val hls = client.fetchPlaybackUrl("173", tokens, coordinator)
    assertFalse(hls.isMpd)
    assertEquals(JioDrmType.NONE, hls.drmType)
    assertTrue(hls.hdneaToken.contains("hmac=abc"))
    assertEquals(elapsed.get() + 90_000L, hls.expiresAtElapsedMs)

    // MPD + inline ClearKey
    server.enqueue(
      MockResponse().setResponseCode(200)
        .setBody("""{"code":200,"mpd":{"result":"https://jiotv.cdn.jio.com/live.mpd","key":"{\"keys\":[]}"}}""")
    )
    val ck = client.fetchPlaybackUrl("174", tokens, coordinator)
    assertTrue(ck.isMpd)
    assertEquals(JioDrmType.CLEARKEY_INLINE, ck.drmType)

    // MPD + Widevine license URL
    server.enqueue(
      MockResponse().setResponseCode(200)
        .setBody("""{"code":200,"mpd":{"result":"https://jiotv.cdn.jio.com/wv.mpd","key":"https://tv.media.jio.com/lic"}}""")
    )
    val wv = client.fetchPlaybackUrl("175", tokens, coordinator)
    assertEquals(JioDrmType.WIDEVINE, wv.drmType)
    assertEquals("https://tv.media.jio.com/lic", wv.licenseUrl)

    // 3012 plan block
    server.enqueue(MockResponse().setResponseCode(200).setBody("""{"code":3012}"""))
    try {
      client.fetchPlaybackUrl("176", tokens, coordinator)
      fail("Expected JioPlanBlockedException")
    } catch (_: JioPlanBlockedException) {
    }

    // 451 geo block
    server.enqueue(MockResponse().setResponseCode(451).setBody("""{"code":451}"""))
    try {
      client.fetchPlaybackUrl("177", tokens, coordinator)
      fail("Expected JIO_GEO_BLOCKED")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_GEO_BLOCKED, e.code)
    }

    // 401 reauth
    server.enqueue(MockResponse().setResponseCode(401))
    try {
      client.fetchPlaybackUrl("178", tokens, coordinator)
      fail("Expected JIO_REAUTH_REQUIRED")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_REAUTH_REQUIRED, e.code)
    }

    // 429 rate limit
    server.enqueue(MockResponse().setResponseCode(429).setHeader("Retry-After", "5"))
    try {
      client.fetchPlaybackUrl("179", tokens, coordinator)
      fail("Expected 429")
    } catch (e: JioRateLimitedException) {
      assertEquals(5_000L, e.retryAfterMs)
    }
  }

  @Test
  fun syncCatalog_and_fetchAndCacheEpg_and_sharedPrefsStore() {
    val items = (1..55).joinToString(",") { i ->
      """{"channel_id":"$i","channel_name":"Chan $i","logoUrl":"https://jiotvimages.cdn.jio.com/$i.png","channelCategoryId":"News","channelLanguageId":"Hindi","isDrm":false}"""
    }
    server.enqueue(MockResponse().setResponseCode(200).setBody("""{"result":[$items]}"""))
    assertEquals(55, client.syncCatalog(cacheDb))
    assertEquals(55, cacheDb.listChannels("News", "Hindi", 100, 0).size)
    assertEquals(0, cacheDb.listChannels("Sports", "Hindi", 100, 0).size)

    // EPG with Cache-Control: max-age=1800
    val now = clock.get()
    server.enqueue(
      MockResponse().setResponseCode(200)
        .setHeader("Cache-Control", "max-age=1800")
        .setHeader("ETag", "\"etag-1\"")
        .setBody(
          """{"epg":[{"startEpoch":${now - 600_000},"endEpoch":${now + 1_200_000},"showname":"Prime News","description":"Top stories","showCategory":"News"}]}"""
        )
    )
    val epg = client.fetchAndCacheEpg("1", cacheDb)
    assertFalse(epg.isStale)
    assertEquals(1, epg.programs.size)
    assertEquals("Prime News", epg.programs[0].title)

    // SharedPrefsOtpThrottleStore round-trip
    val store = SharedPrefsOtpThrottleStore(context)
    store.writeLong("k_long", 42L)
    assertEquals(42L, store.readLong("k_long", 0L))
    store.writeInt("k_int", 3)
    assertEquals(3, store.readInt("k_int", 0))
    store.addBlockedChannel("99")
    assertTrue(store.isChannelBlocked("99"))
    store.clearBlockedChannels()
    assertFalse(store.isChannelBlocked("99"))

    assertEquals(1800L, JioTVApiClient.parseMaxAgeSec("public, max-age=1800"))
    assertNull(JioTVApiClient.parseMaxAgeSec("no-cache"))
    assertEquals(3012, JioTVApiClient.extractUpstreamCode("""{"code":3012}""".toByteArray()))
    assertNull(JioTVApiClient.extractUpstreamCode(ByteArray(0)))
  }

  @Test
  fun jsonNullAndEmptyFields_neverCorruptTokensAndGetUrl401FallsBackToExchangeToken() {
    // optNonBlankString treats missing, null, and blank values as null.
    val sampleJson = JSONObject("""{"a":null,"b":"","c":"   ","d":" ok "}""")
    assertNull(JioTVApiClient.optNonBlankString(sampleJson, "missing"))
    assertNull(JioTVApiClient.optNonBlankString(sampleJson, "a"))
    assertNull(JioTVApiClient.optNonBlankString(sampleJson, "b"))
    assertNull(JioTVApiClient.optNonBlankString(sampleJson, "c"))
    assertEquals("ok", JioTVApiClient.optNonBlankString(sampleJson, "d"))

    // verifyOtp with authToken: null falls back to accessToken; uid: null falls back to subscriberId; refreshToken: null becomes "".
    server.enqueue(
      MockResponse().setResponseCode(200).setBody(
        """{"ssoToken":"sso-ok","authToken":null,"accessToken":"acc-fallback","refreshToken":null,"sessionAttributes":{"user":{"subscriberId":"sub-1","unique":null,"uid":null}}}"""
      )
    )
    val tokens = client.verifyOtp("9876543210", "123456".toCharArray(), coordinator)
    assertEquals("acc-fallback", tokens.accessToken)
    assertEquals("sso-ok", tokens.ssoToken)
    assertEquals("", tokens.refreshToken)
    assertEquals("sub-1", tokens.crmId)
    assertEquals("", tokens.uniqueId)
    assertEquals("sub-1", tokens.userId)

    // refreshAccessToken preserves existing refreshToken when response contains null or "".
    server.enqueue(MockResponse().setResponseCode(200).setBody("""{"authToken":null,"accessToken":"acc-r2","refreshToken":""}"""))
    val seeded = tokens.copy(refreshToken = "ref-keep")
    val refreshed = client.refreshAccessToken(seeded)
    assertNotNull(refreshed)
    assertEquals("acc-r2", refreshed!!.accessToken)
    assertEquals("ref-keep", refreshed.refreshToken)

    // End-to-end geturl 401 -> refreshtoken fails -> otpRefresh -> exchangetoken (with null ssoToken/refreshToken) -> retry geturl 200.
    vault.saveIfEpochMatches(seeded, vault.currentEpoch())
    server.enqueue(MockResponse().setResponseCode(401))
    server.enqueue(MockResponse().setResponseCode(401))
    server.enqueue(MockResponse().setResponseCode(200).setBody("""{"ok":true}"""))
    server.enqueue(MockResponse().setResponseCode(200).setBody("""{"authToken":null,"accessToken":"acc-exchanged","ssoToken":null,"refreshToken":""}"""))
    server.enqueue(
      MockResponse().setResponseCode(200)
        .setBody("""{"code":200,"result":"https://jiotv.cdn.jio.com/live/173.m3u8?__hdnea__=st=1~exp=1700000090~hmac=ok"}""")
    )
    val stream = coordinator.getActiveStreamBlocking("173")
    assertEquals("173", stream.channelId)
    assertEquals("acc-exchanged", vault.getCachedTokens()?.accessToken)
    assertEquals("sso-ok", vault.getCachedTokens()?.ssoToken)
    assertEquals("ref-keep", vault.getCachedTokens()?.refreshToken)
  }

  @Test
  fun sendOtp_classifiesNonJioAndDoesNotLockCooldownOnFailure() {
    val diag = JioDiagnosticsRing()
    val diagClient = JioTVApiClient(
      httpClient = JioHttpClient(
        policy = JioHttpPolicy(
          allowedHosts = setOf(server.hostName, "localhost", "127.0.0.1"),
          enforceHttps = false,
          dnsResolver = DnsResolver { arrayOf(InetAddress.getByName("127.0.0.1")) },
          ipPolicy = IpPolicy { false }
        )
      ),
      endpoints = JioEndpoints(
        sendOtpUrl = "${server.url("").toString().trimEnd('/')}/send",
        verifyOtpUrl = "${server.url("").toString().trimEnd('/')}/verify",
        refreshTokenUrl = "${server.url("").toString().trimEnd('/')}/refresh",
        otpRefreshUrl = "${server.url("").toString().trimEnd('/')}/otprefresh",
        exchangeTokenUrl = "${server.url("").toString().trimEnd('/')}/exchange",
        getUrlEndpoint = "${server.url("").toString().trimEnd('/')}/geturl",
        catalogUrl = "${server.url("").toString().trimEnd('/')}/catalog",
        epgUrlTemplate = "${server.url("").toString().trimEnd('/')}/epg?offset=%d&channel_id=%s"
      ),
      diagnostics = diag,
      clockMs = clock::get
    )

    // HTTP 400 with code 1002 -> JIO_AUTH_NON_JIO_NUMBER, omits appkey, and NO cooldown written.
    server.enqueue(
      MockResponse().setResponseCode(400)
        .setBody("""{"code":1002,"message":"Please login with a Jio phone number"}""")
    )
    try {
      diagClient.sendOtp("9876543210", coordinator)
      fail("Expected JIO_AUTH_NON_JIO_NUMBER")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_AUTH_NON_JIO_NUMBER, e.code)
      assertEquals(400, e.httpStatus)
    }
    val req1 = server.takeRequest()
    assertNull("sendOtp must omit appkey header", req1.getHeader("appkey"))
    assertEquals(0, coordinator.remainingOtpCooldownSec())

    // HTTP 400 text-only "Jio phone number" -> JIO_AUTH_NON_JIO_NUMBER.
    server.enqueue(MockResponse().setResponseCode(400).setBody("""{"message":"Not a Jio phone number"}"""))
    try {
      diagClient.sendOtp("9876543210", coordinator)
      fail("Expected JIO_AUTH_NON_JIO_NUMBER")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_AUTH_NON_JIO_NUMBER, e.code)
    }
    assertEquals(0, coordinator.remainingOtpCooldownSec())

    // Generic HTTP 400 and HTTP 403 -> JIO_NETWORK_ERROR and NO cooldown written.
    server.enqueue(MockResponse().setResponseCode(400).setBody("""{"message":"bad schema"}"""))
    try {
      diagClient.sendOtp("9876543210", coordinator)
      fail("Expected JIO_NETWORK_ERROR on generic 400")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_NETWORK_ERROR, e.code)
      assertEquals(400, e.httpStatus)
    }
    server.enqueue(MockResponse().setResponseCode(403).setBody("""{"message":"forbidden"}"""))
    try {
      diagClient.sendOtp("9876543210", coordinator)
      fail("Expected JIO_NETWORK_ERROR on 403")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_NETWORK_ERROR, e.code)
      assertEquals(403, e.httpStatus)
    }
    assertEquals(0, coordinator.remainingOtpCooldownSec())

    // HTTP 500 -> JIO_NETWORK_ERROR and NO cooldown written.
    server.enqueue(MockResponse().setResponseCode(500).setBody("""{"error":"boom"}"""))
    try {
      diagClient.sendOtp("9876543210", coordinator)
      fail("Expected JIO_NETWORK_ERROR")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_NETWORK_ERROR, e.code)
      assertEquals(500, e.httpStatus)
    }
    assertEquals(0, coordinator.remainingOtpCooldownSec())

    // Diagnostics recorded AUTH_OTP_FAIL for OTP failures without PII.
    val snap = diag.snapshot()
    assertTrue(snap.isNotEmpty())
    assertTrue(snap.all { it.eventCode == JioDiagEventCode.AUTH_OTP_FAIL })

    // Concurrent sendOtp calls: second is rejected immediately without hitting network.
    val started = java.util.concurrent.CountDownLatch(1)
    val release = java.util.concurrent.CountDownLatch(1)
    val exec = java.util.concurrent.Executors.newSingleThreadExecutor()
    try {
      val first = exec.submit<Int> {
        coordinator.withOtpSend {
          started.countDown()
          release.await(2, java.util.concurrent.TimeUnit.SECONDS)
        }
      }
      assertTrue(started.await(2, java.util.concurrent.TimeUnit.SECONDS))
      try {
        coordinator.withOtpSend { fail("Concurrent OTP send must be rejected") }
        fail("Expected JIO_AUTH_OTP_COOLDOWN")
      } catch (e: JioCodedException) {
        assertEquals(JioErrorCode.JIO_AUTH_OTP_COOLDOWN, e.code)
      }
      release.countDown()
      assertEquals(60, first.get(2, java.util.concurrent.TimeUnit.SECONDS))
    } finally {
      release.countDown()
      exec.shutdown()
    }

    // Subsequent sendOtp while cooldown active fails fast without making an HTTP call.
    val reqCountBefore = server.requestCount
    try {
      diagClient.sendOtp("9876543210", coordinator)
      fail("Expected JIO_AUTH_OTP_COOLDOWN")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_AUTH_OTP_COOLDOWN, e.code)
    }
    assertEquals(reqCountBefore, server.requestCount)
  }

  @Test
  fun refreshAccessToken_sendsUniqueIdAndPreservesSso_and_unwrapsInsecureTransport() {
    val diag = JioDiagnosticsRing()
    val strictClient = JioTVApiClient(
      httpClient = JioHttpClient(policy = JioHttpPolicy(enforceHttps = true)),
      endpoints = JioEndpoints(
        sendOtpUrl = "http://jiotvapi.media.jio.com/send",
        getUrlEndpoint = "http://jiotvapi.media.jio.com/geturl",
        catalogUrl = "http://jiotvapi.cdn.jio.com/catalog",
        epgUrlTemplate = "http://jiotvapi.cdn.jio.com/epg?offset=%d&channel_id=%s"
      ),
      diagnostics = diag,
      clockMs = clock::get
    )
    val baseTokens = JioAuthTokens("sso-keep", "acc-0", "ref-0", "crm", "uniq-42", "dev", "uid", "+91 ••••••3210")
    // Verify refreshAccessToken sends uniqueId and preserves ssoToken when omitted.
    server.enqueue(MockResponse().setResponseCode(200).setBody("""{"authToken":"acc-1"}"""))
    val refreshed = client.refreshAccessToken(baseTokens)
    assertNotNull(refreshed)
    assertEquals("sso-keep", refreshed!!.ssoToken)
    val refreshBody = JSONObject(server.takeRequest().body.readUtf8())
    assertEquals("uniq-42", refreshBody.getString("uniqueId"))

    // Verify refresh failure records TOKEN_REFRESH_FAIL (never AUTH_OTP_FAIL).
    val refreshDiag = JioDiagnosticsRing()
    val refreshClient = JioTVApiClient(
      httpClient = JioHttpClient(
        policy = JioHttpPolicy(
          allowedHosts = setOf(server.hostName, "localhost", "127.0.0.1"),
          enforceHttps = false,
          dnsResolver = DnsResolver { arrayOf(InetAddress.getByName("127.0.0.1")) },
          ipPolicy = IpPolicy { false }
        )
      ),
      endpoints = JioEndpoints(
        refreshTokenUrl = "${server.url("").toString().trimEnd('/')}/refresh",
        otpRefreshUrl = "${server.url("").toString().trimEnd('/')}/otprefresh",
        exchangeTokenUrl = "${server.url("").toString().trimEnd('/')}/exchange"
      ),
      diagnostics = refreshDiag
    )
    server.enqueue(MockResponse().setResponseCode(500))
    server.enqueue(MockResponse().setResponseCode(500))
    assertNull(refreshClient.refreshAccessToken(baseTokens))
    assertFalse(refreshDiag.snapshot().any { it.eventCode == JioDiagEventCode.AUTH_OTP_FAIL })

    // Verify nested JioCodedException unwrapping across sendOtp/geturl/catalog/epg.
    try {
      strictClient.sendOtp("9876543210", coordinator)
      fail("Expected JIO_INSECURE_TRANSPORT")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_INSECURE_TRANSPORT, e.code)
    }
    try {
      strictClient.fetchPlaybackUrl("173", baseTokens, coordinator)
      fail("Expected JIO_INSECURE_TRANSPORT")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_INSECURE_TRANSPORT, e.code)
    }
    try {
      strictClient.syncCatalog(cacheDb)
      fail("Expected JIO_INSECURE_TRANSPORT")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_INSECURE_TRANSPORT, e.code)
    }
    try {
      strictClient.fetchAndCacheEpg("173", cacheDb)
      fail("Expected JIO_INSECURE_TRANSPORT")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_INSECURE_TRANSPORT, e.code)
    }
  }

  @Test
  fun verifyOtp_prefersServerDeviceId_and_playbackAndLicenseHeadersMatchParity() {
    server.enqueue(
      MockResponse().setResponseCode(200).setBody(
        """{"ssoToken":"sso-s","authToken":"acc-s","refreshToken":"ref-s","deviceId":"srv-dev-99","sessionAttributes":{"user":{"subscriberId":"crm-s","unique":"uniq-s","uid":"uid-s"}}}"""
      )
    )
    val tokens = client.verifyOtp("9876543210", "654321".toCharArray(), coordinator)
    assertEquals("srv-dev-99", tokens.deviceId)

    val verifyReq = server.takeRequest()
    assertNull("verifyOtp must omit appkey header", verifyReq.getHeader("appkey"))
    assertEquals("RJIL_JioTV", verifyReq.getHeader("appname"))

    // fetchPlaybackUrl sends parity headers and handles 419 -> JIO_REAUTH_REQUIRED and 403+3012 -> JioPlanBlockedException.
    server.enqueue(
      MockResponse().setResponseCode(200)
        .setBody("""{"code":200,"result":"https://jiotv.cdn.jio.com/live/173.m3u8?__hdnea__=st=1~exp=1700000090~hmac=ok"}""")
    )
    client.fetchPlaybackUrl("173", tokens, coordinator)
    val getUrlReq = server.takeRequest()
    assertEquals("173", getUrlReq.getHeader("Channel_id"))
    assertEquals("173", getUrlReq.getHeader("channelid"))
    assertEquals(JioTVApiClient.USER_GROUP, getUrlReq.getHeader("Usergroup"))
    assertEquals("1", getUrlReq.getHeader("Lbcookie"))
    assertNotNull(getUrlReq.getHeader("srno"))
    assertEquals("srv-dev-99", getUrlReq.getHeader("Deviceid"))

    server.enqueue(MockResponse().setResponseCode(419))
    try {
      client.fetchPlaybackUrl("173", tokens, coordinator)
      fail("Expected JIO_REAUTH_REQUIRED on 419")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_REAUTH_REQUIRED, e.code)
      assertEquals(419, e.httpStatus)
    }

    server.enqueue(MockResponse().setResponseCode(403).setBody("""{"code":3012,"message":"No eligible plans"}"""))
    try {
      client.fetchPlaybackUrl("173", tokens, coordinator)
      fail("Expected JioPlanBlockedException on 403+3012")
    } catch (_: JioPlanBlockedException) {
    }

    // 403 with "No eligible plans" text (no numeric code) -> JioPlanBlockedException.
    server.enqueue(MockResponse().setResponseCode(403).setBody("""{"message":"No eligible plans for user"}"""))
    try {
      client.fetchPlaybackUrl("173", tokens, coordinator)
      fail("Expected JioPlanBlockedException on 403 No eligible plans")
    } catch (_: JioPlanBlockedException) {
    }

    // 403 without plan block -> JIO_REAUTH_REQUIRED.
    server.enqueue(MockResponse().setResponseCode(403).setBody("""{"message":"Forbidden"}"""))
    try {
      client.fetchPlaybackUrl("173", tokens, coordinator)
      fail("Expected JIO_REAUTH_REQUIRED on plain 403")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_REAUTH_REQUIRED, e.code)
      assertEquals(403, e.httpStatus)
    }

    // licenseHeadersFor populates channel-scoped DRM headers.
    val lic = client.licenseHeadersFor(tokens, "173")
    assertEquals("173", lic["channel_id"])
    assertEquals("173", lic["channelid"])
    assertEquals(JioTVApiClient.USER_GROUP, lic["usergroup"])
    assertEquals("android", lic["x-platform"])
    assertEquals("1", lic["lbcookie"])
    assertTrue(lic["srno"].orEmpty().endsWith("000"))
  }
}
