package icu.jehadurre.jiotv

import android.content.Context
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.widget.FrameLayout
import androidx.media3.common.util.UnstableApi
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

/**
 * Non-focusable SurfaceView host compatible with RN 0.76.9 Fabric / Expo Modules API.
 * Uses monotonic `viewToken` handoff so stale unmount/recycle never blanks a new fullscreen view.
 */
@UnstableApi
class JioTVPlayerView(
  context: Context,
  appContext: AppContext
) : ExpoView(context, appContext), SurfaceHolder.Callback, JioTVEventSink {

  override val shouldUseAndroidLayout: Boolean = true

  private val onPlaybackState by EventDispatcher()
  private val onTrackInfo by EventDispatcher()
  private val onError by EventDispatcher()
  private val onFirstFrame by EventDispatcher()

  private val viewToken = JioTVPlaybackController.nextViewToken()
  private val surfaceView = SurfaceView(context).apply {
    setZOrderMediaOverlay(false)
    isFocusable = false
    isFocusableInTouchMode = false
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    layoutParams = FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT,
      FrameLayout.LayoutParams.MATCH_PARENT
    )
  }

  var channelId: String? = null
  var isMuted: Boolean = false
    set(value) {
      field = value
      if (isActive) {
        JioTVPlaybackController.setMuted(value)
      }
    }
  var resizeMode: String = "contain"
  var isActive: Boolean = false
    set(value) {
      field = value
      if (value) {
        JioTVPlaybackController.setMuted(isMuted)
        JioTVPlaybackController.attachSurface(viewToken, surfaceView, this)
      } else {
        JioTVPlaybackController.detachSurface(viewToken, surfaceView)
      }
    }

  init {
    isFocusable = false
    isFocusableInTouchMode = false
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    addView(surfaceView)
    surfaceView.holder.addCallback(this)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (isActive) {
      JioTVPlaybackController.setMuted(isMuted)
      JioTVPlaybackController.attachSurface(viewToken, surfaceView, this)
    }
  }

  override fun onDetachedFromWindow() {
    JioTVPlaybackController.detachSurface(viewToken, surfaceView)
    super.onDetachedFromWindow()
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    super.onLayout(changed, l, t, r, b)
    surfaceView.layout(0, 0, r - l, b - t)
  }

  override fun surfaceCreated(holder: SurfaceHolder) {
    if (isActive) {
      JioTVPlaybackController.setMuted(isMuted)
      JioTVPlaybackController.attachSurface(viewToken, surfaceView, this)
    }
  }

  override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
    // Aspect ratio adjustments handled by container layout in Phase 1B.
  }

  override fun surfaceDestroyed(holder: SurfaceHolder) {
    JioTVPlaybackController.detachSurface(viewToken, surfaceView)
  }

  override fun emitPlaybackState(state: String, isPlaying: Boolean) {
    onPlaybackState(mapOf("state" to state, "isPlaying" to isPlaying))
  }

  override fun emitError(code: JioErrorCode) {
    onError(mapOf("code" to code.name, "message" to code.safeMessage))
  }

  override fun emitFirstFrame() {
    onFirstFrame(mapOf("ready" to true))
  }

  override fun emitTrackInfo(audioTracks: List<Map<String, String>>, videoQualities: List<Map<String, Any>>) {
    onTrackInfo(mapOf("audioTracks" to audioTracks, "videoQualities" to videoQualities))
  }
}
