package icu.jehadurre.jiotv

import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.drm.ExoMediaDrm
import androidx.media3.exoplayer.drm.MediaDrmCallbackException
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.net.InetAddress
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@UnstableApi
class JioMediaDrmCallbackTest {
  private lateinit var licenseServer: MockWebServer
  private lateinit var provisioningServer: MockWebServer

  @Before
  fun setUp() {
    licenseServer = MockWebServer().also { it.start() }
    provisioningServer = MockWebServer().also { it.start() }
  }

  @After
  fun tearDown() {
    licenseServer.shutdown()
    provisioningServer.shutdown()
  }

  private fun localFactory(allowedHosts: Set<String>): HttpDataSource.Factory =
    JioHttpDataSource.Factory(
      policy = JioHttpPolicy(
        allowedHosts = allowedHosts,
        enforceHttps = false,
        maxResponseBytes = JioHttpPolicy.MAX_AUTH_DRM_BYTES,
        dnsResolver = DnsResolver { arrayOf(InetAddress.getByName("127.0.0.1")) },
        ipPolicy = IpPolicy { false }
      )
    )

  @Test
  fun executeProvisionRequest_sendsZeroJioHeadersNoRetryAndMatchesMedia3WireFormat() {
    provisioningServer.enqueue(MockResponse().setResponseCode(200).setBody("prov-cert"))
    val refreshCalls = AtomicInteger(0)

    val callback = JioMediaDrmCallback(
      licenseDataSourceFactory = localFactory(setOf(licenseServer.hostName)),
      provisioningDataSourceFactory = localFactory(setOf(provisioningServer.hostName)),
      defaultLicenseUrl = licenseServer.url("/license").toString(),
      authHeaderSnapshotProvider = {
        mapOf(
          "Authorization" to "Bearer SECRET_JWT",
          "ssoToken" to "SECRET_SSO",
          "Cookie" to "__hdnea__=SECRET",
          "crmid" to "99999"
        )
      },
      refreshAuthOnUnauthorized = {
        refreshCalls.incrementAndGet()
        true
      },
      provisioningAllowedHosts = setOf(provisioningServer.hostName),
      licenseAllowedHosts = setOf(licenseServer.hostName)
    )

    val baseProvUrl = provisioningServer.url("/certificateprovisioning/v1/devicecertificates/create?alt=json").toString()
    val req = ExoMediaDrm.ProvisionRequest("SIGNED_PAYLOAD".toByteArray(Charsets.UTF_8), baseProvUrl)
    val cert = callback.executeProvisionRequest(C.WIDEVINE_UUID, req)
    assertArrayEquals("prov-cert".toByteArray(Charsets.UTF_8), cert)

    val recorded = provisioningServer.takeRequest()
    assertEquals("POST", recorded.method)
    assertTrue(recorded.path!!.contains("signedRequest=SIGNED_PAYLOAD"))
    assertEquals(0L, recorded.bodySize)
    assertNull(recorded.getHeader("Authorization"))
    assertNull(recorded.getHeader("ssoToken"))
    assertNull(recorded.getHeader("Cookie"))
    assertNull(recorded.getHeader("crmid"))
    assertEquals(0, refreshCalls.get())

    // 401/403 on provisioning must NOT trigger JWT refresh retry.
    provisioningServer.enqueue(MockResponse().setResponseCode(401).setBody("unauth"))
    try {
      callback.executeProvisionRequest(C.WIDEVINE_UUID, req)
      fail("Expected MediaDrmCallbackException on 401")
    } catch (e: MediaDrmCallbackException) {
      assertEquals(401, (e.cause as HttpDataSource.InvalidResponseCodeException).responseCode)
      assertEquals(0, refreshCalls.get())
    }
  }

  @Test
  fun executeProvisionRequest_rejectsDisallowedHostAndBlankUrl() {
    val callback = JioMediaDrmCallback(
      licenseDataSourceFactory = localFactory(setOf("127.0.0.1")),
      provisioningDataSourceFactory = localFactory(setOf("www.googleapis.com")),
      authHeaderSnapshotProvider = { emptyMap() },
      refreshAuthOnUnauthorized = { false },
      provisioningAllowedHosts = setOf("www.googleapis.com"),
      licenseAllowedHosts = setOf("jio.com")
    )
    try {
      callback.executeProvisionRequest(
        C.WIDEVINE_UUID,
        ExoMediaDrm.ProvisionRequest("x".toByteArray(), "https://evil.example.com/prov")
      )
      fail("Expected host rejection")
    } catch (e: MediaDrmCallbackException) {
      assertEquals(JioErrorCode.JIO_INSECURE_TRANSPORT, (e.cause as JioCodedException).code)
    }

    try {
      callback.executeProvisionRequest(C.WIDEVINE_UUID, ExoMediaDrm.ProvisionRequest("x".toByteArray(), ""))
      fail("Expected blank URL rejection")
    } catch (_: MediaDrmCallbackException) {
    }
  }

  @Test
  fun executeKeyRequest_retriesOnceOn401WithFreshImmutableSnapshotAndIsThreadSafe() {
    val tokenVersion = AtomicInteger(1)
    val refreshCount = AtomicInteger(0)
    licenseServer.enqueue(MockResponse().setResponseCode(401).setBody("expired"))
    licenseServer.enqueue(MockResponse().setResponseCode(200).setBody("lic-ok"))

    val callback = JioMediaDrmCallback(
      licenseDataSourceFactory = localFactory(setOf(licenseServer.hostName)),
      provisioningDataSourceFactory = localFactory(setOf(provisioningServer.hostName)),
      defaultLicenseUrl = licenseServer.url("/license").toString(),
      authHeaderSnapshotProvider = {
        val v = tokenVersion.get()
        mapOf("accesstoken" to "tok-v$v", "Content-Type" to "text/plain")
      },
      refreshAuthOnUnauthorized = {
        refreshCount.incrementAndGet()
        tokenVersion.set(2)
        true
      },
      provisioningAllowedHosts = setOf(provisioningServer.hostName),
      licenseAllowedHosts = setOf(licenseServer.hostName)
    )

    val keyReq = ExoMediaDrm.KeyRequest("challenge".toByteArray(), licenseServer.url("/license").toString())
    val lic = callback.executeKeyRequest(C.WIDEVINE_UUID, keyReq)
    assertArrayEquals("lic-ok".toByteArray(), lic)
    assertEquals(1, refreshCount.get())

    val first = licenseServer.takeRequest()
    assertEquals("tok-v1", first.getHeader("accesstoken"))
    assertEquals("application/octet-stream", first.getHeader("Content-Type"))
    assertEquals("challenge", first.body.readUtf8())

    val second = licenseServer.takeRequest()
    assertEquals("tok-v2", second.getHeader("accesstoken"))

    // Concurrent calls must not clobber each other's headers.
    repeat(8) { licenseServer.enqueue(MockResponse().setResponseCode(200).setBody("ok")) }
    val pool = Executors.newFixedThreadPool(4)
    try {
      val tasks = (1..8).map { idx ->
        Callable {
          val clearKey = idx % 2 == 0
          val uuid = if (clearKey) C.CLEARKEY_UUID else C.WIDEVINE_UUID
          callback.executeKeyRequest(uuid, ExoMediaDrm.KeyRequest("c-$idx".toByteArray(), ""))
        }
      }
      val results = pool.invokeAll(tasks).map { String(it.get()) }
      assertTrue(results.all { it == "ok" })
    } finally {
      pool.shutdown()
    }
  }

  @Test
  fun executeKeyRequest_stopsAfterSingleRetryAndRejectsDisallowedHost() {
    val refreshCount = AtomicInteger(0)
    licenseServer.enqueue(MockResponse().setResponseCode(403).setBody("no"))
    licenseServer.enqueue(MockResponse().setResponseCode(403).setBody("still-no"))

    val callback = JioMediaDrmCallback(
      licenseDataSourceFactory = localFactory(setOf(licenseServer.hostName)),
      provisioningDataSourceFactory = localFactory(setOf(provisioningServer.hostName)),
      defaultLicenseUrl = licenseServer.url("/license").toString(),
      authHeaderSnapshotProvider = { mapOf("accesstoken" to "tok") },
      refreshAuthOnUnauthorized = {
        refreshCount.incrementAndGet()
        true
      },
      provisioningAllowedHosts = setOf(provisioningServer.hostName),
      licenseAllowedHosts = setOf(licenseServer.hostName)
    )
    try {
      callback.executeKeyRequest(C.WIDEVINE_UUID, ExoMediaDrm.KeyRequest("x".toByteArray(), ""))
      fail("Expected 403 after single retry")
    } catch (e: MediaDrmCallbackException) {
      assertEquals(403, (e.cause as HttpDataSource.InvalidResponseCodeException).responseCode)
      assertEquals(1, refreshCount.get())
    }

    try {
      callback.executeKeyRequest(C.WIDEVINE_UUID, ExoMediaDrm.KeyRequest("x".toByteArray(), "https://evil.example.com/lic"))
      fail("Expected disallowed license host rejection")
    } catch (e: MediaDrmCallbackException) {
      assertEquals(JioErrorCode.JIO_INSECURE_TRANSPORT, (e.cause as JioCodedException).code)
    }
  }
}
