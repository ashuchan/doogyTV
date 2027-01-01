package com.ashuchan.tvmemory

import android.content.Context
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.Proxy
import java.net.URI
import java.net.Socket
import java.net.URL
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLParameters
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

internal class SniSSLSocketFactory(
  private val delegate: SSLSocketFactory,
  private val sniHost: String
) : SSLSocketFactory() {
  override fun getDefaultCipherSuites(): Array<String> = delegate.defaultCipherSuites
  override fun getSupportedCipherSuites(): Array<String> = delegate.supportedCipherSuites

  override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket =
    configure(delegate.createSocket(s, host, port, autoClose))

  override fun createSocket(host: String, port: Int): Socket =
    configure(delegate.createSocket(host, port))

  override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket =
    configure(delegate.createSocket(host, port, localHost, localPort))

  override fun createSocket(host: InetAddress, port: Int): Socket =
    configure(delegate.createSocket(host, port))

  override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket =
    configure(delegate.createSocket(address, port, localAddress, localPort))

  private fun configure(socket: Socket): Socket {
    if (socket is SSLSocket) {
      try {
        val params = socket.sslParameters ?: SSLParameters()
        params.serverNames = listOf(SNIHostName(sniHost))
        socket.sslParameters = params
      } catch (t: Throwable) {
        Log.w("SafeHttpFetcher", "Failed setting SNIHostName on SSLSocket for $sniHost", t)
      }
    }
    return socket
  }
}

enum class IpPolicyMode {
  PUBLIC_ONLY,
  ALLOW_RFC1918_LAN
}

enum class IpVerdict {
  ALLOWED_PUBLIC,
  ALLOWED_LAN,
  DISALLOWED
}

fun interface DnsResolver {
  @Throws(IOException::class)
  fun resolve(host: String): List<InetAddress>
}

object SystemDnsResolver : DnsResolver {
  override fun resolve(host: String): List<InetAddress> =
    InetAddress.getAllByName(host).toList()
}

fun interface HttpConnectionFactory {
  @Throws(IOException::class)
  fun openConnection(url: URL): HttpURLConnection
}

object DefaultHttpConnectionFactory : HttpConnectionFactory {
  override fun openConnection(url: URL): HttpURLConnection =
    url.openConnection(Proxy.NO_PROXY) as HttpURLConnection
}

enum class EpgErrorCode {
  EPG_NETWORK_ERROR,
  EPG_HTTP_ERROR,
  EPG_SSRF_BLOCKED,
  EPG_REDIRECT_LIMIT,
  EPG_DOWNGRADE_BLOCKED,
  EPG_SIZE_LIMIT,
  EPG_GZIP_BOMB,
  EPG_XML_MALFORMED,
  EPG_XXE_BLOCKED,
  EPG_DISK_LOW,
  EPG_VAULT_UNAVAILABLE,
  EPG_PREEMPTED,
  EPG_QUARANTINED
}

class EpgCodedException(
  val errorCode: EpgErrorCode,
  message: String? = null,
  cause: Throwable? = null
) : IOException(message ?: errorCode.name, cause)

data class SafeHttpResponse(
  val responseCode: Int,
  val stream: InputStream,
  val etag: String?,
  val lastModified: String?,
  val finalUrl: String,
  val isGzip: Boolean,
  val headers: Map<String, List<String>> = emptyMap(),
  private val headerGetter: ((String) -> String?)? = null
) : AutoCloseable {
  fun getHeader(name: String): String? {
    headerGetter?.invoke(name)?.let { return it }
    return headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value?.firstOrNull()
  }

  override fun close() {
    stream.close()
  }
}

object IpAddressPolicy {

  fun evaluate(address: InetAddress, mode: IpPolicyMode): IpVerdict {
    if (address is Inet6Address && address.scopeId != 0) {
      return IpVerdict.DISALLOWED
    }

    val bytes = address.address
    return if (bytes.size == 4) {
      evaluateIpv4(bytes, mode)
    } else if (bytes.size == 16) {
      evaluateIpv6(bytes, mode)
    } else {
      IpVerdict.DISALLOWED
    }
  }

  private fun evaluateIpv4(b: ByteArray, mode: IpPolicyMode): IpVerdict {
    val b0 = b[0].toInt() and 0xFF
    val b1 = b[1].toInt() and 0xFF
    val b2 = b[2].toInt() and 0xFF

    // 0.0.0.0/8 (Current network)
    if (b0 == 0) return IpVerdict.DISALLOWED

    // 127.0.0.0/8 (Loopback)
    if (b0 == 127) return IpVerdict.DISALLOWED

    // 169.254.0.0/16 (Link-local / Cloud metadata)
    if (b0 == 169 && b1 == 254) return IpVerdict.DISALLOWED

    // 100.64.0.0/10 (CGNAT 100.64.0.0 - 100.127.255.255)
    if (b0 == 100 && b1 in 64..127) return IpVerdict.DISALLOWED

    // 224.0.0.0/4 (Multicast 224-239)
    if (b0 in 224..239) return IpVerdict.DISALLOWED

    // 240.0.0.0/4 (Reserved 240-255)
    if (b0 >= 240) return IpVerdict.DISALLOWED

    // Documentation ranges: 192.0.2.0/24 (TEST-NET-1), 198.51.100.0/24 (TEST-NET-2), 203.0.113.0/24 (TEST-NET-3)
    if (b0 == 192 && b1 == 0 && b2 == 2) return IpVerdict.DISALLOWED
    if (b0 == 198 && b1 == 51 && b2 == 100) return IpVerdict.DISALLOWED
    if (b0 == 203 && b1 == 0 && b2 == 113) return IpVerdict.DISALLOWED

    // RFC1918 Private Ranges:
    // 10.0.0.0/8
    // 172.16.0.0/12 (172.16.0.0 - 172.31.255.255)
    // 192.168.0.0/16
    val isRfc1918 = (b0 == 10) ||
      (b0 == 172 && b1 in 16..31) ||
      (b0 == 192 && b1 == 168)

    if (isRfc1918) {
      return if (mode == IpPolicyMode.ALLOW_RFC1918_LAN) IpVerdict.ALLOWED_LAN else IpVerdict.DISALLOWED
    }

    return IpVerdict.ALLOWED_PUBLIC
  }

  private fun evaluateIpv6(b: ByteArray, mode: IpPolicyMode): IpVerdict {
    val b0 = b[0].toInt() and 0xFF
    val b1 = b[1].toInt() and 0xFF
    val b2 = b[2].toInt() and 0xFF
    val b3 = b[3].toInt() and 0xFF

    // ::/128 (Unspecified address: all 16 bytes 0)
    var allZero = true
    for (i in 0 until 16) {
      if (b[i] != 0.toByte()) {
        allZero = false
        break
      }
    }
    if (allZero) return IpVerdict.DISALLOWED

    // ::1/128 (Loopback: first 15 bytes 0 and last byte 1)
    var first15Zero = true
    for (i in 0 until 15) {
      if (b[i] != 0.toByte()) {
        first15Zero = false
        break
      }
    }
    if (first15Zero && b[15] == 1.toByte()) return IpVerdict.DISALLOWED

    // fe80::/10 (Link-local unicast: b0 == 0xFE && (b1 & 0xC0) == 0x80)
    if (b0 == 0xFE && (b1 and 0xC0) == 0x80) return IpVerdict.DISALLOWED

    // fec0::/10 (Deprecated Site-local: b0 == 0xFE && (b1 & 0xC0) == 0xC0)
    if (b0 == 0xFE && (b1 and 0xC0) == 0xC0) return IpVerdict.DISALLOWED

    // ff00::/8 (Multicast: b0 == 0xFF)
    if (b0 == 0xFF) return IpVerdict.DISALLOWED

    // 2002::/16 (6to4 relay: unconditional block)
    if (b0 == 0x20 && b1 == 0x02) return IpVerdict.DISALLOWED

    // 2001::/32 (Teredo tunneling: unconditional block)
    if (b0 == 0x20 && b1 == 0x01 && b2 == 0x00 && b3 == 0x00) return IpVerdict.DISALLOWED

    // 2001:db8::/32 (Documentation)
    if (b0 == 0x20 && b1 == 0x01 && b2 == 0x0D && b3 == 0xB8) return IpVerdict.DISALLOWED

    // NAT64 well-known 64:ff9b::/96 (b0..b3 = 0x00, 0x64, 0xFF, 0x9B and bytes 4..11 all 0)
    if (b0 == 0x00 && b1 == 0x64 && b2 == 0xFF && b3 == 0x9B) {
      var middleZero = true
      for (i in 4..11) {
        if (b[i] != 0.toByte()) {
          middleZero = false
          break
        }
      }
      if (middleZero) return IpVerdict.DISALLOWED

      // NAT64 local-use 64:ff9b:1::/48 (b4=0, b5=1)
      if (b[4] == 0.toByte() && b[5] == 1.toByte()) return IpVerdict.DISALLOWED
    }

    // IPv4-mapped IPv6 ::ffff:0:0/96 (first 10 bytes 0, bytes 10-11 = 0xFF, 0xFF)
    var isIpv4Mapped = true
    for (i in 0 until 10) {
      if (b[i] != 0.toByte()) {
        isIpv4Mapped = false
        break
      }
    }
    if (isIpv4Mapped && (b[10].toInt() and 0xFF) == 0xFF && (b[11].toInt() and 0xFF) == 0xFF) {
      val unwrapped = byteArrayOf(b[12], b[13], b[14], b[15])
      return evaluateIpv4(unwrapped, mode)
    }

    // IPv4-translated ::ffff:0:0:0/96 (first 8 bytes 0, b8-b9 = 0xFF, 0xFF, b10-b11 = 0)
    var isIpv4Translated = true
    for (i in 0 until 8) {
      if (b[i] != 0.toByte()) {
        isIpv4Translated = false
        break
      }
    }
    if (isIpv4Translated && (b[8].toInt() and 0xFF) == 0xFF && (b[9].toInt() and 0xFF) == 0xFF &&
      b[10] == 0.toByte() && b[11] == 0.toByte()
    ) {
      val unwrapped = byteArrayOf(b[12], b[13], b[14], b[15])
      return evaluateIpv4(unwrapped, mode)
    }

    // IPv4-compatible ::/96 (first 12 bytes 0)
    var isIpv4Compatible = true
    for (i in 0 until 12) {
      if (b[i] != 0.toByte()) {
        isIpv4Compatible = false
        break
      }
    }
    if (isIpv4Compatible) {
      val unwrapped = byteArrayOf(b[12], b[13], b[14], b[15])
      return evaluateIpv4(unwrapped, mode)
    }

    // fc00::/7 (Unique Local Address ULA: (b0 & 0xFE) == 0xFC)
    if ((b0 and 0xFE) == 0xFC) {
      return if (mode == IpPolicyMode.ALLOW_RFC1918_LAN) IpVerdict.ALLOWED_LAN else IpVerdict.DISALLOWED
    }

    return IpVerdict.ALLOWED_PUBLIC
  }
}

class SafeHttpFetcher(
  private val context: Context? = null,
  private val dnsResolver: DnsResolver = SystemDnsResolver,
  private val connectionFactory: HttpConnectionFactory = DefaultHttpConnectionFactory,
  private val connectTimeoutMs: Int = 10_000,
  private val readTimeoutMs: Int = 15_000
) {

  companion object {
    private const val TAG = "SafeHttpFetcher"
    const val MAX_REDIRECT_HOPS = 5
    const val MIN_DISK_SPACE_BYTES = 50L * 1024L * 1024L // 50 MB
    private val SENSITIVE_HEADERS = setOf(
      "authorization",
      "proxy-authorization",
      "cookie",
      "referer",
      "origin"
    )

    fun normalizeAndValidateHost(uri: URI): String {
      val rawHost = uri.host ?: throw EpgCodedException(
        EpgErrorCode.EPG_SSRF_BLOCKED,
        "URI has no host: $uri"
      )

      if (!uri.userInfo.isNullOrEmpty()) {
        throw EpgCodedException(
          EpgErrorCode.EPG_SSRF_BLOCKED,
          "URI userinfo is forbidden: ${uri.userInfo}"
        )
      }

      val unbracketed = rawHost.removePrefix("[").removeSuffix("]").trim()
      if (unbracketed.isEmpty() || unbracketed.any { it.isWhitespace() }) {
        throw EpgCodedException(EpgErrorCode.EPG_SSRF_BLOCKED, "Host contains whitespace or is empty")
      }

      if (unbracketed.endsWith(".") || unbracketed.contains("%")) {
        throw EpgCodedException(EpgErrorCode.EPG_SSRF_BLOCKED, "Host contains invalid trailing dot or zone/percent: $unbracketed")
      }

      // Check non-canonical IP formats
      validateIpLiteralFormat(unbracketed)

      return unbracketed.lowercase()
    }

    private fun validateIpLiteralFormat(host: String) {
      // Reject pure numeric integer IP literals without dots (e.g. 2130706433)
      if (host.all { it.isDigit() }) {
        throw EpgCodedException(EpgErrorCode.EPG_SSRF_BLOCKED, "Non-canonical integer IP literal rejected: $host")
      }

      // Reject hex prefix without colons (e.g. 0x7f000001)
      if (host.startsWith("0x", ignoreCase = true) && !host.contains(":")) {
        throw EpgCodedException(EpgErrorCode.EPG_SSRF_BLOCKED, "Hex IP literal rejected: $host")
      }

      // If looks like numeric IPv4 literal (all dot-separated parts are purely numeric or hex)
      val parts = host.split(".")
      val looksLikeNumericIpv4 = parts.isNotEmpty() && parts.all { part ->
        part.isNotEmpty() && (part.all { it.isDigit() } || part.startsWith("0x", ignoreCase = true))
      }
      if (looksLikeNumericIpv4 && !host.contains(":")) {
        if (parts.size != 4) {
          throw EpgCodedException(EpgErrorCode.EPG_SSRF_BLOCKED, "Collapsed or invalid IPv4 literal rejected: $host")
        }
        for (part in parts) {
          if (part.startsWith("0x", ignoreCase = true)) {
            throw EpgCodedException(EpgErrorCode.EPG_SSRF_BLOCKED, "Hex IPv4 literal rejected: $host")
          }
          // Octal check: leading zero with length > 1 (e.g. 0177.0.0.1)
          if (part.length > 1 && part.startsWith("0")) {
            throw EpgCodedException(EpgErrorCode.EPG_SSRF_BLOCKED, "Octal IPv4 literal rejected: $host")
          }
          val intVal = part.toIntOrNull()
          if (intVal == null || intVal !in 0..255) {
            throw EpgCodedException(EpgErrorCode.EPG_SSRF_BLOCKED, "Out of range IPv4 literal octet: $part")
          }
        }
      }
    }

    fun isIpLiteral(host: String): Boolean {
      // IPv6 literal check
      if (host.contains(":")) return true
      // IPv4 literal check
      val parts = host.split(".")
      if (parts.size == 4 && parts.all { p -> p.isNotEmpty() && p.all { it.isDigit() } && (p.toIntOrNull() in 0..255) }) {
        return true
      }
      return false
    }
  }

  @Throws(IOException::class)
  suspend fun <T> fetchStream(
    url: String,
    policyMode: IpPolicyMode = IpPolicyMode.PUBLIC_ONLY,
    headers: Map<String, String> = emptyMap(),
    maxCompressedBytes: Long = 12 * 1024 * 1024L,
    maxDecompressedBytes: Long = 64 * 1024 * 1024L,
    block: suspend (SafeHttpResponse) -> T
  ): T = withContext(Dispatchers.IO) {
    // Disk space preflight
    context?.noBackupFilesDir?.let { dir ->
      if (dir.usableSpace < MIN_DISK_SPACE_BYTES) {
        throw EpgCodedException(
          EpgErrorCode.EPG_DISK_LOW,
          "Storage preflight failed: usableSpace (${dir.usableSpace}) < $MIN_DISK_SPACE_BYTES bytes"
        )
      }
    }

    var currentUrl = url
    var currentLogicalUri = URI(currentUrl)
    val activeHeaders = headers.toMutableMap()
    var hopCount = 0
    var initialTier: IpVerdict? = null

    val activeConn = AtomicReference<HttpURLConnection?>()
    val job = coroutineContext[Job]
    val cancelHandle = job?.invokeOnCompletion {
      try {
        activeConn.getAndSet(null)?.disconnect()
      } catch (_: Throwable) {}
    }

    try {
      while (true) {
        ensureActive()

        if (hopCount > MAX_REDIRECT_HOPS) {
          throw EpgCodedException(
            EpgErrorCode.EPG_REDIRECT_LIMIT,
            "Exceeded redirect limit of $MAX_REDIRECT_HOPS hops"
          )
        }

        val scheme = currentLogicalUri.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") {
          throw EpgCodedException(
            EpgErrorCode.EPG_SSRF_BLOCKED,
            "Unsupported protocol scheme: $scheme"
          )
        }

        val unbracketedHost = normalizeAndValidateHost(currentLogicalUri)
        val port = currentLogicalUri.port
        val defaultPort = if (scheme == "https") 443 else 80

        // Single DNS resolution per hop
        val resolvedAddresses = dnsResolver.resolve(unbracketedHost)
        if (resolvedAddresses.isEmpty()) {
          throw EpgCodedException(
            EpgErrorCode.EPG_NETWORK_ERROR,
            "DNS returned 0 addresses for $unbracketedHost"
          )
        }

        // Validate all returned IP addresses
        var hasPublic = false
        var hasLan = false
        for (addr in resolvedAddresses) {
          when (val verdict = IpAddressPolicy.evaluate(addr, policyMode)) {
            IpVerdict.DISALLOWED -> {
              throw EpgCodedException(
                EpgErrorCode.EPG_SSRF_BLOCKED,
                "SSRF blocked: IP address ${addr.hostAddress} is disallowed for host $unbracketedHost in mode $policyMode"
              )
            }
            IpVerdict.ALLOWED_PUBLIC -> hasPublic = true
            IpVerdict.ALLOWED_LAN -> hasLan = true
          }
        }

        // Reject mixed-tier DNS responses
        if (hasPublic && hasLan) {
          throw EpgCodedException(
            EpgErrorCode.EPG_SSRF_BLOCKED,
            "Mixed public and LAN DNS answers for $unbracketedHost"
          )
        }

        val currentTier = if (hasPublic) IpVerdict.ALLOWED_PUBLIC else IpVerdict.ALLOWED_LAN
        if (hopCount == 0) {
          initialTier = currentTier
        } else {
          // Block public -> LAN redirect downgrade
          if (initialTier == IpVerdict.ALLOWED_PUBLIC && currentTier == IpVerdict.ALLOWED_LAN) {
            throw EpgCodedException(
              EpgErrorCode.EPG_SSRF_BLOCKED,
              "Redirect from public target to private LAN target is blocked"
            )
          }
        }

        // IP-pinned socket connection
        val pinnedIp = resolvedAddresses[0]
        val ipLiteral = pinnedIp.hostAddress ?: throw EpgCodedException(
          EpgErrorCode.EPG_NETWORK_ERROR,
          "Failed to get hostAddress for resolved IP"
        )

        val pinnedIpUrl = buildPinnedIpUrl(scheme, ipLiteral, port, currentLogicalUri)
        val conn = connectionFactory.openConnection(URL(pinnedIpUrl))
        activeConn.set(conn)

        // Post-set cancellation check
        if (!coroutineContext[Job]!!.isActive) {
          activeConn.getAndSet(null)?.disconnect()
          throw CancellationException("Fetch cancelled before connect")
        }

        conn.instanceFollowRedirects = false
        conn.connectTimeout = connectTimeoutMs
        conn.readTimeout = readTimeoutMs

        // Set Host header to original logical host (bracket IPv6 literals per RFC 7230 §5.4 and RFC 3986 §3.2.2)
        val formattedHost = if (unbracketedHost.contains(":")) "[$unbracketedHost]" else unbracketedHost
        val hostHeaderValue = if (port == -1 || port == defaultPort) formattedHost else "$formattedHost:$port"
        conn.setRequestProperty("Host", hostHeaderValue)
        conn.setRequestProperty("Accept-Encoding", "gzip")

        for ((k, v) in activeHeaders) {
          if (!k.equals("Host", ignoreCase = true) && !k.equals("Accept-Encoding", ignoreCase = true)) {
            conn.setRequestProperty(k, v)
          }
        }

        // Configure HTTPS: conditional SNI and HostnameVerifier
        if (conn is HttpsURLConnection) {
          if (!isIpLiteral(unbracketedHost)) {
            try {
              val defaultFactory = HttpsURLConnection.getDefaultSSLSocketFactory()
              conn.sslSocketFactory = SniSSLSocketFactory(defaultFactory, unbracketedHost)
            } catch (t: Throwable) {
              Log.w(TAG, "Failed setting SniSSLSocketFactory for $unbracketedHost", t)
            }
          }
          conn.hostnameVerifier = javax.net.ssl.HostnameVerifier { _, session ->
            HttpsURLConnection.getDefaultHostnameVerifier().verify(unbracketedHost, session)
          }
        }

        val responseCode = try {
          conn.responseCode
        } catch (e: IOException) {
          if (!coroutineContext[Job]!!.isActive) {
            throw CancellationException("Connection cancelled during connect/handshake", e)
          }
          throw e
        }

        // Handle redirects (301, 302, 303, 307, 308)
        if (responseCode in listOf(301, 302, 303, 307, 308)) {
          val location = conn.getHeaderField("Location")
          conn.disconnect()
          activeConn.set(null)

          if (location.isNullOrBlank()) {
            throw EpgCodedException(
              EpgErrorCode.EPG_HTTP_ERROR,
              "Redirect HTTP $responseCode missing Location header"
            )
          }

          val nextLogicalUri = try {
            currentLogicalUri.resolve(location)
          } catch (e: Exception) {
            throw EpgCodedException(
              EpgErrorCode.EPG_HTTP_ERROR,
              "Malformed redirect Location: $location",
              e
            )
          }

          // Block HTTPS -> HTTP downgrade
          val nextScheme = nextLogicalUri.scheme?.lowercase()
          if (scheme == "https" && nextScheme == "http") {
            throw EpgCodedException(
              EpgErrorCode.EPG_DOWNGRADE_BLOCKED,
              "HTTPS to HTTP redirect downgrade is blocked: $currentUrl -> $nextLogicalUri"
            )
          }

          // Strip sensitive headers on cross-origin redirects
          val isSameOrigin = currentLogicalUri.scheme.equals(nextLogicalUri.scheme, ignoreCase = true) &&
            currentLogicalUri.host.equals(nextLogicalUri.host, ignoreCase = true) &&
            currentLogicalUri.port == nextLogicalUri.port

          if (!isSameOrigin) {
            val iter = activeHeaders.keys.iterator()
            while (iter.hasNext()) {
              if (SENSITIVE_HEADERS.contains(iter.next().lowercase())) {
                iter.remove()
              }
            }
          }

          currentUrl = nextLogicalUri.toString()
          currentLogicalUri = nextLogicalUri
          hopCount++
          continue
        }

        // Handle HTTP 304 Not Modified: return empty stream immediately
        if (responseCode == HttpURLConnection.HTTP_NOT_MODIFIED) {
          val safeResp = SafeHttpResponse(
            responseCode = 304,
            stream = ByteArrayInputStream(ByteArray(0)),
            etag = conn.getHeaderField("ETag"),
            lastModified = conn.getHeaderField("Last-Modified"),
            finalUrl = currentUrl,
            isGzip = false,
            headers = conn.headerFields ?: emptyMap(),
            headerGetter = { conn.getHeaderField(it) }
          )
          try {
            return@withContext block(safeResp)
          } finally {
            safeResp.close()
            conn.disconnect()
          }
        }

        // Check Content-Length before downloading if advertised
        val reportedLength = conn.contentLengthLong
        if (reportedLength > maxCompressedBytes) {
          conn.disconnect()
          throw EpgCodedException(
            EpgErrorCode.EPG_SIZE_LIMIT,
            "Advertised Content-Length ($reportedLength) exceeds cap of $maxCompressedBytes bytes"
          )
        }

        val rawStream = try {
          if (responseCode in 200..299) conn.inputStream else (conn.errorStream ?: ByteArrayInputStream(ByteArray(0)))
        } catch (e: IOException) {
          if (!coroutineContext[Job]!!.isActive) {
            throw CancellationException("Cancelled getting inputStream", e)
          }
          conn.errorStream ?: ByteArrayInputStream(ByteArray(0))
        }

        val boundedStream = BoundedInputStream.create(
          rawStream = rawStream,
          maxCompressedBytes = maxCompressedBytes,
          maxDecompressedBytes = maxDecompressedBytes,
          coroutineContext = coroutineContext
        )

        val safeResp = SafeHttpResponse(
          responseCode = responseCode,
          stream = boundedStream,
          etag = conn.getHeaderField("ETag"),
          lastModified = conn.getHeaderField("Last-Modified"),
          finalUrl = currentUrl,
          isGzip = boundedStream.isCompressed,
          headers = conn.headerFields ?: emptyMap(),
          headerGetter = { conn.getHeaderField(it) }
        )

        try {
          return@withContext block(safeResp)
        } finally {
          safeResp.close()
          conn.disconnect()
        }
      }
      @Suppress("UNREACHABLE_CODE")
      throw EpgCodedException(EpgErrorCode.EPG_NETWORK_ERROR, "Fetch loop ended unexpectedly")
    } finally {
      cancelHandle?.dispose()
      activeConn.getAndSet(null)?.disconnect()
    }
  }

  private fun buildPinnedIpUrl(scheme: String, ip: String, port: Int, logicalUri: URI): String {
    val formattedIp = if (ip.contains(":")) "[$ip]" else ip
    val portPart = if (port != -1) ":$port" else ""
    val rawPath = logicalUri.rawPath ?: ""
    val rawQuery = if (logicalUri.rawQuery != null) "?${logicalUri.rawQuery}" else ""
    return "$scheme://$formattedIp$portPart$rawPath$rawQuery"
  }
}
