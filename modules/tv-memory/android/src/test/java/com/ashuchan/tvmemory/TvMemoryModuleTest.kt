package com.ashuchan.tvmemory

import android.content.ComponentCallbacks2
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File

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

    // Catalog sync functions
    assertNotNull(def.asyncFunctions["catalogSyncPlaylist"])
    assertNotNull(def.asyncFunctions["catalogIngestM3uContent"])
    assertNotNull(def.syncFunctions["catalogGetPlaylists"])
    assertNotNull(def.syncFunctions["catalogGetPlaylist"])
    assertNotNull(def.asyncFunctions["catalogDeletePlaylist"])
    assertNotNull(def.syncFunctions["catalogGetChannelsPaged"])
    assertNotNull(def.syncFunctions["catalogSearchChannels"])
    assertNotNull(def.syncFunctions["catalogGetDecryptedStreamUrl"])
    assertNotNull(def.syncFunctions["catalogGetFavorites"])
    assertNotNull(def.syncFunctions["catalogSetFavorite"])
    assertNotNull(def.syncFunctions["catalogGetRecentlyWatched"])
    assertNotNull(def.syncFunctions["catalogRecordRecentlyWatched"])
    assertNotNull(def.syncFunctions["catalogClearRecentlyWatched"])
    assertNotNull(def.syncFunctions["catalogGetCustomGroups"])
    assertNotNull(def.syncFunctions["catalogCreateCustomGroup"])
    assertNotNull(def.syncFunctions["catalogRenameCustomGroup"])
    assertNotNull(def.syncFunctions["catalogDeleteCustomGroup"])
    assertNotNull(def.syncFunctions["catalogAddChannelToCustomGroup"])
    assertNotNull(def.syncFunctions["catalogRemoveChannelFromCustomGroup"])
    assertNotNull(def.syncFunctions["catalogPrune"])
    assertNotNull(def.syncFunctions["catalogGetDatabaseSize"])

    // Stage 1B EPG functions
    assertNotNull(def.syncFunctions["epgAcquirePlaybackPreemption"])
    assertNotNull(def.syncFunctions["epgReleasePlaybackPreemption"])
    assertNotNull(def.syncFunctions["epgIsPlaybackPreempted"])
    assertNotNull(def.asyncFunctions["epgSyncSource"])
    assertNotNull(def.asyncFunctions["epgSyncAll"])
    assertNotNull(def.asyncFunctions["epgGetNowNext"])
    assertNotNull(def.asyncFunctions["epgGetGuideWindow"])
    assertNotNull(def.asyncFunctions["epgGetMode"])
    assertNotNull(def.asyncFunctions["epgSetMode"])
    assertNotNull(def.asyncFunctions["epgSetChannelOverride"])
    assertNotNull(def.asyncFunctions["epgClearChannelOverride"])
    assertNotNull(def.asyncFunctions["epgCancelAndPurge"])
    assertNotNull(def.asyncFunctions["epgGetDatabaseSize"])

    // Stage 2C Governor & Diagnostics functions
    assertNotNull(def.syncFunctions["getGovernorMode"])
    assertNotNull(def.syncFunctions["setGovernorMode"])
    assertNotNull(def.syncFunctions["getPressureTier"])
    assertNotNull(def.syncFunctions["getDiagnostics"])
    assertNotNull(def.syncFunctions["clearDiagnostics"])
    assertNotNull(def.asyncFunctions["getProcessMemoryStats"])
    assertNotNull(def.asyncFunctions["purgeAllCaches"])
  }

  @Test
  fun testCapabilitiesWithContextAndNull() {
    val module = TvMemoryModule()
    val context = ApplicationProvider.getApplicationContext<Context>()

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
    val context = ApplicationProvider.getApplicationContext<Context>()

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
    val context = ApplicationProvider.getApplicationContext<Context>()

    val budget = module.getBudgetMap(context)
    assertNotNull(budget["processPss"])
    assertNotNull(budget["glideRam"])
    assertNotNull(budget["flatList"])
    assertNotNull(budget["iptvEpgSqlite"])

    val nullBudget = module.getBudgetMap(null)
    assertNotNull(nullBudget["performanceTargets"])
    assertNotNull(nullBudget["iptvEpgSqlite"])
  }

  @Test
  fun testClearGlideCachesWithContextAndNull() {
    val module = TvMemoryModule()
    val context = ApplicationProvider.getApplicationContext<Context>()

    val res1 = module.clearGlideCachesMap(context)
    assertEquals(true, res1["cleared"])

    val res2 = module.clearGlideCachesMap(null)
    assertEquals(false, res2["cleared"])
  }

  @Test
  fun testTrimMemoryWithContextAndNull() {
    val module = TvMemoryModule()
    val context = ApplicationProvider.getApplicationContext<Context>()

    val r1 = module.trimMemoryInternal(ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL, context)
    assertTrue(r1)

    val r2 = module.trimMemoryInternal(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN, null)
    assertTrue(r2)
  }

  @Test
  fun testLazyInitializationAndTestingOverrides() {
    val module = TvMemoryModule()
    val context = ApplicationProvider.getApplicationContext<Context>()

    val db = module.getDb(context)
    assertNotNull(db)

    val vault = module.getVault()
    assertNotNull(vault)

    val coord = module.getCoordinator(context)
    assertNotNull(coord)

    // Verify setInstancesForTesting
    val testDb = CatalogCacheDb(context, File(context.cacheDir, "override.db"))
    val testVault = CatalogUrlVault(InMemoryCatalogCryptoBackend())
    val testCoord = CatalogSyncCoordinator(context, testDb, testVault)
    module.setInstancesForTesting(testDb, testVault, testCoord)

    assertEquals(testDb, module.getDb(context))
    assertEquals(testVault, module.getVault())
    assertEquals(testCoord, module.getCoordinator(context))

    // Exercise registered trimmer callbacks
    TvMemoryRegistry.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW)
    TvMemoryRegistry.onLowMemory()

    testDb.close()
  }

  @Test
  fun testStage2CGovernorAndDiagnostics() {
    val module = TvMemoryModule()
    val context = ApplicationProvider.getApplicationContext<Context>()

    // Stats with context and null
    val stats = module.getProcessMemoryStatsMap(context)
    assertNotNull(stats["processPssBytes"])
    assertNotNull(stats["activePressureTier"])
    assertNotNull(stats["governorMode"])
    assertNotNull(stats["epgDbBytes"])

    val nullStats = module.getProcessMemoryStatsMap(null)
    assertNotNull(nullStats["processPssBytes"])
    assertNotNull(nullStats["epgDbBytes"])

    // Purge caches with context and null
    val purge = module.purgeAllCachesInternal(context)
    assertEquals(true, purge["cleared"])
    assertNotNull(purge["bytesFreed"])

    val nullPurge = module.purgeAllCachesInternal(null)
    assertEquals(true, nullPurge["cleared"])
  }

  @Test
  fun testGovernorTrimListenerForwardingAndDeduplication() {
    TvMemoryGovernor.resetForTesting()
    val module = TvMemoryModule()
    val context = ApplicationProvider.getApplicationContext<Context>()
    val emitted = mutableListOf<Int>()
    module.trimEventDispatcherForTesting = { level -> emitted.add(level) }

    module.registerGovernorTrimListener()
    try {
      // OS onTrimMemory & onLowMemory forward to JS event dispatcher
      TvMemoryGovernor.onTrimMemory(context, ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
      TvMemoryGovernor.onLowMemory(context)
      assertEquals(
        listOf(
          ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL,
          ComponentCallbacks2.TRIM_MEMORY_COMPLETE
        ),
        emitted
      )

      // Manual JS trimMemoryInternal must emit exactly once when listener is registered in ENFORCE mode
      emitted.clear()
      assertTrue(module.trimMemoryInternal(ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL, context))
      assertEquals(listOf(ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL), emitted)

      // Unregistering stops forwarding
      emitted.clear()
      module.unregisterGovernorTrimListener()
      TvMemoryGovernor.onTrimMemory(context, ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
      TvMemoryGovernor.onLowMemory(context)
      assertTrue(emitted.isEmpty())
    } finally {
      module.unregisterGovernorTrimListener()
      module.trimEventDispatcherForTesting = null
      TvMemoryGovernor.resetForTesting()
    }
  }
}
