package icu.jehadurre.jiotv

import android.media.MediaDrm
import android.media.NotProvisionedException
import androidx.media3.common.PlaybackException
import androidx.media3.common.util.UnstableApi

/**
 * Manages Widevine L1 -> L3 fallback strictly on ExoPlayer's applicationLooper thread,
 * separate from JioLoadErrorHandlingPolicy.
 *
 * Guarantees:
 * - Only enumerated L1 hardware/provisioning failures trigger fallback (never 403/3012/HDCP).
 * - Latched per app session (at most one fallback until cold restart or explicit reset).
 * - Calls detach (`stop()` + `clearMediaItems()`) BEFORE ownership-guarded release.
 */
@UnstableApi
class JioDrmSessionController(
  private val diagnostics: JioDiagnosticsRing = JioDiagnosticsRing(),
  private val isOnApplicationLooper: () -> Boolean = { true }
) {
  @Volatile
  var forceWidevineL3: Boolean = false
    private set

  private var ownsCurrentMediaDrm: Boolean = false

  fun resetPreference() {
    forceWidevineL3 = false
  }

  fun markOwnsMediaDrm(owns: Boolean) {
    ownsCurrentMediaDrm = owns
  }

  fun shouldFallbackToL3(errorCode: Int, cause: Throwable?, httpStatus: Int? = null): Boolean {
    if (forceWidevineL3) return false
    if (httpStatus == 403) return false
    if (cause is JioPlanBlockedException) return false
    if (cause is JioCodedException &&
      (cause.code == JioErrorCode.JIO_PLAN_3012 || cause.code == JioErrorCode.JIO_DRM_LICENSE_DENIED)
    ) {
      return false
    }
    if (errorCode in NON_FALLBACK_ERROR_CODES) return false
    if (errorCode in FALLBACK_ERROR_CODES) return true
    if (cause is MediaDrm.MediaDrmStateException || cause is NotProvisionedException) {
      return true
    }
    return false
  }

  /**
   * Executes detach -> guarded release -> rebuild/prepare on the applicationLooper thread.
   * Returns true if fallback ran, false if disallowed or already latched.
   */
  fun attemptL3Fallback(
    errorCode: Int,
    cause: Throwable?,
    httpStatus: Int? = null,
    channelId: String? = null,
    detachPlayer: () -> Unit,
    releaseDrmManager: () -> Unit,
    releaseDirectMediaDrm: () -> Unit,
    rebuildAndPrepareL3: () -> Unit
  ): Boolean {
    check(isOnApplicationLooper()) {
      "JioDrmSessionController.attemptL3Fallback must run on ExoPlayer applicationLooper"
    }
    if (!shouldFallbackToL3(errorCode, cause, httpStatus)) {
      return false
    }
    forceWidevineL3 = true
    diagnostics.record(JioDiagEventCode.DRM_L3_FALLBACK, channelId = channelId)

    // Detach first so ExoPlayer drops all active references to the old DrmSessionManager
    detachPlayer()
    try {
      releaseDrmManager()
    } finally {
      if (ownsCurrentMediaDrm) {
        ownsCurrentMediaDrm = false
        releaseDirectMediaDrm()
      }
    }
    rebuildAndPrepareL3()
    return true
  }

  companion object {
    val FALLBACK_ERROR_CODES = setOf(
      PlaybackException.ERROR_CODE_DRM_PROVISIONING_FAILED,
      PlaybackException.ERROR_CODE_DRM_DEVICE_REVOKED,
      PlaybackException.ERROR_CODE_DRM_SYSTEM_ERROR,
      PlaybackException.ERROR_CODE_DECODER_INIT_FAILED
    )

    val NON_FALLBACK_ERROR_CODES = setOf(
      PlaybackException.ERROR_CODE_DRM_CONTENT_ERROR,
      PlaybackException.ERROR_CODE_DRM_LICENSE_EXPIRED,
      PlaybackException.ERROR_CODE_DRM_DISALLOWED_OPERATION
    )
  }
}
