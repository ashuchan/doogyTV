package com.ashuchan.tvmemory

import android.content.Context
import android.content.ContextWrapper
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File

@RunWith(RobolectricTestRunner::class)
class MemoryBudgetContractTest {

  private fun findConfigFile(): File {
    val candidates = listOf(
      File("../../../config/memory-budget.json"),
      File("../../config/memory-budget.json"),
      File("../config/memory-budget.json"),
      File("config/memory-budget.json"),
      File(System.getProperty("user.dir"), "config/memory-budget.json"),
      File(System.getProperty("user.dir"), "../config/memory-budget.json")
    )
    return candidates.firstOrNull { it.exists() && it.isFile }
      ?: throw IllegalStateException("Could not find config/memory-budget.json in: $candidates")
  }

  @Test
  fun testExactParityWithMemoryBudgetJson() {
    val configFile = findConfigFile()
    val jsonContent = configFile.readText()
    val root = JSONObject(jsonContent)
    val subsystems = root.getJSONObject("subsystems")

    // 1. Process PSS
    val pss = subsystems.getJSONObject("processPss")
    assertEquals(pss.getJSONObject("lowRam").getInt("targetMb"), MemoryBudgetContract.LOW_RAM.processPss.targetMb)
    assertEquals(pss.getJSONObject("lowRam").getInt("maxCeilingMb"), MemoryBudgetContract.LOW_RAM.processPss.maxCeilingMb)
    assertEquals(pss.getJSONObject("lowRam").getInt("osCeilingMb"), MemoryBudgetContract.LOW_RAM.processPss.osCeilingMb)
    assertEquals(pss.getJSONObject("standard").getInt("targetMb"), MemoryBudgetContract.STANDARD.processPss.targetMb)
    assertEquals(pss.getJSONObject("standard").getInt("maxCeilingMb"), MemoryBudgetContract.STANDARD.processPss.maxCeilingMb)
    assertEquals(pss.getJSONObject("standard").getInt("osCeilingMb"), MemoryBudgetContract.STANDARD.processPss.osCeilingMb)

    // 2. Anon Swap
    val anonSwap = subsystems.getJSONObject("anonSwap")
    assertEquals(anonSwap.getJSONObject("lowRam").getInt("targetMb"), MemoryBudgetContract.LOW_RAM.anonSwap.targetMb)
    assertEquals(anonSwap.getJSONObject("lowRam").getInt("maxCeilingMb"), MemoryBudgetContract.LOW_RAM.anonSwap.maxCeilingMb)
    assertEquals(anonSwap.getJSONObject("standard").getInt("targetMb"), MemoryBudgetContract.STANDARD.anonSwap.targetMb)
    assertEquals(anonSwap.getJSONObject("standard").getInt("maxCeilingMb"), MemoryBudgetContract.STANDARD.anonSwap.maxCeilingMb)

    // 3. Graphics Memory
    val graphics = subsystems.getJSONObject("graphicsMemory")
    assertEquals(graphics.getJSONObject("lowRam").getInt("targetMb"), MemoryBudgetContract.LOW_RAM.graphicsMemory.targetMb)
    assertEquals(graphics.getJSONObject("lowRam").getInt("maxCeilingMb"), MemoryBudgetContract.LOW_RAM.graphicsMemory.maxCeilingMb)
    assertEquals(graphics.getJSONObject("standard").getInt("targetMb"), MemoryBudgetContract.STANDARD.graphicsMemory.targetMb)
    assertEquals(graphics.getJSONObject("standard").getInt("maxCeilingMb"), MemoryBudgetContract.STANDARD.graphicsMemory.maxCeilingMb)

    // 4. Glide RAM
    val glideRam = subsystems.getJSONObject("glideRam")
    assertEquals(glideRam.getJSONObject("lowRam").getInt("memoryCacheMb"), MemoryBudgetContract.LOW_RAM.glideRam.memoryCacheMb)
    assertEquals(glideRam.getJSONObject("lowRam").getInt("bitmapPoolMb"), MemoryBudgetContract.LOW_RAM.glideRam.bitmapPoolMb)
    assertEquals(glideRam.getJSONObject("lowRam").getInt("totalMb"), MemoryBudgetContract.LOW_RAM.glideRam.totalMb)
    assertEquals(glideRam.getJSONObject("standard").getInt("memoryCacheMb"), MemoryBudgetContract.STANDARD.glideRam.memoryCacheMb)
    assertEquals(glideRam.getJSONObject("standard").getInt("bitmapPoolMb"), MemoryBudgetContract.STANDARD.glideRam.bitmapPoolMb)
    assertEquals(glideRam.getJSONObject("standard").getInt("totalMb"), MemoryBudgetContract.STANDARD.glideRam.totalMb)

    // 5. Glide Disk Cache
    val glideDisk = subsystems.getJSONObject("glideDiskCache")
    assertEquals(glideDisk.getJSONObject("lowRam").getInt("maxMb"), MemoryBudgetContract.LOW_RAM.glideDiskCache.maxMb)
    assertEquals(glideDisk.getJSONObject("lowRam").getString("directory"), MemoryBudgetContract.LOW_RAM.glideDiskCache.directory)
    assertEquals(glideDisk.getJSONObject("standard").getInt("maxMb"), MemoryBudgetContract.STANDARD.glideDiskCache.maxMb)
    assertEquals(glideDisk.getJSONObject("standard").getString("directory"), MemoryBudgetContract.STANDARD.glideDiskCache.directory)

    // 6. IPTV SQLite Catalog
    val iptvSqlite = subsystems.getJSONObject("iptvSqliteCatalog")
    assertEquals(iptvSqlite.getJSONObject("lowRam").getInt("maxMb"), MemoryBudgetContract.LOW_RAM.iptvSqliteCatalog.maxMb)
    assertEquals(iptvSqlite.getJSONObject("lowRam").getString("autoVacuum"), MemoryBudgetContract.LOW_RAM.iptvSqliteCatalog.autoVacuum)
    assertEquals(iptvSqlite.getJSONObject("lowRam").getBoolean("walMode"), MemoryBudgetContract.LOW_RAM.iptvSqliteCatalog.walMode)
    assertEquals(iptvSqlite.getJSONObject("standard").getInt("maxMb"), MemoryBudgetContract.STANDARD.iptvSqliteCatalog.maxMb)

    // 7. JioTV SQLite Catalog
    val jioTvSqlite = subsystems.getJSONObject("jiotvSqliteCatalog")
    assertEquals(jioTvSqlite.getJSONObject("lowRam").getInt("maxMb"), MemoryBudgetContract.LOW_RAM.jiotvSqliteCatalog.maxMb)
    assertEquals(jioTvSqlite.getJSONObject("lowRam").getInt("epgRetentionHours"), MemoryBudgetContract.LOW_RAM.jiotvSqliteCatalog.epgRetentionHours)
    assertEquals(jioTvSqlite.getJSONObject("standard").getInt("maxMb"), MemoryBudgetContract.STANDARD.jiotvSqliteCatalog.maxMb)
    assertEquals(jioTvSqlite.getJSONObject("standard").getInt("epgRetentionHours"), MemoryBudgetContract.STANDARD.jiotvSqliteCatalog.epgRetentionHours)

    // 7b. IPTV EPG SQLite
    val iptvEpgSqlite = subsystems.getJSONObject("iptvEpgSqlite")
    assertEquals(iptvEpgSqlite.getJSONObject("lowRam").getInt("maxMb"), MemoryBudgetContract.LOW_RAM.iptvEpgSqlite.maxMb)
    assertEquals(iptvEpgSqlite.getJSONObject("lowRam").getInt("retentionPastHours"), MemoryBudgetContract.LOW_RAM.iptvEpgSqlite.retentionPastHours)
    assertEquals(iptvEpgSqlite.getJSONObject("lowRam").getInt("retentionFutureHours"), MemoryBudgetContract.LOW_RAM.iptvEpgSqlite.retentionFutureHours)
    assertEquals(iptvEpgSqlite.getJSONObject("lowRam").getInt("maxCompressedMb"), MemoryBudgetContract.LOW_RAM.iptvEpgSqlite.maxCompressedMb)
    assertEquals(iptvEpgSqlite.getJSONObject("lowRam").getInt("maxDecompressedMb"), MemoryBudgetContract.LOW_RAM.iptvEpgSqlite.maxDecompressedMb)
    assertEquals(iptvEpgSqlite.getJSONObject("lowRam").getInt("maxProgramsPerSync"), MemoryBudgetContract.LOW_RAM.iptvEpgSqlite.maxProgramsPerSync)
    assertEquals(iptvEpgSqlite.getJSONObject("standard").getInt("maxMb"), MemoryBudgetContract.STANDARD.iptvEpgSqlite.maxMb)
    assertEquals(iptvEpgSqlite.getJSONObject("standard").getInt("retentionPastHours"), MemoryBudgetContract.STANDARD.iptvEpgSqlite.retentionPastHours)
    assertEquals(iptvEpgSqlite.getJSONObject("standard").getInt("retentionFutureHours"), MemoryBudgetContract.STANDARD.iptvEpgSqlite.retentionFutureHours)
    assertEquals(iptvEpgSqlite.getJSONObject("standard").getInt("maxCompressedMb"), MemoryBudgetContract.STANDARD.iptvEpgSqlite.maxCompressedMb)
    assertEquals(iptvEpgSqlite.getJSONObject("standard").getInt("maxDecompressedMb"), MemoryBudgetContract.STANDARD.iptvEpgSqlite.maxDecompressedMb)
    assertEquals(iptvEpgSqlite.getJSONObject("standard").getInt("maxProgramsPerSync"), MemoryBudgetContract.STANDARD.iptvEpgSqlite.maxProgramsPerSync)

    // 8. AsyncStorage
    val asyncStorage = subsystems.getJSONObject("asyncStorage")
    assertEquals(asyncStorage.getJSONObject("lowRam").getInt("maxKb"), MemoryBudgetContract.LOW_RAM.asyncStorage.maxKb)
    assertEquals(asyncStorage.getJSONObject("lowRam").getLong("maxBytes"), MemoryBudgetContract.LOW_RAM.asyncStorage.maxBytes)
    assertEquals(asyncStorage.getJSONObject("standard").getInt("maxKb"), MemoryBudgetContract.STANDARD.asyncStorage.maxKb)
    assertEquals(asyncStorage.getJSONObject("standard").getLong("maxBytes"), MemoryBudgetContract.STANDARD.asyncStorage.maxBytes)

    // 9. Token Coordinator
    val token = subsystems.getJSONObject("tokenCoordinator")
    assertEquals(token.getJSONObject("lowRam").getInt("maxEntries"), MemoryBudgetContract.LOW_RAM.tokenCoordinator.maxEntries)
    assertEquals(token.getJSONObject("standard").getInt("maxEntries"), MemoryBudgetContract.STANDARD.tokenCoordinator.maxEntries)

    // 10. FlatList
    val flatList = subsystems.getJSONObject("flatList")
    assertEquals(flatList.getJSONObject("lowRam").getInt("windowSize"), MemoryBudgetContract.LOW_RAM.flatList.windowSize)
    assertEquals(flatList.getJSONObject("lowRam").getBoolean("removeClippedSubviews"), MemoryBudgetContract.LOW_RAM.flatList.removeClippedSubviews)
    assertEquals(flatList.getJSONObject("lowRam").getString("cachePolicy"), MemoryBudgetContract.LOW_RAM.flatList.cachePolicy)
    assertEquals(flatList.getJSONObject("standard").getInt("windowSize"), MemoryBudgetContract.STANDARD.flatList.windowSize)
    assertEquals(flatList.getJSONObject("standard").getBoolean("removeClippedSubviews"), MemoryBudgetContract.STANDARD.flatList.removeClippedSubviews)

    // 11. Performance Targets
    val perf = subsystems.getJSONObject("performanceTargets")
    assertEquals(perf.getJSONObject("lowRam").getDouble("maxJankPercent"), MemoryBudgetContract.LOW_RAM.performanceTargets.maxJankPercent, 0.001)
    assertEquals(perf.getJSONObject("lowRam").getDouble("p95FrameTimeMs"), MemoryBudgetContract.LOW_RAM.performanceTargets.p95FrameTimeMs, 0.001)
    assertEquals(perf.getJSONObject("lowRam").getLong("coldBootSplashCeilingMs"), MemoryBudgetContract.LOW_RAM.performanceTargets.coldBootSplashCeilingMs)
    assertEquals(perf.getJSONObject("lowRam").getBoolean("bypassIntroVideo"), MemoryBudgetContract.LOW_RAM.performanceTargets.bypassIntroVideo)
    assertEquals(perf.getJSONObject("standard").getDouble("maxJankPercent"), MemoryBudgetContract.STANDARD.performanceTargets.maxJankPercent, 0.001)
    assertEquals(perf.getJSONObject("standard").getDouble("p95FrameTimeMs"), MemoryBudgetContract.STANDARD.performanceTargets.p95FrameTimeMs, 0.001)
    assertEquals(perf.getJSONObject("standard").getLong("coldBootSplashCeilingMs"), MemoryBudgetContract.STANDARD.performanceTargets.coldBootSplashCeilingMs)
    assertEquals(perf.getJSONObject("standard").getBoolean("bypassIntroVideo"), MemoryBudgetContract.STANDARD.performanceTargets.bypassIntroVideo)
  }

  @Test
  fun testBoundaryBudgetTierResolution() {
    val ceiling = MemoryBudgetContract.LOW_RAM_TOTAL_MEM_BYTES_CEILING

    // Exact boundary (1.6 GB) -> LOW_RAM
    assertEquals(DeviceTier.LOW_RAM, MemoryBudgetContract.resolveTier(ceiling, false))

    // Boundary - 1 byte -> LOW_RAM
    assertEquals(DeviceTier.LOW_RAM, MemoryBudgetContract.resolveTier(ceiling - 1L, false))

    // Boundary + 1 byte -> STANDARD
    assertEquals(DeviceTier.STANDARD, MemoryBudgetContract.resolveTier(ceiling + 1L, false))

    // isLowRamDevice = true forces LOW_RAM regardless of totalMem
    assertEquals(DeviceTier.LOW_RAM, MemoryBudgetContract.resolveTier(4L * 1024L * 1024L * 1024L, true))

    // Non-positive bytes fallback to LOW_RAM
    assertEquals(DeviceTier.LOW_RAM, MemoryBudgetContract.resolveTier(0L, false))
    assertEquals(DeviceTier.LOW_RAM, MemoryBudgetContract.resolveTier(-1024L, false))
  }

  @Test
  fun testDeviceTierEnumMapping() {
    assertEquals(DeviceTier.LOW_RAM, DeviceTier.fromKey("lowRam"))
    assertEquals(DeviceTier.STANDARD, DeviceTier.fromKey("standard"))
    assertEquals(DeviceTier.STANDARD, DeviceTier.fromKey("unknown"))
  }

  @Test
  fun testContextResolution() {
    val context = androidx.test.core.app.ApplicationProvider.getApplicationContext<Context>()
    val tier = MemoryBudgetContract.getTier(context)
    assertNotNull(tier)
    val budget = MemoryBudgetContract.getBudget(context)
    assertNotNull(budget)
    assertEquals(tier, budget.tier)
    val isLowRam = MemoryBudgetContract.isLowRamDevice(context)
    assertEquals(tier == DeviceTier.LOW_RAM, isLowRam)

    val lowBudget = MemoryBudgetContract.getBudget(DeviceTier.LOW_RAM)
    val stdBudget = MemoryBudgetContract.getBudget(DeviceTier.STANDARD)
    assertEquals(DeviceTier.LOW_RAM, lowBudget.tier)
    assertEquals(DeviceTier.STANDARD, stdBudget.tier)

    // Fallback when ActivityManager is null
    val nullAmContext = object : ContextWrapper(context) {
      override fun getSystemService(name: String): Any? {
        if (name == Context.ACTIVITY_SERVICE) return null
        return super.getSystemService(name)
      }
    }
    assertTrue("Should fail closed to low RAM when ActivityManager is null", MemoryBudgetContract.isLowRamDevice(nullAmContext))

    // Fallback when getSystemService throws
    val throwingContext = object : ContextWrapper(context) {
      override fun getSystemService(name: String): Any? {
        if (name == Context.ACTIVITY_SERVICE) throw IllegalStateException("Simulated crash")
        return super.getSystemService(name)
      }
    }
    assertTrue("Should fail closed to low RAM on exception", MemoryBudgetContract.isLowRamDevice(throwingContext))
  }
}
