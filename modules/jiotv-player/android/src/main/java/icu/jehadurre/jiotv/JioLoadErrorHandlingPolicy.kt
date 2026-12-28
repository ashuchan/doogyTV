package icu.jehadurre.jiotv

import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * Load error policy implementing the ADR retry & circuit-breaker matrix:
 * - Non-HTTPS / SSRF / 3012 / permanent DRM deny -> fail fast (0 retries)
 * - HTTP 401/403 -> max 2 refreshes / 60s / channel
 * - HTTP 429 -> async Retry-After (handled outside resolveDataSpec)
 * - HTTP 5xx / network -> capped jittered backoff (500ms, 1.5s, 4s; max 3)
 * - 5 terminal failures in 60s -> 30s circuit breaker open
 */
@UnstableApi
class JioLoadErrorHandlingPolicy(
  private val clockMs: () -> Long = System::currentTimeMillis,
  private val diagnostics: JioDiagnosticsRing = JioDiagnosticsRing(),
  private val isNetworkAvailable: () -> Boolean = { true }
) : DefaultLoadErrorHandlingPolicy(MAX_SERVER_RETRIES) {

  private val refreshWindowByChannel = ConcurrentHashMap<String, ArrayDeque<Long>>()
  private val terminalFailures = ArrayDeque<Long>()
  private val circuitOpenUntilMs = AtomicLong(0L)
  private val lock = Any()

  fun isCircuitOpen(): Boolean {
    val openUntil = circuitOpenUntilMs.get()
    if (openUntil <= 0L) return false
    val now = clockMs()
    if (now >= openUntil) {
      if (circuitOpenUntilMs.compareAndSet(openUntil, 0L)) {
        diagnostics.record(JioDiagEventCode.CIRCUIT_CLOSE)
      }
      return false
    }
    return true
  }

  fun allowTokenRefreshForChannel(channelId: String): Boolean {
    val now = clockMs()
    val deque = refreshWindowByChannel.getOrPut(channelId) { ArrayDeque() }
    synchronized(deque) {
      while (deque.isNotEmpty() && now - deque.first() > WINDOW_MS) {
        deque.removeFirst()
      }
      if (deque.size >= MAX_REFRESHES_PER_CHANNEL) {
        return false
      }
      deque.addLast(now)
      return true
    }
  }

  fun recordTerminalFailure(channelId: String? = null, errorCode: JioErrorCode? = null) {
    val now = clockMs()
    synchronized(lock) {
      while (terminalFailures.isNotEmpty() && now - terminalFailures.first() > WINDOW_MS) {
        terminalFailures.removeFirst()
      }
      terminalFailures.addLast(now)
      if (terminalFailures.size >= CIRCUIT_FAILURE_THRESHOLD) {
        circuitOpenUntilMs.set(now + CIRCUIT_COOLDOWN_MS)
        terminalFailures.clear()
        diagnostics.record(JioDiagEventCode.CIRCUIT_OPEN, channelId = channelId, errorEnum = errorCode)
      }
    }
  }

  fun resetCircuit() {
    synchronized(lock) {
      terminalFailures.clear()
      circuitOpenUntilMs.set(0L)
    }
  }

  override fun getRetryDelayMsFor(loadErrorInfo: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
    if (isCircuitOpen() || !isNetworkAvailable()) {
      return C.TIME_UNSET
    }
    val ex = loadErrorInfo.exception
    if (ex is JioPlanBlockedException) {
      return C.TIME_UNSET
    }
    if (ex is JioCodedException) {
      val code = ex.code
      if (code == JioErrorCode.JIO_INSECURE_TRANSPORT ||
        code == JioErrorCode.JIO_PLAN_3012 ||
        code == JioErrorCode.JIO_DRM_LICENSE_DENIED ||
        code == JioErrorCode.JIO_DRM_UNSUPPORTED
      ) {
        return C.TIME_UNSET
      }
    }
    val cause = ex.cause
    if (cause is JioCodedException &&
      (cause.code == JioErrorCode.JIO_INSECURE_TRANSPORT ||
        cause.code == JioErrorCode.JIO_PLAN_3012 ||
        cause.code == JioErrorCode.JIO_DRM_LICENSE_DENIED)
    ) {
      return C.TIME_UNSET
    }
    if (ex is JioRateLimitedException) {
      return if (loadErrorInfo.errorCount <= 2) {
        ex.retryAfterMs.coerceIn(2_000L, 30_000L)
      } else {
        C.TIME_UNSET
      }
    }
    if (ex is HttpDataSource.InvalidResponseCodeException) {
      val code = ex.responseCode
      if (code == 401 || code == 403) {
        return if (loadErrorInfo.errorCount <= MAX_REFRESHES_PER_CHANNEL) {
          500L * loadErrorInfo.errorCount
        } else {
          C.TIME_UNSET
        }
      }
      if (code == 429) {
        return if (loadErrorInfo.errorCount <= 2) 2_000L * loadErrorInfo.errorCount else C.TIME_UNSET
      }
      if (code in 400..499) {
        return C.TIME_UNSET
      }
      if (code in 500..599) {
        return backoffForAttempt(loadErrorInfo.errorCount)
      }
    }
    return backoffForAttempt(loadErrorInfo.errorCount)
  }

  override fun getMinimumLoadableRetryCount(dataType: Int): Int = MAX_SERVER_RETRIES

  private fun backoffForAttempt(errorCount: Int): Long = when (errorCount) {
    1 -> 500L
    2 -> 1_500L
    3 -> 4_000L
    else -> C.TIME_UNSET
  }

  companion object {
    const val WINDOW_MS = 60_000L
    const val MAX_REFRESHES_PER_CHANNEL = 2
    const val MAX_SERVER_RETRIES = 3
    const val CIRCUIT_FAILURE_THRESHOLD = 5
    const val CIRCUIT_COOLDOWN_MS = 30_000L
  }
}
