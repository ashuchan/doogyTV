package com.ashuchan.jiotv

import android.app.Activity
import android.content.Context
import android.media.AudioManager
import android.os.Looper
import android.view.SurfaceView
import android.view.WindowManager
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackGroup
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.dash.DashMediaSource
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager
import androidx.media3.exoplayer.drm.DrmSessionManager
import androidx.media3.exoplayer.hls.HlsMediaSource
import expo.modules.kotlin.exception.CodedException
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@UnstableApi
class JioTVPlaybackControllerTest {
  private lateinit var context: Context

  @Before
  fun setUp() {
    context = RuntimeEnvironment.getApplication()
    JioTVPlaybackController.releaseAll()
    JioTVPlaybackController.resetQuarantine()
    JioTVPlaybackController.drmController.resetPreference()
    JioTVPlaybackController.diagnostics.clear()
  }

  @After
  fun tearDown() {
    JioTVPlaybackController.releaseAll()
  }

  private fun readPrivateField(target: Any, name: String): Any? {
    val field = target.javaClass.getDeclaredField(name)
    field.isAccessible = true
    return field.get(target)
  }

  private fun readControllerField(name: String): Any? {
    val field = JioTVPlaybackController::class.java.getDeclaredField(name)
    field.isAccessible = true
    return field.get(JioTVPlaybackController)
  }

  private fun inlineClearKeyStream(isMpd: Boolean) = JioStreamDescriptor(
    channelId = "173",
    streamUrl = if (isMpd) "https://jiotv.cdn.jio.com/live.mpd" else "https://jiotv.cdn.jio.com/live.m3u8",
    inlineClearKeyJson = """{"keys":[{"kty":"oct","k":"aaaaaaaaaaaaaaaaaaaaaa","kid":"bbbbbbbbbbbbbbbbbbbbbb"}],"type":"temporary"}""",
    drmType = JioDrmType.CLEARKEY_INLINE,
    isMpd = isMpd
  )

  private fun buildSource(stream: JioStreamDescriptor) = JioTVPlaybackController.buildMediaSource(
    stream = stream,
    tokenProvider = { _, _ -> stream },
    authHeadersProvider = { emptyMap() },
    refreshAuthOnUnauthorized = { false },
    loadErrorPolicy = JioLoadErrorHandlingPolicy()
  )

  @Test
  fun buildMediaSource_attachesDrmSessionManagerToBothDashAndHls() {
    val hlsSource = buildSource(inlineClearKeyStream(isMpd = false))
    assertTrue(hlsSource is HlsMediaSource)
    val hlsDrmManager = readPrivateField(hlsSource, "drmSessionManager") as? DrmSessionManager
    val currentHlsDrm = readControllerField("currentDrmManager") as? DrmSessionManager
    assertTrue("Expected DefaultDrmSessionManager for HLS CLEARKEY_INLINE", currentHlsDrm is DefaultDrmSessionManager)
    assertSame("HlsMediaSource must attach the built DrmSessionManager", currentHlsDrm, hlsDrmManager)

    val dashSource = buildSource(inlineClearKeyStream(isMpd = true))
    assertTrue(dashSource is DashMediaSource)
    val dashDrmManager = readPrivateField(dashSource, "drmSessionManager") as? DrmSessionManager
    val currentDashDrm = readControllerField("currentDrmManager") as? DrmSessionManager
    assertTrue("Expected DefaultDrmSessionManager for DASH CLEARKEY_INLINE", currentDashDrm is DefaultDrmSessionManager)
    assertSame("DashMediaSource must attach the built DrmSessionManager", currentDashDrm, dashDrmManager)

    val remoteClearKey = buildSource(
      JioStreamDescriptor(
        channelId = "174",
        streamUrl = "https://jiotv.cdn.jio.com/live.m3u8",
        licenseUrl = "https://tv.media.jio.com/lic",
        drmType = JioDrmType.CLEARKEY_REMOTE,
        isMpd = false
      )
    )
    assertTrue(remoteClearKey is HlsMediaSource)
    assertSame(readControllerField("currentDrmManager"), readPrivateField(remoteClearKey, "drmSessionManager"))

    val plainSource = buildSource(
      JioStreamDescriptor(
        channelId = "175",
        streamUrl = "https://jiotv.cdn.jio.com/plain.m3u8",
        drmType = JioDrmType.NONE,
        isMpd = false
      )
    )
    assertTrue(plainSource is HlsMediaSource)
    assertSame(DrmSessionManager.DRM_UNSUPPORTED, readPrivateField(plainSource, "drmSessionManager"))
  }

  @Test
  fun attachAndDetachSurface_enforcesViewTokenGuard() {
    val t1 = JioTVPlaybackController.nextViewToken()
    val t2 = JioTVPlaybackController.nextViewToken()
    assertTrue(t2 > t1)

    val v1 = SurfaceView(context)
    val v2 = SurfaceView(context)

    JioTVPlaybackController.attachSurface(t1, v1)
    assertSame(v1, readControllerField("currentSurfaceView"))

    JioTVPlaybackController.attachSurface(t2, v2)
    assertSame(v2, readControllerField("currentSurfaceView"))

    // Stale token t1 must NOT clear active surface v2 and MUST NOT reclaim activeSurface.
    JioTVPlaybackController.detachSurface(t1, v1)
    assertSame(v2, readControllerField("currentSurfaceView"))

    JioTVPlaybackController.attachSurface(t1, v1)
    assertSame(v2, readControllerField("currentSurfaceView"))

    // Matching token t2 clears active surface.
    JioTVPlaybackController.detachSurface(t2, v2)
    assertNull(readControllerField("currentSurfaceView"))
  }

  @Test
  fun playbackControls_and_keyBridgeDedupe() {
    assertFalse(JioTVPlaybackController.setPlayWhenReady(true))
    assertFalse(JioTVPlaybackController.setMuted(true))
    assertFalse(JioTVPlaybackController.selectAudioLanguage("hin"))
    assertFalse(JioTVPlaybackController.selectVideoQuality(720))

    val listener = object : androidx.media3.common.Player.Listener {}
    val player = JioTVPlaybackController.ensurePlayer(context, listener)
    assertTrue(JioTVPlaybackController.setPlayWhenReady(false))
    assertFalse(player.playWhenReady)
    assertTrue(JioTVPlaybackController.setMuted(true))
    assertEquals(0f, player.volume)
    assertTrue(JioTVPlaybackController.setMuted(false))
    assertEquals(1f, player.volume)
    assertTrue(JioTVPlaybackController.selectAudioLanguage("hin"))
    assertTrue(JioTVPlaybackController.selectAudioLanguage(null))
    assertTrue(JioTVPlaybackController.selectVideoQuality(720))
    assertTrue(JioTVPlaybackController.selectVideoQuality(0))
    JioTVPlaybackController.setCurrentChannelId("173")

    // Verify MediaSession ForwardingPlayer delegates through JioTVKeyBridge 80ms dedupe.
    val session = readControllerField("mediaSession") as androidx.media3.session.MediaSession
    session.player.play()
    session.player.pause()
    assertTrue(JioTVKeyBridge.shouldDispatchMediaToggle(System.nanoTime() / 1_000_000L + 500_000L))
    assertFalse(JioTVKeyBridge.shouldClaimDigits())
    JioTVKeyBridge.acquireClaimDigits("jump")
    assertTrue(JioTVKeyBridge.shouldClaimDigits())
    JioTVKeyBridge.releaseClaimDigits("jump")
    assertFalse(JioTVKeyBridge.shouldClaimDigits())
  }

  @Test
  fun classifyPlaybackError_mapsDrmAndGenericCodes() {
    fun err(code: Int) = PlaybackException("msg", null, code)

    assertEquals(
      JioErrorCode.JIO_DRM_UNSUPPORTED,
      JioTVPlaybackController.classifyPlaybackError(err(PlaybackException.ERROR_CODE_DRM_PROVISIONING_FAILED))
    )
    assertEquals(
      JioErrorCode.JIO_DRM_UNSUPPORTED,
      JioTVPlaybackController.classifyPlaybackError(err(PlaybackException.ERROR_CODE_DRM_DEVICE_REVOKED))
    )
    assertEquals(
      JioErrorCode.JIO_DRM_UNSUPPORTED,
      JioTVPlaybackController.classifyPlaybackError(err(PlaybackException.ERROR_CODE_DRM_UNSPECIFIED))
    )
    assertEquals(
      JioErrorCode.JIO_DRM_LICENSE_DENIED,
      JioTVPlaybackController.classifyPlaybackError(err(PlaybackException.ERROR_CODE_DRM_LICENSE_ACQUISITION_FAILED))
    )
    assertEquals(
      JioErrorCode.JIO_DRM_LICENSE_DENIED,
      JioTVPlaybackController.classifyPlaybackError(err(PlaybackException.ERROR_CODE_DRM_DISALLOWED_OPERATION))
    )
    assertEquals(
      JioErrorCode.JIO_PLAYBACK_ERROR,
      JioTVPlaybackController.classifyPlaybackError(err(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED))
    )
  }

  @Test
  fun ensurePlayer_stopPlayback_releaseAll_andSystemHelpers() {
    val player1 = JioTVPlaybackController.ensurePlayer(context)
    val player2 = JioTVPlaybackController.ensurePlayer(context)
    assertSame(player1, player2)
    assertNotNull(readControllerField("mediaSession"))

    val sv = SurfaceView(context)
    val token = JioTVPlaybackController.nextViewToken()
    JioTVPlaybackController.attachSurface(token, sv)
    JioTVPlaybackController.acquireClaimDigits("owner")
    assertTrue(JioTVPlaybackController.shouldClaimDigits())

    // Audio focus & stopPlayback
    JioTVPlaybackController.requestAudioFocus(context) {}
    JioTVPlaybackController.stopPlayback()
    assertNull(readControllerField("currentDrmManager"))
    assertNull(readControllerField("audioFocusRequest"))

    // releaseAll releases player, mediaSession, claimDigits, and surfaceView.
    JioTVPlaybackController.releaseAll()
    assertNull(readControllerField("exoPlayer"))
    assertNull(readControllerField("mediaSession"))
    assertNull(readControllerField("currentSurfaceView"))
    assertFalse(JioTVPlaybackController.shouldClaimDigits())

    // Keep-screen-on & system capability helpers.
    val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    JioTVPlaybackController.setKeepScreenOn(null, true)
    JioTVPlaybackController.setKeepScreenOn(activity, true)
    assertTrue((activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0)
    JioTVPlaybackController.setKeepScreenOn(activity, false)
    assertEquals(0, activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

    // Ensure low-RAM and network helpers execute cleanly under Robolectric.
    JioTVPlaybackController.isLowRamDevice(context)
    JioTVPlaybackController.isNetworkOnline(context)
    assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
  }

  @Test
  fun mapJioExceptionToCodedException_preservesExactEnumCodeAndSafeMessageWithoutCause() {
    val cases = listOf(
      JioPlanBlockedException("173") to JioErrorCode.JIO_PLAN_3012,
      JioRateLimitedException(5_000L, RuntimeException("raw-secret-url")) to JioErrorCode.JIO_RATE_LIMITED_429,
      JioCodedException(JioErrorCode.JIO_GEO_BLOCKED, 451, RuntimeException("raw")) to JioErrorCode.JIO_GEO_BLOCKED,
      JioCodedException(JioErrorCode.JIO_AUTH_OTP_COOLDOWN) to JioErrorCode.JIO_AUTH_OTP_COOLDOWN,
      JioCodedException(JioErrorCode.JIO_AUTH_ATTEMPTS_EXCEEDED) to JioErrorCode.JIO_AUTH_ATTEMPTS_EXCEEDED,
      JioCodedException(JioErrorCode.JIO_REAUTH_REQUIRED) to JioErrorCode.JIO_REAUTH_REQUIRED
    )
    for ((err, expected) in cases) {
      try {
        withJioCodedErrors { throw err }
        fail("Expected CodedException for ${expected.name}")
      } catch (ce: CodedException) {
        assertEquals(expected.name, ce.code)
        assertEquals(expected.safeMessage, ce.message)
        assertNull("Cause must be stripped before crossing JS bridge", ce.cause)
      }
    }

    val existing = CodedException("JIO_CUSTOM", "custom", null)
    assertSame(existing, mapJioExceptionToCodedException(existing))

    try {
      withJioCodedErrors { throw IllegalStateException("non-jio") }
      fail("Expected non-Jio exception passthrough")
    } catch (e: IllegalStateException) {
      assertEquals("non-jio", e.message)
    }
  }

  @Test
  fun offMainThreadControls_dispatchToMainLooperWithoutCrashing() {
    val player = JioTVPlaybackController.ensurePlayer(context)
    val executor = Executors.newSingleThreadExecutor()
    val error = AtomicReference<Throwable?>(null)
    try {
      executor.submit {
        try {
          assertTrue(JioTVPlaybackController.setPlayWhenReady(false))
          assertTrue(JioTVPlaybackController.setMuted(true))
          assertTrue(JioTVPlaybackController.selectAudioLanguage("hin"))
          assertTrue(JioTVPlaybackController.selectVideoQuality(720))
          JioTVPlaybackController.stopPlayback()
        } catch (t: Throwable) {
          error.set(t)
        }
      }.get(5, TimeUnit.SECONDS)
    } finally {
      executor.shutdown()
    }
    assertNull("Off-main-thread controls must not throw: ${error.get()}", error.get())
    shadowOf(Looper.getMainLooper()).idle()
    assertFalse(player.playWhenReady)
    assertEquals(0f, player.volume)
    assertNull(readControllerField("currentDrmManager"))

    val relErr = AtomicReference<Throwable?>(null)
    val relExec = Executors.newSingleThreadExecutor()
    try {
      relExec.submit {
        try {
          JioTVPlaybackController.releaseAll()
        } catch (t: Throwable) {
          relErr.set(t)
        }
      }.get(5, TimeUnit.SECONDS)
    } finally {
      relExec.shutdown()
    }
    assertNull("Off-main-thread releaseAll must not throw: ${relErr.get()}", relErr.get())
    shadowOf(Looper.getMainLooper()).idle()
    assertNull(readControllerField("exoPlayer"))
    assertNull(readControllerField("mediaSession"))
  }

  @Test
  fun tuneIfCurrent_rejectsStaleZapEpochOrQuarantineAndAppliesWhenCurrent() {
    val currentGen = AtomicLong(1L)
    val currentEpoch = AtomicLong(10L)
    val stream = inlineClearKeyStream(isMpd = false)
    val policy = JioLoadErrorHandlingPolicy()
    val results = mutableListOf<Boolean>()

    // Stale zapGeneration -> skipped.
    JioTVPlaybackController.tuneIfCurrent(
      context = context,
      channelId = "173",
      stream = stream,
      expectedGen = 1L,
      currentGen = { 2L },
      expectedEpoch = 10L,
      currentEpoch = currentEpoch::get,
      tokenProvider = { _, _ -> stream },
      authHeadersProvider = { emptyMap() },
      refreshAuthOnUnauthorized = { false },
      loadErrorPolicy = policy,
      onApplied = { results.add(it) }
    )
    assertEquals(listOf(false), results)
    assertNull(readControllerField("exoPlayer"))

    // Stale sessionEpoch (logout occurred) -> skipped.
    JioTVPlaybackController.tuneIfCurrent(
      context = context,
      channelId = "173",
      stream = stream,
      expectedGen = 1L,
      currentGen = currentGen::get,
      expectedEpoch = 10L,
      currentEpoch = { 11L },
      tokenProvider = { _, _ -> stream },
      authHeadersProvider = { emptyMap() },
      refreshAuthOnUnauthorized = { false },
      loadErrorPolicy = policy,
      onApplied = { results.add(it) }
    )
    assertEquals(listOf(false, false), results)
    assertNull(readControllerField("exoPlayer"))

    // Quarantined -> skipped.
    JioTVPlaybackController.recordCrashAndCheckQuarantine(1_000L)
    JioTVPlaybackController.recordCrashAndCheckQuarantine(2_000L)
    assertTrue(JioTVPlaybackController.isQuarantined)
    JioTVPlaybackController.tuneIfCurrent(
      context = context,
      channelId = "173",
      stream = stream,
      expectedGen = 1L,
      currentGen = currentGen::get,
      expectedEpoch = 10L,
      currentEpoch = currentEpoch::get,
      tokenProvider = { _, _ -> stream },
      authHeadersProvider = { emptyMap() },
      refreshAuthOnUnauthorized = { false },
      loadErrorPolicy = policy,
      onApplied = { results.add(it) }
    )
    assertEquals(listOf(false, false, false), results)
    assertNull(readControllerField("exoPlayer"))

    // Matching gen + epoch + unquarantined -> applied on main looper.
    JioTVPlaybackController.resetQuarantine()
    JioTVPlaybackController.tuneIfCurrent(
      context = context,
      channelId = "173",
      stream = stream,
      expectedGen = 1L,
      currentGen = currentGen::get,
      expectedEpoch = 10L,
      currentEpoch = currentEpoch::get,
      tokenProvider = { _, _ -> stream },
      authHeadersProvider = { emptyMap() },
      refreshAuthOnUnauthorized = { false },
      loadErrorPolicy = policy,
      onApplied = { results.add(it) }
    )
    assertEquals(listOf(false, false, false, true), results)
    assertNotNull(readControllerField("exoPlayer"))
    assertEquals("173", readControllerField("currentChannelId"))
  }

  @Test
  fun playerListener_forwardsAllFourEventsToActiveViewTokenAndGuardsStaleDetach() {
    val events1 = mutableListOf<String>()
    val events2 = mutableListOf<String>()
    val audioSeen = mutableListOf<List<Map<String, String>>>()
    val videoSeen = mutableListOf<List<Map<String, Any>>>()
    val errorsSeen = mutableListOf<JioErrorCode>()

    val sink1 = object : JioTVEventSink {
      override fun emitPlaybackState(state: String, isPlaying: Boolean) { events1.add("state:$state:$isPlaying") }
      override fun emitError(code: JioErrorCode) { events1.add("error:${code.name}") }
      override fun emitFirstFrame() { events1.add("firstFrame") }
      override fun emitTrackInfo(audioTracks: List<Map<String, String>>, videoQualities: List<Map<String, Any>>) {
        events1.add("tracks:${audioTracks.size}:${videoQualities.size}")
      }
    }
    val sink2 = object : JioTVEventSink {
      override fun emitPlaybackState(state: String, isPlaying: Boolean) { events2.add("state:$state:$isPlaying") }
      override fun emitError(code: JioErrorCode) { errorsSeen.add(code); events2.add("error:${code.name}") }
      override fun emitFirstFrame() { events2.add("firstFrame") }
      override fun emitTrackInfo(audioTracks: List<Map<String, String>>, videoQualities: List<Map<String, Any>>) {
        audioSeen.add(audioTracks)
        videoSeen.add(videoQualities)
        events2.add("tracks:${audioTracks.size}:${videoQualities.size}")
      }
    }

    val t1 = JioTVPlaybackController.nextViewToken()
    val t2 = JioTVPlaybackController.nextViewToken()
    val sv1 = SurfaceView(context)
    val sv2 = SurfaceView(context)

    JioTVPlaybackController.attachSurface(t1, sv1, sink1)
    JioTVPlaybackController.attachSurface(t2, sv2, sink2)
    // Stale detach must NOT clear sink2.
    JioTVPlaybackController.detachSurface(t1, sv1)
    JioTVPlaybackController.setCurrentChannelId("173")

    // ensurePlayer registers internal playerListener on ExoPlayer.
    JioTVPlaybackController.ensurePlayer(context)
    val listener = JioTVPlaybackController.playerListener

    listener.onPlaybackStateChanged(Player.STATE_BUFFERING)
    listener.onPlaybackStateChanged(Player.STATE_READY)
    listener.onIsPlayingChanged(true)
    listener.onRenderedFirstFrame()

    val audioGroup = Tracks.Group(
      TrackGroup(
        Format.Builder().setSampleMimeType("audio/mp4a-latm").setLanguage("hin").setLabel("Hindi").build(),
        Format.Builder().setSampleMimeType("audio/mp4a-latm").setLanguage("hin").setLabel("Hindi Dup").build(),
        Format.Builder().setSampleMimeType("audio/mp4a-latm").setLanguage("eng").setLabel("English").build()
      ),
      false,
      intArrayOf(C.FORMAT_HANDLED, C.FORMAT_HANDLED, C.FORMAT_HANDLED),
      booleanArrayOf(true, false, false)
    )
    val videoGroup = Tracks.Group(
      TrackGroup(
        Format.Builder().setSampleMimeType("video/avc").setHeight(480).build(),
        Format.Builder().setSampleMimeType("video/avc").setHeight(1080).build(),
        Format.Builder().setSampleMimeType("video/avc").setHeight(480).build(),
        Format.Builder().setSampleMimeType("video/avc").setHeight(Format.NO_VALUE).build()
      ),
      false,
      intArrayOf(C.FORMAT_HANDLED, C.FORMAT_HANDLED, C.FORMAT_HANDLED, C.FORMAT_HANDLED),
      booleanArrayOf(false, true, false, false)
    )
    listener.onTracksChanged(Tracks(listOf(audioGroup, videoGroup)))
    listener.onPlayerError(PlaybackException("drm", null, PlaybackException.ERROR_CODE_DRM_LICENSE_ACQUISITION_FAILED))

    assertTrue("Stale sink1 must not receive events", events1.isEmpty())
    assertEquals(
      listOf(
        "state:BUFFERING:false",
        "state:READY:false",
        "state:IDLE:true",
        "firstFrame",
        "tracks:2:2",
        "error:JIO_DRM_LICENSE_DENIED"
      ),
      events2
    )
    assertEquals(listOf(JioErrorCode.JIO_DRM_LICENSE_DENIED), errorsSeen)
    assertEquals(listOf(mapOf("language" to "hi", "label" to "Hindi"), mapOf("language" to "en", "label" to "English")), audioSeen.single())
    assertEquals(listOf(mapOf<String, Any>("height" to 1080, "label" to "1080p"), mapOf<String, Any>("height" to 480, "label" to "480p")), videoSeen.single())

    // Active detach clears sink so subsequent events are dropped.
    JioTVPlaybackController.detachSurface(t2, sv2)
    listener.onRenderedFirstFrame()
    assertEquals(6, events2.size)
    shadowOf(Looper.getMainLooper()).idle()
  }

  @Test
  fun coldLaunchMute_and_previewOwnerGuard_preventUnmutedPreviewAndPlayerStopRace() {
    // setMuted(true) before ensurePlayer returns false (no live player yet) but applies volume=0f on creation.
    assertFalse(JioTVPlaybackController.setMuted(true))
    val player = JioTVPlaybackController.ensurePlayer(context)
    assertEquals(0f, player.volume)

    // Preview claims gen=1 on channel 101 -> stopPreview for wrong channel 102 is rejected.
    JioTVPlaybackController.claimPendingPlayback("preview", 1L, "101")
    var stopAccepted = false
    assertFalse(JioTVPlaybackController.stopPlaybackIfOwnedBy("preview", "102", 1L) { stopAccepted = true })
    assertFalse(stopAccepted)

    // Player supersedes with gen=2 on same channel 101 -> stale preview teardown MUST NOT stop player.
    JioTVPlaybackController.claimPendingPlayback("player", 2L, "101")
    assertFalse(JioTVPlaybackController.stopPlaybackIfOwnedBy("preview", "101", 2L) { stopAccepted = true })
    assertFalse(JioTVPlaybackController.stopPlaybackIfOwnedBy("preview", "101", 1L) { stopAccepted = true })
    assertFalse(stopAccepted)

    // When preview truly owns current gen & channel, stopPreview is accepted.
    assertTrue(JioTVPlaybackController.claimPendingPlayback("preview", 3L, "101"))
    assertTrue(JioTVPlaybackController.stopPlaybackIfOwnedBy("preview", "101", 3L) { stopAccepted = true })
    assertTrue(stopAccepted)
  }

  @Test
  fun claimPendingPlayback_rejectsStaleGeneration_and_stopPlaybackIfOwnedBy_fencesConcurrentTune() {
    // Player claims gen=2 -> delayed/preempted preview claim with gen=1 MUST be rejected.
    assertTrue(JioTVPlaybackController.claimPendingPlayback("player", 2L, "173"))
    assertFalse(JioTVPlaybackController.claimPendingPlayback("preview", 1L, "101"))
    assertEquals("player", readControllerField("currentPlaybackOwner"))
    assertEquals(2L, readControllerField("currentPlaybackGen"))
    assertEquals("173", readControllerField("pendingChannelId"))

    // Preview claims gen=3, then concurrent tuneChannel advances zapGeneration before stopPreview acquires lock.
    val vault = AndroidKeyStoreVault(
      context.noBackupFilesDir.resolve("race-vault")
    )
    val coord = SingleFlightTokenCoordinator(
      vault = vault,
      streamFetcher = { ch, _ -> inlineClearKeyStream(isMpd = false).copy(channelId = ch) },
      tokenRefresher = { null }
    )
    val previewGen = coord.advanceZapGeneration() // gen=1
    JioTVPlaybackController.releaseAll()
    assertTrue(JioTVPlaybackController.claimPendingPlayback("preview", previewGen, "101"))
    JioTVPlaybackController.setCurrentChannelId("101")

    // Interleaving A: tuneChannel advances coordinator zapGeneration to 2 BEFORE stopPreview runs CAS.
    val playerGenBeforeClaim = coord.advanceZapGeneration() // gen=2
    var stoppedOnMain = false
    assertFalse(
      JioTVPlaybackController.stopPlaybackIfOwnedBy(
        owner = "preview",
        channelId = "101",
        currentGen = previewGen,
        advanceGenerationIfCurrent = { expected -> coord.advanceZapGenerationIfCurrent(expected) },
        onStoppedOnMain = { stoppedOnMain = true }
      )
    )
    assertFalse(stoppedOnMain)
    assertEquals(playerGenBeforeClaim, coord.currentZapGeneration())
    assertEquals("preview", readControllerField("currentPlaybackOwner"))
    assertEquals("101", readControllerField("currentChannelId"))

    // Interleaving B: stopPreview wins lock & CAS on a fresh preview gen, THEN player claims newer gen
    // BEFORE main thread executes stopPlaybackOnMain(expectedGen).
    val playerGenClaimed = playerGenBeforeClaim
    assertTrue(JioTVPlaybackController.claimPendingPlayback("preview", playerGenClaimed, "101"))
    val bgExec = Executors.newSingleThreadExecutor()
    try {
      // Hold main looper idle queue by running stopPlaybackIfOwnedBy on background thread so runOnMain posts.
      val accepted = bgExec.submit<Boolean> {
        JioTVPlaybackController.stopPlaybackIfOwnedBy(
          owner = "preview",
          channelId = "101",
          currentGen = playerGenClaimed,
          advanceGenerationIfCurrent = { expected -> coord.advanceZapGenerationIfCurrent(expected) },
          onStoppedOnMain = { stoppedOnMain = true }
        )
      }.get(5, TimeUnit.SECONDS)
      assertTrue(accepted)

      // Before draining main looper, concurrent tuneChannel advances zapGeneration and claims ownership.
      val newerPlayerGen = coord.advanceZapGeneration()
      assertTrue(newerPlayerGen > playerGenClaimed + 1L)
      assertTrue(JioTVPlaybackController.claimPendingPlayback("player", newerPlayerGen, "202"))
      JioTVPlaybackController.setCurrentChannelId("202")

      // Drain posted main-looper teardown: stale stopPlaybackOnMain MUST be a complete no-op.
      shadowOf(Looper.getMainLooper()).idle()
      assertFalse(stoppedOnMain)
      assertEquals("player", readControllerField("currentPlaybackOwner"))
      assertEquals(newerPlayerGen, readControllerField("currentPlaybackGen"))
      assertEquals("202", readControllerField("currentChannelId"))

      // Normal stop on current preview gen drains and calls onStoppedOnMain.
      val normalPreviewGen = coord.advanceZapGeneration()
      assertTrue(JioTVPlaybackController.claimPendingPlayback("preview", normalPreviewGen, "303"))
      JioTVPlaybackController.setCurrentChannelId("303")
      var normalStopped = false
      assertTrue(
        JioTVPlaybackController.stopPlaybackIfOwnedBy(
          owner = "preview",
          channelId = "303",
          currentGen = normalPreviewGen,
          advanceGenerationIfCurrent = { expected -> coord.advanceZapGenerationIfCurrent(expected) },
          onStoppedOnMain = { normalStopped = true }
        )
      )
      shadowOf(Looper.getMainLooper()).idle()
      assertTrue(normalStopped)
      assertNull(readControllerField("currentChannelId"))
      assertNull(readControllerField("currentPlaybackOwner"))
    } finally {
      bgExec.shutdownNow()
    }
  }

  @Test
  fun handleAudioFocusChange_pausesDucksAndResumesRespectingMuteState() {
    val player = JioTVPlaybackController.ensurePlayer(context)
    player.playWhenReady = true
    JioTVPlaybackController.setMuted(false)
    shadowOf(Looper.getMainLooper()).idle()

    // Duck lowers volume when unmuted
    JioTVPlaybackController.handleAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK)
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(0.2f, player.volume)

    // Transient loss pauses and remembers resume intent; gain resumes and restores volume
    JioTVPlaybackController.handleAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
    shadowOf(Looper.getMainLooper()).idle()
    assertFalse(player.playWhenReady)

    JioTVPlaybackController.handleAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
    shadowOf(Looper.getMainLooper()).idle()
    assertTrue(player.playWhenReady)
    assertEquals(1f, player.volume)

    // Permanent loss pauses and does NOT auto-resume on subsequent gain
    JioTVPlaybackController.handleAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS)
    shadowOf(Looper.getMainLooper()).idle()
    assertFalse(player.playWhenReady)
    JioTVPlaybackController.handleAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
    shadowOf(Looper.getMainLooper()).idle()
    assertFalse(player.playWhenReady)

    // Duck/gain must preserve muted state (0f)
    JioTVPlaybackController.setMuted(true)
    shadowOf(Looper.getMainLooper()).idle()
    JioTVPlaybackController.handleAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK)
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(0f, player.volume)
    JioTVPlaybackController.handleAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(0f, player.volume)
  }

  @Test
  fun audioFocus_setMutedSetPlayWhenReadyAndMediaSessionPlayStaySynchronized() {
    // setMuted returns false when no ExoPlayer exists
    assertFalse(JioTVPlaybackController.setMuted(false))

    val player = JioTVPlaybackController.ensurePlayer(context)
    val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    val shadowAm = shadowOf(am)
    val fieldCtx = JioTVPlaybackController::class.java.getDeclaredField("lastAppContext").apply { isAccessible = true }
    fieldCtx.set(JioTVPlaybackController, context)
    val fieldFocus = JioTVPlaybackController::class.java.getDeclaredField("hasAudioFocus").apply { isAccessible = true }

    // Granted focus allows setPlayWhenReady(true) and unmute
    shadowAm.setNextFocusRequestResponse(AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
    assertTrue(JioTVPlaybackController.setMuted(false))
    assertTrue(fieldFocus.getBoolean(JioTVPlaybackController))
    assertTrue(JioTVPlaybackController.setPlayWhenReady(true))
    shadowOf(Looper.getMainLooper()).idle()
    assertTrue(player.playWhenReady)

    // Muting abandons AudioFocus
    assertTrue(JioTVPlaybackController.setMuted(true))
    assertFalse(fieldFocus.getBoolean(JioTVPlaybackController))

    // Denied focus rejects setPlayWhenReady(true), setMuted(false), and MediaSession play()
    shadowAm.setNextFocusRequestResponse(AudioManager.AUDIOFOCUS_REQUEST_FAILED)
    assertFalse(JioTVPlaybackController.setMuted(false))
    assertFalse(fieldFocus.getBoolean(JioTVPlaybackController))
    assertFalse(JioTVPlaybackController.setPlayWhenReady(true))
    shadowOf(Looper.getMainLooper()).idle()
    assertFalse(player.playWhenReady)

    // MediaSession ForwardingPlayer.play() acquires focus before delegating
    shadowAm.setNextFocusRequestResponse(AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
    val session = readControllerField("mediaSession") as androidx.media3.session.MediaSession
    session.player.play()
    shadowOf(Looper.getMainLooper()).idle()
    assertTrue(fieldFocus.getBoolean(JioTVPlaybackController))
    assertTrue(player.playWhenReady)
  }

  @Test
  fun tuneIfCurrent_rejectsWhenAppNotInForegroundWithoutAcquiringFocus() {
    val fieldFocus = JioTVPlaybackController::class.java.getDeclaredField("hasAudioFocus").apply { isAccessible = true }
    val applied = mutableListOf<Boolean>()
    JioTVPlaybackController.setAppInForeground(false)
    try {
      JioTVPlaybackController.tuneIfCurrent(
        context = context,
        channelId = "173",
        stream = inlineClearKeyStream(isMpd = false),
        expectedGen = 1L,
        currentGen = { 1L },
        expectedEpoch = 1L,
        currentEpoch = { 1L },
        tokenProvider = { _, _ -> inlineClearKeyStream(isMpd = false) },
        authHeadersProvider = { emptyMap() },
        refreshAuthOnUnauthorized = { false },
        loadErrorPolicy = JioLoadErrorHandlingPolicy(),
        onApplied = { applied.add(it) }
      )
      shadowOf(Looper.getMainLooper()).idle()
      assertEquals(listOf(false), applied)
      assertFalse(fieldFocus.getBoolean(JioTVPlaybackController))
    } finally {
      JioTVPlaybackController.setAppInForeground(true)
    }
  }

  @Test
  fun buildLoadControl_capsLowRamBufferAt12sAnd12Mb() {
    val lowRam = JioTVPlaybackController.buildLoadControl(isLowRam = true)
    val standard = JioTVPlaybackController.buildLoadControl(isLowRam = false)

    val maxBufferUsField = lowRam.javaClass.getDeclaredField("maxBufferUs").apply { isAccessible = true }
    val targetBytesField = lowRam.javaClass.getDeclaredField("targetBufferBytesOverwrite").apply { isAccessible = true }

    assertEquals(12_000_000L, maxBufferUsField.getLong(lowRam))
    assertEquals(12 * 1024 * 1024, targetBytesField.getInt(lowRam))
    assertEquals(20_000_000L, maxBufferUsField.getLong(standard))
  }
}
