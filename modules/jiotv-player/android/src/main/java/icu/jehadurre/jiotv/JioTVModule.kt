package icu.jehadurre.jiotv

import androidx.media3.common.util.UnstableApi
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Thin Expo Modules API boundary (`JioTVPlayer`) exposing only sanitized status/enums.
 * Raw JWTs, refresh tokens, cookies, OTPs, and signed URLs never cross this bridge.
 */
@UnstableApi
class JioTVModule : Module() {
  private var vault: AndroidKeyStoreVault? = null
  private var cacheDb: JioTVCacheDb? = null

  private fun ensureInitialized(): Pair<AndroidKeyStoreVault, JioTVCacheDb> {
    val ctx = appContext.reactContext ?: throw JioCodedException(JioErrorCode.JIO_NETWORK_ERROR)
    val existingVault = vault
    val existingDb = cacheDb
    if (existingVault != null && existingDb != null) {
      return existingVault to existingDb
    }
    val v = existingVault ?: AndroidKeyStoreVault(ctx.noBackupFilesDir, diagnostics = JioTVPlaybackController.diagnostics).also {
      it.load()
      vault = it
    }
    val db = existingDb ?: JioTVCacheDb(ctx, isLowRamDevice = JioTVPlaybackController.isLowRamDevice(ctx)).also {
      cacheDb = it
    }
    return v to db
  }

  override fun definition() = ModuleDefinition {
    Name("JioTVPlayer")

    Events("onJioTVStatus", "onJioTVError")

    Function("getStatus") {
      val ctx = appContext.reactContext
      val v = vault ?: ctx?.let {
        AndroidKeyStoreVault(it.noBackupFilesDir, diagnostics = JioTVPlaybackController.diagnostics).also { created ->
          created.load()
          vault = created
        }
      }
      val tokens = v?.getCachedTokens()
      mapOf(
        "authState" to (v?.authState?.name ?: JioAuthState.LOGGED_OUT.name),
        "maskedMobile" to (tokens?.maskedMobile ?: ""),
        "quarantined" to JioTVPlaybackController.isQuarantined,
        "forceWidevineL3" to JioTVPlaybackController.drmController.forceWidevineL3
      )
    }

    Function("getDeviceCapabilities") {
      val ctx = appContext.reactContext
      mapOf(
        "isLowRamDevice" to (ctx?.let { JioTVPlaybackController.isLowRamDevice(it) } ?: false),
        "isOnline" to (ctx?.let { JioTVPlaybackController.isNetworkOnline(it) } ?: true)
      )
    }

    Function("acquireClaimDigits") { ownerId: String ->
      JioTVPlaybackController.acquireClaimDigits(ownerId)
      true
    }

    Function("releaseClaimDigits") { ownerId: String ->
      JioTVPlaybackController.releaseClaimDigits(ownerId)
      true
    }

    AsyncFunction("searchChannels") { query: String, limit: Int, offset: Int, requestId: Int ->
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

    AsyncFunction("getEpg") { channelId: String ->
      val (_, db) = ensureInitialized()
      val res = db.getEpgForChannel(channelId)
      mapOf(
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
      val (v, _) = ensureInitialized()
      JioTVPlaybackController.stopPlayback()
      JioTVPlaybackController.clearClaimDigits()
      v.logout()
      sendEvent("onJioTVStatus", mapOf("authState" to JioAuthState.LOGGED_OUT.name, "maskedMobile" to ""))
      true
    }

    OnDestroy {
      JioTVPlaybackController.clearClaimDigits()
      JioTVPlaybackController.stopPlayback()
      cacheDb?.close()
      cacheDb = null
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
}
