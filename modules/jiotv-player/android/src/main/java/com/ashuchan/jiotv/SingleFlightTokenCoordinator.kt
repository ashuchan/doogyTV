package com.ashuchan.jiotv

import android.content.Context
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

interface OtpThrottleStore {
  fun readLong(key: String, default: Long): Long
  fun writeLong(key: String, value: Long)
  fun readInt(key: String, default: Int): Int
  fun writeInt(key: String, value: Int)
  fun addBlockedChannel(channelId: String)
  fun isChannelBlocked(channelId: String): Boolean
  fun clearBlockedChannels()
}

class InMemoryOtpThrottleStore : OtpThrottleStore {
  private val longs = ConcurrentHashMap<String, Long>()
  private val ints = ConcurrentHashMap<String, Int>()
  private val blocked = ConcurrentHashMap.newKeySet<String>()

  override fun readLong(key: String, default: Long): Long = longs[key] ?: default
  override fun writeLong(key: String, value: Long) { longs[key] = value }
  override fun readInt(key: String, default: Int): Int = ints[key] ?: default
  override fun writeInt(key: String, value: Int) { ints[key] = value }
  override fun addBlockedChannel(channelId: String) { blocked.add(channelId) }
  override fun isChannelBlocked(channelId: String): Boolean = channelId in blocked
  override fun clearBlockedChannels() { blocked.clear() }
}

/**
 * SharedPreferences-backed OTP throttle and 3012 channel-block store so cooldowns
 * and attempt caps survive app restarts and process death.
 */
class SharedPrefsOtpThrottleStore(context: Context) : OtpThrottleStore {
  private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  override fun readLong(key: String, default: Long): Long = prefs.getLong(key, default)
  override fun writeLong(key: String, value: Long) { prefs.edit().putLong(key, value).apply() }
  override fun readInt(key: String, default: Int): Int = prefs.getInt(key, default)
  override fun writeInt(key: String, value: Int) { prefs.edit().putInt(key, value).apply() }

  override fun addBlockedChannel(channelId: String) {
    synchronized(this) {
      val next = HashSet(prefs.getStringSet(KEY_BLOCKED_CHANNELS, emptySet()).orEmpty())
      next.add(channelId)
      prefs.edit().putStringSet(KEY_BLOCKED_CHANNELS, next).apply()
    }
  }

  override fun isChannelBlocked(channelId: String): Boolean =
    prefs.getStringSet(KEY_BLOCKED_CHANNELS, emptySet()).orEmpty().contains(channelId)

  override fun clearBlockedChannels() {
    prefs.edit().remove(KEY_BLOCKED_CHANNELS).apply()
  }

  companion object {
    const val PREFS_NAME = "doggytv_jiotv_throttle"
    private const val KEY_BLOCKED_CHANNELS = "blocked_3012_channels"
  }
}

/**
 * Coordinates single-flight stream token renewal, monotonic server-Date TTL anchoring,
 * sessionEpoch-fenced vault writes, interruptible sync-to-async bridging for Media3 threads,
 * persisted OTP send cooldowns/attempt caps, and 3012 fail-fast markers.
 */
class SingleFlightTokenCoordinator(
  private val vault: AndroidKeyStoreVault,
  private val throttleStore: OtpThrottleStore = InMemoryOtpThrottleStore(),
  private val diagnostics: JioDiagnosticsRing = JioDiagnosticsRing(),
  private val wallClockMs: () -> Long = System::currentTimeMillis,
  private val elapsedRealtimeMs: () -> Long = { System.nanoTime() / 1_000_000L },
  private val streamFetcher: (channelId: String, tokens: JioAuthTokens) -> JioStreamDescriptor,
  private val tokenRefresher: (tokens: JioAuthTokens) -> JioAuthTokens?,
  private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
) {
  private data class FlightKey(val channelId: String, val zapGeneration: Long)
  private class InFlight(
    val deferred: Deferred<JioStreamDescriptor>,
    val waiters: AtomicInteger = AtomicInteger(0)
  )

  private val streamCache = ConcurrentHashMap<String, JioStreamDescriptor>()
  private val inFlight = ConcurrentHashMap<FlightKey, InFlight>()
  private val authRefreshWindowByChannel = ConcurrentHashMap<String, ArrayDeque<Long>>()
  private val rateLimitedUntilElapsedMs = AtomicLong(0L)
  private val zapGeneration = AtomicLong(0L)
  private val refreshLock = Any()
  private val otpLock = Any()
  private val streamCacheLock = Any()
  private var otpSendInFlight: Boolean = false

  fun currentZapGeneration(): Long = zapGeneration.get()
  fun cachedStreamCount(): Int = streamCache.size

  fun putStreamDescriptorBounded(channelId: String, descriptor: JioStreamDescriptor) {
    val now = elapsedRealtimeMs()
    synchronized(streamCacheLock) {
      if (streamCache.size >= MAX_CACHE_ENTRIES && !streamCache.containsKey(channelId)) {
        val iterator = streamCache.entries.iterator()
        while (iterator.hasNext()) {
          val entry = iterator.next()
          if (entry.value.expiresAtElapsedMs <= now) {
            iterator.remove()
          }
        }
      }
      if (streamCache.size >= MAX_CACHE_ENTRIES && !streamCache.containsKey(channelId)) {
        val inFlightChannelIds = inFlight.keys.map { it.channelId }.toSet()
        val evictTarget = streamCache.entries
          .filter { it.key !in inFlightChannelIds }
          .minByOrNull { it.value.expiresAtElapsedMs }
        if (evictTarget != null) {
          streamCache.remove(evictTarget.key)
        } else {
          val fallbackTarget = streamCache.entries.minByOrNull { it.value.expiresAtElapsedMs }
          if (fallbackTarget != null) {
            streamCache.remove(fallbackTarget.key)
          }
        }
      }
      streamCache[channelId] = descriptor

      if (authRefreshWindowByChannel.size > MAX_CACHE_ENTRIES) {
        val excess = authRefreshWindowByChannel.size - MAX_CACHE_ENTRIES
        val toRemove = authRefreshWindowByChannel.keys.take(excess)
        toRemove.forEach { authRefreshWindowByChannel.remove(it) }
      }
    }
  }

  fun trimCaches(critical: Boolean) {
    synchronized(streamCacheLock) {
      if (critical) {
        val inFlightChannelIds = inFlight.keys.map { it.channelId }.toSet()
        val toRemove = streamCache.keys.filter { it !in inFlightChannelIds }
        toRemove.forEach { streamCache.remove(it) }
        authRefreshWindowByChannel.clear()
      } else {
        val now = elapsedRealtimeMs()
        val it = streamCache.entries.iterator()
        while (it.hasNext()) {
          if (it.next().value.expiresAtElapsedMs <= now) {
            it.remove()
          }
        }
        if (streamCache.size > MAX_CACHE_ENTRIES / 2) {
          val inFlightChannelIds = inFlight.keys.map { it.channelId }.toSet()
          val excess = streamCache.size - (MAX_CACHE_ENTRIES / 2)
          val toEvict = streamCache.entries
            .filter { it.key !in inFlightChannelIds }
            .sortedBy { it.value.expiresAtElapsedMs }
            .take(excess)
            .map { it.key }
          toEvict.forEach { streamCache.remove(it) }
        }
      }
    }
  }

  fun advanceZapGeneration(): Long {
    val next = zapGeneration.incrementAndGet()
    cancelFlightsBefore(next)
    return next
  }

  fun advanceZapGenerationIfCurrent(expectedGen: Long): Long? {
    val next = expectedGen + 1L
    if (!zapGeneration.compareAndSet(expectedGen, next)) {
      return null
    }
    cancelFlightsBefore(next)
    return next
  }

  private fun cancelFlightsBefore(next: Long) {
    inFlight.entries.toList().forEach { (key, flight) ->
      if (key.zapGeneration < next) {
        inFlight.remove(key, flight)
        flight.deferred.cancel()
      }
    }
  }

  fun clearAllStreams() {
    advanceZapGeneration()
    synchronized(streamCacheLock) {
      streamCache.clear()
      authRefreshWindowByChannel.clear()
    }
  }

  fun invalidateChannel(channelId: String) {
    streamCache.remove(channelId)
  }

  fun recordRateLimit(retryAfterMs: Long) {
    val clamped = retryAfterMs.coerceIn(MIN_RETRY_AFTER_MS, MAX_RETRY_AFTER_MS)
    rateLimitedUntilElapsedMs.set(elapsedRealtimeMs() + clamped)
    diagnostics.record(JioDiagEventCode.RATE_LIMIT_429, httpStatus = 429)
  }

  fun activeRateLimitRemainingMs(): Long {
    val rem = rateLimitedUntilElapsedMs.get() - elapsedRealtimeMs()
    return if (rem > 0L) rem else 0L
  }

  /**
   * Synchronous interruptible entry point for Media3 loader/DRM threads.
   * Never uses un-interruptible runBlocking; cancels shared Deferred only when active waiters == 0
   * or zapGeneration advances.
   */
  @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
  fun getActiveStreamBlocking(
    channelId: String,
    budgetMs: Long = DEFAULT_BUDGET_MS
  ): JioStreamDescriptor {
    if (Thread.interrupted()) {
      Thread.currentThread().interrupt()
      throw InterruptedException("Interrupted before token lookup")
    }
    if (throttleStore.isChannelBlocked(channelId)) {
      diagnostics.record(JioDiagEventCode.PLAN_3012, channelId = channelId, errorEnum = JioErrorCode.JIO_PLAN_3012)
      throw JioPlanBlockedException(channelId)
    }
    val rlRemaining = activeRateLimitRemainingMs()
    if (rlRemaining > 0L) {
      throw JioRateLimitedException(rlRemaining)
    }

    val gen = zapGeneration.get()
    val epoch = vault.currentEpoch()
    val cached = streamCache[channelId]
    val nowElapsed = elapsedRealtimeMs()
    if (cached != null &&
      cached.sessionEpoch == epoch &&
      (cached.expiresAtElapsedMs - nowElapsed) > REFRESH_LEAD_MS
    ) {
      diagnostics.record(JioDiagEventCode.TOKEN_REFRESH_HIT, channelId = channelId)
      return cached
    }

    diagnostics.record(JioDiagEventCode.TOKEN_REFRESH_MISS, channelId = channelId)
    val key = FlightKey(channelId, gen)
    val flight = inFlight.compute(key) { _, existing ->
      if (existing != null && existing.deferred.isActive) {
        existing.waiters.incrementAndGet()
        existing
      } else {
        val created = scope.async { fetchStreamInternal(channelId, epoch) }
        InFlight(created, AtomicInteger(1))
      }
    }!!

    val future = CompletableFuture<JioStreamDescriptor>()
    flight.deferred.invokeOnCompletion { err ->
      if (err == null) {
        try {
          future.complete(flight.deferred.getCompleted())
        } catch (t: Throwable) {
          future.completeExceptionally(t)
        }
      } else {
        future.completeExceptionally(err)
      }
    }

    return try {
      val result = future.get(budgetMs.coerceAtLeast(100L), TimeUnit.MILLISECONDS)
      releaseFlight(key, flight, cancelIfAbandoned = false)
      result
    } catch (te: TimeoutException) {
      releaseFlight(key, flight, cancelIfAbandoned = true)
      throw JioCodedException(JioErrorCode.JIO_NETWORK_ERROR, cause = te)
    } catch (ie: InterruptedException) {
      releaseFlight(key, flight, cancelIfAbandoned = true)
      Thread.currentThread().interrupt()
      throw ie
    } catch (ee: ExecutionException) {
      releaseFlight(key, flight, cancelIfAbandoned = false)
      when (val cause = ee.cause) {
        is JioPlanBlockedException -> throw cause
        is JioRateLimitedException -> throw cause
        is JioCodedException -> throw cause
        is CancellationException -> throw InterruptedException("Token lookup cancelled")
        else -> throw JioCodedException(JioErrorCode.JIO_NETWORK_ERROR, cause = cause)
      }
    }
  }

  private fun releaseFlight(
    key: FlightKey,
    flight: InFlight,
    cancelIfAbandoned: Boolean
  ) {
    val staleGen = cancelIfAbandoned && zapGeneration.get() != key.zapGeneration
    inFlight.computeIfPresent(key) { _, current ->
      if (current !== flight) {
        current
      } else {
        val remaining = current.waiters.decrementAndGet()
        if (remaining <= 0 || staleGen) {
          if (cancelIfAbandoned) {
            current.deferred.cancel()
          }
          null
        } else {
          current
        }
      }
    }
  }

  private fun allowAuthRefreshForChannel(channelId: String): Boolean {
    val now = elapsedRealtimeMs()
    val deque = authRefreshWindowByChannel.getOrPut(channelId) { ArrayDeque() }
    synchronized(deque) {
      while (deque.isNotEmpty() && now - deque.first() > AUTH_REFRESH_WINDOW_MS) {
        deque.removeFirst()
      }
      if (deque.size >= MAX_AUTH_REFRESHES_PER_CHANNEL) {
        return false
      }
      deque.addLast(now)
      return true
    }
  }

  private fun cacheAndReturnIfCurrentEpoch(
    channelId: String,
    fresh: JioStreamDescriptor,
    startEpoch: Long
  ): JioStreamDescriptor {
    if (vault.currentEpoch() == startEpoch) {
      val anchored = fresh.copy(sessionEpoch = startEpoch)
      putStreamDescriptorBounded(channelId, anchored)
      return anchored
    }
    throw JioCodedException(JioErrorCode.JIO_REAUTH_REQUIRED)
  }

  private fun fetchStreamInternal(channelId: String, startEpoch: Long): JioStreamDescriptor {
    val tokens = vault.getCachedTokens() ?: vault.load()
      ?: throw JioCodedException(JioErrorCode.JIO_REAUTH_REQUIRED)

    return try {
      cacheAndReturnIfCurrentEpoch(channelId, streamFetcher(channelId, tokens), startEpoch)
    } catch (pb: JioPlanBlockedException) {
      throttleStore.addBlockedChannel(channelId)
      diagnostics.record(JioDiagEventCode.PLAN_3012, channelId = channelId, errorEnum = JioErrorCode.JIO_PLAN_3012)
      throw pb
    } catch (rl: JioRateLimitedException) {
      recordRateLimit(rl.retryAfterMs)
      throw rl
    } catch (e: JioCodedException) {
      if (e.code != JioErrorCode.JIO_REAUTH_REQUIRED) {
        diagnostics.record(JioDiagEventCode.TOKEN_REFRESH_FAIL, channelId = channelId, errorEnum = e.code)
        throw e
      }
      if (vault.currentEpoch() != startEpoch || !allowAuthRefreshForChannel(channelId)) {
        diagnostics.record(JioDiagEventCode.TOKEN_REFRESH_FAIL, channelId = channelId, errorEnum = JioErrorCode.JIO_REAUTH_REQUIRED)
        throw e
      }
      val refreshedOk = refreshSessionBlocking()
      if (!refreshedOk || vault.currentEpoch() != startEpoch) {
        diagnostics.record(JioDiagEventCode.TOKEN_REFRESH_FAIL, channelId = channelId, errorEnum = JioErrorCode.JIO_REAUTH_REQUIRED)
        throw JioCodedException(JioErrorCode.JIO_REAUTH_REQUIRED)
      }
      val refreshedTokens = vault.getCachedTokens() ?: vault.load()
        ?: throw JioCodedException(JioErrorCode.JIO_REAUTH_REQUIRED)
      try {
        cacheAndReturnIfCurrentEpoch(channelId, streamFetcher(channelId, refreshedTokens), startEpoch)
      } catch (pb: JioPlanBlockedException) {
        throttleStore.addBlockedChannel(channelId)
        diagnostics.record(JioDiagEventCode.PLAN_3012, channelId = channelId, errorEnum = JioErrorCode.JIO_PLAN_3012)
        throw pb
      } catch (rl: JioRateLimitedException) {
        recordRateLimit(rl.retryAfterMs)
        throw rl
      } catch (retryErr: Exception) {
        val errCode = (retryErr as? JioCodedException)?.code ?: JioErrorCode.JIO_NETWORK_ERROR
        diagnostics.record(JioDiagEventCode.TOKEN_REFRESH_FAIL, channelId = channelId, errorEnum = errCode)
        throw retryErr
      }
    } catch (e: Exception) {
      diagnostics.record(JioDiagEventCode.TOKEN_REFRESH_FAIL, channelId = channelId, errorEnum = JioErrorCode.JIO_NETWORK_ERROR)
      throw e
    }
  }

  fun refreshSessionBlocking(): Boolean = synchronized(refreshLock) {
    val startEpoch = vault.currentEpoch()
    val current = vault.getCachedTokens() ?: vault.load() ?: return@synchronized false
    diagnostics.record(JioDiagEventCode.EXCHANGETOKEN_ATTEMPT)
    val refreshed = try {
      tokenRefresher(current)
    } catch (_: Exception) {
      null
    }
    if (refreshed == null) {
      if (vault.currentEpoch() == startEpoch) {
        vault.markReauthRequired()
        streamCache.clear()
      }
      return@synchronized false
    }
    vault.saveIfEpochMatches(refreshed, startEpoch)
  }

  // ---- OTP Send Cooldown & Verify Attempt Cap (Persisted, Clock-Rollback Resistant) ----

  fun remainingOtpCooldownSec(): Int = synchronized(otpLock) {
    val nowWall = wallClockMs()
    val nowElapsed = elapsedRealtimeMs()
    val lastWall = throttleStore.readLong(KEY_LAST_CHECK_WALL, 0L)
    val lastElapsed = throttleStore.readLong(KEY_LAST_CHECK_ELAPSED, 0L)
    val nextAllowedWall = throttleStore.readLong(KEY_OTP_NEXT_ALLOWED_WALL, 0L)

    // Detect device clock rollback and clamp forward using monotonic elapsedRealtime delta
    val effectiveNow = if (lastWall > 0L && nowWall < lastWall && nowElapsed >= lastElapsed) {
      lastWall + (nowElapsed - lastElapsed)
    } else {
      nowWall
    }
    throttleStore.writeLong(KEY_LAST_CHECK_WALL, effectiveNow)
    throttleStore.writeLong(KEY_LAST_CHECK_ELAPSED, nowElapsed)

    val remMs = nextAllowedWall - effectiveNow
    if (remMs > 0L) ((remMs + 999L) / 1000L).toInt() else 0
  }

  fun withOtpSend(block: () -> Unit): Int {
    synchronized(otpLock) {
      if (otpSendInFlight || remainingOtpCooldownSec() > 0) {
        throw JioCodedException(JioErrorCode.JIO_AUTH_OTP_COOLDOWN)
      }
      otpSendInFlight = true
    }
    var succeeded = false
    return try {
      block()
      succeeded = true
      synchronized(otpLock) {
        otpSendInFlight = false
        recordOtpSend()
      }
    } finally {
      if (!succeeded) {
        synchronized(otpLock) {
          otpSendInFlight = false
        }
      }
    }
  }

  fun recordOtpSend(): Int = synchronized(otpLock) {
    val rem = remainingOtpCooldownSec()
    if (rem > 0) {
      throw JioCodedException(JioErrorCode.JIO_AUTH_OTP_COOLDOWN)
    }
    val nowWall = throttleStore.readLong(KEY_LAST_CHECK_WALL, wallClockMs())
    val windowStart = throttleStore.readLong(KEY_OTP_WINDOW_START, 0L)
    val sendsInWindow = if (nowWall - windowStart > OTP_WINDOW_MS) {
      throttleStore.writeLong(KEY_OTP_WINDOW_START, nowWall)
      1
    } else {
      throttleStore.readInt(KEY_OTP_WINDOW_COUNT, 0) + 1
    }
    throttleStore.writeInt(KEY_OTP_WINDOW_COUNT, sendsInWindow)
    val cooldownMs = if (sendsInWindow >= OTP_ESCALATION_COUNT) OTP_ESCALATED_COOLDOWN_MS else OTP_BASE_COOLDOWN_MS
    throttleStore.writeLong(KEY_OTP_NEXT_ALLOWED_WALL, nowWall + cooldownMs)
    throttleStore.writeInt(KEY_OTP_VERIFY_ATTEMPTS, 0)
    (cooldownMs / 1000L).toInt()
  }

  fun verifyOtpWithCap(otpChars: CharArray, verifier: (CharArray) -> JioAuthTokens?): JioAuthTokens = synchronized(otpLock) {
    val startEpoch = vault.currentEpoch()
    try {
      val attempts = throttleStore.readInt(KEY_OTP_VERIFY_ATTEMPTS, 0)
      if (attempts >= OTP_MAX_VERIFY_ATTEMPTS) {
        throw JioCodedException(JioErrorCode.JIO_AUTH_ATTEMPTS_EXCEEDED)
      }
      val tokens = verifier(otpChars)
      if (tokens == null) {
        val nextAttempts = attempts + 1
        throttleStore.writeInt(KEY_OTP_VERIFY_ATTEMPTS, nextAttempts)
        if (nextAttempts >= OTP_MAX_VERIFY_ATTEMPTS) {
          throw JioCodedException(JioErrorCode.JIO_AUTH_ATTEMPTS_EXCEEDED)
        }
        throw JioCodedException(JioErrorCode.JIO_AUTH_INVALID_OTP)
      }
      if (!vault.saveIfEpochMatches(tokens, startEpoch)) {
        throw JioCodedException(JioErrorCode.JIO_REAUTH_REQUIRED)
      }
      throttleStore.writeInt(KEY_OTP_VERIFY_ATTEMPTS, 0)
      throttleStore.clearBlockedChannels()
      tokens
    } finally {
      otpChars.fill('\u0000')
    }
  }

  fun computeMonotonicExpiryElapsedMs(
    serverDateHeader: String?,
    expiryEpochSec: Long
  ): Long {
    val nowElapsed = elapsedRealtimeMs()
    val serverDateMs = parseHttpDateMs(serverDateHeader)
    if (serverDateMs != null && expiryEpochSec > 0L) {
      val rawTtlMs = (expiryEpochSec * 1000L) - serverDateMs
      if (rawTtlMs > 0L) {
        return nowElapsed + rawTtlMs.coerceIn(MIN_TTL_MS, MAX_TTL_MS)
      }
    }
    return nowElapsed + DEFAULT_TTL_MS
  }

  companion object {
    const val MAX_CACHE_ENTRIES = 64
    const val DEFAULT_BUDGET_MS = 12_000L
    const val REFRESH_LEAD_MS = 25_000L
    const val MIN_TTL_MS = 30_000L
    const val DEFAULT_TTL_MS = 60_000L
    const val MAX_TTL_MS = 120_000L
    const val MIN_RETRY_AFTER_MS = 2_000L
    const val MAX_RETRY_AFTER_MS = 30_000L
    const val AUTH_REFRESH_WINDOW_MS = 60_000L
    const val MAX_AUTH_REFRESHES_PER_CHANNEL = 2

    const val OTP_BASE_COOLDOWN_MS = 60_000L
    const val OTP_ESCALATED_COOLDOWN_MS = 5L * 60_000L
    const val OTP_WINDOW_MS = 15L * 60_000L
    const val OTP_ESCALATION_COUNT = 3
    const val OTP_MAX_VERIFY_ATTEMPTS = 5

    private const val KEY_OTP_NEXT_ALLOWED_WALL = "otp_next_allowed_wall"
    private const val KEY_OTP_WINDOW_START = "otp_window_start"
    private const val KEY_OTP_WINDOW_COUNT = "otp_window_count"
    private const val KEY_OTP_VERIFY_ATTEMPTS = "otp_verify_attempts"
    private const val KEY_LAST_CHECK_WALL = "otp_last_wall"
    private const val KEY_LAST_CHECK_ELAPSED = "otp_last_elapsed"

    fun parseHttpDateMs(dateHeader: String?): Long? {
      if (dateHeader.isNullOrBlank()) return null
      return try {
        val fmt = SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss zzz", Locale.US).apply {
          timeZone = TimeZone.getTimeZone("GMT")
        }
        fmt.parse(dateHeader.trim())?.time
      } catch (_: Exception) {
        null
      }
    }

    fun extractHdneaToken(url: String): String {
      val idx = url.indexOf("__hdnea__=")
      if (idx < 0) return ""
      return url.substring(idx + "__hdnea__=".length)
        .substringBefore("&")
        .substringBefore(";")
        .trim()
    }

    fun extractExpEpochSec(token: String): Long =
      Regex("exp=(\\d+)").find(token)?.groupValues?.get(1)?.toLongOrNull() ?: 0L
  }
}
