package com.ashuchan.tvmemory

import android.content.ComponentCallbacks2
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class TvMemoryModuleTest {

  @Test
  fun testModuleDefinition() {
    val module = TvMemoryModule()
    val def = module.definition()
    assertEquals("TvMemory", def.name)
    assertNotNull(def.asyncFunctions["clearGlideCaches"])
    assertNotNull(def.asyncFunctions["trimMemory"])
    assertNotNull(def.syncFunctions["getCapabilities"])
    assertNotNull(def.syncFunctions["getStatus"])
    assertNotNull(def.syncFunctions["getBudget"])
  }

  @Test
  fun testCapabilitiesWithContextAndNull() {
    val module = TvMemoryModule()
    val context = ApplicationProvider.getApplicationContext<android.content.Context>()

    val caps = module.getCapabilitiesMap(context)
    assertNotNull(caps["isLowRamDevice"])
    assertEquals(true, caps["isOnline"])
    assertNotNull(caps["totalMemBytes"])
    assertNotNull(caps["ramTier"])

    val nullCaps = module.getCapabilitiesMap(null)
    assertEquals(true, nullCaps["isLowRamDevice"])
    assertEquals("lowRam", nullCaps["ramTier"])
  }

  @Test
  fun testStatusWithContextAndNull() {
    val module = TvMemoryModule()
    val context = ApplicationProvider.getApplicationContext<android.content.Context>()

    val status = module.getStatusMap(context)
    assertNotNull(status["isLowRamDevice"])
    assertNotNull(status["totalMemBytes"])
    assertNotNull(status["availableMemBytes"])
    assertNotNull(status["thresholdBytes"])

    val nullStatus = module.getStatusMap(null)
    assertEquals(true, nullStatus["lowMemory"])
    assertEquals("lowRam", nullStatus["ramTier"])
  }

  @Test
  fun testBudgetWithContextAndNull() {
    val module = TvMemoryModule()
    val context = ApplicationProvider.getApplicationContext<android.content.Context>()

    val budget = module.getBudgetMap(context)
    assertNotNull(budget["processPss"])
    assertNotNull(budget["glideRam"])
    assertNotNull(budget["flatList"])

    val nullBudget = module.getBudgetMap(null)
    assertNotNull(nullBudget["performanceTargets"])
  }

  @Test
  fun testClearGlideCachesWithContextAndNull() {
    val module = TvMemoryModule()
    val context = ApplicationProvider.getApplicationContext<android.content.Context>()

    val res1 = module.clearGlideCachesMap(context)
    assertEquals(true, res1["cleared"])

    val res2 = module.clearGlideCachesMap(null)
    assertEquals(false, res2["cleared"])
  }

  @Test
  fun testTrimMemoryWithContextAndNull() {
    val module = TvMemoryModule()
    val context = ApplicationProvider.getApplicationContext<android.content.Context>()

    val r1 = module.trimMemoryInternal(ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL, context)
    assertTrue(r1)

    val r2 = module.trimMemoryInternal(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN, null)
    assertTrue(r2)
  }
}
