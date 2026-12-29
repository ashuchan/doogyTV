package com.ashuchan.jiotv

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.URI
import java.net.URL

fun interface DnsResolver {
  fun resolveAll(host: String): Array<InetAddress>
}

fun interface IpPolicy {
  fun isDisallowed(address: InetAddress): Boolean
}

data class JioHttpPolicy(
  val allowedHosts: Set<String> = DEFAULT_JIO_ALLOWED_HOSTS,
  val allowCrossHostGetWithStripping: Boolean = true,
  val rejectCrossHostPost: Boolean = true,
  val maxRedirects: Int = MAX_REDIRECTS,
  val totalBudgetMs: Long = DEFAULT_BUDGET_MS,
  val maxResponseBytes: Long = MAX_MEDIA_BYTES,
  val enforceHttps: Boolean = true,
  val dnsResolver: DnsResolver = DnsResolver { InetAddress.getAllByName(it) },
  val ipPolicy: IpPolicy = IpPolicy { DefaultIpPolicy.isDisallowed(it) }
) {
  companion object {
    const val MAX_REDIRECTS = 5
    const val DEFAULT_BUDGET_MS = 5_000L
    const val AUTH_CATALOG_BUDGET_MS = 15_000L
    const val MAX_AUTH_DRM_BYTES = 256L * 1024L
    const val MAX_GETURL_BYTES = 64L * 1024L
    const val MAX_CATALOG_BYTES = 10L * 1024L * 1024L
    const val MAX_EPG_BYTES = 2L * 1024L * 1024L
    const val MAX_MEDIA_BYTES = 64L * 1024L * 1024L

    val DEFAULT_JIO_ALLOWED_HOSTS = setOf("jio.com")
    val DEFAULT_PROVISIONING_ALLOWED_HOSTS = setOf("www.googleapis.com")
  }
}

object DefaultIpPolicy {
  fun isDisallowed(address: InetAddress): Boolean {
    if (address.isAnyLocalAddress ||
      address.isLoopbackAddress ||
      address.isLinkLocalAddress ||
      address.isSiteLocalAddress ||
      address.isMulticastAddress
    ) {
      return true
    }
    val bytes = address.address
    return when (address) {
      is Inet4Address -> isDisallowedIpv4(bytes)
      is Inet6Address -> {
        if (address.scopeId != 0) return true
        isDisallowedIpv6(bytes)
      }
      else -> true
    }
  }

  private fun isDisallowedIpv4(b: ByteArray): Boolean {
    if (b.size != 4) return true
    val a = b[0].toInt() and 0xFF
    val c = b[1].toInt() and 0xFF
    if (a == 0 || a == 10 || a == 127) return true
    if (a == 100 && c in 64..127) return true // CGNAT 100.64.0.0/10
    if (a == 169 && c == 254) return true // Link-local
    if (a == 172 && c in 16..31) return true // RFC1918
    if (a == 192 && c == 168) return true // RFC1918
    if (a in 224..239) return true // Multicast 224.0.0.0/4
    if (a >= 240) return true // Reserved
    return false
  }

  private fun isDisallowedIpv6(b: ByteArray): Boolean {
    if (b.size != 16) return true
    val b0 = b[0].toInt() and 0xFF
    val b1 = b[1].toInt() and 0xFF
    val b2 = b[2].toInt() and 0xFF
    val b3 = b[3].toInt() and 0xFF
    // ULA fc00::/7
    if ((b0 and 0xFE) == 0xFC) return true
    // Link-local fe80::/10
    if (b0 == 0xFE && (b1 and 0xC0) == 0x80) return true
    // Site-local fec0::/10
    if (b0 == 0xFE && (b1 and 0xC0) == 0xC0) return true
    // Multicast ff00::/8
    if (b0 == 0xFF) return true
    // 6to4 2002::/16
    if (b0 == 0x20 && b1 == 0x02) return true
    // Documentation 2001:db8::/32
    if (b0 == 0x20 && b1 == 0x01 && b2 == 0x0D && b3 == 0xB8) return true
    // IPv4-mapped ::ffff:0:0/96
    val isMapped = (0 until 10).all { b[it] == 0.toByte() } &&
      (b[10].toInt() and 0xFF) == 0xFF && (b[11].toInt() and 0xFF) == 0xFF
    if (isMapped) {
      return isDisallowedIpv4(b.copyOfRange(12, 16))
    }
    // NAT64 well-known 64:ff9b::/96
    val isNat64WellKnown = b0 == 0x00 && b1 == 0x64 && b2 == 0xFF && b3 == 0x9B &&
      (4 until 12).all { b[it] == 0.toByte() }
    if (isNat64WellKnown) {
      return true
    }
    // NAT64 local-use 64:ff9b:1::/48
    val isNat64Local = b0 == 0x00 && b1 == 0x64 && b2 == 0xFF && b3 == 0x9B &&
      b[4] == 0.toByte() && (b[5].toInt() and 0xFF) == 0x01
    if (isNat64Local) {
      return true
    }
    return false
  }
}

object JioUrlSecurity {
  val STRIPPED_JIO_HEADERS = setOf(
    "cookie",
    "authorization",
    "proxy-authorization",
    "ssotoken",
    "accesstoken",
    "crmid",
    "subscriberid",
    "srno",
    "deviceid",
    "uniqueid",
    "userid",
    "appkey",
    "lbcookie",
    "usergroup",
    "analyticsid",
    "sid"
  )

  val STRIPPED_JIO_QUERY_PARAMS = setOf("__hdnea__", "hdnea", "hdnts")

  fun normalizeAndValidateHost(rawHost: String?): String {
    if (rawHost.isNullOrBlank()) throw JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT)
    if (rawHost.endsWith(".") || rawHost.contains("%") || rawHost.any { it.isWhitespace() }) {
      throw JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT)
    }
    return rawHost.lowercase()
  }

  fun isHostAllowlisted(normalizedHost: String, allowlist: Set<String>): Boolean {
    val host = normalizedHost.lowercase().trimEnd('.')
    return allowlist.any { rawAllowed ->
      val allowed = rawAllowed.lowercase().trimEnd('.')
      host == allowed || host.endsWith(".$allowed")
    }
  }

  fun validateUri(uri: URI, policy: JioHttpPolicy): String {
    val scheme = uri.scheme?.lowercase() ?: throw JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT)
    if (policy.enforceHttps && scheme != "https") {
      throw JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT)
    }
    if (!policy.enforceHttps && scheme != "http" && scheme != "https") {
      throw JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT)
    }
    if (!uri.userInfo.isNullOrEmpty()) {
      throw JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT)
    }
    val port = uri.port
    if (policy.enforceHttps && port != -1 && port != 443) {
      throw JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT)
    }
    val host = normalizeAndValidateHost(uri.host?.removePrefix("[")?.removeSuffix("]"))
    val addresses = try {
      policy.dnsResolver.resolveAll(host)
    } catch (e: Exception) {
      throw JioCodedException(JioErrorCode.JIO_NETWORK_ERROR, cause = e)
    }
    if (addresses.isEmpty()) {
      throw JioCodedException(JioErrorCode.JIO_NETWORK_ERROR)
    }
    for (addr in addresses) {
      if (policy.ipPolicy.isDisallowed(addr)) {
        throw JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT)
      }
    }
    return host
  }

  fun stripSensitiveQueryParams(uri: URI): URI {
    val rawQuery = uri.rawQuery ?: return uri
    val kept = rawQuery.split("&").filter { part ->
      val key = part.substringBefore("=").lowercase()
      key.isNotEmpty() && key !in STRIPPED_JIO_QUERY_PARAMS
    }
    val newQuery = if (kept.isEmpty()) null else kept.joinToString("&")
    val sb = StringBuilder()
    uri.scheme?.let { sb.append(it).append(':') }
    if (uri.rawAuthority != null) {
      sb.append("//").append(uri.rawAuthority)
    }
    uri.rawPath?.let { sb.append(it) }
    if (newQuery != null) {
      sb.append('?').append(newQuery)
    }
    uri.rawFragment?.let { sb.append('#').append(it) }
    return URI(sb.toString())
  }

  fun stripSensitiveHeaders(headers: Map<String, String>): Map<String, String> =
    headers.filterKeys { it.lowercase() !in STRIPPED_JIO_HEADERS }

  fun replaceQueryParam(rawUrl: String, paramName: String, paramValue: String): String {
    val uri = URI(rawUrl)
    val parts = uri.rawQuery?.split("&")?.filter { it.isNotEmpty() }.orEmpty()
    val ordered = LinkedHashMap<String, String>()
    for (part in parts) {
      val eq = part.indexOf('=')
      val key = if (eq >= 0) part.substring(0, eq) else part
      val value = if (eq >= 0) part.substring(eq + 1) else ""
      if (!key.equals(paramName, ignoreCase = true)) {
        ordered[key] = value
      }
    }
    ordered[paramName] = paramValue
    val newQuery = ordered.entries.joinToString("&") { (k, v) -> "$k=$v" }
    val hashIdx = rawUrl.indexOf('#')
    val withoutHash = if (hashIdx >= 0) rawUrl.substring(0, hashIdx) else rawUrl
    val fragment = if (hashIdx >= 0) rawUrl.substring(hashIdx) else ""
    val base = withoutHash.substringBefore('?')
    return "$base?$newQuery$fragment"
  }

  fun mergeCookieValue(existingCookie: String, key: String, value: String): String {
    val parts = existingCookie.split(";").map { it.trim() }.filter { it.isNotEmpty() }
    val kept = parts.filterNot { it.startsWith("$key=", ignoreCase = true) }
    return (kept + "$key=$value").joinToString("; ")
  }
}

/**
 * Custom Media3 HttpDataSource backed by HttpURLConnection with `instanceFollowRedirects = false`.
 * Enforces manual max-5-hop HTTPS/port/SSRF/allowlist validation, cross-host credential stripping
 * vs hard-reject on POST, non-streaming byte caps, and BaseDataSource transfer callbacks.
 */
@UnstableApi
class JioHttpDataSource(
  private val policy: JioHttpPolicy = JioHttpPolicy(),
  private val userAgent: String = DEFAULT_USER_AGENT,
  private val defaultHeaders: Map<String, String> = emptyMap(),
  private val clockNanos: () -> Long = System::nanoTime
) : BaseDataSource(/* isNetwork = */ true), HttpDataSource {

  private var connection: HttpURLConnection? = null
  private var inputStream: InputStream? = null
  private var currentDataSpec: DataSpec? = null
  private var opened = false
  private var bytesToRead: Long = C.LENGTH_UNSET.toLong()
  private var bytesRead: Long = 0L
  private var responseCode: Int = -1
  private var responseHeaders: Map<String, List<String>> = emptyMap()
  private var finalUri: Uri? = null
  private val dynamicHeaders = LinkedHashMap<String, String>()

  class Factory(
    private val policy: JioHttpPolicy = JioHttpPolicy(),
    private val userAgent: String = DEFAULT_USER_AGENT,
    private val defaultHeaders: Map<String, String> = emptyMap()
  ) : HttpDataSource.Factory {
    override fun createDataSource(): HttpDataSource =
      JioHttpDataSource(policy, userAgent, defaultHeaders)

    override fun setDefaultRequestProperties(
      defaultRequestProperties: MutableMap<String, String>
    ): HttpDataSource.Factory {
      return Factory(policy, userAgent, HashMap(defaultRequestProperties))
    }
  }

  override fun open(dataSpec: DataSpec): Long {
    this.currentDataSpec = dataSpec
    bytesRead = 0L
    bytesToRead = C.LENGTH_UNSET.toLong()
    transferInitializing(dataSpec)

    val deadlineNs = clockNanos() + policy.totalBudgetMs * 1_000_000L
    var currentUri = try {
      URI(dataSpec.uri.toString())
    } catch (e: java.net.URISyntaxException) {
      throw HttpDataSource.HttpDataSourceException(
        JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT, cause = e),
        dataSpec,
        HttpDataSource.HttpDataSourceException.TYPE_OPEN
      )
    }
    var method = when (dataSpec.httpMethod) {
      DataSpec.HTTP_METHOD_POST -> "POST"
      DataSpec.HTTP_METHOD_HEAD -> "HEAD"
      else -> "GET"
    }
    var body = dataSpec.httpBody
    val requestHeaders = LinkedHashMap<String, String>()
    requestHeaders["User-Agent"] = userAgent
    defaultHeaders.forEach { (k, v) -> requestHeaders[k] = v }
    synchronized(dynamicHeaders) {
      dynamicHeaders.forEach { (k, v) -> requestHeaders[k] = v }
    }
    dataSpec.httpRequestHeaders.forEach { (k, v) -> requestHeaders[k] = v }
    if (method == "GET" && (dataSpec.position > 0L || dataSpec.length != C.LENGTH_UNSET.toLong())) {
      val end = if (dataSpec.length != C.LENGTH_UNSET.toLong()) {
        dataSpec.position + dataSpec.length - 1L
      } else null
      requestHeaders["Range"] = if (end != null) "bytes=${dataSpec.position}-$end" else "bytes=${dataSpec.position}-"
    }

    var effectiveHeaders: Map<String, String> = requestHeaders
    var hop = 0
    while (true) {
      if (Thread.interrupted()) {
        Thread.currentThread().interrupt()
        throw HttpDataSource.HttpDataSourceException(
          "Interrupted before HTTP hop",
          dataSpec,
          HttpDataSource.HttpDataSourceException.TYPE_OPEN
        )
      }
      val remainingMs = ((deadlineNs - clockNanos()) / 1_000_000L).toInt()
      if (remainingMs <= 0) {
        throw HttpDataSource.HttpDataSourceException(
          "HTTP request budget exceeded",
          dataSpec,
          HttpDataSource.HttpDataSourceException.TYPE_OPEN
        )
      }

      val normalizedHost = try {
        JioUrlSecurity.validateUri(currentUri, policy)
      } catch (e: JioCodedException) {
        throw HttpDataSource.HttpDataSourceException(
          e,
          dataSpec,
          HttpDataSource.HttpDataSourceException.TYPE_OPEN
        )
      }
      val allowlisted = JioUrlSecurity.isHostAllowlisted(normalizedHost, policy.allowedHosts)
      if (!allowlisted) {
        when {
          method == "POST" && policy.rejectCrossHostPost -> {
            throw HttpDataSource.HttpDataSourceException(
              JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT),
              dataSpec,
              HttpDataSource.HttpDataSourceException.TYPE_OPEN
            )
          }
          method == "GET" && policy.allowCrossHostGetWithStripping -> {
            effectiveHeaders = JioUrlSecurity.stripSensitiveHeaders(effectiveHeaders)
            currentUri = JioUrlSecurity.stripSensitiveQueryParams(currentUri)
          }
          else -> {
            throw HttpDataSource.HttpDataSourceException(
              JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT),
              dataSpec,
              HttpDataSource.HttpDataSourceException.TYPE_OPEN
            )
          }
        }
      }

      val conn = openSingleHop(currentUri, method, body, effectiveHeaders, remainingMs)
      val code = try {
        conn.responseCode
      } catch (io: IOException) {
        conn.disconnect()
        throw HttpDataSource.HttpDataSourceException(
          io,
          dataSpec,
          HttpDataSource.HttpDataSourceException.TYPE_OPEN
        )
      }

      if (code in 300..308 && code != 304 && code != 306) {
        val location = conn.getHeaderField("Location")
        conn.disconnect()
        if (location.isNullOrBlank() || hop >= policy.maxRedirects) {
          throw HttpDataSource.HttpDataSourceException(
            JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT),
            dataSpec,
            HttpDataSource.HttpDataSourceException.TYPE_OPEN
          )
        }
        // Reject 301/302/303 on non-idempotent POST requests
        if (method == "POST" && (code == 301 || code == 302 || code == 303)) {
          throw HttpDataSource.HttpDataSourceException(
            JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT),
            dataSpec,
            HttpDataSource.HttpDataSourceException.TYPE_OPEN
          )
        }
        val nextUri = try {
          currentUri.resolve(location.trim())
        } catch (e: IllegalArgumentException) {
          throw HttpDataSource.HttpDataSourceException(
            JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT, cause = e),
            dataSpec,
            HttpDataSource.HttpDataSourceException.TYPE_OPEN
          )
        }
        if (code == 303) {
          method = "GET"
          body = null
        }
        currentUri = nextUri
        hop++
        continue
      }

      connection = conn
      responseCode = code
      responseHeaders = conn.headerFields.filterKeys { it != null }
      finalUri = Uri.parse(currentUri.toString())

      val contentLength = conn.contentLengthLong
      if (contentLength > policy.maxResponseBytes) {
        conn.disconnect()
        connection = null
        throw HttpDataSource.HttpDataSourceException(
          JioCodedException(JioErrorCode.JIO_PLAYBACK_ERROR),
          dataSpec,
          HttpDataSource.HttpDataSourceException.TYPE_OPEN
        )
      }

      if (code !in 200..299) {
        val respMsg = try { conn.responseMessage } catch (_: Exception) { null }
        val errBytes = try {
          conn.errorStream?.use { readCapped(it, 8 * 1024L) } ?: ByteArray(0)
        } catch (t: Throwable) {
          conn.disconnect()
          connection = null
          throw t
        }
        val headersCopy = responseHeaders
        conn.disconnect()
        connection = null
        throw HttpDataSource.InvalidResponseCodeException(
          code,
          respMsg,
          null,
          headersCopy,
          dataSpec,
          errBytes
        )
      }

      inputStream = try {
        conn.inputStream
      } catch (t: Throwable) {
        conn.disconnect()
        connection = null
        throw t
      }
      bytesToRead = if (contentLength >= 0L) contentLength else C.LENGTH_UNSET.toLong()
      opened = true
      transferStarted(dataSpec)
      return bytesToRead
    }
  }

  private fun openSingleHop(
    uri: URI,
    method: String,
    body: ByteArray?,
    headers: Map<String, String>,
    remainingMs: Int
  ): HttpURLConnection {
    val conn = (URL(uri.toString()).openConnection() as HttpURLConnection).apply {
      instanceFollowRedirects = false
      requestMethod = method
      connectTimeout = remainingMs.coerceAtLeast(100)
      readTimeout = remainingMs.coerceAtLeast(100)
      useCaches = false
      headers.forEach { (k, v) -> setRequestProperty(k, v) }
    }
    if (method == "POST") {
      try {
        conn.doOutput = true
        val payload = body ?: ByteArray(0)
        conn.setFixedLengthStreamingMode(payload.size)
        if (payload.isNotEmpty()) {
          conn.outputStream.use { it.write(payload) }
        }
      } catch (t: Throwable) {
        conn.disconnect()
        throw t
      }
    }
    return conn
  }

  override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
    if (length == 0) return 0
    if (bytesToRead != C.LENGTH_UNSET.toLong() && bytesRead >= bytesToRead) {
      return C.RESULT_END_OF_INPUT
    }
    val stream = inputStream ?: return C.RESULT_END_OF_INPUT
    val allowedLeft = policy.maxResponseBytes - bytesRead
    if (allowedLeft <= 0L) {
      throw HttpDataSource.HttpDataSourceException(
        JioCodedException(JioErrorCode.JIO_PLAYBACK_ERROR),
        currentDataSpec ?: DataSpec(Uri.EMPTY),
        HttpDataSource.HttpDataSourceException.TYPE_READ
      )
    }
    val toRead = minOf(length.toLong(), allowedLeft).toInt()
    val readCount = stream.read(buffer, offset, toRead)
    if (readCount == -1) return C.RESULT_END_OF_INPUT
    bytesRead += readCount
    bytesTransferred(readCount)
    return readCount
  }

  override fun getUri(): Uri? = finalUri ?: currentDataSpec?.uri

  override fun getResponseCode(): Int = responseCode

  override fun getResponseHeaders(): Map<String, List<String>> = responseHeaders

  override fun setRequestProperty(name: String, value: String) {
    synchronized(dynamicHeaders) {
      dynamicHeaders[name] = value
    }
  }

  override fun clearRequestProperty(name: String) {
    synchronized(dynamicHeaders) {
      dynamicHeaders.remove(name)
    }
  }

  override fun clearAllRequestProperties() {
    synchronized(dynamicHeaders) {
      dynamicHeaders.clear()
    }
  }

  override fun close() {
    try {
      inputStream?.close()
    } catch (_: IOException) {
    } finally {
      inputStream = null
      connection?.disconnect()
      connection = null
      if (opened) {
        opened = false
        transferEnded()
      }
      currentDataSpec = null
    }
  }

  companion object {
    const val DEFAULT_USER_AGENT = "okhttp/4.12.0"
    const val PLAYBACK_USER_AGENT = "plaYtv/7.1.8 (Linux;Android 8.1.0) ExoPlayerLib/2.11.7"

    fun readCapped(stream: InputStream, maxBytes: Long): ByteArray {
      val out = ByteArrayOutputStream()
      val buf = ByteArray(8192)
      var total = 0L
      while (true) {
        val n = stream.read(buf)
        if (n == -1) break
        total += n
        if (total > maxBytes) {
          throw JioCodedException(JioErrorCode.JIO_PLAYBACK_ERROR)
        }
        out.write(buf, 0, n)
      }
      return out.toByteArray()
    }
  }
}

data class JioHttpResponse(
  val code: Int,
  val body: ByteArray,
  val headers: Map<String, List<String>>,
  val dateHeader: String?
)

/**
 * Shared capped HTTPS client built strictly on top of JioHttpDataSource
 * so auth, catalog, EPG, and DRM requests share one audited redirect/SSRF policy.
 */
@UnstableApi
class JioHttpClient(
  private val policy: JioHttpPolicy = JioHttpPolicy(),
  private val userAgent: String = JioHttpDataSource.DEFAULT_USER_AGENT
) {
  fun execute(
    url: String,
    method: String = "GET",
    headers: Map<String, String> = emptyMap(),
    body: ByteArray? = null,
    maxResponseBytes: Long = policy.maxResponseBytes,
    budgetMs: Long = policy.totalBudgetMs
  ): JioHttpResponse {
    val dsPolicy = policy.copy(maxResponseBytes = maxResponseBytes, totalBudgetMs = budgetMs)
    val ds = JioHttpDataSource(dsPolicy, userAgent)
    val httpMethod = when (method.uppercase()) {
      "POST" -> DataSpec.HTTP_METHOD_POST
      "HEAD" -> DataSpec.HTTP_METHOD_HEAD
      else -> DataSpec.HTTP_METHOD_GET
    }
    val spec = DataSpec.Builder()
      .setUri(Uri.parse(url))
      .setHttpMethod(httpMethod)
      .setHttpBody(body)
      .setHttpRequestHeaders(headers)
      .build()
    return try {
      ds.open(spec)
      val out = ByteArrayOutputStream()
      val buf = ByteArray(8192)
      while (true) {
        val n = ds.read(buf, 0, buf.size)
        if (n == C.RESULT_END_OF_INPUT) break
        out.write(buf, 0, n)
      }
      val respHeaders = ds.responseHeaders
      val dateVal = respHeaders.entries
        .firstOrNull { it.key.equals("Date", ignoreCase = true) }
        ?.value?.firstOrNull()
      JioHttpResponse(ds.responseCode, out.toByteArray(), respHeaders, dateVal)
    } finally {
      ds.close()
    }
  }
}
