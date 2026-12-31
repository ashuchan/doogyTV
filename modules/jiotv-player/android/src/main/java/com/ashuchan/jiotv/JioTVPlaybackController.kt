package com.ashuchan.jiotv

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
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.dash.DashMediaSource
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager
import androidx.media3.exoplayer.drm.DrmSessionManager
import androidx.media3.exoplayer.drm.FrameworkMediaDrm
import androidx.media3.exoplayer.drm.LocalMediaDrmCallback
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.session.MediaSession
import java.lang.ref.WeakReference
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * Receives sanitized playback state, first-frame, track, and error events
 * for the currently active view token.
 */
internal interface JioTVEventSink {
  fun emitPlaybackState(state: String, isPlaying: Boolean)
  fun emitError(code: JioErrorCode)
  fun emitFirstFrame()
  fun emitTrackInfo(audioTracks: List<Map<String, String>>, videoQualities: List<Map<String, Any>>)
}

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
  private val playbackOwnerLock = Any()

  val diagnostics = JioDiagnosticsRing()
  val drmController = JioDrmSessionController(diagnostics)

  @Volatile
  var isQuarantined: Boolean = false
    private set

  @Volatile
  var isAppInForeground: Boolean = true
    private set

  fun setAppInForeground(inForeground: Boolean) {
    isAppInForeground = inForeground
  }

  @Volatile
  private var exoPlayer: ExoPlayer? = null
  @Volatile
  private var mediaSession: MediaSession? = null
  @Volatile
  private var currentSurfaceView: SurfaceView? = null
  @Volatile
  private var activeEventSink: WeakReference<JioTVEventSink>? = null
  @Volatile
  private var currentDrmManager: DrmSessionManager? = null
  @Volatile
  private var currentMediaDrm: FrameworkMediaDrm? = null
  @Volatile
  private var currentChannelId: String? = null
  @Volatile
  private var pendingMuted: Boolean? = null
  @Volatile
  private var currentPlaybackOwner: String? = null
  @Volatile
  private var currentPlaybackGen: Long = 0L
  @Volatile
  private var pendingChannelId: String? = null
  @Volatile
  private var audioFocusRequest: AudioFocusRequest? = null
  @Volatile
  private var legacyAudioFocusListener: AudioManager.OnAudioFocusChangeListener? = null
  @Volatile
  private var audioManager: AudioManager? = null
  @Volatile
  private var resumeOnAudioFocusGain: Boolean = false
  @Volatile
  private var hasAudioFocus: Boolean = false
  @Volatile
  private var lastAppContext: Context? = null

  internal fun mapPlaybackStateName(playbackState: Int): String = when (playbackState) {
    Player.STATE_IDLE -> "IDLE"
    Player.STATE_BUFFERING -> "BUFFERING"
    Player.STATE_READY -> "READY"
    Player.STATE_ENDED -> "ENDED"
    else -> "UNKNOWN"
  }

  internal val playerListener: Player.Listener = object : Player.Listener {
    override fun onPlaybackStateChanged(playbackState: Int) {
      val sink = activeEventSink?.get() ?: return
      val isPlaying = exoPlayer?.isPlaying ?: false
      sink.emitPlaybackState(mapPlaybackStateName(playbackState), isPlaying)
    }

    override fun onIsPlayingChanged(isPlaying: Boolean) {
      val sink = activeEventSink?.get() ?: return
      val stateName = mapPlaybackStateName(exoPlayer?.playbackState ?: Player.STATE_IDLE)
      sink.emitPlaybackState(stateName, isPlaying)
    }

    override fun onRenderedFirstFrame() {
      val sink = activeEventSink?.get() ?: return
      sink.emitFirstFrame()
    }

    override fun onTracksChanged(tracks: Tracks) {
      val sink = activeEventSink?.get() ?: return
      val audioTracks = mutableListOf<Map<String, String>>()
      val seenAudio = LinkedHashSet<String>()
      val videoHeights = sortedSetOf<Int>(compareByDescending { it })

      for (group in tracks.groups) {
        when (group.type) {
          C.TRACK_TYPE_AUDIO -> {
            for (i in 0 until group.length) {
              val format = group.getTrackFormat(i)
              val lang = format.language?.trim().orEmpty()
              val label = format.label?.trim()?.takeIf { it.isNotEmpty() }
                ?: lang.ifEmpty { "Track ${audioTracks.size + 1}" }
              val key = if (lang.isNotEmpty()) lang else label
              if (seenAudio.add(key)) {
                audioTracks.add(mapOf("language" to lang, "label" to label))
              }
            }
          }
          C.TRACK_TYPE_VIDEO -> {
            for (i in 0 until group.length) {
              val height = group.getTrackFormat(i).height
              if (height > 0) {
                videoHeights.add(height)
              }
            }
          }
        }
      }

      val videoQualities = videoHeights.map { h ->
        mapOf<String, Any>("height" to h, "label" to "${h}p")
      }
      sink.emitTrackInfo(audioTracks, videoQualities)
    }

    override fun onPlayerError(error: PlaybackException) {
      val code = classifyPlaybackError(error)
      diagnostics.record(
        JioDiagEventCode.ZAP_ERROR,
        channelId = currentChannelId,
        errorEnum = code
      )
      activeEventSink?.get()?.emitError(code)
    }
  }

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

  internal fun attachSurface(
    token: Long,
    surfaceView: SurfaceView,
    eventSink: JioTVEventSink? = null
  ) {
    while (true) {
      val cur = activeViewToken.get()
      if (token < cur) return
      if (activeViewToken.compareAndSet(cur, token)) break
    }
    runOnMain {
      if (activeViewToken.get() != token) return@runOnMain
      currentSurfaceView = surfaceView
      activeEventSink = eventSink?.let { WeakReference(it) }
      exoPlayer?.setVideoSurfaceView(surfaceView)
    }
  }

  fun attachSurface(token: Long, surfaceView: SurfaceView) {
    attachSurface(token, surfaceView, null)
  }

  fun detachSurface(token: Long, surfaceView: SurfaceView) {
    runOnMain {
      if (activeViewToken.get() == token) {
        exoPlayer?.clearVideoSurfaceView(surfaceView)
        if (currentSurfaceView === surfaceView) {
          currentSurfaceView = null
        }
        activeEventSink = null
      }
    }
  }

  internal fun buildLoadControl(isLowRam: Boolean): DefaultLoadControl {
    return if (isLowRam) {
      DefaultLoadControl.Builder()
        .setBufferDurationsMs(4_000, 12_000, 1_500, 3_000)
        .setTargetBufferBytes(12 * 1024 * 1024)
        .setPrioritizeTimeOverSizeThresholds(false)
        .build()
    } else {
      DefaultLoadControl.Builder()
        .setBufferDurationsMs(5_000, 20_000, 1_500, 3_000)
        .build()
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
    exoPlayer?.let { existing ->
      if (listener != null) {
        existing.addListener(listener)
      }
      return existing
    }
    val appCtx = context.applicationContext
    val loadControl = buildLoadControl(isLowRamDevice(appCtx))
    val player = ExoPlayer.Builder(appCtx)
      .setLoadControl(loadControl)
      .build()
    player.addListener(playerListener)
    if (listener != null) {
      player.addListener(listener)
    }
    pendingMuted?.let { muted ->
      player.volume = if (muted) 0f else 1f
    }
    currentSurfaceView?.let { player.setVideoSurfaceView(it) }
    exoPlayer = player

    val dedupedPlayer = object : ForwardingPlayer(player) {
      override fun play() {
        if (!shouldDispatchMediaToggle()) return
        if (acquireFocusForPlayback()) {
          super.play()
        }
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
      policy = JioHttpPolicy(allowedHosts = allowedMediaHosts),
      userAgent = JioHttpDataSource.PLAYBACK_USER_AGENT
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
            policy = JioHttpPolicy(
              allowedHosts = licenseAllowedHosts,
              maxResponseBytes = JioHttpPolicy.MAX_AUTH_DRM_BYTES
            ),
            userAgent = JioHttpDataSource.PLAYBACK_USER_AGENT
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
            policy = JioHttpPolicy(
              allowedHosts = licenseAllowedHosts,
              maxResponseBytes = JioHttpPolicy.MAX_AUTH_DRM_BYTES
            ),
            userAgent = JioHttpDataSource.PLAYBACK_USER_AGENT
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

  internal fun claimPendingPlayback(owner: String, gen: Long, channelId: String): Boolean {
    synchronized(playbackOwnerLock) {
      if (gen < currentPlaybackGen) {
        return false
      }
      currentPlaybackOwner = owner
      currentPlaybackGen = gen
      pendingChannelId = channelId
      return true
    }
  }

  internal fun stopPlaybackIfOwnedBy(
    owner: String,
    channelId: String?,
    currentGen: Long,
    advanceGenerationIfCurrent: ((Long) -> Long?)? = null,
    onStopAccepted: (() -> Unit)? = null,
    onStoppedOnMain: (() -> Unit)? = null
  ): Boolean {
    val stopGen = synchronized(playbackOwnerLock) {
      if (currentPlaybackOwner != owner || currentPlaybackGen != currentGen) {
        return@synchronized null
      }
      if (
        channelId != null &&
        ((currentChannelId != null && currentChannelId != channelId) ||
          (currentChannelId == null && pendingChannelId != null && pendingChannelId != channelId))
      ) {
        return@synchronized null
      }
      val nextGen = if (advanceGenerationIfCurrent != null) {
        advanceGenerationIfCurrent(currentGen) ?: return@synchronized null
      } else {
        currentGen
      }
      currentPlaybackOwner = null
      pendingChannelId = null
      currentPlaybackGen = nextGen
      nextGen
    } ?: return false
    onStopAccepted?.invoke()
    runOnMain {
      stopPlaybackOnMain(expectedGen = stopGen, onStopped = onStoppedOnMain)
    }
    return true
  }

  fun stopPreviewPlayback(): Boolean {
    val stopGen = synchronized(playbackOwnerLock) {
      if (currentPlaybackOwner != "preview") return@synchronized null
      val gen = currentPlaybackGen
      currentPlaybackOwner = null
      pendingChannelId = null
      currentPlaybackGen = gen + 1L
      gen + 1L
    } ?: return false
    runOnMain {
      stopPlaybackOnMain(expectedGen = stopGen)
    }
    return true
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
    muted: Boolean? = null,
    owner: String? = null,
    onApplied: ((Boolean) -> Unit)? = null
  ) {
    runOnMain {
      if (isQuarantined || expectedGen != currentGen() || expectedEpoch != currentEpoch()) {
        onApplied?.invoke(false)
        return@runOnMain
      }
      if (muted != null) {
        pendingMuted = muted
      }
      val source = buildMediaSource(
        stream = stream,
        tokenProvider = tokenProvider,
        authHeadersProvider = authHeadersProvider,
        refreshAuthOnUnauthorized = refreshAuthOnUnauthorized,
        loadErrorPolicy = loadErrorPolicy
      )
      val player = ensurePlayer(context)
      pendingMuted?.let { m ->
        player.volume = if (m) 0f else 1f
      }
      val claimed = synchronized(playbackOwnerLock) {
        if (expectedGen < currentPlaybackGen) {
          false
        } else {
          if (owner != null) {
            currentPlaybackOwner = owner
            currentPlaybackGen = expectedGen
            pendingChannelId = channelId
          }
          true
        }
      }
      if (
        !claimed ||
        isQuarantined ||
        !isAppInForeground ||
        expectedGen != currentGen() ||
        expectedEpoch != currentEpoch()
      ) {
        onApplied?.invoke(false)
        return@runOnMain
      }
      setCurrentChannelId(channelId)
      lastAppContext = context.applicationContext
      val isMutedPlayback = (muted ?: pendingMuted) == true
      val canPlay = if (isMutedPlayback) {
        abandonAudioFocus()
        true
      } else {
        requestAudioFocus(context) { focusChange ->
          handleAudioFocusChange(focusChange)
        }
      }
      player.setMediaSource(source)
      player.prepare()
      player.playWhenReady = canPlay
      onApplied?.invoke(true)
    }
  }

  private fun acquireFocusForPlayback(): Boolean {
    if (pendingMuted == true) {
      abandonAudioFocus()
      return true
    }
    if (hasAudioFocus) return true
    val ctx = lastAppContext ?: return true
    return requestAudioFocus(ctx) { focusChange -> handleAudioFocusChange(focusChange) }
  }

  fun setPlayWhenReady(play: Boolean): Boolean {
    if (exoPlayer == null) return false
    val allowed = if (play) acquireFocusForPlayback() else true
    runOnMain {
      val player = exoPlayer ?: return@runOnMain
      player.playWhenReady = if (play) allowed else false
    }
    return allowed
  }

  fun setMuted(muted: Boolean): Boolean {
    pendingMuted = muted
    if (muted) {
      abandonAudioFocus()
    }
    val player = exoPlayer ?: return false
    val allowed = if (muted) true else acquireFocusForPlayback()
    runOnMain {
      player.volume = if (muted) 0f else 1f
      if (!muted && !allowed && player.playWhenReady) {
        player.playWhenReady = false
      }
    }
    return allowed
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

  internal fun handleAudioFocusChange(focusChange: Int) {
    val player = exoPlayer ?: return
    runOnMain {
      when (focusChange) {
        AudioManager.AUDIOFOCUS_LOSS -> {
          resumeOnAudioFocusGain = false
          player.playWhenReady = false
          abandonAudioFocus()
        }
        AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
          resumeOnAudioFocusGain = player.playWhenReady
          player.playWhenReady = false
        }
        AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
          if (pendingMuted != true) {
            player.volume = 0.2f
          }
        }
        AudioManager.AUDIOFOCUS_GAIN -> {
          player.volume = if (pendingMuted == true) 0f else 1f
          if (resumeOnAudioFocusGain) {
            resumeOnAudioFocusGain = false
            player.playWhenReady = true
          }
        }
      }
    }
  }

  fun requestAudioFocus(context: Context, onFocusChange: (Int) -> Unit): Boolean {
    val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
    // Always release any previously held focus request before acquiring a new one.
    abandonAudioFocus()
    audioManager = am
    val granted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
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
      val listener = AudioManager.OnAudioFocusChangeListener { change -> onFocusChange(change) }
      legacyAudioFocusListener = listener
      @Suppress("DEPRECATION")
      am.requestAudioFocus(listener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN) ==
        AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }
    hasAudioFocus = granted
    return granted
  }

  fun abandonAudioFocus() {
    val am = audioManager ?: run {
      hasAudioFocus = false
      return
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      audioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
    } else {
      legacyAudioFocusListener?.let {
        @Suppress("DEPRECATION")
        am.abandonAudioFocus(it)
      }
    }
    audioFocusRequest = null
    legacyAudioFocusListener = null
    resumeOnAudioFocusGain = false
    hasAudioFocus = false
  }

  private fun stopPlaybackOnMain(expectedGen: Long? = null, onStopped: (() -> Unit)? = null): Boolean {
    if (expectedGen != null) {
      val stillCurrent = synchronized(playbackOwnerLock) {
        currentPlaybackGen == expectedGen && currentPlaybackOwner == null
      }
      if (!stillCurrent) return false
    }
    exoPlayer?.stop()
    exoPlayer?.clearMediaItems()
    releaseCurrentDrmManager()
    currentChannelId = null
    abandonAudioFocus()
    onStopped?.invoke()
    return true
  }

  fun stopPlayback() {
    runOnMain {
      stopPlaybackOnMain()
    }
  }

  fun releaseAll() {
    clearClaimDigits()
    synchronized(playbackOwnerLock) {
      currentPlaybackOwner = null
      currentPlaybackGen = 0L
      pendingChannelId = null
    }
    pendingMuted = null
    runOnMain {
      stopPlaybackOnMain()
      mediaSession?.release()
      mediaSession = null
      exoPlayer?.removeListener(playerListener)
      exoPlayer?.release()
      exoPlayer = null
      currentSurfaceView = null
      activeEventSink = null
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
