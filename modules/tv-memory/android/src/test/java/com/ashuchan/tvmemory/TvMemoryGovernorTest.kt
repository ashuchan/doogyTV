package com.ashuchan.tvmemory

import android.content.ComponentCallbacks2
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.shadows.ShadowLooper
import java.util.concurrent.atomic.AtomicBoolean

@RunWith(RobolectricTestRunner::class)
class TvMemoryGovernorTest {

  private lateinit var context: Context

  @Before
  fun setUp() {
    context = ApplicationProvider.getApplicationContext<Context>()
    TvMemoryGovernor.resetForTesting()
    TvMemoryRegistry.clearAllForTesting()
  }

  @Test
  fun testGovernorModeEnumAndParsing() {
    assertEquals(GovernorMode.ENFORCE, GovernorMode.fromKey("enforce"))
    assertEquals(GovernorMode.OBSERVE, GovernorMode.fromKey("observe"))
    assertEquals(GovernorMode.OFF, GovernorMode.fromKey("off"))
    assertEquals(GovernorMode.ENFORCE, GovernorMode.fromKey("invalid_key"))
    assertEquals(GovernorMode.ENFORCE, GovernorMode.fromKey(null))
  }

  @Test
  fun testPressureTierEnumAndParsing() {
    assertEquals(PressureTier.NORMAL, PressureTier.fromKey("normal"))
    assertEquals(PressureTier.TIGHT, PressureTier.fromKey("tight"))
    assertEquals(PressureTier.CRITICAL, PressureTier.fromKey("critical"))
    assertEquals(PressureTier.NORMAL, PressureTier.fromKey("unknown"))
    assertEquals(PressureTier.NORMAL, PressureTier.fromKey(null))
  }

  @Test
  fun testModePersistenceAndSwitching() {
    TvMemoryGovernor.init(context)
    assertEquals(GovernorMode.ENFORCE, TvMemoryGovernor.getMode())

    TvMemoryGovernor.setMode(context, GovernorMode.OBSERVE)
    assertEquals(GovernorMode.OBSERVE, TvMemoryGovernor.getMode())

    // Verify persisted in SharedPreferences
    val prefs = context.getSharedPreferences("doggytv_memory_governor", Context.MODE_PRIVATE)
    assertEquals("observe", prefs.getString("governor_mode", null))

    // Re-initialize from context
    TvMemoryGovernor.resetForTesting()
    TvMemoryGovernor.init(context)
    assertEquals(GovernorMode.OBSERVE, TvMemoryGovernor.getMode())

    // Switch to OFF
    TvMemoryGovernor.setMode(context, GovernorMode.OFF)
    assertEquals(GovernorMode.OFF, TvMemoryGovernor.getMode())
    assertEquals("off", prefs.getString("governor_mode", null))
  }

  @Test
  fun testTierClassification() {
    assertEquals(PressureTier.CRITICAL, TvMemoryGovernor.classifyTier(ComponentCallbacks2.TRIM_MEMORY_COMPLETE))
    assertEquals(PressureTier.CRITICAL, TvMemoryGovernor.classifyTier(ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL))
    assertEquals(PressureTier.TIGHT, TvMemoryGovernor.classifyTier(ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW))
    assertEquals(PressureTier.TIGHT, TvMemoryGovernor.classifyTier(ComponentCallbacks2.TRIM_MEMORY_MODERATE))
    assertEquals(PressureTier.TIGHT, TvMemoryGovernor.classifyTier(ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE))
    assertEquals(PressureTier.NORMAL, TvMemoryGovernor.classifyTier(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN))
    assertEquals(PressureTier.NORMAL, TvMemoryGovernor.classifyTier(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND))
  }

  @Test
  fun testGovernorOffModeSuppressesTrimmingAndLogging() {
    TvMemoryGovernor.setMode(context, GovernorMode.OFF)
    val trimmed = AtomicBoolean(false)
    val lowMem = AtomicBoolean(false)

    TvMemoryRegistry.registerTrimmer(object : TvMemoryRegistry.MemoryTrimmer {
      override val name = "TestTrimmer"
      override val threadPolicy = TvMemoryRegistry.ThreadPolicy.MAIN
      override fun onTrim(level: Int) { trimmed.set(true) }
      override fun onLowMemory() { lowMem.set(true) }
    })

    val trimResult = TvMemoryGovernor.onTrimMemory(context, ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
    ShadowLooper.idleMainLooper()
    assertFalse("Trim result should be false in OFF mode", trimResult)
    assertFalse("Trimmer must not execute in OFF mode", trimmed.get())

    val lowMemResult = TvMemoryGovernor.onLowMemory(context)
    ShadowLooper.idleMainLooper()
    assertFalse("LowMemory result should be false in OFF mode", lowMemResult)
    assertFalse("LowMemory trimmer must not execute in OFF mode", lowMem.get())

    // Events ring should only contain the initial MODE_CHANGE event
    val events = TvMemoryGovernor.getEventSnapshot()
    assertEquals(1, events.size)
    assertEquals("MODE_CHANGE", events[0]["eventType"])
  }

  @Test
  fun testGovernorObserveModeLogsWithoutExecutingTrimmers() {
    TvMemoryGovernor.setMode(context, GovernorMode.OBSERVE)
    val trimmed = AtomicBoolean(false)
    val lowMem = AtomicBoolean(false)

    TvMemoryRegistry.registerTrimmer(object : TvMemoryRegistry.MemoryTrimmer {
      override val name = "TestTrimmer"
      override val threadPolicy = TvMemoryRegistry.ThreadPolicy.MAIN
      override fun onTrim(level: Int) { trimmed.set(true) }
      override fun onLowMemory() { lowMem.set(true) }
    })

    val trimResult = TvMemoryGovernor.onTrimMemory(context, ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
    ShadowLooper.idleMainLooper()
    assertFalse("Trim result should be false in OBSERVE mode", trimResult)
    assertFalse("Trimmer must not execute in OBSERVE mode", trimmed.get())
    assertEquals(PressureTier.CRITICAL, TvMemoryGovernor.getActivePressureTier())

    val lowMemResult = TvMemoryGovernor.onLowMemory(context)
    ShadowLooper.idleMainLooper()
    assertFalse("LowMemory result should be false in OBSERVE mode", lowMemResult)
    assertFalse("LowMemory trimmer must not execute in OBSERVE mode", lowMem.get())

    val events = TvMemoryGovernor.getEventSnapshot()
    assertTrue(events.size >= 2)
    val trimEvent = events.find { it["eventType"] == "TRIM_MEMORY" }
    assertNotNull(trimEvent)
    assertTrue((trimEvent!!["actionSummary"] as String).contains("enforcement suppressed"))
  }

  @Test
  fun testGovernorEnforceModeExecutesTrimmersAndGlide() {
    TvMemoryGovernor.setMode(context, GovernorMode.ENFORCE)
    val trimmed = AtomicBoolean(false)
    val lowMem = AtomicBoolean(false)

    TvMemoryRegistry.registerTrimmer(object : TvMemoryRegistry.MemoryTrimmer {
      override val name = "TestTrimmer"
      override val threadPolicy = TvMemoryRegistry.ThreadPolicy.MAIN
      override fun onTrim(level: Int) { trimmed.set(true) }
      override fun onLowMemory() { lowMem.set(true) }
    })

    val trimResult = TvMemoryGovernor.onTrimMemory(context, ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW)
    ShadowLooper.idleMainLooper()
    assertTrue("Trim result should be true in ENFORCE mode", trimResult)
    assertTrue("Trimmer must execute in ENFORCE mode", trimmed.get())
    assertEquals(PressureTier.TIGHT, TvMemoryGovernor.getActivePressureTier())

    val lowMemResult = TvMemoryGovernor.onLowMemory(context)
    ShadowLooper.idleMainLooper()
    assertTrue("LowMemory result should be true in ENFORCE mode", lowMemResult)
    assertTrue("LowMemory trimmer must execute in ENFORCE mode", lowMem.get())
    assertEquals(PressureTier.CRITICAL, TvMemoryGovernor.getActivePressureTier())
  }

  @Test
  fun testPostPurgeResetsPressureTierToNormal() {
    TvMemoryGovernor.onTrimMemory(context, ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
    assertEquals(PressureTier.CRITICAL, TvMemoryGovernor.getActivePressureTier())

    TvMemoryGovernor.onPostPurge(context, bytesFreed = 1024 * 1024L)
    assertEquals(PressureTier.NORMAL, TvMemoryGovernor.getActivePressureTier())

    val events = TvMemoryGovernor.getEventSnapshot()
    val purgeEvent = events.find { it["eventType"] == "PURGE_ALL" }
    assertNotNull(purgeEvent)
    assertEquals("normal", purgeEvent!!["pressureTier"])
  }

  @Test
  fun testDiagnosticsRingBoundedCapacityAndScrubbing() {
    val ring = TvMemoryDiagnosticsRing(capacity = 5)
    for (i in 1..8) {
      ring.record(
        TvMemoryEvent(
          timestampMs = i.toLong(),
          eventType = GovernorEventType.TRIM_MEMORY,
          source = GovernorEventSource.SYSTEM,
          level = i,
          governorMode = GovernorMode.ENFORCE,
          pressureTier = PressureTier.NORMAL,
          availableMemBytes = 100L * i,
          totalMemBytes = 1000L,
          lowMemory = false,
          actionSummary = "Event $i"
        )
      )
    }

    assertEquals(5, ring.size)
    val snap = ring.snapshot()
    assertEquals(5, snap.size)
    // First in snapshot must be event 4 (events 1, 2, 3 were dropped by FIFO cap)
    assertEquals(4, snap[0]["level"])
    assertEquals(8, snap[4]["level"])

    ring.clear()
    assertEquals(0, ring.size)
    assertEquals(0, ring.snapshot().size)
  }

  @Test
  fun testManualTrimAndAppResume() {
    TvMemoryGovernor.recordManualTrim(context, ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL, "Test manual trim")
    assertEquals(PressureTier.CRITICAL, TvMemoryGovernor.getActivePressureTier())

    val events = TvMemoryGovernor.getEventSnapshot()
    val manualEvent = events.find { it["eventType"] == "MANUAL_TRIM" }
    assertNotNull(manualEvent)
    assertEquals("Test manual trim", manualEvent!!["actionSummary"])

    // onAppResume initiates deescalate check
    TvMemoryGovernor.onAppResume(context)
  }

  @Test
  fun testDeescalateTierIfHealthy() {
    // When tier is NORMAL, deescalate returns false
    assertEquals(PressureTier.NORMAL, TvMemoryGovernor.getActivePressureTier())
    assertFalse(TvMemoryGovernor.deescalateTierIfHealthy(context))

    // Transition to CRITICAL
    TvMemoryGovernor.recordManualTrim(context, ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL, "Critical")
    assertEquals(PressureTier.CRITICAL, TvMemoryGovernor.getActivePressureTier())

    // When PSS is high (e.g. 300MB >= target), deescalate does not reset tier (Debug.getPss is in KB)
    val highPss = 300L * 1024L
    val highResult = TvMemoryGovernor.deescalateTierIfHealthy(context, reason = "highTest", pssProvider = { highPss })
    assertFalse("High PSS should not deescalate", highResult)
    assertEquals(PressureTier.CRITICAL, TvMemoryGovernor.getActivePressureTier())

    // When PSS is low (e.g. 50MB < target), deescalate resets tier to NORMAL
    val lowPss = 50L * 1024L
    val lowResult = TvMemoryGovernor.deescalateTierIfHealthy(context, reason = "lowTest", pssProvider = { lowPss })
    assertTrue("Low PSS should deescalate to NORMAL", lowResult)
    assertEquals(PressureTier.NORMAL, TvMemoryGovernor.getActivePressureTier())

    // Check TIER_RECOVERY event in ring
    val events = TvMemoryGovernor.getEventSnapshot()
    val recEvent = events.find { it["eventType"] == "TIER_RECOVERY" }
    assertNotNull(recEvent)
    assertTrue((recEvent!!["actionSummary"] as String).contains("recovered from critical to NORMAL"))

    // Test clearEventLog empties governor diagnostics
    TvMemoryGovernor.clearEventLog()
    assertEquals(0, TvMemoryGovernor.getEventSnapshot().size)
  }

  @Test
  fun testTrimEventListenersFollowModeAndRemoval() {
    val received = mutableListOf<Int>()
    val listener: (Int) -> Unit = { level -> received.add(level) }
    TvMemoryGovernor.addTrimEventListener(listener)
    // Duplicate registration must be ignored
    TvMemoryGovernor.addTrimEventListener(listener)

    TvMemoryGovernor.setMode(context, GovernorMode.ENFORCE)
    TvMemoryGovernor.onTrimMemory(context, ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
    TvMemoryGovernor.onLowMemory(context)
    assertEquals(
      listOf(
        ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL,
        ComponentCallbacks2.TRIM_MEMORY_COMPLETE
      ),
      received
    )

    // OBSERVE and OFF must not emit trim events to enforcement listeners
    received.clear()
    TvMemoryGovernor.setMode(context, GovernorMode.OBSERVE)
    TvMemoryGovernor.onTrimMemory(context, ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
    TvMemoryGovernor.onLowMemory(context)
    assertTrue(received.isEmpty())

    TvMemoryGovernor.setMode(context, GovernorMode.OFF)
    TvMemoryGovernor.onTrimMemory(context, ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
    TvMemoryGovernor.onLowMemory(context)
    assertTrue(received.isEmpty())

    // Removed listener must no longer receive events
    TvMemoryGovernor.setMode(context, GovernorMode.ENFORCE)
    TvMemoryGovernor.removeTrimEventListener(listener)
    TvMemoryGovernor.onTrimMemory(context, ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
    assertTrue(received.isEmpty())
  }

  @Test
  fun testRecordSubsystemEvent() {
    TvMemoryGovernor.init(context)
    TvMemoryGovernor.recordSubsystemEvent(
      context = context,
      eventType = GovernorEventType.TRIM_MEMORY,
      source = GovernorEventSource.IPTV_EPG,
      level = 1,
      summary = "EPG low memory warning"
    )
    val ring = TvMemoryGovernor.getEventSnapshot()
    assertTrue(ring.any { it["source"] == "IPTV_EPG" && it["actionSummary"] == "EPG low memory warning" })
  }
}
