package com.ashuchan.tvmemory

import android.content.ComponentCallbacks2
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.launch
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
    assertNotNull(def.asyncFunctions["epgGetChannelOverride"])
    assertNotNull(def.asyncFunctions["epgClearChannelOverride"])
    assertNotNull(def.asyncFunctions["epgSearchSourceChannels"])
    assertNotNull(def.asyncFunctions["epgSearchPrograms"])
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

  @Test
  fun testStage4EpgSearchHelpersAndNonFiniteGuards() = kotlinx.coroutines.runBlocking {
    val module = TvMemoryModule()
    val context = ApplicationProvider.getApplicationContext<Context>()
    val epgDb = module.getEpgDb(context)
    val nowMs = 1_700_000_000_000.0
    epgDb.purgeAll()
    epgDb.stageChannels("s4-mod", listOf(com.ashuchan.tvmemory.epg.ParsedXmltvChannel("x.mod", "Mod TV")))
    epgDb.stagePrograms(
      "s4-mod",
      listOf(com.ashuchan.tvmemory.epg.ParsedXmltvProgram("x.mod", nowMs.toLong() - 1000L, nowMs.toLong() + 60_000L, "Alpha Show"))
    )
    epgDb.commitStagingSwap("s4-mod", emptyList(), nowMs.toLong() - 86_400_000L, nowMs.toLong() + 86_400_000L, nowMs.toLong())
    val pk = epgDb.getChannelPk("s4-mod", "x.mod")!!
    epgDb.upsertChannelMapEntry(
      com.ashuchan.tvmemory.epg.EpgChannelMapEntry("cat.mod", "s4-mod", pk, matchTier = 0, sourcePriority = 10, updatedAtMs = nowMs.toLong())
    )

    // Non-finite and out-of-range nowMs must fail closed BEFORE .toLong()
    assertTrue(module.searchProgramsInternal(context, "Alpha Show", Double.NaN, 10).isEmpty())
    assertTrue(module.searchProgramsInternal(context, "Alpha Show", Double.POSITIVE_INFINITY, 10).isEmpty())
    assertTrue(module.searchProgramsInternal(context, "Alpha Show", Double.NEGATIVE_INFINITY, 10).isEmpty())
    assertTrue(module.searchProgramsInternal(context, "Alpha Show", -500.0, 10).isEmpty())

    // Valid search returns serialized map without description
    val hits = module.searchProgramsInternal(context, "Alpha Show", nowMs, 10)
    assertEquals(1, hits.size)
    assertEquals("cat.mod", hits[0]["channelId"])
    assertEquals("Alpha Show", hits[0]["title"])
    assertTrue(!hits[0].containsKey("description"))

    // null nowMs defaults to System.currentTimeMillis()
    assertTrue(module.searchProgramsInternal(context, "Alpha Show", null, null).isEmpty())

    val chs = module.searchSourceChannelsInternal(context, "s4-mod", "", null)
    assertEquals(1, chs.size)
    assertEquals("x.mod", chs[0]["xmltvId"])
    assertEquals(false, module.setChannelOverrideInternal(context, "cat.mod", "missing-src", "x.mod", 0))
    assertEquals(null, module.getChannelOverrideInternal(context, "cat.mod"))
    assertEquals(false, module.clearChannelOverrideInternal(context, "   "))
    assertEquals(false, module.clearChannelOverrideInternal(context, "missing-ch"))
    epgDb.purgeAll()
  }

  @Test
  fun testCancellationSignalAndSqliteFailClosed() = kotlinx.coroutines.runBlocking {
    val module = TvMemoryModule()
    val context = ApplicationProvider.getApplicationContext<Context>()

    // 1. Pre-cancelled coroutine triggers signal.cancel() and throws CancellationException
    val cancelledJob = kotlinx.coroutines.Job()
    cancelledJob.cancel()
    var preCancelled = false
    try {
      kotlinx.coroutines.withContext(cancelledJob) {
        module.withCancellationSignal { "unreachable" }
      }
    } catch (_: kotlin.coroutines.cancellation.CancellationException) {
      preCancelled = true
    }
    assertTrue(preCancelled)

    // 2. Cancelling in-flight coroutine cancels the Android CancellationSignal via invokeOnCompletion
    var capturedSignal: android.os.CancellationSignal? = null
    val started = kotlinx.coroutines.CompletableDeferred<Unit>()
    val cancelledLatch = java.util.concurrent.CountDownLatch(1)
    val inflight = launch(kotlinx.coroutines.Dispatchers.IO) {
      module.withCancellationSignal { signal ->
        capturedSignal = signal
        signal.setOnCancelListener { cancelledLatch.countDown() }
        started.complete(Unit)
        cancelledLatch.await(2, java.util.concurrent.TimeUnit.SECONDS)
      }
    }
    started.await()
    inflight.cancel()
    inflight.join()
    assertTrue(capturedSignal?.isCanceled == true)

    // 3. Real SQLiteException (missing tables) and IllegalStateException fail closed returning fallback
    assertEquals(false, module.runDbFailClosed(false) { throw IllegalStateException("closed") })

    // 4. CancellationException (extends IllegalStateException on JVM) must propagate, never collapse to fallback
    var directCancelPropagated = false
    try {
      module.runDbFailClosed(false) {
        throw kotlin.coroutines.cancellation.CancellationException("EPG_SEARCH_CANCELLED")
      }
    } catch (_: kotlin.coroutines.cancellation.CancellationException) {
      directCancelPropagated = true
    }
    assertTrue(directCancelPropagated)

    val epgDb = module.getEpgDb(context)
    epgDb.purgeAll()
    try {
      epgDb.writableDatabase.execSQL("DROP TABLE IF EXISTS epg_channel_map")
      epgDb.writableDatabase.execSQL("DROP TABLE IF EXISTS epg_programs")
      epgDb.writableDatabase.execSQL("DROP TABLE IF EXISTS epg_channels")
      assertTrue(module.searchSourceChannelsInternal(context, "s1", "news", 10).isEmpty())
      assertTrue(module.searchProgramsInternal(context, "news", 1_700_000_000_000.0, 10).isEmpty())
    } finally {
      epgDb.purgeAll()
    }
  }

  @Test
  fun testValidateEpgSourceUrlInternalAndAddSourceGuard() {
    val module = TvMemoryModule()
    val lanResolver = DnsResolver { listOf(java.net.InetAddress.getByName("192.168.1.50")) }
    val publicResolver = DnsResolver { listOf(java.net.InetAddress.getByName("93.184.216.34")) }
    val loopbackResolver = DnsResolver { listOf(java.net.InetAddress.getByName("127.0.0.1")) }
    val metadataResolver = DnsResolver { listOf(java.net.InetAddress.getByName("169.254.169.254")) }
    val emptyResolver = DnsResolver { emptyList() }

    // 1. Private LAN IP / hostname requires explicit allowLan opt-in
    val lanBlocked = module.validateEpgSourceUrlInternal("http://192.168.1.50/epg.xml", false, lanResolver)
    assertEquals(false, lanBlocked["valid"])
    assertEquals(true, lanBlocked["isLan"])
    assertEquals("EPG_SSRF_BLOCKED", lanBlocked["errorCode"])
    assertNotNull(lanBlocked["maskedUrl"])

    val lanHostBlocked = module.validateEpgSourceUrlInternal("http://homelab.local/epg.xml", false, lanResolver)
    assertEquals(false, lanHostBlocked["valid"])
    assertEquals(true, lanHostBlocked["isLan"])
    assertEquals("EPG_SSRF_BLOCKED", lanHostBlocked["errorCode"])
    assertNotNull(lanHostBlocked["maskedUrl"])

    val lanAllowed = module.validateEpgSourceUrlInternal("http://192.168.1.50/epg.xml", true, lanResolver)
    assertEquals(true, lanAllowed["valid"])
    assertEquals(true, lanAllowed["isLan"])
    assertNotNull(lanAllowed["maskedUrl"])

    // 2. Public IP succeeds even when allowLan = false
    val pubOk = module.validateEpgSourceUrlInternal("https://93.184.216.34/epg.xml", false, publicResolver)
    assertEquals(true, pubOk["valid"])
    assertEquals(false, pubOk["isLan"])

    // 3. Loopback & metadata remain hard-blocked even when allowLan = true
    val loopbackBlocked = module.validateEpgSourceUrlInternal("http://127.0.0.1/epg.xml", true, loopbackResolver)
    assertEquals(false, loopbackBlocked["valid"])
    assertEquals(false, loopbackBlocked["isLan"])
    assertEquals("IP_DISALLOWED", loopbackBlocked["errorCode"])

    val metadataBlocked = module.validateEpgSourceUrlInternal("http://169.254.169.254/latest/meta-data", true, metadataResolver)
    assertEquals(false, metadataBlocked["valid"])
    assertEquals(false, metadataBlocked["isLan"])
    assertEquals("IP_DISALLOWED", metadataBlocked["errorCode"])

    // 4. Userinfo (both populated and empty @) rejected without leaking credentials
    for (badUserUrl in listOf("http://user:pass@93.184.216.34/epg.xml", "http://@93.184.216.34/epg.xml")) {
      val res = module.validateEpgSourceUrlInternal(badUserUrl, false, publicResolver)
      assertEquals(false, res["valid"])
      assertEquals("EPG_SSRF_BLOCKED", res["errorCode"])
      val msg = (res["errorMessage"] as String).lowercase()
      assertTrue(!msg.contains("user") && !msg.contains("pass"))
    }

    // 5. Scheme, port 5555, empty DNS, trailing dot (EpgCodedException), malformed URI
    assertEquals("INVALID_SCHEME", module.validateEpgSourceUrlInternal("ftp://93.184.216.34/epg.xml", false, publicResolver)["errorCode"])
    assertEquals("PORT_BLOCKED", module.validateEpgSourceUrlInternal("http://93.184.216.34:5555/epg.xml", false, publicResolver)["errorCode"])
    assertEquals("VALIDATION_FAILED", module.validateEpgSourceUrlInternal("https://empty.example/epg.xml", false, emptyResolver)["errorCode"])
    assertEquals("EPG_SSRF_BLOCKED", module.validateEpgSourceUrlInternal("https://example.com./epg.xml", false, publicResolver)["errorCode"])
    assertEquals("VALIDATION_FAILED", module.validateEpgSourceUrlInternal("http://[invalid", false, publicResolver)["errorCode"])

    // 6. validateEpgAddSourceUrlOrThrow parity
    assertEquals(false, module.validateEpgAddSourceUrlOrThrow("https://93.184.216.34/epg.xml", false, publicResolver))
    assertEquals(true, module.validateEpgAddSourceUrlOrThrow("http://192.168.1.50/epg.xml", true, lanResolver))

    val ssrfCases = listOf(
      "ftp://93.184.216.34/epg.xml" to Pair(false, publicResolver),
      "http://user:pass@93.184.216.34/epg.xml" to Pair(false, publicResolver),
      "http://@93.184.216.34/epg.xml" to Pair(false, publicResolver),
      "http://93.184.216.34:5555/epg.xml" to Pair(false, publicResolver),
      "http://192.168.1.50/epg.xml" to Pair(false, lanResolver),
      "http://127.0.0.1/epg.xml" to Pair(true, loopbackResolver),
      "http://169.254.169.254/latest/meta-data" to Pair(true, metadataResolver),
      "https://example.com./epg.xml" to Pair(false, publicResolver),
      "https://empty.example/epg.xml" to Pair(false, emptyResolver)
    )
    for ((badUrl, cfg) in ssrfCases) {
      var caught: com.ashuchan.tvmemory.epg.EpgCodedException? = null
      try {
        module.validateEpgAddSourceUrlOrThrow(badUrl, cfg.first, cfg.second)
      } catch (e: com.ashuchan.tvmemory.epg.EpgCodedException) {
        caught = e
      }
      assertNotNull("Expected EpgCodedException for $badUrl", caught)
      assertEquals(com.ashuchan.tvmemory.epg.EpgErrorCode.EPG_SSRF_BLOCKED, caught!!.errorCode)
      val msg = (caught.message ?: "").lowercase()
      assertTrue(!msg.contains("user") && !msg.contains("pass"))
    }

    var malformedCaught: com.ashuchan.tvmemory.epg.EpgCodedException? = null
    try {
      module.validateEpgAddSourceUrlOrThrow("http://[invalid", false, publicResolver)
    } catch (e: com.ashuchan.tvmemory.epg.EpgCodedException) {
      malformedCaught = e
    }
    assertEquals(com.ashuchan.tvmemory.epg.EpgErrorCode.EPG_HTTP_ERROR, malformedCaught?.errorCode)
  }
}
