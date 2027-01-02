package com.ashuchan.jiotv

import android.content.ComponentCallbacks2
import android.database.sqlite.SQLiteException
import android.os.Handler
import android.os.Looper
import androidx.media3.common.util.UnstableApi
import com.ashuchan.tvmemory.TvMemoryRegistry
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Converts typed JioTV exceptions (which extend IOException for Media3 compatibility)
 * into Expo CodedException so JS receives the exact `JIO_*` enum in `err.code`
 * without leaking raw causes or messages.
 */
internal fun mapJioExceptionToCodedException(t: Throwable): CodedException = when (t) {
  is CodedException -> t
  is JioPlanBlockedException -> CodedException(
    JioErrorCode.JIO_PLAN_3012.name,
    JioErrorCode.JIO_PLAN_3012.safeMessage,
    null
  )
  is JioRateLimitedException -> CodedException(
    JioErrorCode.JIO_RATE_LIMITED_429.name,
    JioErrorCode.JIO_RATE_LIMITED_429.safeMessage,
    null
  )
  is JioCodedException -> CodedException(
    t.code.name,
    t.code.safeMessage,
    null
  )
  else -> throw t
}

internal inline fun <T> withJioCodedErrors(block: () -> T): T = try {
  block()
} catch (e: JioPlanBlockedException) {
  throw mapJioExceptionToCodedException(e)
} catch (e: JioRateLimitedException) {
  throw mapJioExceptionToCodedException(e)
} catch (e: JioCodedException) {
  throw mapJioExceptionToCodedException(e)
}

internal fun validateEpgWindowArgs(startMs: Double, endMs: Double): Pair<Long, Long> {
  if (
    !startMs.isFinite() ||
    !endMs.isFinite() ||
    startMs < 0.0 ||
    endMs > JioTVCacheDb.MAX_SAFE_EPOCH_MS
  ) {
    throw JioCodedException(JioErrorCode.JIO_EPG_ERROR)
  }
  val startLong = startMs.toLong()
  val endLong = endMs.toLong()
  if (endLong <= startLong || endLong - startLong > JioTVCacheDb.MAX_EPG_WINDOW_SPAN_MS) {
    throw JioCodedException(JioErrorCode.JIO_EPG_ERROR)
  }
  return startLong to endLong
}

internal fun serializeEpg(res: JioEpgResult): Map<String, Any> = mapOf(
  "isStale" to res.isStale,
  "programs" to res.programs.map { p ->
    mapOf(
      "title" to p.title,
      "description" to p.description,
      "category" to p.category,
      "startEpochMs" to p.startEpochMs.toDouble(),
      "endEpochMs" to p.endEpochMs.toDouble()
    )
  }
)

internal fun serializeEpgBatch(results: Map<String, JioEpgResult>): Map<String, Map<String, Any>> =
  results.mapValues { (_, res) -> serializeEpg(res) }

internal fun executeGetEpgWindowBatch(
  channelIds: List<String>,
  windowStartMs: Double,
  windowEndMs: Double,
  batchFetcher: (List<String>, Long, Long) -> Map<String, JioEpgResult>
): Map<String, Map<String, Any>> = withJioCodedErrors {
  val (startLong, endLong) = validateEpgWindowArgs(windowStartMs, windowEndMs)
  val sanitized = JioTVCacheDb.sanitizeEpgBatchChannelIds(channelIds)
  if (sanitized.isEmpty()) {
    emptyMap()
  } else {
    try {
      serializeEpgBatch(batchFetcher(sanitized, startLong, endLong))
    } catch (_: SQLiteException) {
      throw JioCodedException(JioErrorCode.JIO_EPG_ERROR)
    } catch (_: IllegalStateException) {
      throw JioCodedException(JioErrorCode.JIO_EPG_ERROR)
    }
  }
}

/**
 * Thin Expo Modules API boundary (`JioTVPlayer`) exposing only sanitized status/enums.
 * Raw JWTs, refresh tokens, cookies, OTPs, and signed URLs never cross this bridge.
 */
@UnstableApi
class JioTVModule : Module() {
  private val initLock = Any()

  @Volatile private var vault: AndroidKeyStoreVault? = null
  @Volatile private var cacheDb: JioTVCacheDb? = null
  @Volatile private var apiClient: JioTVApiClient? = null
  @Volatile private var coordinator: SingleFlightTokenCoordinator? = null

  private data class RuntimeDeps(
    val vault: AndroidKeyStoreVault,
    val cacheDb: JioTVCacheDb,
    val apiClient: JioTVApiClient,
    val coordinator: SingleFlightTokenCoordinator
  )

  private fun ensureInitialized(): RuntimeDeps {
    val existingV = vault
    val existingDb = cacheDb
    val existingApi = apiClient
    val existingCoord = coordinator
    if (existingV != null && existingDb != null && existingApi != null && existingCoord != null) {
      return RuntimeDeps(existingV, existingDb, existingApi, existingCoord)
    }
    return synchronized(initLock) {
      val ctx = appContext.reactContext ?: throw JioCodedException(JioErrorCode.JIO_NETWORK_ERROR)
      val v = vault ?: AndroidKeyStoreVault(
        ctx.noBackupFilesDir,
        diagnostics = JioTVPlaybackController.diagnostics
      ).also {
        it.load()
        vault = it
      }
      val db = cacheDb ?: JioTVCacheDb(
        ctx,
        isLowRamDevice = JioTVPlaybackController.isLowRamDevice(ctx)
      ).also {
        cacheDb = it
      }
      val api = apiClient ?: JioTVApiClient(
        diagnostics = JioTVPlaybackController.diagnostics
      ).also {
        apiClient = it
      }
      val coord = coordinator ?: run {
        lateinit var createdCoord: SingleFlightTokenCoordinator
        createdCoord = SingleFlightTokenCoordinator(
          vault = v,
          throttleStore = SharedPrefsOtpThrottleStore(ctx),
          diagnostics = JioTVPlaybackController.diagnostics,
          streamFetcher = { ch, tokens -> api.fetchPlaybackUrl(ch, tokens, createdCoord) },
          tokenRefresher = { tokens -> api.refreshAccessToken(tokens) }
        )
        coordinator = createdCoord
        createdCoord
      }
      val deps = RuntimeDeps(v, db, api, coord)
      registerTrimmersOnce()
      deps
    }
  }

  @Volatile private var trimmersRegistered = false

  private fun registerTrimmersOnce() {
    if (trimmersRegistered) return
    synchronized(initLock) {
      if (trimmersRegistered) return
      trimmersRegistered = true

      TvMemoryRegistry.registerTrimmer(object : TvMemoryRegistry.MemoryTrimmer {
        override val name: String = "JioTVCacheDb"
        override val threadPolicy: TvMemoryRegistry.ThreadPolicy = TvMemoryRegistry.ThreadPolicy.IO
        override fun onTrim(level: Int) {
          val db = cacheDb ?: return
          if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) {
            db.pruneAndEnforceSizeCap()
          }
        }
        override fun onLowMemory() {
          val db = cacheDb ?: return
          db.pruneAndEnforceSizeCap()
        }
      })

      TvMemoryRegistry.registerTrimmer(object : TvMemoryRegistry.MemoryTrimmer {
        override val name: String = "SingleFlightTokenCoordinator"
        override val threadPolicy: TvMemoryRegistry.ThreadPolicy = TvMemoryRegistry.ThreadPolicy.IO
        override fun onTrim(level: Int) {
          val c = coordinator ?: return
          if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL ||
              level >= ComponentCallbacks2.TRIM_MEMORY_COMPLETE) {
            c.trimCaches(critical = true)
          } else if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) {
            c.trimCaches(critical = false)
          }
        }
        override fun onLowMemory() {
          val c = coordinator ?: return
          c.trimCaches(critical = true)
        }
      })

      TvMemoryRegistry.registerTrimmer(object : TvMemoryRegistry.MemoryTrimmer {
        override val name: String = "JioTVPreview"
        override val threadPolicy: TvMemoryRegistry.ThreadPolicy = TvMemoryRegistry.ThreadPolicy.MAIN
        override fun onTrim(level: Int) {
          if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) {
            JioTVPlaybackController.stopPreviewPlayback()
          }
        }
        override fun onLowMemory() {
          JioTVPlaybackController.stopPreviewPlayback()
        }
      })
    }
  }

  private fun buildStatusMap(v: AndroidKeyStoreVault?): Map<String, Any> {
    val tokens = v?.getCachedTokens()
    return mapOf(
      "authState" to (v?.authState?.name ?: JioAuthState.LOGGED_OUT.name),
      "maskedMobile" to (tokens?.maskedMobile ?: ""),
      "quarantined" to JioTVPlaybackController.isQuarantined,
      "forceWidevineL3" to JioTVPlaybackController.drmController.forceWidevineL3
    )
  }

  override fun definition() = ModuleDefinition {
    Name("JioTVPlayer")

    Events("onJioTVStatus", "onJioTVError")

    Function("getStatus") {
      val v = runCatching { ensureInitialized().vault }.getOrNull()
      buildStatusMap(v)
    }

    Function("getDeviceCapabilities") {
      val ctx = appContext.reactContext
      mapOf(
        "isLowRamDevice" to (ctx?.let { JioTVPlaybackController.isLowRamDevice(it) } ?: false),
        "isOnline" to (ctx?.let { JioTVPlaybackController.isNetworkOnline(it) } ?: true)
      )
    }

    Function("getOtpCooldownSec") {
      runCatching { ensureInitialized().coordinator.remainingOtpCooldownSec() }.getOrDefault(0)
    }

    Function("acquireClaimDigits") { ownerId: String ->
      JioTVKeyBridge.acquireClaimDigits(ownerId)
      true
    }

    Function("releaseClaimDigits") { ownerId: String ->
      JioTVKeyBridge.releaseClaimDigits(ownerId)
      true
    }

    Function("setPlayWhenReady") { play: Boolean ->
      JioTVPlaybackController.setPlayWhenReady(play)
    }

    Function("setMuted") { muted: Boolean ->
      JioTVPlaybackController.setMuted(muted)
    }

    Function("selectAudioTrack") { language: String? ->
      JioTVPlaybackController.selectAudioLanguage(language)
    }

    Function("selectVideoQuality") { maxHeightPx: Int ->
      JioTVPlaybackController.selectVideoQuality(maxHeightPx)
    }

    Function("setKeepScreenOn") { enabled: Boolean ->
      JioTVPlaybackController.setKeepScreenOn(appContext.currentActivity, enabled)
      true
    }

    Function("setSecureScreen") { enabled: Boolean ->
      val host = appContext.currentActivity as? SecureScreenHost
      host?.setSecureScreen(enabled)
      host != null
    }

    AsyncFunction("sendOtp") { mobile: String ->
      withJioCodedErrors {
        val deps = ensureInitialized()
        val cooldownSec = deps.apiClient.sendOtp(mobile, deps.coordinator)
        mapOf("cooldownSec" to cooldownSec)
      }
    }

    AsyncFunction("verifyOtp") { mobile: String, otp: String ->
      withJioCodedErrors {
        val deps = ensureInitialized()
        val otpChars = otp.toCharArray()
        try {
          deps.apiClient.verifyOtp(mobile, otpChars, deps.coordinator)
        } finally {
          otpChars.fill('\u0000')
        }
        val status = buildStatusMap(deps.vault)
        sendEvent("onJioTVStatus", status)
        status
      }
    }

    AsyncFunction("syncCatalog") {
      withJioCodedErrors {
        val deps = ensureInitialized()
        val count = deps.apiClient.syncCatalog(deps.cacheDb)
        mapOf("count" to count)
      }
    }

    AsyncFunction("listChannels") { category: String?, language: String?, limit: Int, offset: Int ->
      withJioCodedErrors {
        val (_, db) = ensureInitialized()
        db.listChannels(category, language, limit, offset).map { ch ->
          mapOf(
            "id" to "jiotv:${ch.channelId}",
            "channelId" to ch.channelId,
            "name" to ch.name,
            "logo" to ch.logoUrl,
            "category" to ch.category,
            "language" to ch.language,
            "isHd" to ch.isHd,
            "drmType" to ch.drmType.name
          )
        }
      }
    }

    AsyncFunction("searchChannels") { query: String, limit: Int, offset: Int, requestId: Int ->
      withJioCodedErrors {
        val (_, db) = ensureInitialized()
        val results = db.searchChannels(query, limit, offset).map { ch ->
          mapOf(
            "id" to "jiotv:${ch.channelId}",
            "channelId" to ch.channelId,
            "name" to ch.name,
            "logo" to ch.logoUrl,
            "category" to ch.category
          )
        }
        mapOf("requestId" to requestId, "channels" to results)
      }
    }

    AsyncFunction("getEpg") { channelId: String ->
      withJioCodedErrors {
        val (_, db) = ensureInitialized()
        val res = db.getEpgForChannel(channelId)
        serializeEpg(res)
      }
    }

    AsyncFunction("getEpgWindowBatch").Coroutine { channelIds: List<String>, windowStartMs: Double, windowEndMs: Double ->
      withContext(Dispatchers.IO) {
        executeGetEpgWindowBatch(channelIds, windowStartMs, windowEndMs) { ids, s, e -> ensureInitialized().cacheDb.getEpgWindowBatch(ids, s, e) }
      }
    }

    AsyncFunction("refreshEpg") { channelId: String ->
      withJioCodedErrors {
        val deps = ensureInitialized()
        val res = deps.apiClient.fetchAndCacheEpg(channelId, deps.cacheDb)
        serializeEpg(res)
      }
    }

    AsyncFunction("tuneChannel") { channelId: String ->
      tuneChannelInternal(channelId = channelId, owner = "player", muted = null)
    }

    AsyncFunction("tunePreview") { channelId: String ->
      tuneChannelInternal(channelId = channelId, owner = "preview", muted = true)
    }

    AsyncFunction("stopPreview") { channelId: String ->
      val coord = coordinator
      val currentGen = coord?.currentZapGeneration() ?: 0L
      JioTVPlaybackController.stopPlaybackIfOwnedBy(
        owner = "preview",
        channelId = channelId,
        currentGen = currentGen,
        advanceGenerationIfCurrent = coord?.let { c ->
          { expected -> c.advanceZapGenerationIfCurrent(expected) }
        },
        onStoppedOnMain = {
          JioTVPlaybackController.setKeepScreenOn(appContext.currentActivity, false)
        }
      )
    }

    AsyncFunction("stopPlayback") {
      coordinator?.advanceZapGeneration()
      Handler(Looper.getMainLooper()).post {
        JioTVPlaybackController.stopPlayback()
        JioTVPlaybackController.setKeepScreenOn(appContext.currentActivity, false)
      }
      true
    }

    AsyncFunction("getDiagnostics") {
      mapOf(
        "events" to JioTVPlaybackController.diagnostics.snapshot().map { e ->
          mapOf(
            "timestampMs" to e.timestampMs.toDouble(),
            "eventCode" to e.eventCode.name,
            "httpStatus" to e.httpStatus,
            "channelId" to e.channelId,
            "durationMs" to e.durationMs?.toDouble(),
            "errorEnum" to e.errorEnum?.name
          )
        },
        "counters" to JioTVPlaybackController.diagnostics.counterSnapshot()
      )
    }

    AsyncFunction("resetQuarantine") {
      JioTVPlaybackController.resetQuarantine()
      sendEvent("onJioTVStatus", mapOf("quarantined" to false))
      true
    }

    AsyncFunction("resetDrmPreference") {
      JioTVPlaybackController.drmController.resetPreference()
      true
    }

    AsyncFunction("logout") {
      withJioCodedErrors {
        val deps = ensureInitialized()
        (appContext.currentActivity as? SecureScreenHost)?.clearSecureScreen()
        JioTVPlaybackController.setKeepScreenOn(appContext.currentActivity, false)
        deps.coordinator.clearAllStreams()
        deps.vault.logout()
        JioTVPlaybackController.stopPlayback()
        JioTVKeyBridge.clearClaimDigits()
        val status = buildStatusMap(deps.vault)
        sendEvent("onJioTVStatus", status)
        true
      }
    }

    OnActivityEntersForeground {
      JioTVPlaybackController.setAppInForeground(true)
    }

    OnActivityEntersBackground {
      JioTVPlaybackController.setAppInForeground(false)
      coordinator?.advanceZapGeneration()
      JioTVPlaybackController.setPlayWhenReady(false)
      JioTVPlaybackController.abandonAudioFocus()
      JioTVPlaybackController.setKeepScreenOn(appContext.currentActivity, false)
    }

    OnDestroy {
      (appContext.currentActivity as? SecureScreenHost)?.clearSecureScreen()
      JioTVPlaybackController.setKeepScreenOn(appContext.currentActivity, false)
      JioTVPlaybackController.releaseAll()
      synchronized(initLock) {
        TvMemoryRegistry.unregisterTrimmerByName("JioTVCacheDb")
        TvMemoryRegistry.unregisterTrimmerByName("SingleFlightTokenCoordinator")
        TvMemoryRegistry.unregisterTrimmerByName("JioTVPreview")
        trimmersRegistered = false
        coordinator?.clearAllStreams()
        cacheDb?.close()
        cacheDb = null
        coordinator = null
        apiClient = null
      }
    }

    View(JioTVPlayerView::class) {
      Events("onPlaybackState", "onTrackInfo", "onError", "onFirstFrame")

      Prop("channelId") { view: JioTVPlayerView, channelId: String? ->
        view.channelId = channelId
      }
      Prop("isMuted") { view: JioTVPlayerView, muted: Boolean ->
        view.isMuted = muted
      }
      Prop("resizeMode") { view: JioTVPlayerView, mode: String ->
        view.resizeMode = mode
      }
      Prop("isActive") { view: JioTVPlayerView, active: Boolean ->
        view.isActive = active
      }
    }
  }

  private fun tuneChannelInternal(channelId: String, owner: String, muted: Boolean?): Boolean =
    withJioCodedErrors {
      if (JioTVPlaybackController.isQuarantined) {
        throw JioCodedException(JioErrorCode.JIO_QUARANTINED)
      }
      val deps = ensureInitialized()
      val gen = deps.coordinator.advanceZapGeneration()
      if (!JioTVPlaybackController.claimPendingPlayback(owner, gen, channelId)) {
        return@withJioCodedErrors false
      }
      val epoch = deps.vault.currentEpoch()
      val stream = deps.coordinator.getActiveStreamBlocking(channelId)
      if (gen != deps.coordinator.currentZapGeneration() ||
        epoch != deps.vault.currentEpoch() ||
        JioTVPlaybackController.isQuarantined
      ) {
        return@withJioCodedErrors false
      }
      val ctx = appContext.reactContext ?: throw JioCodedException(JioErrorCode.JIO_NETWORK_ERROR)
      val loadPolicy = JioLoadErrorHandlingPolicy(
        diagnostics = JioTVPlaybackController.diagnostics,
        isNetworkAvailable = { JioTVPlaybackController.isNetworkOnline(ctx) }
      )
      JioTVPlaybackController.tuneIfCurrent(
        context = ctx,
        channelId = channelId,
        stream = stream,
        expectedGen = gen,
        currentGen = { deps.coordinator.currentZapGeneration() },
        expectedEpoch = epoch,
        currentEpoch = { deps.vault.currentEpoch() },
        tokenProvider = { ch, budget -> deps.coordinator.getActiveStreamBlocking(ch, budget) },
        authHeadersProvider = {
          deps.vault.getCachedTokens()?.let { deps.apiClient.licenseHeadersFor(it, channelId) } ?: emptyMap()
        },
        refreshAuthOnUnauthorized = { deps.coordinator.refreshSessionBlocking() },
        loadErrorPolicy = loadPolicy,
        muted = muted,
        owner = owner
      )
      true
    }
}
