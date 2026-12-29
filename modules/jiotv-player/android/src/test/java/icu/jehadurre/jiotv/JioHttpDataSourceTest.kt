package icu.jehadurre.jiotv

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.TransferListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayInputStream
import java.net.Inet6Address
import java.net.InetAddress
import java.net.URI
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@UnstableApi
class JioHttpDataSourceTest {
  private lateinit var originServer: MockWebServer
  private lateinit var cdnServer: MockWebServer

  @Before
  fun setUp() {
    originServer = MockWebServer().also { it.start() }
    cdnServer = MockWebServer().also { it.start() }
  }

  @After
  fun tearDown() {
    originServer.shutdown()
    cdnServer.shutdown()
  }

  private fun localPolicy(
    allowedHosts: Set<String> = setOf(originServer.hostName, cdnServer.hostName, "localhost", "127.0.0.1"),
    maxRedirects: Int = 5,
    totalBudgetMs: Long = 5_000L,
    maxResponseBytes: Long = JioHttpPolicy.MAX_MEDIA_BYTES,
    enforceHttps: Boolean = false,
    allowCrossHostGetWithStripping: Boolean = true,
    rejectCrossHostPost: Boolean = true
  ) = JioHttpPolicy(
    allowedHosts = allowedHosts,
    allowCrossHostGetWithStripping = allowCrossHostGetWithStripping,
    rejectCrossHostPost = rejectCrossHostPost,
    maxRedirects = maxRedirects,
    totalBudgetMs = totalBudgetMs,
    maxResponseBytes = maxResponseBytes,
    enforceHttps = enforceHttps,
    dnsResolver = DnsResolver { arrayOf(InetAddress.getByName("127.0.0.1")) },
    ipPolicy = IpPolicy { false }
  )

  @Test
  fun defaultIpPolicy_blocksFullSsrfMatrixAndAllowsPublicIp() {
    val blocked = listOf(
      "0.0.0.0",
      "127.0.0.1",
      "10.0.0.1",
      "10.255.255.254",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.1",
      "100.64.0.1",
      "100.127.255.254",
      "224.0.0.1",
      "240.0.0.1",
      "::1",
      "::",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "fec0::1",
      "ff02::1",
      "64:ff9b::10.0.0.1",
      "64:ff9b:1::10.0.0.1",
      "2002::1",
      "2001:db8::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254"
    )
    for (ip in blocked) {
      val addr = InetAddress.getByName(ip)
      assertTrue("Expected blocked: $ip", DefaultIpPolicy.isDisallowed(addr))
    }

    // Scoped IPv6 address must be rejected even if prefix looks public.
    val scoped = Inet6Address.getByAddress(
      "2606:4700:4700::1111",
      InetAddress.getByName("2606:4700:4700::1111").address,
      1
    )
    assertTrue("Expected scoped IPv6 blocked", DefaultIpPolicy.isDisallowed(scoped))

    val allowed = listOf("1.1.1.1", "8.8.8.8", "100.63.255.255", "100.128.0.1", "172.15.255.255", "172.32.0.1", "2606:4700:4700::1111")
    for (ip in allowed) {
      val addr = InetAddress.getByName(ip)
      assertFalse("Expected allowed: $ip", DefaultIpPolicy.isDisallowed(addr))
    }
  }

  @Test
  fun validateUri_rejectsHttpUserinfoNon443TrailingDotScopeIdAndBadDns() {
    val strictPolicy = JioHttpPolicy(
      dnsResolver = DnsResolver { arrayOf(InetAddress.getByName("8.8.8.8")) },
      ipPolicy = IpPolicy { DefaultIpPolicy.isDisallowed(it) }
    )

    assertEquals("jiotv.data.cdn.jio.com", JioUrlSecurity.validateUri(URI("https://jiotv.data.cdn.jio.com/live.m3u8"), strictPolicy))
    assertEquals("jiotv.data.cdn.jio.com", JioUrlSecurity.validateUri(URI("https://jiotv.data.cdn.jio.com:443/live.m3u8"), strictPolicy))

    val rejected = listOf(
      "http://jiotv.data.cdn.jio.com/live.m3u8",
      "ftp://jiotv.data.cdn.jio.com/live.m3u8",
      "https://user:pass@jiotv.data.cdn.jio.com/live.m3u8",
      "https://jiotv.data.cdn.jio.com:8443/live.m3u8",
      "https://jiotv.data.cdn.jio.com./live.m3u8",
      "https://[fe80::1%25eth0]/live.m3u8"
    )
    for (raw in rejected) {
      try {
        JioUrlSecurity.validateUri(URI(raw), strictPolicy)
        fail("Expected rejection for $raw")
      } catch (e: JioCodedException) {
        assertEquals(JioErrorCode.JIO_INSECURE_TRANSPORT, e.code)
      }
    }

    val emptyDnsPolicy = JioHttpPolicy(dnsResolver = DnsResolver { emptyArray() })
    try {
      JioUrlSecurity.validateUri(URI("https://jiotv.data.cdn.jio.com/live.m3u8"), emptyDnsPolicy)
      fail("Expected JIO_NETWORK_ERROR on empty DNS")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_NETWORK_ERROR, e.code)
    }

    val throwingDnsPolicy = JioHttpPolicy(dnsResolver = DnsResolver { throw java.net.UnknownHostException("nx") })
    try {
      JioUrlSecurity.validateUri(URI("https://jiotv.data.cdn.jio.com/live.m3u8"), throwingDnsPolicy)
      fail("Expected JIO_NETWORK_ERROR on DNS failure")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_NETWORK_ERROR, e.code)
    }

    val ssrfPolicy = JioHttpPolicy(dnsResolver = DnsResolver { arrayOf(InetAddress.getByName("127.0.0.1")) })
    try {
      JioUrlSecurity.validateUri(URI("https://jiotv.data.cdn.jio.com/live.m3u8"), ssrfPolicy)
      fail("Expected JIO_INSECURE_TRANSPORT on SSRF IP")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_INSECURE_TRANSPORT, e.code)
    }
  }

  @Test
  fun urlHelpers_stripHeadersQueryParamsReplaceAndMergeCookies() {
    val cleanedUri = JioUrlSecurity.stripSensitiveQueryParams(
      URI("https://cdn.example.com/a.ts?__hdnea__=secret&hdnea=old&hdnts=t&keep=1")
    )
    assertEquals("keep=1", cleanedUri.rawQuery)

    val encodedUri = JioUrlSecurity.stripSensitiveQueryParams(
      URI("https://cdn.example.com/dir%20name/a.ts?__hdnea__=secret&sig=a%2Fb%20c&keep=1#frag%20id")
    )
    assertEquals(
      "https://cdn.example.com/dir%20name/a.ts?sig=a%2Fb%20c&keep=1#frag%20id",
      encodedUri.toString()
    )
    assertEquals("sig=a%2Fb%20c&keep=1", encodedUri.rawQuery)
    assertEquals("/dir%20name/a.ts", encodedUri.rawPath)
    assertEquals("frag%20id", encodedUri.rawFragment)

    val allStripped = JioUrlSecurity.stripSensitiveQueryParams(
      URI("https://cdn.example.com/a.ts?__hdnea__=secret")
    )
    assertNull(allStripped.rawQuery)

    val cleanedHeaders = JioUrlSecurity.stripSensitiveHeaders(
      mapOf(
        "Cookie" to "a=b",
        "Authorization" to "Bearer x",
        "ssoToken" to "tok",
        "accesstoken" to "acc",
        "crmid" to "1",
        "User-Agent" to "okhttp/4.12.0",
        "Range" to "bytes=0-10"
      )
    )
    assertEquals(setOf("User-Agent", "Range"), cleanedHeaders.keys)

    val replaced = JioUrlSecurity.replaceQueryParam(
      "https://cdn.jio.com/a.m3u8?__hdnea__=old&foo=bar#frag",
      "__hdnea__",
      "newtok"
    )
    assertEquals("https://cdn.jio.com/a.m3u8?foo=bar&__hdnea__=newtok#frag", replaced)

    val merged = JioUrlSecurity.mergeCookieValue("other=1; __hdnea__=old", "__hdnea__", "newtok")
    assertEquals("other=1; __hdnea__=newtok", merged)
  }

  @Test
  fun open_getWithRangeAndTransferCallbacks() {
    originServer.enqueue(
      MockResponse()
        .setResponseCode(206)
        .setHeader("Date", "Mon, 28 Dec 2026 12:00:00 GMT")
        .setBody("hello-world")
    )
    val initCount = AtomicInteger(0)
    val startCount = AtomicInteger(0)
    val bytesCount = AtomicLong(0)
    val endCount = AtomicInteger(0)

    val ds = JioHttpDataSource(localPolicy())
    ds.addTransferListener(object : TransferListener {
      override fun onTransferInitializing(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean) {
        initCount.incrementAndGet()
      }
      override fun onTransferStart(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean) {
        startCount.incrementAndGet()
      }
      override fun onBytesTransferred(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean, bytesTransferred: Int) {
        bytesCount.addAndGet(bytesTransferred.toLong())
      }
      override fun onTransferEnd(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean) {
        endCount.incrementAndGet()
      }
    })
    ds.setRequestProperty("X-Test", "1")
    ds.clearRequestProperty("X-Test")
    ds.setRequestProperty("X-Keep", "yes")

    val spec = DataSpec.Builder()
      .setUri(Uri.parse(originServer.url("/seg.ts").toString()))
      .setPosition(5)
      .setLength(11)
      .build()
    val len = ds.open(spec)
    assertEquals(11L, len)
    assertEquals(206, ds.responseCode)
    val buf = ByteArray(32)
    val read = ds.read(buf, 0, buf.size)
    assertEquals(11, read)
    assertEquals("hello-world", String(buf, 0, read))
    assertEquals(C.RESULT_END_OF_INPUT, ds.read(buf, 0, buf.size))
    assertEquals(0, ds.read(buf, 0, 0))
    assertNotNull(ds.uri)
    ds.close()
    ds.clearAllRequestProperties()

    val recorded = originServer.takeRequest()
    assertEquals("bytes=5-15", recorded.getHeader("Range"))
    assertEquals("yes", recorded.getHeader("X-Keep"))
    assertNull(recorded.getHeader("X-Test"))
    assertEquals(1, initCount.get())
    assertEquals(1, startCount.get())
    assertEquals(11L, bytesCount.get())
    assertEquals(1, endCount.get())
  }

  @Test
  fun open_crossHostGetRedirectStripsSensitiveHeadersAndQueryParams() {
    val targetUrl = cdnServer.url("/media.m3u8?__hdnea__=secret&ok=1").toString()
      .replace(cdnServer.hostName, "127.0.0.1")
    originServer.enqueue(
      MockResponse()
        .setResponseCode(302)
        .setHeader("Location", targetUrl)
    )
    cdnServer.enqueue(MockResponse().setResponseCode(200).setBody("#EXTM3U"))

    val startUrl = originServer.url("/start.m3u8").toString().replace(originServer.hostName, "localhost")
    val ds = JioHttpDataSource(localPolicy(allowedHosts = setOf("localhost")))
    val spec = DataSpec.Builder()
      .setUri(Uri.parse(startUrl))
      .setHttpRequestHeaders(
        mapOf(
          "Cookie" to "__hdnea__=secret",
          "Authorization" to "Bearer secret",
          "ssoToken" to "sso",
          "X-Safe" to "ok"
        )
      )
      .build()
    ds.open(spec)
    val buf = ByteArray(32)
    val n = ds.read(buf, 0, buf.size)
    assertEquals("#EXTM3U", String(buf, 0, n))
    ds.close()

    val originReq = originServer.takeRequest()
    assertEquals("Bearer secret", originReq.getHeader("Authorization"))

    val cdnReq = cdnServer.takeRequest()
    assertNull(cdnReq.getHeader("Cookie"))
    assertNull(cdnReq.getHeader("Authorization"))
    assertNull(cdnReq.getHeader("ssoToken"))
    assertEquals("ok", cdnReq.getHeader("X-Safe"))
    assertEquals("/media.m3u8?ok=1", cdnReq.path)
  }

  @Test
  fun open_nonAllowlistedHop0GetStripsWhenAllowedAndFailsClosedOtherwise() {
    // Hop == 0 GET to non-allowlisted host strips sensitive headers & query params when allowed.
    cdnServer.enqueue(MockResponse().setResponseCode(200).setBody("stripped-ok"))
    val directUrl = cdnServer.url("/seg%201.ts?__hdnea__=secret&hdnea=old&hdnts=t&sig=a%2Fb%20c").toString()
      .replace(cdnServer.hostName, "127.0.0.1")
    val dsAllowed = JioHttpDataSource(
      localPolicy(allowedHosts = setOf("only.jio.com"), allowCrossHostGetWithStripping = true)
    )
    dsAllowed.open(
      DataSpec.Builder()
        .setUri(Uri.parse(directUrl))
        .setHttpRequestHeaders(
          mapOf(
            "Cookie" to "__hdnea__=secret",
            "Authorization" to "Bearer secret",
            "ssoToken" to "sso",
            "X-Safe" to "kept"
          )
        )
        .build()
    )
    val buf = ByteArray(32)
    val read = dsAllowed.read(buf, 0, buf.size)
    assertEquals("stripped-ok", String(buf, 0, read))
    dsAllowed.close()

    val directReq = cdnServer.takeRequest()
    assertNull(directReq.getHeader("Cookie"))
    assertNull(directReq.getHeader("Authorization"))
    assertNull(directReq.getHeader("ssoToken"))
    assertEquals("kept", directReq.getHeader("X-Safe"))
    assertEquals("/seg%201.ts?sig=a%2Fb%20c", directReq.path)
    val countAfterAllowed = cdnServer.requestCount
    assertEquals(1, countAfterAllowed)

    // Hop == 0 GET to non-allowlisted host fails closed when allowCrossHostGetWithStripping == false.
    val dsClosed = JioHttpDataSource(
      localPolicy(allowedHosts = setOf("only.jio.com"), allowCrossHostGetWithStripping = false)
    )
    try {
      dsClosed.open(
        DataSpec.Builder()
          .setUri(Uri.parse(directUrl))
          .setHttpRequestHeaders(mapOf("Authorization" to "Bearer secret"))
          .build()
      )
      fail("Expected JIO_INSECURE_TRANSPORT on non-allowlisted hop 0 GET when stripping disabled")
    } catch (e: HttpDataSource.HttpDataSourceException) {
      assertEquals(JioErrorCode.JIO_INSECURE_TRANSPORT, (e.cause as JioCodedException).code)
    }
    assertEquals(countAfterAllowed, cdnServer.requestCount)

    // Hop > 0 cross-host GET redirect fails closed when allowCrossHostGetWithStripping == false.
    val originUrl = originServer.url("/start.m3u8").toString().replace(originServer.hostName, "localhost")
    originServer.enqueue(
      MockResponse()
        .setResponseCode(302)
        .setHeader("Location", directUrl)
    )
    val dsRedirectClosed = JioHttpDataSource(
      localPolicy(allowedHosts = setOf("localhost"), allowCrossHostGetWithStripping = false)
    )
    try {
      dsRedirectClosed.open(
        DataSpec.Builder()
          .setUri(Uri.parse(originUrl))
          .setHttpRequestHeaders(mapOf("Authorization" to "Bearer secret"))
          .build()
      )
      fail("Expected JIO_INSECURE_TRANSPORT on cross-host GET redirect when stripping disabled")
    } catch (e: HttpDataSource.HttpDataSourceException) {
      assertEquals(JioErrorCode.JIO_INSECURE_TRANSPORT, (e.cause as JioCodedException).code)
    }
    originServer.takeRequest()
    assertEquals(countAfterAllowed, cdnServer.requestCount)

    // Non-GET (HEAD) to non-allowlisted host fails closed even when GET stripping is enabled.
    val dsHeadClosed = JioHttpDataSource(
      localPolicy(allowedHosts = setOf("only.jio.com"), allowCrossHostGetWithStripping = true)
    )
    try {
      dsHeadClosed.open(
        DataSpec.Builder()
          .setUri(Uri.parse(directUrl))
          .setHttpMethod(DataSpec.HTTP_METHOD_HEAD)
          .build()
      )
      fail("Expected JIO_INSECURE_TRANSPORT on non-allowlisted HEAD")
    } catch (e: HttpDataSource.HttpDataSourceException) {
      assertEquals(JioErrorCode.JIO_INSECURE_TRANSPORT, (e.cause as JioCodedException).code)
    }
    assertEquals(countAfterAllowed, cdnServer.requestCount)
  }

  @Test
  fun open_relativeRedirectWorksAndMax5HopsEnforced() {
    originServer.enqueue(MockResponse().setResponseCode(302).setHeader("Location", "/step2"))
    originServer.enqueue(MockResponse().setResponseCode(200).setBody("ok"))
    val client = JioHttpClient(localPolicy())
    val resp = client.execute(originServer.url("/step1").toString())
    assertEquals(200, resp.code)
    assertEquals("ok", String(resp.body))

    repeat(6) {
      originServer.enqueue(MockResponse().setResponseCode(302).setHeader("Location", "/hop-$it"))
    }
    try {
      client.execute(originServer.url("/start").toString())
      fail("Expected redirect cap failure")
    } catch (e: HttpDataSource.HttpDataSourceException) {
      assertEquals(JioErrorCode.JIO_INSECURE_TRANSPORT, (e.cause as JioCodedException).code)
    }
  }

  @Test
  fun open_postRedirectsAndCrossHostPostHandledStrictly() {
    // 301/302/303 POST must be rejected.
    for (code in listOf(301, 302, 303)) {
      originServer.enqueue(
        MockResponse().setResponseCode(code).setHeader("Location", originServer.url("/next").toString())
      )
      try {
        JioHttpClient(localPolicy()).execute(
          url = originServer.url("/post").toString(),
          method = "POST",
          body = "payload".toByteArray()
        )
        fail("Expected POST $code rejection")
      } catch (e: HttpDataSource.HttpDataSourceException) {
        assertEquals(JioErrorCode.JIO_INSECURE_TRANSPORT, (e.cause as JioCodedException).code)
      }
      originServer.takeRequest()
    }

    // 307/308 same-host POST preserves method & body.
    for (code in listOf(307, 308)) {
      originServer.enqueue(
        MockResponse().setResponseCode(code).setHeader("Location", originServer.url("/final").toString())
      )
      originServer.enqueue(MockResponse().setResponseCode(200).setBody("done-$code"))
      val res = JioHttpClient(localPolicy()).execute(
        url = originServer.url("/post-$code").toString(),
        method = "POST",
        body = "body-$code".toByteArray()
      )
      assertEquals(200, res.code)
      assertEquals("done-$code", String(res.body))
      originServer.takeRequest()
      val finalReq = originServer.takeRequest()
      assertEquals("POST", finalReq.method)
      assertEquals("body-$code", finalReq.body.readUtf8())
    }

    // Cross-host POST must be rejected.
    val crossUrl = cdnServer.url("/lic").toString().replace(cdnServer.hostName, "127.0.0.1")
    try {
      JioHttpClient(localPolicy(allowedHosts = setOf("localhost"))).execute(
        url = crossUrl,
        method = "POST",
        body = "drm".toByteArray()
      )
      fail("Expected cross-host POST rejection")
    } catch (e: HttpDataSource.HttpDataSourceException) {
      assertEquals(JioErrorCode.JIO_INSECURE_TRANSPORT, (e.cause as JioCodedException).code)
    }
  }

  @Test
  fun open_httpsDowngradeAndBudgetAndInterruptAndBodyCap() {
    // Enforce HTTPS rejects http://
    val dsHttps = JioHttpDataSource(localPolicy(enforceHttps = true))
    try {
      dsHttps.open(DataSpec(Uri.parse(originServer.url("/x").toString())))
      fail("Expected HTTPS enforcement failure")
    } catch (e: HttpDataSource.HttpDataSourceException) {
      assertEquals(JioErrorCode.JIO_INSECURE_TRANSPORT, (e.cause as JioCodedException).code)
    }

    // Non-2xx returns InvalidResponseCodeException with captured responseMessage.
    originServer.enqueue(MockResponse().setResponseCode(403).setBody("denied"))
    try {
      JioHttpClient(localPolicy()).execute(originServer.url("/forbidden").toString())
      fail("Expected 403 exception")
    } catch (e: HttpDataSource.InvalidResponseCodeException) {
      assertEquals(403, e.responseCode)
      assertNotNull(e.responseMessage)
      assertArrayEquals("denied".toByteArray(), e.responseBody)
    }

    // Body size cap on Content-Length.
    originServer.enqueue(MockResponse().setResponseCode(200).setBody("0123456789ABCDEF"))
    try {
      JioHttpClient(localPolicy(maxResponseBytes = 8L)).execute(originServer.url("/big").toString())
      fail("Expected body cap failure")
    } catch (e: HttpDataSource.HttpDataSourceException) {
      assertEquals(JioErrorCode.JIO_PLAYBACK_ERROR, (e.cause as JioCodedException).code)
    }

    // readCapped enforces limit on streaming input.
    try {
      JioHttpDataSource.readCapped(ByteArrayInputStream(ByteArray(32)), 16L)
      fail("Expected readCapped failure")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_PLAYBACK_ERROR, e.code)
    }

    // Budget exceeded.
    val expiredDs = JioHttpDataSource(localPolicy(totalBudgetMs = 0L), clockNanos = { 10_000_000_000L })
    try {
      expiredDs.open(DataSpec(Uri.parse(originServer.url("/slow").toString())))
      fail("Expected budget failure")
    } catch (e: HttpDataSource.HttpDataSourceException) {
      assertTrue(e.message!!.contains("budget"))
    }

    // Interrupted flag respected.
    Thread.currentThread().interrupt()
    try {
      JioHttpDataSource(localPolicy()).open(DataSpec(Uri.parse(originServer.url("/int").toString())))
      fail("Expected interrupt failure")
    } catch (e: HttpDataSource.HttpDataSourceException) {
      assertTrue(e.message!!.contains("Interrupted"))
      assertTrue(Thread.interrupted()) // clear flag
    }
  }
}
