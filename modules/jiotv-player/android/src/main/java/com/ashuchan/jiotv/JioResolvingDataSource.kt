package com.ashuchan.jiotv

import android.net.Uri
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.ResolvingDataSource
import java.io.IOException
import java.net.URI

/**
 * Host-scoped ResolvingDataSource resolver that replaces (never appends) Jio Akamai
 * `__hdnea__` / `hdnea` / `hdnts` tokens and syncs the matching Cookie key on
 * allowlisted Jio CDN hosts only.
 */
@UnstableApi
class JioResolvingDataSourceResolver(
  private val channelId: String,
  private val allowedHosts: Set<String> = JioHttpPolicy.DEFAULT_JIO_ALLOWED_HOSTS,
  private val tokenProvider: (channelId: String, budgetMs: Long) -> JioStreamDescriptor,
  private val budgetMs: Long = SingleFlightTokenCoordinator.DEFAULT_BUDGET_MS
) : ResolvingDataSource.Resolver {

  override fun resolveDataSpec(dataSpec: DataSpec): DataSpec {
    if (Thread.interrupted()) {
      Thread.currentThread().interrupt()
      throw IOException("Interrupted before resolving Jio stream URL")
    }
    val rawUrl = dataSpec.uri.toString()
    val uri = try {
      URI(rawUrl)
    } catch (e: Exception) {
      throw IOException(JioErrorCode.JIO_INSECURE_TRANSPORT.safeMessage, e)
    }
    val normalizedHost = JioUrlSecurity.normalizeAndValidateHost(uri.host)
    if (!JioUrlSecurity.isHostAllowlisted(normalizedHost, allowedHosts)) {
      return dataSpec
    }

    val stream = try {
      tokenProvider(channelId, budgetMs)
    } catch (rl: JioRateLimitedException) {
      throw rl
    } catch (ce: JioCodedException) {
      throw IOException(ce.code.safeMessage, ce)
    }
    if (Thread.interrupted()) {
      Thread.currentThread().interrupt()
      throw IOException("Interrupted after resolving Jio stream token")
    }
    if (stream.hdneaToken.isBlank()) {
      return dataSpec
    }

    var nextUrl = rawUrl
    if (nextUrl.contains("__hdnea__=", ignoreCase = true) ||
      nextUrl.contains("hdnea=", ignoreCase = true) ||
      nextUrl.contains("hdnts=", ignoreCase = true)
    ) {
      val param = when {
        nextUrl.contains("__hdnea__=", ignoreCase = true) -> "__hdnea__"
        nextUrl.contains("hdnts=", ignoreCase = true) -> "hdnts"
        else -> "hdnea"
      }
      nextUrl = JioUrlSecurity.replaceQueryParam(nextUrl, param, stream.hdneaToken)
    } else {
      nextUrl = JioUrlSecurity.replaceQueryParam(nextUrl, "__hdnea__", stream.hdneaToken)
    }

    val nextHeaders = LinkedHashMap<String, String>(dataSpec.httpRequestHeaders)
    val existingCookieKey = nextHeaders.keys.firstOrNull { it.equals("Cookie", ignoreCase = true) }
    val existingCookie = existingCookieKey?.let { nextHeaders[it] }.orEmpty()
    if (existingCookieKey != null && existingCookieKey != "Cookie") {
      nextHeaders.remove(existingCookieKey)
    }
    nextHeaders["Cookie"] = JioUrlSecurity.mergeCookieValue(existingCookie, "__hdnea__", stream.hdneaToken)

    return dataSpec.buildUpon()
      .setUri(Uri.parse(nextUrl))
      .setHttpRequestHeaders(nextHeaders)
      .build()
  }
}
