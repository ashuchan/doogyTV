package com.ashuchan.jiotv

/**
 * Closed typed error enum exposed over the Expo Modules bridge.
 * Raw exception messages, URLs, HTTP bodies, OTPs, and tokens never cross to JS.
 */
enum class JioErrorCode(val safeMessage: String) {
  JIO_NETWORK_ERROR("Unable to reach JioTV. Check your internet connection and try again."),
  JIO_AUTH_INVALID_OTP("Invalid OTP. Please check the code and try again."),
  JIO_AUTH_OTP_COOLDOWN("Please wait before requesting another OTP."),
  JIO_AUTH_ATTEMPTS_EXCEEDED("Too many incorrect OTP attempts. Request a new OTP."),
  JIO_AUTH_INVALID_PHONE("Enter a valid 10-digit Indian mobile number."),
  JIO_AUTH_NON_JIO_NUMBER("Please enter an active Jio mobile number."),
  JIO_REAUTH_REQUIRED("Your JioTV session expired. Please sign in again."),
  JIO_PLAN_3012("This channel is not included in your JioTV plan."),
  JIO_GEO_BLOCKED("JioTV is only available on Indian networks."),
  JIO_RATE_LIMITED_429("JioTV is busy right now. Please wait a moment and try again."),
  JIO_INSECURE_TRANSPORT("Blocked an insecure or disallowed network redirect."),
  JIO_DRM_UNSUPPORTED("This device does not support DRM playback for this channel."),
  JIO_DRM_LICENSE_DENIED("DRM license was denied for this channel."),
  JIO_CIRCUIT_OPEN("JioTV playback is temporarily paused after repeated errors."),
  JIO_QUARANTINED("JioTV Mode was paused after repeated crashes. Reset it in Settings."),
  JIO_VAULT_UNAVAILABLE("Secure credential storage is unavailable on this device."),
  JIO_CATALOG_ERROR("Unable to refresh the JioTV channel list."),
  JIO_EPG_ERROR("Unable to load program guide details."),
  JIO_PLAYBACK_ERROR("Unable to play this JioTV channel right now.")
}

enum class JioDiagEventCode {
  ZAP_START,
  ZAP_FIRST_FRAME,
  ZAP_ERROR,
  TOKEN_REFRESH_HIT,
  TOKEN_REFRESH_MISS,
  TOKEN_REFRESH_FAIL,
  EXCHANGETOKEN_ATTEMPT,
  PLAN_3012,
  RATE_LIMIT_429,
  CIRCUIT_OPEN,
  CIRCUIT_CLOSE,
  QUARANTINE_TRIP,
  KEYSTORE_SELF_HEAL,
  DRM_L3_FALLBACK,
  EPG_FETCH,
  EPG_PRUNE,
  CATALOG_SWAP,
  AUTH_OTP_FAIL
}

enum class JioAuthState {
  LOGGED_OUT,
  LOGGED_IN,
  REAUTH_REQUIRED,
  VAULT_UNAVAILABLE
}

enum class JioDrmType {
  NONE,
  HLS_AES128,
  CLEARKEY_INLINE,
  CLEARKEY_REMOTE,
  WIDEVINE
}

/**
 * Closed diagnostics struct with zero free-form string fields to prevent PII/token leakage.
 * `channelId` is strictly regex-validated before storage.
 */
data class JioDiagEvent(
  val timestampMs: Long,
  val eventCode: JioDiagEventCode,
  val httpStatus: Int? = null,
  val channelId: String? = null,
  val durationMs: Long? = null,
  val errorEnum: JioErrorCode? = null
)

class JioDiagnosticsRing(
  private val maxEntries: Int = DEFAULT_CAPACITY,
  private val clockMs: () -> Long = System::currentTimeMillis
) {
  private val lock = Any()
  private val buffer = ArrayDeque<JioDiagEvent>(maxEntries)
  private val counters = LinkedHashMap<JioDiagEventCode, Long>()

  fun record(
    eventCode: JioDiagEventCode,
    httpStatus: Int? = null,
    channelId: String? = null,
    durationMs: Long? = null,
    errorEnum: JioErrorCode? = null
  ) {
    val safeChannelId = channelId?.takeIf { SAFE_CHANNEL_ID_RE.matches(it) }
    val event = JioDiagEvent(
      timestampMs = clockMs(),
      eventCode = eventCode,
      httpStatus = httpStatus,
      channelId = safeChannelId,
      durationMs = durationMs,
      errorEnum = errorEnum
    )
    synchronized(lock) {
      if (buffer.size >= maxEntries) {
        buffer.removeFirst()
      }
      buffer.addLast(event)
      counters[eventCode] = (counters[eventCode] ?: 0L) + 1L
    }
  }

  fun snapshot(): List<JioDiagEvent> = synchronized(lock) {
    buffer.toList()
  }

  fun counterSnapshot(): Map<String, Long> = synchronized(lock) {
    counters.entries.associate { (k, v) -> k.name to v }
  }

  fun clear() {
    synchronized(lock) {
      buffer.clear()
      counters.clear()
    }
  }

  companion object {
    const val DEFAULT_CAPACITY = 200
    val SAFE_CHANNEL_ID_RE = Regex("^[a-zA-Z0-9_-]{1,32}$")
  }
}

class JioCodedException(
  val code: JioErrorCode,
  val httpStatus: Int? = null,
  cause: Throwable? = null
) : java.io.IOException(code.safeMessage, cause)

class JioRateLimitedException(
  val retryAfterMs: Long,
  cause: Throwable? = null
) : java.io.IOException(JioErrorCode.JIO_RATE_LIMITED_429.safeMessage, cause)

class JioPlanBlockedException(
  val channelId: String
) : java.io.IOException(JioErrorCode.JIO_PLAN_3012.safeMessage)

data class JioAuthTokens(
  val ssoToken: String,
  val accessToken: String,
  val refreshToken: String,
  val crmId: String,
  val uniqueId: String,
  val deviceId: String,
  val userId: String,
  val maskedMobile: String,
  val accessTokenExpiryEpochSec: Long = 0L
)

data class JioCatalogChannel(
  val channelId: String,
  val name: String,
  val category: String,
  val language: String,
  val logoUrl: String,
  val isHd: Boolean,
  val drmType: JioDrmType = JioDrmType.NONE,
  val updatedEpochMs: Long = 0L
)

data class JioEpgProgram(
  val channelId: String,
  val startEpochMs: Long,
  val endEpochMs: Long,
  val title: String,
  val description: String = "",
  val category: String = ""
)

data class JioEpgResult(
  val programs: List<JioEpgProgram>,
  val isStale: Boolean
)

data class JioStreamDescriptor(
  val channelId: String,
  val streamUrl: String,
  val licenseUrl: String = "",
  val inlineClearKeyJson: String = "",
  val drmType: JioDrmType = JioDrmType.NONE,
  val isMpd: Boolean = false,
  val hdneaToken: String = "",
  val cookieHeader: String = "",
  val expiresAtElapsedMs: Long = 0L,
  val sessionEpoch: Long = 0L
)
