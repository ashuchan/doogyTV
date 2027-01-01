package com.ashuchan.tvmemory

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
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
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.URI
import java.net.URL
import java.security.cert.Certificate
import javax.net.ssl.HttpsURLConnection

@RunWith(RobolectricTestRunner::class)
class SafeHttpFetcherTest {

  private lateinit var context: Context

  @Before
  fun setUp() {
    context = ApplicationProvider.getApplicationContext()
  }

  // --- 1. Host Normalization Tests ---

  @Test
  fun testHostNormalizationIPv6Brackets() {
    val uri1 = URI("https://[2001:db8::1]:8443/epg.xml")
    val host1 = SafeHttpFetcher.normalizeAndValidateHost(uri1)
    assertEquals("2001:db8::1", host1)

    val uri2 = URI("http://example.com/test")
    val host2 = SafeHttpFetcher.normalizeAndValidateHost(uri2)
    assertEquals("example.com", host2)

    val validAlphanumeric = listOf(
      "https://epg1.example.com/epg.xml" to "epg1.example.com",
      "http://tv2.com/test" to "tv2.com",
      "https://feed.s3.amazonaws.com/guide.xml.gz" to "feed.s3.amazonaws.com",
      "http://node1.my-epg.org:8080/epg" to "node1.my-epg.org"
    )
    for ((urlStr, expectedHost) in validAlphanumeric) {
      val uri = URI(urlStr)
      assertEquals("Expected valid host for $urlStr", expectedHost, SafeHttpFetcher.normalizeAndValidateHost(uri))
    }
  }

  @Test
  fun testHostNormalizationRejectsTrailingDot() {
    try {
      val uri = URI("http://example.com./feed")
      SafeHttpFetcher.normalizeAndValidateHost(uri)
      fail("Expected EpgCodedException for trailing dot")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_SSRF_BLOCKED, e.errorCode)
    }
  }

  @Test
  fun testHostNormalizationRejectsUserInfo() {
    try {
      val uri = URI("http://user:pass@example.com/feed")
      SafeHttpFetcher.normalizeAndValidateHost(uri)
      fail("Expected EpgCodedException for userinfo")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_SSRF_BLOCKED, e.errorCode)
    }
  }

  @Test
  fun testHostNormalizationRejectsNonCanonicalIPs() {
    val nonCanonical = listOf(
      "http://0177.0.0.1/test", // Octal
      "http://2130706433/test",  // Integer / Dword
      "http://0x7f000001/test",  // Hex without colon
      "http://127.1/test",       // Collapsed IPv4
      "http://192.168.01.1/test" // Leading zero octet
    )

    for (urlStr in nonCanonical) {
      try {
        val uri = URI(urlStr)
        SafeHttpFetcher.normalizeAndValidateHost(uri)
        fail("Expected EpgCodedException for non-canonical IP: $urlStr")
      } catch (e: EpgCodedException) {
        assertEquals(EpgErrorCode.EPG_SSRF_BLOCKED, e.errorCode)
      }
    }
  }

  // --- 2. IP Address Policy Tests (Byte-Level) ---

  @Test
  fun testIpAddressPolicyHardBlockedInAllModes() {
    val blockedIps = listOf(
      "0.0.0.0",
      "127.0.0.1",
      "127.255.255.254",
      "169.254.169.254",
      "169.254.1.1",
      "100.64.0.1",
      "100.127.255.254",
      "224.0.0.1",
      "240.0.0.1",
      "192.0.2.1",
      "198.51.100.1",
      "203.0.113.1",
      "::",
      "::1",
      "fe80::1",
      "fec0::1",
      "ff02::1",
      "2002:c0a8:101::1", // 6to4
      "2001:0000:4136:e378:8000:63bf:3fff:fdd2", // Teredo
      "2001:db8::1",      // Doc
      "64:ff9b::1",       // NAT64 well-known
      "64:ff9b:1::1"      // NAT64 local-use
    )

    for (ipStr in blockedIps) {
      val addr = InetAddress.getByName(ipStr)
      assertEquals("Expected $ipStr to be DISALLOWED in PUBLIC_ONLY",
        IpVerdict.DISALLOWED, IpAddressPolicy.evaluate(addr, IpPolicyMode.PUBLIC_ONLY))
      assertEquals("Expected $ipStr to be DISALLOWED in ALLOW_RFC1918_LAN",
        IpVerdict.DISALLOWED, IpAddressPolicy.evaluate(addr, IpPolicyMode.ALLOW_RFC1918_LAN))
    }
  }

  @Test
  fun testIpAddressPolicyPublicOnlyVsLanMode() {
    val rfc1918Ips = listOf(
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.1",
      "fc00::1",
      "fd12:3456:789a::1"
    )

    for (ipStr in rfc1918Ips) {
      val addr = InetAddress.getByName(ipStr)
      assertEquals("Expected $ipStr to be DISALLOWED in PUBLIC_ONLY",
        IpVerdict.DISALLOWED, IpAddressPolicy.evaluate(addr, IpPolicyMode.PUBLIC_ONLY))
      assertEquals("Expected $ipStr to be ALLOWED_LAN in ALLOW_RFC1918_LAN",
        IpVerdict.ALLOWED_LAN, IpAddressPolicy.evaluate(addr, IpPolicyMode.ALLOW_RFC1918_LAN))
    }

    val publicIps = listOf(
      "93.184.216.34",
      "8.8.8.8",
      "2606:2800:220:1:248:1893:25c8:1946"
    )

    for (ipStr in publicIps) {
      val addr = InetAddress.getByName(ipStr)
      assertEquals("Expected $ipStr to be ALLOWED_PUBLIC in PUBLIC_ONLY",
        IpVerdict.ALLOWED_PUBLIC, IpAddressPolicy.evaluate(addr, IpPolicyMode.PUBLIC_ONLY))
      assertEquals("Expected $ipStr to be ALLOWED_PUBLIC in ALLOW_RFC1918_LAN",
        IpVerdict.ALLOWED_PUBLIC, IpAddressPolicy.evaluate(addr, IpPolicyMode.ALLOW_RFC1918_LAN))
    }
  }

  // --- 3. DNS Resolution & Pinned Connection Tests ---

  @Test
  fun testFetchBlocksDisallowedIp() = runBlocking {
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ -> listOf(InetAddress.getByName("127.0.0.1")) }
    )

    try {
      fetcher.fetchStream(
        url = "http://example.com/epg.xml",
        maxCompressedBytes = 1024,
        maxDecompressedBytes = 4096
      ) { _: SafeHttpResponse -> fail("Should not be called") }
      fail("Expected EpgCodedException")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_SSRF_BLOCKED, e.errorCode)
    }
  }

  @Test
  fun testFetchBlocksMixedTierDns() = runBlocking {
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ ->
        listOf(
          InetAddress.getByName("93.184.216.34"),
          InetAddress.getByName("192.168.1.1")
        )
      }
    )

    try {
      fetcher.fetchStream(
        url = "http://example.com/epg.xml",
        policyMode = IpPolicyMode.ALLOW_RFC1918_LAN,
        maxCompressedBytes = 1024,
        maxDecompressedBytes = 4096
      ) { _: SafeHttpResponse -> fail("Should not be called") }
      fail("Expected EpgCodedException")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_SSRF_BLOCKED, e.errorCode)
      assertTrue(e.message!!.contains("Mixed"))
    }
  }

  @Test
  fun testFetchBlocksEmptyDns() = runBlocking {
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ -> emptyList() }
    )

    try {
      fetcher.fetchStream(
        url = "http://example.com/epg.xml",
        maxCompressedBytes = 1024,
        maxDecompressedBytes = 4096
      ) { _: SafeHttpResponse -> fail("Should not be called") }
      fail("Expected EpgCodedException")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_NETWORK_ERROR, e.errorCode)
    }
  }

  // --- 4. Redirect Tests ---

  @Test
  fun testRedirectHopsLimit() = runBlocking {
    var redirectCount = 0
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ -> listOf(InetAddress.getByName("93.184.216.34")) },
      connectionFactory = HttpConnectionFactory { url: URL ->
        redirectCount++
        FakeSafeHttpURLConnection(
          url = url,
          responseCodeVal = 302,
          headers = mapOf("Location" to "https://example.com/hop$redirectCount")
        )
      }
    )

    try {
      fetcher.fetchStream(
        url = "https://example.com/start",
        maxCompressedBytes = 1024,
        maxDecompressedBytes = 4096
      ) { _: SafeHttpResponse -> fail("Should not reach block") }
      fail("Expected EpgCodedException")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_REDIRECT_LIMIT, e.errorCode)
    }
  }

  @Test
  fun testHttpsToHttpDowngradeBlocked() = runBlocking {
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ -> listOf(InetAddress.getByName("93.184.216.34")) },
      connectionFactory = HttpConnectionFactory { url: URL ->
        FakeSafeHttpURLConnection(
          url = url,
          responseCodeVal = 302,
          headers = mapOf("Location" to "http://example.com/insecure")
        )
      }
    )

    try {
      fetcher.fetchStream(
        url = "https://example.com/secure",
        maxCompressedBytes = 1024,
        maxDecompressedBytes = 4096
      ) { _: SafeHttpResponse -> fail("Should not reach block") }
      fail("Expected EpgCodedException")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_DOWNGRADE_BLOCKED, e.errorCode)
    }
  }

  @Test
  fun testPublicToLanRedirectDowngradeBlocked() = runBlocking {
    var callCount = 0
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ ->
        if (callCount == 0) {
          listOf(InetAddress.getByName("93.184.216.34")) // Public initial hop
        } else {
          listOf(InetAddress.getByName("192.168.1.100")) // LAN redirect target
        }
      },
      connectionFactory = HttpConnectionFactory { url: URL ->
        callCount++
        FakeSafeHttpURLConnection(
          url = url,
          responseCodeVal = 302,
          headers = mapOf("Location" to "http://lan.local/epg.xml")
        )
      }
    )

    try {
      fetcher.fetchStream(
        url = "http://example.com/start",
        policyMode = IpPolicyMode.ALLOW_RFC1918_LAN,
        maxCompressedBytes = 1024,
        maxDecompressedBytes = 4096
      ) { _: SafeHttpResponse -> fail("Should not reach block") }
      fail("Expected EpgCodedException")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_SSRF_BLOCKED, e.errorCode)
    }
  }

  // --- 5. 304 Not Modified & Success Tests ---

  @Test
  fun testHttp304NotModified() = runBlocking {
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ -> listOf(InetAddress.getByName("93.184.216.34")) },
      connectionFactory = HttpConnectionFactory { url: URL ->
        FakeSafeHttpURLConnection(
          url = url,
          responseCodeVal = 304,
          headers = mapOf("ETag" to "\"cached-etag\"")
        )
      }
    )

    val res = fetcher.fetchStream(
      url = "https://example.com/epg.xml",
      maxCompressedBytes = 1024,
      maxDecompressedBytes = 4096
    ) { resp: SafeHttpResponse ->
      assertEquals(304, resp.responseCode)
      assertEquals("\"cached-etag\"", resp.etag)
      assertEquals(-1, resp.stream.read())
      "304_ok"
    }

    assertEquals("304_ok", res)
  }

  @Test
  fun testSuccessFetch() = runBlocking {
    val payload = "<tv><channel id=\"c1\" /></tv>"
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ -> listOf(InetAddress.getByName("93.184.216.34")) },
      connectionFactory = HttpConnectionFactory { url: URL ->
        FakeSafeHttpURLConnection(
          url = url,
          responseCodeVal = 200,
          responseBody = payload.toByteArray(Charsets.UTF_8),
          headers = mapOf("ETag" to "\"etag-123\"")
        )
      }
    )

    val content = fetcher.fetchStream(
      url = "https://example.com/epg.xml",
      maxCompressedBytes = 1024,
      maxDecompressedBytes = 4096
    ) { resp: SafeHttpResponse ->
      assertEquals(200, resp.responseCode)
      assertEquals("\"etag-123\"", resp.etag)
      resp.stream.readBytes().toString(Charsets.UTF_8)
    }

    assertEquals(payload, content)
  }

  // --- 6. Coroutine Cancellation Disconnect Test ---

  @Test
  fun testCoroutineCancellationDisconnects() = runBlocking {
    var disconnected = false
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ -> listOf(InetAddress.getByName("93.184.216.34")) },
      connectionFactory = HttpConnectionFactory { url: URL ->
        object : FakeSafeHttpURLConnection(url, 200) {
          override fun disconnect() {
            disconnected = true
          }

          override fun getInputStream(): InputStream {
            // Simulate a slow blocking stream
            return object : InputStream() {
              override fun read(): Int {
                Thread.sleep(50)
                return 'x'.code
              }
            }
          }
        }
      }
    )

    val job = async {
      fetcher.fetchStream(
        url = "https://example.com/slow.xml",
        maxCompressedBytes = 1024 * 1024,
        maxDecompressedBytes = 1024 * 1024
      ) { resp: SafeHttpResponse ->
        resp.stream.readBytes()
      }
    }

    delay(20)
    job.cancel()

    try {
      job.await()
      fail("Expected CancellationException")
    } catch (_: CancellationException) {
      // Expected
    }

    assertTrue("Connection disconnect() should have been called upon cancellation", disconnected)
  }

  // --- 7. Extended IP Policy Tests ---

  @Test
  fun testIpPolicyExtendedIpv6Variations() {
    // IPv4-mapped IPv6 ::ffff:192.168.1.1
    val mappedRfc1918 = InetAddress.getByName("::ffff:192.168.1.1")
    assertEquals(IpVerdict.DISALLOWED, IpAddressPolicy.evaluate(mappedRfc1918, IpPolicyMode.PUBLIC_ONLY))
    assertEquals(IpVerdict.ALLOWED_LAN, IpAddressPolicy.evaluate(mappedRfc1918, IpPolicyMode.ALLOW_RFC1918_LAN))

    // IPv4-mapped IPv6 ::ffff:8.8.8.8
    val mappedPublic = InetAddress.getByName("::ffff:8.8.8.8")
    assertEquals(IpVerdict.ALLOWED_PUBLIC, IpAddressPolicy.evaluate(mappedPublic, IpPolicyMode.PUBLIC_ONLY))

    // IPv4-translated IPv6 ::ffff:0:192.168.1.1 (bytes: 8 zeros, 0xff, 0xff, 0, 0, 192, 168, 1, 1)
    val transBytes = byteArrayOf(0, 0, 0, 0, 0, 0, 0, 0, 0xFF.toByte(), 0xFF.toByte(), 0, 0, 192.toByte(), 168.toByte(), 1, 1)
    val transAddr = InetAddress.getByAddress(transBytes)
    assertEquals(IpVerdict.DISALLOWED, IpAddressPolicy.evaluate(transAddr, IpPolicyMode.PUBLIC_ONLY))
    assertEquals(IpVerdict.ALLOWED_LAN, IpAddressPolicy.evaluate(transAddr, IpPolicyMode.ALLOW_RFC1918_LAN))

    // IPv4-compatible IPv6 ::192.168.1.1
    val compBytes = byteArrayOf(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 192.toByte(), 168.toByte(), 1, 1)
    val compAddr = InetAddress.getByAddress(compBytes)
    assertEquals(IpVerdict.DISALLOWED, IpAddressPolicy.evaluate(compAddr, IpPolicyMode.PUBLIC_ONLY))
    assertEquals(IpVerdict.ALLOWED_LAN, IpAddressPolicy.evaluate(compAddr, IpPolicyMode.ALLOW_RFC1918_LAN))

    // ULA fc00::/7 (fd00::1)
    val ulaAddr = InetAddress.getByName("fd00::1")
    assertEquals(IpVerdict.DISALLOWED, IpAddressPolicy.evaluate(ulaAddr, IpPolicyMode.PUBLIC_ONLY))
    assertEquals(IpVerdict.ALLOWED_LAN, IpAddressPolicy.evaluate(ulaAddr, IpPolicyMode.ALLOW_RFC1918_LAN))

    // NAT64 64:ff9b:1::
    val nat64Bytes = byteArrayOf(0x00, 0x64, 0xFF.toByte(), 0x9B.toByte(), 0x00, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1)
    val nat64Addr = InetAddress.getByAddress(nat64Bytes)
    assertEquals(IpVerdict.DISALLOWED, IpAddressPolicy.evaluate(nat64Addr, IpPolicyMode.PUBLIC_ONLY))
  }

  // --- 8. Redirect Edge Cases ---

  @Test
  fun testRedirectMissingLocationThrowsHttpError() = runBlocking {
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ -> listOf(InetAddress.getByName("93.184.216.34")) },
      connectionFactory = HttpConnectionFactory { url: URL ->
        FakeSafeHttpURLConnection(url, 302)
      }
    )
    try {
      fetcher.fetchStream("https://example.com/redirect.xml") { it.stream?.readBytes() }
      fail("Expected EpgCodedException(EPG_HTTP_ERROR)")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_HTTP_ERROR, e.errorCode)
      assertTrue(e.message!!.contains("missing Location"))
    }
  }

  @Test
  fun testRedirectMalformedLocationThrowsHttpError() = runBlocking {
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ -> listOf(InetAddress.getByName("93.184.216.34")) },
      connectionFactory = HttpConnectionFactory { url: URL ->
        FakeSafeHttpURLConnection(url, 302, headers = mapOf("Location" to "http://[invalid-uri"))
      }
    )
    try {
      fetcher.fetchStream("https://example.com/redirect.xml") { it.stream?.readBytes() }
      fail("Expected EpgCodedException(EPG_HTTP_ERROR)")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_HTTP_ERROR, e.errorCode)
    }
  }

  @Test
  fun testCrossOriginRedirectStripsSensitiveHeaders() = runBlocking {
    val connections = mutableListOf<FakeSafeHttpURLConnection>()
    var requestCount = 0
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ -> listOf(InetAddress.getByName("93.184.216.34")) },
      connectionFactory = HttpConnectionFactory { url: URL ->
        requestCount++
        val conn = if (requestCount == 1) {
          FakeSafeHttpURLConnection(
            url,
            302,
            headers = mapOf("Location" to "https://second.example.com/feed.xml")
          )
        } else {
          FakeSafeHttpURLConnection(url, 200, "content".toByteArray())
        }
        connections.add(conn)
        conn
      }
    )

    fetcher.fetchStream(
      url = "https://first.example.com/feed.xml",
      headers = mapOf(
        "Authorization" to "Bearer token123",
        "Cookie" to "session=abc",
        "X-Custom-Token" to "custom-value"
      )
    ) { resp ->
      assertEquals(200, resp.responseCode)
    }

    assertEquals(2, connections.size)
    val secondConn = connections[1]
    assertFalse(secondConn.sentProperties.containsKey("Authorization"))
    assertFalse(secondConn.sentProperties.containsKey("Cookie"))
    assertEquals("custom-value", secondConn.sentProperties["X-Custom-Token"])
  }

  // --- 9. HTTP Status and Limits Tests ---

  @Test
  fun testHttp304NotModifiedReturnsNullStream() = runBlocking {
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ -> listOf(InetAddress.getByName("93.184.216.34")) },
      connectionFactory = HttpConnectionFactory { url: URL ->
        FakeSafeHttpURLConnection(url, 304, headers = mapOf("ETag" to "\"abc\""))
      }
    )
    val result = fetcher.fetchStream("https://example.com/test.xml") { resp ->
      assertEquals(304, resp.responseCode)
      assertEquals(-1, resp.stream.read())
      assertEquals("\"abc\"", resp.etag)
      "not_modified"
    }
    assertEquals("not_modified", result)
  }

  @Test
  fun testHttp404ReturnsResponseCode() = runBlocking {
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ -> listOf(InetAddress.getByName("93.184.216.34")) },
      connectionFactory = HttpConnectionFactory { url: URL ->
        FakeSafeHttpURLConnection(url, 404)
      }
    )
    val code = fetcher.fetchStream("https://example.com/notfound.xml") { resp ->
      resp.responseCode
    }
    assertEquals(404, code)
  }

  @Test
  fun testContentLengthExceedingMaxCompressedThrowsSizeLimit() = runBlocking {
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ -> listOf(InetAddress.getByName("93.184.216.34")) },
      connectionFactory = HttpConnectionFactory { url: URL ->
        FakeSafeHttpURLConnection(url, 200, headers = mapOf("Content-Length" to "60000000"))
      }
    )
    try {
      fetcher.fetchStream(
        url = "https://example.com/huge.xml",
        maxCompressedBytes = 50_000_000
      ) { it.stream.readBytes() }
      fail("Expected EpgCodedException(EPG_SIZE_LIMIT)")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_SIZE_LIMIT, e.errorCode)
    }
  }

  // --- 10. HTTPS & SNI Tests ---

  @Test
  fun testHttpsURLConnectionConfiguresSniAndVerifier() = runBlocking {
    var httpsConnSeen: FakeSafeHttpsURLConnection? = null
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ -> listOf(InetAddress.getByName("93.184.216.34")) },
      connectionFactory = HttpConnectionFactory { url: URL ->
        FakeSafeHttpsURLConnection(url, 200, "ok".toByteArray()).also {
          httpsConnSeen = it
        }
      }
    )
    fetcher.fetchStream("https://example.com/epg.xml") { resp ->
      assertEquals(200, resp.responseCode)
      resp.stream.readBytes()
    }
    assertNotNull(httpsConnSeen)
    assertNotNull(httpsConnSeen!!.sslSocketFactory)
    assertTrue(httpsConnSeen!!.sslSocketFactory is SniSSLSocketFactory)
    assertNotNull(httpsConnSeen!!.hostnameVerifier)
  }

  @Test
  fun testSniSSLSocketFactoryDirectDelegation() {
    val defaultFactory = HttpsURLConnection.getDefaultSSLSocketFactory()
    val sniFactory = SniSSLSocketFactory(defaultFactory, "example.com")
    assertEquals(defaultFactory.defaultCipherSuites.toList(), sniFactory.defaultCipherSuites.toList())
    assertEquals(defaultFactory.supportedCipherSuites.toList(), sniFactory.supportedCipherSuites.toList())
  }

  @Test
  fun testSniSSLSocketFactorySocketCreation() {
    val fakeSocket = object : javax.net.ssl.SSLSocket() {
      var configuredParams: javax.net.ssl.SSLParameters? = null
      override fun getSSLParameters(): javax.net.ssl.SSLParameters = configuredParams ?: javax.net.ssl.SSLParameters()
      override fun setSSLParameters(p: javax.net.ssl.SSLParameters?) { configuredParams = p }
      override fun getSupportedCipherSuites(): Array<String> = emptyArray()
      override fun getEnabledCipherSuites(): Array<String> = emptyArray()
      override fun setEnabledCipherSuites(p0: Array<out String>?) {}
      override fun getSupportedProtocols(): Array<String> = emptyArray()
      override fun getEnabledProtocols(): Array<String> = emptyArray()
      override fun setEnabledProtocols(p0: Array<out String>?) {}
      override fun getSession(): javax.net.ssl.SSLSession? = null
      override fun addHandshakeCompletedListener(p0: javax.net.ssl.HandshakeCompletedListener?) {}
      override fun removeHandshakeCompletedListener(p0: javax.net.ssl.HandshakeCompletedListener?) {}
      override fun startHandshake() {}
      override fun setUseClientMode(p0: Boolean) {}
      override fun getUseClientMode(): Boolean = true
      override fun setNeedClientAuth(p0: Boolean) {}
      override fun getNeedClientAuth(): Boolean = false
      override fun setWantClientAuth(p0: Boolean) {}
      override fun getWantClientAuth(): Boolean = false
      override fun setEnableSessionCreation(p0: Boolean) {}
      override fun getEnableSessionCreation(): Boolean = true
    }

    val mockFactory = object : javax.net.ssl.SSLSocketFactory() {
      override fun getDefaultCipherSuites(): Array<String> = arrayOf("D1")
      override fun getSupportedCipherSuites(): Array<String> = arrayOf("S1")
      override fun createSocket(s: java.net.Socket, host: String, port: Int, autoClose: Boolean): java.net.Socket = fakeSocket
      override fun createSocket(host: String, port: Int): java.net.Socket = fakeSocket
      override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): java.net.Socket = fakeSocket
      override fun createSocket(host: InetAddress, port: Int): java.net.Socket = fakeSocket
      override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): java.net.Socket = fakeSocket
    }

    val sni = SniSSLSocketFactory(mockFactory, "example.com")
    val s1 = sni.createSocket(java.net.Socket(), "example.com", 443, true)
    val s2 = sni.createSocket("example.com", 443)
    val s3 = sni.createSocket("example.com", 443, InetAddress.getByName("127.0.0.1"), 0)
    val s4 = sni.createSocket(InetAddress.getByName("127.0.0.1"), 443)
    val s5 = sni.createSocket(InetAddress.getByName("127.0.0.1"), 443, InetAddress.getByName("127.0.0.1"), 0)

    assertNotNull(s1)
    assertNotNull(s2)
    assertNotNull(s3)
    assertNotNull(s4)
    assertNotNull(s5)
  }

  @Test
  fun testUnsupportedSchemeThrowsSsrfBlocked() = runBlocking {
    val fetcher = SafeHttpFetcher(context = context)
    try {
      fetcher.fetchStream("ftp://example.com/file.xml") { it.stream.readBytes() }
      fail("Expected EpgCodedException")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_SSRF_BLOCKED, e.errorCode)
    }
  }

  @Test
  fun testSystemDnsAndDefaultFactory() {
    assertNotNull(SystemDnsResolver.resolve("127.0.0.1"))
    val conn = DefaultHttpConnectionFactory.openConnection(URL("http://127.0.0.1"))
    assertNotNull(conn)
    conn.disconnect()
  }

  @Test
  fun testSafeHttpResponseClose() {
    var closed = false
    val inStream = object : ByteArrayInputStream(ByteArray(0)) {
      override fun close() {
        closed = true
        super.close()
      }
    }
    val resp = SafeHttpResponse(
      responseCode = 200,
      stream = inStream,
      etag = null,
      lastModified = null,
      finalUrl = "http://example.com",
      isGzip = false
    )
    resp.close()
    assertTrue(closed)
  }

  @Test
  fun testIpv6HostHeaderBracketed() = runBlocking {
    var capturedHostHeader: String? = null
    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = DnsResolver { _ -> listOf(InetAddress.getByName("fd00::1")) },
      connectionFactory = HttpConnectionFactory { url: URL ->
        object : FakeSafeHttpURLConnection(url, 200, "ok".toByteArray()) {
          override fun setRequestProperty(key: String, value: String) {
            super.setRequestProperty(key, value)
            if (key.equals("Host", ignoreCase = true)) {
              capturedHostHeader = value
            }
          }
        }
      }
    )
    fetcher.fetchStream(
      url = "http://[fd00::1]:8080/epg.xml",
      policyMode = IpPolicyMode.ALLOW_RFC1918_LAN
    ) { resp ->
      assertEquals(200, resp.responseCode)
      resp.stream.readBytes()
    }
    assertEquals("[fd00::1]:8080", capturedHostHeader)
  }

  private open class FakeSafeHttpURLConnection(
    url: URL,
    private val responseCodeVal: Int,
    private val responseBody: ByteArray = ByteArray(0),
    private val headers: Map<String, String> = emptyMap()
  ) : HttpURLConnection(url) {
    val sentProperties = mutableMapOf<String, String>()

    override fun setRequestProperty(key: String, value: String) {
      sentProperties[key] = value
    }

    override fun disconnect() {}
    override fun usingProxy(): Boolean = false
    override fun connect() {}
    override fun getResponseCode(): Int = responseCodeVal
    override fun getInputStream(): InputStream = ByteArrayInputStream(responseBody)
    override fun getHeaderField(name: String?): String? = headers[name]
    override fun getContentLengthLong(): Long {
      val cl = headers["Content-Length"]?.toLongOrNull()
      return cl ?: responseBody.size.toLong()
    }
  }

  private open class FakeSafeHttpsURLConnection(
    url: URL,
    private val responseCodeVal: Int,
    private val responseBody: ByteArray = ByteArray(0),
    private val headers: Map<String, String> = emptyMap()
  ) : HttpsURLConnection(url) {
    val sentProperties = mutableMapOf<String, String>()

    override fun setRequestProperty(key: String, value: String) {
      sentProperties[key] = value
    }

    override fun disconnect() {}
    override fun usingProxy(): Boolean = false
    override fun connect() {}
    override fun getResponseCode(): Int = responseCodeVal
    override fun getInputStream(): InputStream = ByteArrayInputStream(responseBody)
    override fun getHeaderField(name: String?): String? = headers[name]
    override fun getContentLengthLong(): Long {
      val cl = headers["Content-Length"]?.toLongOrNull()
      return cl ?: responseBody.size.toLong()
    }
    override fun getCipherSuite(): String = "TLS_AES_128_GCM_SHA256"
    override fun getLocalCertificates(): Array<Certificate>? = null
    override fun getServerCertificates(): Array<Certificate>? = null
  }
}
