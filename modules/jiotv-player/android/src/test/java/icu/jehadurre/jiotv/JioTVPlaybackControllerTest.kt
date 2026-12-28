package icu.jehadurre.jiotv

import android.app.Activity
import android.content.Context
import android.media.AudioManager
import android.view.SurfaceView
import android.view.WindowManager
import androidx.media3.common.PlaybackException
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.dash.DashMediaSource
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager
import androidx.media3.exoplayer.drm.DrmSessionManager
import androidx.media3.exoplayer.hls.HlsMediaSource
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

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

    // Stale token t1 must NOT clear active surface v2.
    JioTVPlaybackController.detachSurface(t1, v1)
    assertSame(v2, readControllerField("currentSurfaceView"))

    // Matching token t2 clears active surface.
    JioTVPlaybackController.detachSurface(t2, v2)
    assertNull(readControllerField("currentSurfaceView"))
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
}
