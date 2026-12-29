package icu.jehadurre.jiotv

import android.os.SystemClock
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * Implemented by MainActivity so the library module can toggle FLAG_SECURE
 * using :app's BuildConfig.ALLOW_E2E_SCREENCAP without coupling library builds to :app.
 */
interface SecureScreenHost {
  fun setSecureScreen(enabled: Boolean)
  fun clearSecureScreen() {
    setSecureScreen(false)
  }
}

/**
 * Non-@UnstableApi key/digit coordination bridge accessed from :app's MainActivity.
 * Keeps MainActivity decoupled from Media3 unstable APIs while sharing the exact
 * owner-keyed digit-claim set and 80ms monotonic media-toggle dedupe window.
 */
object JioTVKeyBridge {
  private const val DEDUPE_WINDOW_MS = 80L

  private val digitClaimOwners = ConcurrentHashMap.newKeySet<String>()
  private val lastMediaToggleElapsedMs = AtomicLong(0L)

  fun acquireClaimDigits(ownerId: String) {
    if (ownerId.isNotBlank()) digitClaimOwners.add(ownerId)
  }

  fun releaseClaimDigits(ownerId: String) {
    digitClaimOwners.remove(ownerId)
  }

  fun clearClaimDigits() {
    digitClaimOwners.clear()
  }

  @JvmStatic
  fun shouldClaimDigits(): Boolean = digitClaimOwners.isNotEmpty()

  @JvmStatic
  fun shouldDispatchMediaToggle(nowElapsedMs: Long = SystemClock.elapsedRealtime()): Boolean {
    while (true) {
      val prev = lastMediaToggleElapsedMs.get()
      if (nowElapsedMs - prev in 0L until DEDUPE_WINDOW_MS) {
        return false
      }
      if (lastMediaToggleElapsedMs.compareAndSet(prev, nowElapsedMs)) {
        return true
      }
    }
  }
}
