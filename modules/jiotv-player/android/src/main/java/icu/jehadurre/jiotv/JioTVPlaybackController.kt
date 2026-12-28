package icu.jehadurre.jiotv

import android.app.Activity
import android.app.ActivityManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.annotation.MainThread
import android.view.SurfaceView
import android.view.WindowManager
import androidx.media3.common.C
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.dash.DashMediaSource
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager
import androidx.media3.exoplayer.drm.DrmSessionManager
import androidx.media3.exoplayer.drm.FrameworkMediaDrm
import androidx.media3.exoplayer.drm.LocalMediaDrmCallback
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.session.MediaSession
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * Singleton playback, system lifecycle, crash-loop quarantine, Media3 MediaSession
 * (80ms dedupe guard), and owner-keyed `claimDigits` coordinator.
 */
@UnstableApi
object JioTVPlaybackController {
  private const val QUARANTINE_WINDOW_MS = 60_000L
  private const val QUARANTINE_THRESHOLD = 2

  private val viewTokenSeq = AtomicLong(0L)
  private val activeViewToken = AtomicLong(0L)
  private val crashTimestamps = ArrayDeque<Long>()

  val diagnostics = JioDiagnosticsRing()
  val drmController = JioDrmSessionController(diagnostics)

  @Volatile
  var isQuarantined: Boolean = false
    private set

  @Volatile
  private var exoPlayer: ExoPlayer? = null
  @Volatile
  private var mediaSession: MediaSession? = null
  @Volatile
  private var currentSurfaceView: SurfaceView? = null
  @Volatile
  private var currentDrmManager: DrmSessionManager? = null
  @Volatile
  private var currentMediaDrm: FrameworkMediaDrm? = null
  @Volatile
  private var currentChannelId: String? = null
  @Volatile
  private var audioFocusRequest: AudioFocusRequest? = null
  @Volatile
  private var audioManager: AudioManager? = null

  private fun runOnMain(block: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      block()
    } else {
      Handler(Looper.getMainLooper()).post(block)
    }
  }

  fun nextViewToken(): Long = viewTokenSeq.incrementAndGet()

  fun acquireClaimDigits(ownerId: String) = JioTVKeyBridge.acquireClaimDigits(ownerId)

  fun releaseClaimDigits(ownerId: String) = JioTVKeyBridge.releaseClaimDigits(ownerId)

  fun clearClaimDigits() = JioTVKeyBridge.clearClaimDigits()

  @JvmStatic
  fun shouldClaimDigits(): Boolean = JioTVKeyBridge.shouldClaimDigits()

  /**
   * Shared 80ms monotonic dedupe guard delegated to JioTVKeyBridge.
   */
  @JvmStatic
  fun shouldDispatchMediaToggle(nowElapsedMs: Long = SystemClock.elapsedRealtime()): Boolean =
    JioTVKeyBridge.shouldDispatchMediaToggle(nowElapsedMs)

  fun recordCrashAndCheckQuarantine(nowMs: Long = System.currentTimeMillis()): Boolean {
    synchronized(crashTimestamps) {
      while (crashTimestamps.isNotEmpty() && nowMs - crashTimestamps.first() > QUARANTINE_WINDOW_MS) {
        crashTimestamps.removeFirst()
      }
      crashTimestamps.addLast(nowMs)
      if (crashTimestamps.size >= QUARANTINE_THRESHOLD) {
        isQuarantined = true
        crashTimestamps.clear()
        diagnostics.record(JioDiagEventCode.QUARANTINE_TRIP, errorEnum = JioErrorCode.JIO_QUARANTINED)
      }
      return isQuarantined
    }
  }

  fun resetQuarantine() {
    synchronized(crashTimestamps) {
      crashTimestamps.clear()
      isQuarantined = false
    }
  }

  fun setKeepScreenOn(activity: Activity?, enabled: Boolean) {
    activity?.runOnUiThread {
      if (enabled) {
        activity.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      } else {
        activity.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
    }
  }

  fun isLowRamDevice(context: Context): Boolean {
    val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
    if (am.isLowRamDevice) return true
    val info = ActivityManager.MemoryInfo()
    am.getMemoryInfo(info)
    return info.totalMem in 1L..(1_600L * 1024L * 1024L)
  }

  fun isNetworkOnline(context: Context): Boolean {
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return true
    val net = cm.activeNetwork ?: return false
    val caps = cm.getNetworkCapabilities(net) ?: return false
    return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
  }

  fun attachSurface(token: Long, surfaceView: SurfaceView) {
    while (true) {
      val cur = activeViewToken.get()
      if (token < cur) return
      if (activeViewToken.compareAndSet(cur, token)) break
    }
    runOnMain {
      if (activeViewToken.get() != token) return@runOnMain
      currentSurfaceView = surfaceView
      exoPlayer?.setVideoSurfaceView(surfaceView)
    }
  }

  fun detachSurface(token: Long, surfaceView: SurfaceView) {
    runOnMain {
      if (activeViewToken.get() == token) {
        exoPlayer?.clearVideoSurfaceView(surfaceView)
        if (currentSurfaceView === surfaceView) {
          currentSurfaceView = null
        }
      }
    }
  }

  @MainThread
  fun ensurePlayer(
    context: Context,
    listener: Player.Listener? = null
  ): ExoPlayer {
    check(Looper.myLooper() == Looper.getMainLooper()) {
      "JioTVPlaybackController.ensurePlayer must run on Android MainLooper"
    }
    exoPlayer?.let { return it }
    val appCtx = context.applicationContext
    val player = ExoPlayer.Builder(appCtx).build()
    if (listener != null) {
      player.addListener(listener)
    }
    currentSurfaceView?.let { player.setVideoSurfaceView(it) }
    exoPlayer = player

    val dedupedPlayer = object : ForwardingPlayer(player) {
      override fun play() {
        if (shouldDispatchMediaToggle()) super.play()
      }

      override fun pause() {
        if (shouldDispatchMediaToggle()) super.pause()
      }
    }
    mediaSession = MediaSession.Builder(appCtx, dedupedPlayer)
      .setId("doggytv_jiotv_session")
      .build()
    return player
  }

  @MainThread
  fun buildMediaSource(
    stream: JioStreamDescriptor,
    tokenProvider: (String, Long) -> JioStreamDescriptor,
    authHeadersProvider: () -> Map<String, String>,
    refreshAuthOnUnauthorized: () -> Boolean,
    loadErrorPolicy: JioLoadErrorHandlingPolicy,
    allowedMediaHosts: Set<String> = JioHttpPolicy.DEFAULT_JIO_ALLOWED_HOSTS,
    provisioningAllowedHosts: Set<String> = JioHttpPolicy.DEFAULT_PROVISIONING_ALLOWED_HOSTS
  ): MediaSource {
    val httpFactory = JioHttpDataSource.Factory(
      policy = JioHttpPolicy(allowedHosts = allowedMediaHosts)
    )
    val resolvingFactory = ResolvingDataSource.Factory(
      httpFactory,
      JioResolvingDataSourceResolver(
        channelId = stream.channelId,
        allowedHosts = allowedMediaHosts,
        tokenProvider = tokenProvider
      )
    )
    val drmManager = buildDrmManager(
      stream = stream,
      authHeadersProvider = authHeadersProvider,
      refreshAuthOnUnauthorized = refreshAuthOnUnauthorized,
      licenseAllowedHosts = allowedMediaHosts,
      provisioningAllowedHosts = provisioningAllowedHosts
    )
    currentDrmManager = drmManager

    val item = MediaItem.Builder()
      .setUri(Uri.parse(stream.streamUrl))
      .setMediaMetadata(MediaMetadata.Builder().setTitle(stream.channelId).build())
      .build()

    return if (stream.isMpd) {
      DashMediaSource.Factory(resolvingFactory)
        .setLoadErrorHandlingPolicy(loadErrorPolicy)
        .setDrmSessionManagerProvider { drmManager }
        .createMediaSource(item)
    } else {
      HlsMediaSource.Factory(resolvingFactory)
        .setLoadErrorHandlingPolicy(loadErrorPolicy)
        .setDrmSessionManagerProvider { drmManager }
        .setAllowChunklessPreparation(true)
        .createMediaSource(item)
    }
  }

  private fun buildDrmManager(
    stream: JioStreamDescriptor,
    authHeadersProvider: () -> Map<String, String>,
    refreshAuthOnUnauthorized: () -> Boolean,
    licenseAllowedHosts: Set<String>,
    provisioningAllowedHosts: Set<String>
  ): DrmSessionManager {
    releaseCurrentDrmManager()
    return when (stream.drmType) {
      JioDrmType.CLEARKEY_INLINE -> {
        val cb = LocalMediaDrmCallback(stream.inlineClearKeyJson.toByteArray(Charsets.UTF_8))
        drmController.markOwnsMediaDrm(false)
        DefaultDrmSessionManager.Builder()
          .setUuidAndExoMediaDrmProvider(C.CLEARKEY_UUID, FrameworkMediaDrm.DEFAULT_PROVIDER)
          .build(cb)
      }
      JioDrmType.CLEARKEY_REMOTE -> {
        val cb = JioMediaDrmCallback(
          licenseDataSourceFactory = JioHttpDataSource.Factory(
            JioHttpPolicy(
              allowedHosts = licenseAllowedHosts,
              maxResponseBytes = JioHttpPolicy.MAX_AUTH_DRM_BYTES
            )
          ),
          provisioningDataSourceFactory = JioHttpDataSource.Factory(
            JioHttpPolicy(
              allowedHosts = provisioningAllowedHosts,
              maxResponseBytes = JioHttpPolicy.MAX_AUTH_DRM_BYTES
            )
          ),
          defaultLicenseUrl = stream.licenseUrl,
          authHeaderSnapshotProvider = authHeadersProvider,
          refreshAuthOnUnauthorized = refreshAuthOnUnauthorized,
          provisioningAllowedHosts = provisioningAllowedHosts,
          licenseAllowedHosts = licenseAllowedHosts
        )
        drmController.markOwnsMediaDrm(false)
        DefaultDrmSessionManager.Builder()
          .setUuidAndExoMediaDrmProvider(C.CLEARKEY_UUID, FrameworkMediaDrm.DEFAULT_PROVIDER)
          .build(cb)
      }
      JioDrmType.WIDEVINE -> {
        val cb = JioMediaDrmCallback(
          licenseDataSourceFactory = JioHttpDataSource.Factory(
            JioHttpPolicy(
              allowedHosts = licenseAllowedHosts,
              maxResponseBytes = JioHttpPolicy.MAX_AUTH_DRM_BYTES
            )
          ),
          provisioningDataSourceFactory = JioHttpDataSource.Factory(
            JioHttpPolicy(
              allowedHosts = provisioningAllowedHosts,
              maxResponseBytes = JioHttpPolicy.MAX_AUTH_DRM_BYTES
            )
          ),
          defaultLicenseUrl = stream.licenseUrl,
          authHeaderSnapshotProvider = authHeadersProvider,
          refreshAuthOnUnauthorized = refreshAuthOnUnauthorized,
          provisioningAllowedHosts = provisioningAllowedHosts,
          licenseAllowedHosts = licenseAllowedHosts
        )
        drmController.markOwnsMediaDrm(false)
        DefaultDrmSessionManager.Builder()
          .setUuidAndExoMediaDrmProvider(C.WIDEVINE_UUID) { uuid ->
            val drm = FrameworkMediaDrm.newInstance(uuid)
            if (drmController.forceWidevineL3) {
              try {
                drm.setPropertyString("securityLevel", "L3")
              } catch (_: Throwable) {
              }
            }
            currentMediaDrm = drm
            drm
          }
          .build(cb)
      }
      JioDrmType.NONE, JioDrmType.HLS_AES128 -> {
        drmController.markOwnsMediaDrm(false)
        DrmSessionManager.DRM_UNSUPPORTED
      }
    }
  }

  private fun releaseCurrentDrmManager() {
    // Media3 HlsMediaSource/DashMediaSource owns prepare()/release() lifecycle for managers
    // supplied via setDrmSessionManagerProvider; only drop our local reference here to avoid
    // double-release / -1 refcount errors on stopPlayback().
    currentDrmManager = null
    currentMediaDrm = null
  }

  internal fun tuneIfCurrent(
    context: Context,
    channelId: String,
    stream: JioStreamDescriptor,
    expectedGen: Long,
    currentGen: () -> Long,
    expectedEpoch: Long,
    currentEpoch: () -> Long,
    tokenProvider: (String, Long) -> JioStreamDescriptor,
    authHeadersProvider: () -> Map<String, String>,
    refreshAuthOnUnauthorized: () -> Boolean,
    loadErrorPolicy: JioLoadErrorHandlingPolicy,
    onApplied: ((Boolean) -> Unit)? = null
  ) {
    runOnMain {
      if (isQuarantined || expectedGen != currentGen() || expectedEpoch != currentEpoch()) {
        onApplied?.invoke(false)
        return@runOnMain
      }
      val source = buildMediaSource(
        stream = stream,
        tokenProvider = tokenProvider,
        authHeadersProvider = authHeadersProvider,
        refreshAuthOnUnauthorized = refreshAuthOnUnauthorized,
        loadErrorPolicy = loadErrorPolicy
      )
      val player = ensurePlayer(context)
      setCurrentChannelId(channelId)
      requestAudioFocus(context) {}
      player.setMediaSource(source)
      player.prepare()
      player.playWhenReady = true
      onApplied?.invoke(true)
    }
  }

  fun setPlayWhenReady(play: Boolean): Boolean {
    if (exoPlayer == null) return false
    runOnMain {
      val player = exoPlayer ?: return@runOnMain
      player.playWhenReady = play
    }
    return true
  }

  fun setMuted(muted: Boolean): Boolean {
    if (exoPlayer == null) return false
    runOnMain {
      val player = exoPlayer ?: return@runOnMain
      player.volume = if (muted) 0f else 1f
    }
    return true
  }

  fun selectAudioLanguage(language: String?): Boolean {
    if (exoPlayer == null) return false
    runOnMain {
      val player = exoPlayer ?: return@runOnMain
      val builder = player.trackSelectionParameters.buildUpon()
      if (language.isNullOrBlank()) {
        builder.setPreferredAudioLanguage(null)
      } else {
        builder.setPreferredAudioLanguage(language)
      }
      player.trackSelectionParameters = builder.build()
    }
    return true
  }

  fun selectVideoQuality(maxHeightPx: Int): Boolean {
    if (exoPlayer == null) return false
    runOnMain {
      val player = exoPlayer ?: return@runOnMain
      val builder = player.trackSelectionParameters.buildUpon()
      if (maxHeightPx <= 0) {
        builder.clearVideoSizeConstraints()
      } else {
        builder.setMaxVideoSize(Int.MAX_VALUE, maxHeightPx)
      }
      player.trackSelectionParameters = builder.build()
    }
    return true
  }

  fun setCurrentChannelId(channelId: String?) {
    currentChannelId = channelId
  }

  fun requestAudioFocus(context: Context, onFocusChange: (Int) -> Unit): Boolean {
    val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
    audioManager = am
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE)
            .build()
        )
        .setOnAudioFocusChangeListener(onFocusChange)
        .build()
      audioFocusRequest = req
      am.requestAudioFocus(req) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    } else {
      @Suppress("DEPRECATION")
      am.requestAudioFocus(onFocusChange, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN) ==
        AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }
  }

  fun abandonAudioFocus() {
    val am = audioManager ?: return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      audioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
    } else {
      @Suppress("DEPRECATION")
      am.abandonAudioFocus(null)
    }
    audioFocusRequest = null
  }

  private fun stopPlaybackOnMain() {
    exoPlayer?.stop()
    exoPlayer?.clearMediaItems()
    releaseCurrentDrmManager()
    currentChannelId = null
    abandonAudioFocus()
  }

  fun stopPlayback() {
    runOnMain {
      stopPlaybackOnMain()
    }
  }

  fun releaseAll() {
    clearClaimDigits()
    runOnMain {
      stopPlaybackOnMain()
      mediaSession?.release()
      mediaSession = null
      exoPlayer?.release()
      exoPlayer = null
      currentSurfaceView = null
    }
  }

  fun classifyPlaybackError(error: PlaybackException): JioErrorCode = when (error.errorCode) {
    PlaybackException.ERROR_CODE_DRM_PROVISIONING_FAILED,
    PlaybackException.ERROR_CODE_DRM_DEVICE_REVOKED,
    PlaybackException.ERROR_CODE_DRM_UNSPECIFIED -> JioErrorCode.JIO_DRM_UNSUPPORTED
    PlaybackException.ERROR_CODE_DRM_LICENSE_ACQUISITION_FAILED,
    PlaybackException.ERROR_CODE_DRM_DISALLOWED_OPERATION -> JioErrorCode.JIO_DRM_LICENSE_DENIED
    else -> JioErrorCode.JIO_PLAYBACK_ERROR
  }
}
