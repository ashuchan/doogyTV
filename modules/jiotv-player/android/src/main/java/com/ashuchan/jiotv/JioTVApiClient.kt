package com.ashuchan.jiotv

import android.util.Base64
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.HttpDataSource
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.InputStreamReader
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

data class JioEndpoints(
  val sendOtpUrl: String = "https://jiotvapi.media.jio.com/userservice/apis/v1/loginotp/send",
  val verifyOtpUrl: String = "https://jiotvapi.media.jio.com/userservice/apis/v1/loginotp/verify",
  val refreshTokenUrl: String = "https://auth.media.jio.com/tokenservice/apis/v1/refreshtoken?langId=6",
  val otpRefreshUrl: String = "https://tv.media.jio.com/apis/v2.0/loginotp/refresh?langId=6",
  val exchangeTokenUrl: String = "https://jiotvapi.media.jio.com/userservice/apis/v1/loginotp/exchangetoken",
  val getUrlEndpoint: String = "https://jiotvapi.media.jio.com/playback/apis/v1.1/geturl",
  val catalogUrl: String = "https://jiotvapi.cdn.jio.com/apis/v3.1/getMobileChannelList/get/?langId=6&os=android&devicetype=phone&usertype=JIO&version=422",
  val epgUrlTemplate: String = "https://jiotvapi.cdn.jio.com/apis/v1.3/getepg/get?offset=%d&channel_id=%s&langId=6"
)

/**
 * Audited JioTV Mobile API client built strictly on top of JioHttpClient so every request
 * shares the same redirect/SSRF/allowlist/body-cap enforcement.
 */
@UnstableApi
class JioTVApiClient(
  private val httpClient: JioHttpClient = JioHttpClient(),
  private val endpoints: JioEndpoints = JioEndpoints(),
  private val diagnostics: JioDiagnosticsRing = JioDiagnosticsRing(),
  private val clockMs: () -> Long = System::currentTimeMillis
) {
  fun sendOtp(rawMobile: String, coordinator: SingleFlightTokenCoordinator): Int {
    val normalized = AndroidKeyStoreVault.normalizeAndValidateIndianMobile(rawMobile)
      ?: throw JioCodedException(JioErrorCode.JIO_AUTH_INVALID_PHONE)
    return coordinator.withOtpSend {
      val encodedNumber = Base64.encodeToString("+91$normalized".toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
      val body = JSONObject().put("number", encodedNumber).toString().toByteArray(Charsets.UTF_8)
      val resp = executeAuthPost(
        url = endpoints.sendOtpUrl,
        body = body,
        headers = otpHeaders(),
        budgetMs = JioHttpPolicy.AUTH_CATALOG_BUDGET_MS,
        op = "sendOtp"
      )
      if (resp.code == 429) {
        logSafeAuthFailure("sendOtp", JioErrorCode.JIO_RATE_LIMITED_429, httpStatus = 429)
        throw JioRateLimitedException(parseRetryAfterMs(resp.headers))
      }
      if (resp.code in 200..299) {
        return@withOtpSend
      }
      if (resp.code in 400..499) {
        val upstreamCode = extractUpstreamCode(resp.body)
        val bodyText = runCatching { String(resp.body, Charsets.UTF_8) }.getOrDefault("")
        val isNonJio = upstreamCode == 1002 ||
          bodyText.contains("Jio phone number", ignoreCase = true) ||
          bodyText.contains("not a jio", ignoreCase = true)
        if (isNonJio) {
          logSafeAuthFailure("sendOtp", JioErrorCode.JIO_AUTH_NON_JIO_NUMBER, httpStatus = resp.code, upstreamCode = upstreamCode)
          throw JioCodedException(JioErrorCode.JIO_AUTH_NON_JIO_NUMBER, httpStatus = resp.code)
        }
        logSafeAuthFailure("sendOtp", JioErrorCode.JIO_NETWORK_ERROR, httpStatus = resp.code, upstreamCode = upstreamCode)
        throw JioCodedException(JioErrorCode.JIO_NETWORK_ERROR, httpStatus = resp.code)
      }
      logSafeAuthFailure("sendOtp", JioErrorCode.JIO_NETWORK_ERROR, httpStatus = resp.code)
      throw JioCodedException(JioErrorCode.JIO_NETWORK_ERROR, httpStatus = resp.code)
    }
  }

  fun verifyOtp(
    rawMobile: String,
    otpChars: CharArray,
    coordinator: SingleFlightTokenCoordinator
  ): JioAuthTokens {
    val normalized = AndroidKeyStoreVault.normalizeAndValidateIndianMobile(rawMobile)
    if (normalized == null) {
      otpChars.fill('\u0000')
      throw JioCodedException(JioErrorCode.JIO_AUTH_INVALID_PHONE)
    }
    val validOtp = otpChars.size == 6 && otpChars.all { it in '0'..'9' }
    if (!validOtp) {
      otpChars.fill('\u0000')
      throw JioCodedException(JioErrorCode.JIO_AUTH_INVALID_OTP)
    }

    return coordinator.verifyOtpWithCap(otpChars) { chars ->
      val encodedNumber = Base64.encodeToString("+91$normalized".toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
      val androidId = UUID.randomUUID().toString()
      val payload = JSONObject().apply {
        put("number", encodedNumber)
        put("otp", String(chars))
        put("deviceInfo", JSONObject().apply {
          put("consumptionDeviceName", "unknown sdk_google_atv_x86")
          put("info", JSONObject().apply {
            put("type", "android")
            put("platform", JSONObject().put("name", "generic_x86"))
            put("androidId", androidId)
          })
        })
      }.toString().toByteArray(Charsets.UTF_8)

      val resp = executeAuthPost(
        url = endpoints.verifyOtpUrl,
        body = payload,
        headers = otpHeaders(),
        budgetMs = JioHttpPolicy.AUTH_CATALOG_BUDGET_MS,
        op = "verifyOtp"
      )
      if (resp.code == 429) {
        logSafeAuthFailure("verifyOtp", JioErrorCode.JIO_RATE_LIMITED_429, httpStatus = 429)
        throw JioRateLimitedException(parseRetryAfterMs(resp.headers))
      }
      if (resp.code == 400 || resp.code == 401 || resp.code == 403) {
        logSafeAuthFailure("verifyOtp", JioErrorCode.JIO_AUTH_INVALID_OTP, httpStatus = resp.code, upstreamCode = extractUpstreamCode(resp.body))
        return@verifyOtpWithCap null
      }
      if (resp.code !in 200..299) {
        logSafeAuthFailure("verifyOtp", JioErrorCode.JIO_NETWORK_ERROR, httpStatus = resp.code, upstreamCode = extractUpstreamCode(resp.body))
        throw JioCodedException(JioErrorCode.JIO_NETWORK_ERROR, httpStatus = resp.code)
      }
      parseAuthTokens(resp.body, normalized, androidId)
    }
  }

  fun refreshAccessToken(tokens: JioAuthTokens): JioAuthTokens? {
    val refreshHeaders = authHeadersFor(tokens)
    val refreshBody = JSONObject().apply {
      put("appName", APP_NAME)
      put("deviceId", tokens.deviceId)
      put("refreshToken", tokens.refreshToken)
      put("uniqueId", tokens.uniqueId)
    }.toString().toByteArray(Charsets.UTF_8)

    try {
      val resp = executeAuthPost(
        url = endpoints.refreshTokenUrl,
        body = refreshBody,
        headers = refreshHeaders,
        budgetMs = JioHttpPolicy.AUTH_CATALOG_BUDGET_MS,
        op = "refreshToken"
      )
      if (resp.code in 200..299) {
        val json = JSONObject(String(resp.body, Charsets.UTF_8))
        val newAccess = (optNonBlankString(json, "authToken") ?: optNonBlankString(json, "accessToken")).orEmpty()
        val newSso = optNonBlankString(json, "ssoToken") ?: tokens.ssoToken
        val newRefresh = optNonBlankString(json, "refreshToken") ?: tokens.refreshToken
        if (newAccess.isNotBlank()) {
          return tokens.copy(accessToken = newAccess, ssoToken = newSso, refreshToken = newRefresh)
        }
      }
    } catch (_: Exception) {
      // Fall through to 1x otpRefresh -> exchangetoken recovery
    }

    return try {
      diagnostics.record(JioDiagEventCode.EXCHANGETOKEN_ATTEMPT)
      val otpRefreshResp = httpClient.execute(
        url = endpoints.otpRefreshUrl,
        method = "GET",
        headers = authHeadersFor(tokens),
        maxResponseBytes = JioHttpPolicy.MAX_AUTH_DRM_BYTES,
        budgetMs = JioHttpPolicy.AUTH_CATALOG_BUDGET_MS
      )
      if (otpRefreshResp.code !in 200..299) return null
      val exchangeResp = executeAuthPost(
        url = endpoints.exchangeTokenUrl,
        body = JSONObject().put("ssoToken", tokens.ssoToken).toString().toByteArray(Charsets.UTF_8),
        headers = authHeadersFor(tokens),
        budgetMs = JioHttpPolicy.AUTH_CATALOG_BUDGET_MS,
        op = "exchangeToken"
      )
      if (exchangeResp.code !in 200..299) return null
      val json = JSONObject(String(exchangeResp.body, Charsets.UTF_8))
      val exchangedAccess = (optNonBlankString(json, "authToken") ?: optNonBlankString(json, "accessToken")).orEmpty()
      val exchangedSso = optNonBlankString(json, "ssoToken") ?: tokens.ssoToken
      if (exchangedAccess.isBlank()) null
      else tokens.copy(
        accessToken = exchangedAccess,
        ssoToken = exchangedSso,
        refreshToken = optNonBlankString(json, "refreshToken") ?: tokens.refreshToken
      )
    } catch (_: Exception) {
      null
    }
  }

  fun fetchPlaybackUrl(
    channelId: String,
    tokens: JioAuthTokens,
    coordinator: SingleFlightTokenCoordinator
  ): JioStreamDescriptor {
    val safeId = channelId.trim()
    val encodedId = URLEncoder.encode(safeId, "UTF-8")
    val formBody = "stream_type=Live&channel_id=$encodedId".toByteArray(Charsets.UTF_8)
    val headers = getUrlHeadersFor(tokens, safeId)

    val resp = try {
      httpClient.execute(
        url = endpoints.getUrlEndpoint,
        method = "POST",
        headers = headers,
        body = formBody,
        maxResponseBytes = JioHttpPolicy.MAX_GETURL_BYTES,
        budgetMs = GETURL_BUDGET_MS
      )
    } catch (e: HttpDataSource.InvalidResponseCodeException) {
      when (e.responseCode) {
        429 -> throw JioRateLimitedException(parseRetryAfterMs(e.headerFields), cause = e)
        451 -> throw JioCodedException(JioErrorCode.JIO_GEO_BLOCKED, httpStatus = 451, cause = e)
        401, 419 -> throw JioCodedException(JioErrorCode.JIO_REAUTH_REQUIRED, httpStatus = e.responseCode, cause = e)
        403 -> {
          if (isNotInPlanBody(e.responseBody)) throw JioPlanBlockedException(safeId)
          throw JioCodedException(JioErrorCode.JIO_REAUTH_REQUIRED, httpStatus = 403, cause = e)
        }
        else -> {
          val errCode = extractUpstreamCode(e.responseBody)
          if (errCode == 3012) throw JioPlanBlockedException(safeId)
          if (errCode in GEO_ERROR_CODES) throw JioCodedException(JioErrorCode.JIO_GEO_BLOCKED, httpStatus = e.responseCode, cause = e)
          throw JioCodedException(JioErrorCode.JIO_PLAYBACK_ERROR, httpStatus = e.responseCode, cause = e)
        }
      }
    } catch (e: JioCodedException) {
      throw e
    } catch (e: Exception) {
      val nested = e.cause as? JioCodedException
      if (nested != null) throw nested
      throw JioCodedException(JioErrorCode.JIO_NETWORK_ERROR, cause = e)
    }

    val json = try {
      JSONObject(String(resp.body, Charsets.UTF_8))
    } catch (e: Exception) {
      throw JioCodedException(JioErrorCode.JIO_PLAYBACK_ERROR, cause = e)
    }

    val upstreamCode = json.optInt("code", 200)
    if (upstreamCode == 3012) throw JioPlanBlockedException(safeId)
    if (upstreamCode in GEO_ERROR_CODES) throw JioCodedException(JioErrorCode.JIO_GEO_BLOCKED, httpStatus = upstreamCode)

    val mpdObj = json.optJSONObject("mpd")
    val hlsUrl = optNonBlankString(json, "result").orEmpty()
    val mpdUrl = mpdObj?.let { optNonBlankString(it, "result") }.orEmpty()
    val mpdKey = mpdObj?.let { optNonBlankString(it, "key") }.orEmpty()

    val isMpd = mpdUrl.isNotBlank()
    val streamUrl = if (isMpd) mpdUrl else hlsUrl
    if (streamUrl.isBlank()) {
      throw JioCodedException(JioErrorCode.JIO_PLAYBACK_ERROR)
    }

    val drmType = when {
      mpdKey.startsWith("{") -> JioDrmType.CLEARKEY_INLINE
      mpdKey.startsWith("https://") && mpdKey.contains("clearkey", ignoreCase = true) -> JioDrmType.CLEARKEY_REMOTE
      mpdKey.startsWith("https://") -> JioDrmType.WIDEVINE
      else -> JioDrmType.NONE
    }

    val hdnea = SingleFlightTokenCoordinator.extractHdneaToken(streamUrl)
    val expSec = SingleFlightTokenCoordinator.extractExpEpochSec(hdnea)
    val expiresElapsed = coordinator.computeMonotonicExpiryElapsedMs(resp.dateHeader, expSec)

    return JioStreamDescriptor(
      channelId = safeId,
      streamUrl = streamUrl,
      licenseUrl = if (drmType == JioDrmType.WIDEVINE || drmType == JioDrmType.CLEARKEY_REMOTE) mpdKey else "",
      inlineClearKeyJson = if (drmType == JioDrmType.CLEARKEY_INLINE) mpdKey else "",
      drmType = drmType,
      isMpd = isMpd,
      hdneaToken = hdnea,
      cookieHeader = if (hdnea.isNotBlank()) "__hdnea__=$hdnea" else "",
      expiresAtElapsedMs = expiresElapsed
    )
  }

  fun syncCatalog(cacheDb: JioTVCacheDb): Int {
    val resp = try {
      httpClient.execute(
        url = endpoints.catalogUrl,
        method = "GET",
        headers = mapOf("Accept" to "application/json"),
        maxResponseBytes = JioHttpPolicy.MAX_CATALOG_BYTES,
        budgetMs = JioHttpPolicy.AUTH_CATALOG_BUDGET_MS
      )
    } catch (e: JioCodedException) {
      throw e
    } catch (e: Exception) {
      val nested = e.cause as? JioCodedException
      if (nested != null) throw nested
      throw JioCodedException(JioErrorCode.JIO_CATALOG_ERROR, cause = e)
    }
    if (resp.code !in 200..299) {
      throw JioCodedException(JioErrorCode.JIO_CATALOG_ERROR, httpStatus = resp.code)
    }
    val swapped = try {
      InputStreamReader(ByteArrayInputStream(resp.body), Charsets.UTF_8).use { reader ->
        cacheDb.parseAndSwapCatalogStream(reader)
      }
    } catch (e: Exception) {
      throw JioCodedException(JioErrorCode.JIO_CATALOG_ERROR, cause = e)
    }
    if (swapped == 0) {
      throw JioCodedException(JioErrorCode.JIO_CATALOG_ERROR)
    }
    diagnostics.record(JioDiagEventCode.CATALOG_SWAP)
    return swapped
  }

  fun fetchAndCacheEpg(channelId: String, cacheDb: JioTVCacheDb, offset: Int = 0): JioEpgResult {
    val startMs = clockMs()
    val safeId = channelId.trim()
    val url = String.format(java.util.Locale.US, endpoints.epgUrlTemplate, offset, URLEncoder.encode(safeId, "UTF-8"))
    val resp = try {
      httpClient.execute(
        url = url,
        method = "GET",
        headers = mapOf("Accept" to "application/json"),
        maxResponseBytes = JioHttpPolicy.MAX_EPG_BYTES,
        budgetMs = JioHttpPolicy.AUTH_CATALOG_BUDGET_MS
      )
    } catch (e: JioCodedException) {
      throw e
    } catch (e: Exception) {
      val nested = e.cause as? JioCodedException
      if (nested != null) throw nested
      throw JioCodedException(JioErrorCode.JIO_EPG_ERROR, cause = e)
    }
    if (resp.code !in 200..299) {
      throw JioCodedException(JioErrorCode.JIO_EPG_ERROR, httpStatus = resp.code)
    }

    val programs = ArrayList<JioEpgProgram>()
    try {
      val json = JSONObject(String(resp.body, Charsets.UTF_8))
      val arr = json.optJSONArray("epg")
      if (arr != null) {
        for (i in 0 until arr.length()) {
          val item = arr.optJSONObject(i) ?: continue
          val start = item.optLong("startEpoch", 0L)
          val end = item.optLong("endEpoch", 0L)
          val title = optNonBlankString(item, "showname").orEmpty()
          if (title.isBlank() || end <= start) continue
          programs.add(
            JioEpgProgram(
              channelId = safeId,
              startEpochMs = start,
              endEpochMs = end,
              title = title,
              description = optNonBlankString(item, "description").orEmpty(),
              category = optNonBlankString(item, "showCategory").orEmpty()
            )
          )
        }
      }
    } catch (e: Exception) {
      throw JioCodedException(JioErrorCode.JIO_EPG_ERROR, cause = e)
    }

    val cacheControl = resp.headers.entries
      .firstOrNull { it.key.equals("Cache-Control", ignoreCase = true) }
      ?.value?.firstOrNull()
    val maxAgeSec = parseMaxAgeSec(cacheControl)
    val etag = resp.headers.entries
      .firstOrNull { it.key.equals("ETag", ignoreCase = true) }
      ?.value?.firstOrNull()

    cacheDb.upsertEpgPrograms(safeId, programs, serverMaxAgeSec = maxAgeSec, etag = etag)
    diagnostics.record(JioDiagEventCode.EPG_FETCH, channelId = safeId, durationMs = (clockMs() - startMs).coerceAtLeast(0L))
    return cacheDb.getEpgForChannel(safeId)
  }

  fun authHeadersFor(tokens: JioAuthTokens): Map<String, String> = linkedMapOf(
    "appname" to APP_NAME,
    "os" to "android",
    "devicetype" to "phone",
    "isott" to "false",
    "versionCode" to VERSION_CODE,
    "appkey" to APP_KEY,
    "channel_id" to "",
    "accesstoken" to tokens.accessToken,
    "ssotoken" to tokens.ssoToken,
    "crmid" to tokens.crmId,
    "subscriberId" to tokens.crmId,
    "uniqueId" to tokens.uniqueId,
    "deviceId" to tokens.deviceId,
    "userId" to tokens.userId
  )

  fun getUrlHeadersFor(tokens: JioAuthTokens, channelId: String): Map<String, String> {
    val srno = SimpleDateFormat("yyyyMMdd", Locale.US).apply {
      timeZone = TimeZone.getTimeZone("UTC")
    }.format(Date(clockMs()))
    return linkedMapOf(
      "Appkey" to APP_KEY,
      "Devicetype" to "phone",
      "Os" to "android",
      "Deviceid" to tokens.deviceId,
      "Osversion" to "13",
      "Dm" to "Google Pixel 5",
      "Uniqueid" to tokens.uniqueId.ifBlank { tokens.deviceId },
      "Usergroup" to USER_GROUP,
      "Languageid" to "6",
      "Langid" to "6",
      "Userid" to tokens.userId,
      "Sid" to DEFAULT_SID,
      "Crmid" to tokens.crmId,
      "Isott" to "false",
      "Channel_id" to channelId,
      "channelid" to channelId,
      "srno" to srno,
      "ssoToken" to tokens.ssoToken,
      "Accesstoken" to tokens.accessToken,
      "Subscriberid" to tokens.crmId,
      "analyticsId" to tokens.deviceId,
      "Lbcookie" to "1",
      "Versioncode" to VERSION_CODE,
      "Content-Type" to "application/x-www-form-urlencoded"
    )
  }

  fun licenseHeadersFor(tokens: JioAuthTokens, channelId: String): Map<String, String> {
    val licSrno = SimpleDateFormat("yyMMddHHmmss", Locale.US).apply {
      timeZone = TimeZone.getTimeZone("UTC")
    }.format(Date(clockMs())) + "000"
    return linkedMapOf(
      "appName" to APP_NAME,
      "appkey" to APP_KEY,
      "x-platform" to "android",
      "os" to "android",
      "devicetype" to "phone",
      "osVersion" to "13",
      "srno" to licSrno,
      "channelid" to channelId,
      "channel_id" to channelId,
      "usergroup" to USER_GROUP,
      "lbcookie" to "1",
      "versionCode" to VERSION_CODE,
      "ssotoken" to tokens.ssoToken,
      "accesstoken" to tokens.accessToken,
      "crmid" to tokens.crmId,
      "subscriberId" to tokens.crmId,
      "uniqueId" to tokens.uniqueId,
      "deviceId" to tokens.deviceId,
      "userId" to tokens.userId,
      "isott" to "false"
    )
  }

  private fun executeAuthPost(
    url: String,
    body: ByteArray,
    headers: Map<String, String>,
    budgetMs: Long = JioHttpPolicy.AUTH_CATALOG_BUDGET_MS,
    op: String = "httpPost"
  ): JioHttpResponse =
    try {
      httpClient.execute(
        url = url,
        method = "POST",
        headers = headers,
        body = body,
        maxResponseBytes = JioHttpPolicy.MAX_AUTH_DRM_BYTES,
        budgetMs = budgetMs
      )
    } catch (e: HttpDataSource.InvalidResponseCodeException) {
      JioHttpResponse(e.responseCode, e.responseBody, e.headerFields, null)
    } catch (e: JioCodedException) {
      logSafeAuthFailure(op, e.code, httpStatus = e.httpStatus, causeClass = e.cause?.javaClass?.simpleName)
      throw e
    } catch (e: Exception) {
      val nested = e.cause as? JioCodedException
      if (nested != null) {
        logSafeAuthFailure(op, nested.code, httpStatus = nested.httpStatus, causeClass = nested.cause?.javaClass?.simpleName)
        throw nested
      }
      logSafeAuthFailure(op, JioErrorCode.JIO_NETWORK_ERROR, causeClass = e.javaClass.simpleName)
      throw JioCodedException(JioErrorCode.JIO_NETWORK_ERROR, cause = e)
    }

  private fun logSafeAuthFailure(
    op: String,
    code: JioErrorCode,
    httpStatus: Int? = null,
    upstreamCode: Int? = null,
    causeClass: String? = null
  ) {
    val diagEvent = if (op == "sendOtp" || op == "verifyOtp") {
      JioDiagEventCode.AUTH_OTP_FAIL
    } else {
      JioDiagEventCode.TOKEN_REFRESH_FAIL
    }
    diagnostics.record(diagEvent, httpStatus = httpStatus, errorEnum = code)
    runCatching {
      android.util.Log.w(
        "JioTV",
        "$op failed code=${code.name} http=${httpStatus ?: -1} upstream=${upstreamCode ?: -1} cause=${causeClass ?: "none"}"
      )
    }
  }

  private fun parseAuthTokens(body: ByteArray, normalizedMobile: String, fallbackDeviceId: String): JioAuthTokens? {
    val json = JSONObject(String(body, Charsets.UTF_8))
    val sso = optNonBlankString(json, "ssoToken").orEmpty()
    val access = (optNonBlankString(json, "authToken") ?: optNonBlankString(json, "accessToken")).orEmpty()
    if (sso.isBlank() && access.isBlank()) return null
    val userObj = json.optJSONObject("sessionAttributes")?.optJSONObject("user")
    val subscriberId = userObj?.let { optNonBlankString(it, "subscriberId") }.orEmpty()
    val uniqueId = userObj?.let { optNonBlankString(it, "unique") }.orEmpty()
    val uid = userObj?.let { optNonBlankString(it, "uid") } ?: subscriberId
    val resolvedDeviceId = optNonBlankString(json, "deviceId") ?: fallbackDeviceId
    return JioAuthTokens(
      ssoToken = sso,
      accessToken = access,
      refreshToken = optNonBlankString(json, "refreshToken").orEmpty(),
      crmId = subscriberId,
      uniqueId = uniqueId,
      deviceId = resolvedDeviceId,
      userId = uid,
      maskedMobile = AndroidKeyStoreVault.maskIndianMobile(normalizedMobile)
    )
  }

  private fun otpHeaders(): Map<String, String> = mapOf(
    "appname" to APP_NAME,
    "os" to "android",
    "devicetype" to "phone",
    "Content-Type" to "application/json"
  )

  companion object {
    const val APP_NAME = "RJIL_JioTV"
    const val APP_KEY = "NzNiMDhlYzQyNjJm"
    const val VERSION_CODE = "422"
    const val USER_GROUP = "tvYR7NSNn7rymo3F"
    // Required static Sid header parity from pinned adyukt/livetv@8c02be40 (JioApiClient.kt:809).
    const val DEFAULT_SID = "892898ba-f9de-4572-b6c2-e717b0ad"
    const val GETURL_BUDGET_MS = 10_000L
    private val GEO_ERROR_CODES = setOf(451, 3001, 3013)

    internal fun isNotInPlanBody(body: ByteArray): Boolean {
      if (body.isEmpty()) return false
      if (extractUpstreamCode(body) == 3012) return true
      val text = runCatching { String(body, Charsets.UTF_8) }.getOrDefault("")
      return text.contains("No eligible plans", ignoreCase = true)
    }

    internal fun optNonBlankString(json: JSONObject, key: String): String? {
      if (!json.has(key) || json.isNull(key)) return null
      val value = json.optString(key, "").trim()
      return value.takeIf { it.isNotBlank() }
    }

    fun parseRetryAfterMs(headers: Map<String, List<String>>): Long {
      val raw = headers.entries
        .firstOrNull { it.key.equals("Retry-After", ignoreCase = true) }
        ?.value?.firstOrNull()?.trim()
      val secs = raw?.toLongOrNull()
      return if (secs != null && secs > 0L) {
        (secs * 1000L).coerceIn(SingleFlightTokenCoordinator.MIN_RETRY_AFTER_MS, SingleFlightTokenCoordinator.MAX_RETRY_AFTER_MS)
      } else {
        SingleFlightTokenCoordinator.MIN_RETRY_AFTER_MS
      }
    }

    fun parseMaxAgeSec(cacheControl: String?): Long? {
      if (cacheControl.isNullOrBlank()) return null
      return Regex("max-age=(\\d+)", RegexOption.IGNORE_CASE)
        .find(cacheControl)?.groupValues?.get(1)?.toLongOrNull()
    }

    fun extractUpstreamCode(body: ByteArray): Int? = try {
      if (body.isEmpty()) null else JSONObject(String(body, Charsets.UTF_8)).optInt("code", -1).takeIf { it > 0 }
    } catch (_: Exception) {
      null
    }
  }
}
