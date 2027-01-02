package com.ashuchan.tvmemory.epg

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28])
class EpgCacheDbTest {

  private lateinit var context: Context
  private lateinit var testDbFile: File
  private lateinit var epgDb: EpgCacheDb

  @Before
  fun setUp() {
    context = ApplicationProvider.getApplicationContext()
    testDbFile = File(context.noBackupFilesDir, "test_doggytv_epg.db")
    if (testDbFile.exists()) testDbFile.delete()
    File(testDbFile.path + "-wal").delete()
    File(testDbFile.path + "-shm").delete()
    epgDb = EpgCacheDb(context, dbFile = testDbFile, isLowRam = true)
  }

  @After
  fun tearDown() {
    epgDb.close()
    if (testDbFile.exists()) testDbFile.delete()
    File(testDbFile.path + "-wal").delete()
    File(testDbFile.path + "-shm").delete()
  }

  @Test
  fun testSchemaAndCriticalIndexesCreated() {
    val db = epgDb.writableDatabase

    // Verify critical foreign key index idx_epg_channel_map_pk exists
    var hasPkIndex = false
    db.rawQuery("PRAGMA index_list('epg_channel_map')", null).use { cursor ->
      while (cursor.moveToNext()) {
        val indexName = cursor.getString(1)
        if (indexName == "idx_epg_channel_map_pk") {
          hasPkIndex = true
        }
      }
    }
    assertTrue("idx_epg_channel_map_pk must exist to prevent 115x FK cascade table scan", hasPkIndex)

    // Verify program title window index exists
    var hasTitleWindowIndex = false
    db.rawQuery("PRAGMA index_list('epg_programs')", null).use { cursor ->
      while (cursor.moveToNext()) {
        val indexName = cursor.getString(1)
        if (indexName == "idx_epg_programs_title_window") {
          hasTitleWindowIndex = true
        }
      }
    }
    assertTrue("idx_epg_programs_title_window must exist", hasTitleWindowIndex)

    // Verify PRAGMAs
    val autoVacuum = EpgCacheDb.execPragmaQuery(db, "PRAGMA auto_vacuum")
    assertEquals(2L, autoVacuum) // INCREMENTAL

    val journalSizeLimit = EpgCacheDb.execPragmaQuery(db, "PRAGMA journal_size_limit")
    assertEquals(2097152L, journalSizeLimit) // 2 MB
  }

  @Test
  fun testStagingSwapAndOrderedReclaim() {
    val sourceId = "test-source-1"

    // Stage 2 channels
    val channels = listOf(
      ParsedXmltvChannel(id = "ch.1", displayName = "Channel One", displayNames = listOf("Ch 1")),
      ParsedXmltvChannel(id = "ch.2", displayName = "Channel Two")
    )
    epgDb.stageChannels(sourceId, channels)

    // Stage 3 programs
    val baseTime = 1_700_000_000_000L
    val programs = listOf(
      ParsedXmltvProgram(
        channelId = "ch.1",
        startEpochMs = baseTime,
        endEpochMs = baseTime + 1_800_000L,
        title = "Morning Show"
      ),
      ParsedXmltvProgram(
        channelId = "ch.1",
        startEpochMs = baseTime + 1_800_000L,
        endEpochMs = baseTime + 3_600_000L,
        title = "Noon News"
      ),
      ParsedXmltvProgram(
        channelId = "ch.2",
        startEpochMs = baseTime,
        endEpochMs = baseTime + 3_600_000L,
        title = "Movie Marathon"
      )
    )
    epgDb.stagePrograms(sourceId, programs)

    val channelMap = listOf(
      EpgChannelMapEntry(
        catalogChannelId = "cat-ch-1",
        sourceId = sourceId,
        epgChannelPk = 0L,
        matchTier = 1,
        sourcePriority = 100,
        effectiveShiftMin = 0,
        xmltvId = "ch.1"
      )
    )

    val swapResult = epgDb.commitStagingSwap(
      sourceId = sourceId,
      channelMapEntries = channelMap,
      windowStartMs = baseTime,
      windowEndMs = baseTime + 86_400_000L,
      nowMs = baseTime
    )

    assertTrue(swapResult.success)
    assertFalse(swapResult.rolledBack)
    assertEquals(3, swapResult.programCount)
    assertEquals(2, epgDb.getChannelCountForSource(sourceId))
    assertEquals(3, epgDb.getProgramCountForSource(sourceId))
    assertTrue(epgDb.hasProgramsForSource(sourceId))

    // Verify freelist is drained
    val freelist = epgDb.execPragmaQuery("PRAGMA freelist_count")
    assertEquals(0L, freelist)

    // Verify database size sums db+wal+shm
    val dbSize = epgDb.getDatabaseSize()
    assertTrue("dbSize should be > 0", dbSize > 0L)
  }

  @Test
  fun testExactBoundaryNowNextMatching() {
    val sourceId = "test-source-bounds"
    val baseTime = 1_700_000_000_000L

    epgDb.stageChannels(
      sourceId,
      listOf(ParsedXmltvChannel(id = "ch.bounds", displayName = "Bounds TV"))
    )
    epgDb.stagePrograms(
      sourceId,
      listOf(
        ParsedXmltvProgram("ch.bounds", baseTime, baseTime + 1_800_000L, "Program 1"),
        ParsedXmltvProgram("ch.bounds", baseTime + 1_800_000L, baseTime + 3_600_000L, "Program 2")
      )
    )

    epgDb.commitStagingSwap(
      sourceId = sourceId,
      channelMapEntries = listOf(
        EpgChannelMapEntry(
          catalogChannelId = "cat.bounds",
          sourceId = sourceId,
          epgChannelPk = 0L,
          matchTier = 1,
          sourcePriority = 100,
          effectiveShiftMin = 0,
          xmltvId = "ch.bounds"
        )
      ),
      windowStartMs = baseTime,
      windowEndMs = baseTime + 3_600_000L,
      nowMs = baseTime
    )

    // 1. Exact start millisecond: nowMs === startEpochMs -> matches Program 1 as now
    val atStart = epgDb.getNowNext("cat.bounds", nowMs = baseTime)
    assertNotNull(atStart)
    assertEquals("Program 1", atStart?.now?.title)
    assertEquals("Program 2", atStart?.next?.title)

    // 2. Exact end millisecond: nowMs === endEpochMs -> Program 1 ended, Program 2 is now
    val atEnd = epgDb.getNowNext("cat.bounds", nowMs = baseTime + 1_800_000L)
    assertNotNull(atEnd)
    assertEquals("Program 2", atEnd?.now?.title)
    assertNull(atEnd?.next)

    // 3. Mid-program: baseTime + 900_000L -> Program 1 is now, Program 2 is next
    val midProg = epgDb.getNowNext("cat.bounds", nowMs = baseTime + 900_000L)
    assertNotNull(midProg)
    assertEquals("Program 1", midProg?.now?.title)
    assertEquals("Program 2", midProg?.next?.title)

    // 4. Past all programs: Program 2 ended -> now is null, next is null
    val pastAll = epgDb.getNowNext("cat.bounds", nowMs = baseTime + 3_600_000L)
    assertNotNull(pastAll)
    assertNull(pastAll?.now)
    assertNull(pastAll?.next)
  }

  @Test
  fun testShiftedTimestampsInNowNextAndGuide() {
    val sourceId = "test-source-shift"
    val baseUtc = 1_700_000_000_000L // UTC raw time
    val shiftMin = 120 // +2 hours

    epgDb.stageChannels(
      sourceId,
      listOf(ParsedXmltvChannel(id = "ch.shift", displayName = "Shifted Channel"))
    )
    epgDb.stagePrograms(
      sourceId,
      listOf(
        ParsedXmltvProgram("ch.shift", baseUtc, baseUtc + 3_600_000L, "Shifted Show")
      )
    )

    epgDb.commitStagingSwap(
      sourceId = sourceId,
      channelMapEntries = listOf(
        EpgChannelMapEntry(
          catalogChannelId = "cat.shift",
          sourceId = sourceId,
          epgChannelPk = 0L,
          matchTier = 0,
          sourcePriority = 10,
          effectiveShiftMin = shiftMin,
          xmltvId = "ch.shift"
        )
      ),
      windowStartMs = baseUtc,
      windowEndMs = baseUtc + 3_600_000L,
      nowMs = baseUtc
    )

    // Display time for baseUtc with +2h shift is baseUtc + 7_200_000L
    val displayNowMs = baseUtc + (shiftMin * 60_000L) + 1000L
    val nowNext = epgDb.getNowNext("cat.shift", nowMs = displayNowMs)

    assertNotNull(nowNext)
    assertNotNull(nowNext?.now)
    assertEquals("Shifted Show", nowNext?.now?.title)
    // Verify returned program timestamps have +2 hours applied
    assertEquals(baseUtc + (120 * 60_000L), nowNext?.now?.startEpochMs)
    assertEquals(baseUtc + 3_600_000L + (120 * 60_000L), nowNext?.now?.endEpochMs)
    assertEquals(120, nowNext?.effectiveShiftMin)

    // Guide Window query with shifted window
    val guide = epgDb.getGuideWindow(
      listOf("cat.shift"),
      windowStartMs = baseUtc + (120 * 60_000L),
      windowEndMs = baseUtc + (120 * 60_000L) + 3_600_000L
    )
    assertEquals(1, guide["cat.shift"]?.size)
    assertEquals("Shifted Show", guide["cat.shift"]?.first()?.title)
    assertEquals(baseUtc + (120 * 60_000L), guide["cat.shift"]?.first()?.startEpochMs)
  }

  @Test
  fun testSymmetricShiftPruning() {
    val sourceId = "test-source-prune"
    val nowMs = 1_700_000_000_000L

    epgDb.stageChannels(
      sourceId,
      listOf(ParsedXmltvChannel(id = "ch.prune", displayName = "Prune TV"))
    )
    // P1: Ended 5 hours ago in UTC
    // P2: On air now
    // P3: Starts 24 hours in future
    epgDb.stagePrograms(
      sourceId,
      listOf(
        ParsedXmltvProgram("ch.prune", nowMs - 6 * 3600_000L, nowMs - 5 * 3600_000L, "Old Prog"),
        ParsedXmltvProgram("ch.prune", nowMs - 1800_000L, nowMs + 1800_000L, "Current Prog"),
        ParsedXmltvProgram("ch.prune", nowMs + 24 * 3600_000L, nowMs + 25 * 3600_000L, "Far Future")
      )
    )

    // With +180 min shift: maxPosShiftMs = 3 hours.
    // Retention past = 2 hours.
    // Total cutoff = nowMs - 2h - 3h = nowMs - 5h.
    // Old Prog ended at nowMs - 5h (exact boundary).
    epgDb.commitStagingSwap(
      sourceId = sourceId,
      channelMapEntries = listOf(
        EpgChannelMapEntry("cat.prune", sourceId, 1L, 1, 100, effectiveShiftMin = 180)
      ),
      windowStartMs = nowMs - 86400000L,
      windowEndMs = nowMs + 86400000L,
      nowMs = nowMs
    )

    // Prune with past retention = 1 hour (threshold = nowMs - 1h - 3h = nowMs - 4h)
    // Old Prog ended at nowMs - 5h, which is < nowMs - 4h -> deleted!
    val deleted = epgDb.pruneExpired(
      retentionPastMs = 1 * 3600_000L,
      retentionFutureMs = 12 * 3600_000L,
      nowMs = nowMs,
      isEmergencyCap = true // Trims far future beyond 12h
    )

    assertEquals(2, deleted) // Old Prog + Far Future deleted
    assertEquals(1, epgDb.getProgramCountForSource(sourceId)) // Current Prog remains
  }

  @Test
  fun testDeleteSourceDataAndPurgeAll() {
    val sourceId = "test-source-del"
    epgDb.stageChannels(sourceId, listOf(ParsedXmltvChannel("ch.del", "Delete TV")))
    epgDb.stagePrograms(sourceId, listOf(ParsedXmltvProgram("ch.del", 1000, 2000, "Show")))
    epgDb.commitStagingSwap(sourceId, emptyList(), 1000, 2000, 1000)

    assertEquals(1, epgDb.getProgramCountForSource(sourceId))

    epgDb.deleteSourceData(sourceId)
    assertEquals(0, epgDb.getProgramCountForSource(sourceId))
    assertEquals(0, epgDb.getChannelCountForSource(sourceId))
    assertFalse(epgDb.hasProgramsForSource(sourceId))

    // Purge all closes and deletes files
    epgDb.purgeAll()
    assertFalse(testDbFile.exists())
  }

  @Test
  fun testGetChannelPkExactAndNormalizedFallback() {
    val srcId = "src-pk"
    epgDb.stageChannels(
      srcId,
      listOf(
        ParsedXmltvChannel(id = "HBO.HD", displayName = "HBO HD"),
        ParsedXmltvChannel(id = "CNN.US", displayName = "CNN")
      )
    )
    epgDb.commitStagingSwap(srcId, emptyList(), 0L, 1000L, 0L)

    val exact = epgDb.getChannelPk(srcId, "HBO.HD")
    assertNotNull(exact)
    // Case-insensitive normalized fallback
    assertEquals(exact, epgDb.getChannelPk(srcId, "hbo.hd"))
    assertNull(epgDb.getChannelPk(srcId, "nonexistent"))
    assertNull(epgDb.getChannelPk("", "HBO.HD"))
    assertNull(epgDb.getChannelPk(srcId, ""))
  }

  @Test
  fun testSearchSourceChannelsEscapingAndLimits() {
    val srcA = "src-pick-a"
    val srcB = "src-pick-b"
    epgDb.stageChannels(
      srcA,
      listOf(
        ParsedXmltvChannel(id = "alpha.1", displayName = "Alpha News", displayNames = listOf("Alpha News", "AN HD")),
        ParsedXmltvChannel(id = "beta.2", displayName = "Beta 100% Sports"),
        ParsedXmltvChannel(id = "gamma_3", displayName = "Gamma Movie")
      )
    )
    epgDb.commitStagingSwap(srcA, emptyList(), 0L, 1000L, 0L)
    epgDb.stageChannels(srcB, listOf(ParsedXmltvChannel(id = "alpha.b", displayName = "Alpha Other Source")))
    epgDb.commitStagingSwap(srcB, emptyList(), 0L, 1000L, 0L)

    // Blank query lists channels in source ordered by display_name, isolated from srcB
    val allA = epgDb.searchSourceChannels(srcA, "", limit = 10)
    assertEquals(3, allA.size)
    assertEquals("alpha.1", allA[0].xmltvId)

    // Limit clamping
    assertEquals(1, epgDb.searchSourceChannels(srcA, "", limit = 0).size)

    // Normalized name match (secondary alias)
    val byAlias = epgDb.searchSourceChannels(srcA, "alpha", limit = 30)
    assertEquals(1, byAlias.size)
    assertEquals("alpha.1", byAlias[0].xmltvId)

    // Escaping LIKE wildcards: '%' / '_' / '\'
    val esc = EpgCacheDb.escapeLike("a\\b%c_d")
    assertEquals("a\\\\b\\%c\\_d", esc)
    assertTrue(epgDb.searchSourceChannels(srcA, "%%%").isEmpty()) // ESCAPE '\' treats '%' literally (not wildcard)
    assertTrue(epgDb.searchSourceChannels("   ", "alpha").isEmpty())
    assertEquals(1, epgDb.searchSourceChannels(srcA, "gamma_3").size)

    // Cancellation signal
    val cancelled = android.os.CancellationSignal().apply { cancel() }
    var caughtCancel = false
    try {
      epgDb.searchSourceChannels(srcA, "", 10, cancelled)
    } catch (_: kotlin.coroutines.cancellation.CancellationException) {
      caughtCancel = true
    }
    assertTrue(caughtCancel)
  }

  @Test
  fun testSearchProgramsIndexPlanShiftDedupAndGuards() {
    val nowMs = 1_700_000_000_000L
    val srcHi = "src-hi"
    val srcLo = "src-lo"

    epgDb.stageChannels(
      srcHi,
      listOf(
        ParsedXmltvChannel("news.hi", "World News Hi"),
        ParsedXmltvChannel("shift.ch", "Shift Channel"),
        ParsedXmltvChannel("unmapped.ch", "Unmapped Channel")
      )
    )
    epgDb.stagePrograms(
      srcHi,
      listOf(
        ParsedXmltvProgram("news.hi", nowMs - 1_800_000L, nowMs + 1_800_000L, "Evening World News", subTitle = "Live Desk"),
        ParsedXmltvProgram("news.hi", nowMs - 7_200_000L, nowMs - 3_600_000L, "Expired World News"),
        // Shifted +120m: raw end is nowMs - 30m (expired unshifted), shifted end is nowMs + 90m (live!)
        ParsedXmltvProgram("shift.ch", nowMs - 5_400_000L, nowMs - 1_800_000L, "Shifted World News"),
        ParsedXmltvProgram("unmapped.ch", nowMs, nowMs + 3_600_000L, "Unmapped World News")
      )
    )
    epgDb.commitStagingSwap(srcHi, emptyList(), nowMs - 86_400_000L, nowMs + 86_400_000L, nowMs)

    epgDb.stageChannels(srcLo, listOf(ParsedXmltvChannel("news.lo", "World News Lo")))
    epgDb.stagePrograms(
      srcLo,
      listOf(
        ParsedXmltvProgram("news.lo", nowMs - 1_800_000L, nowMs + 1_800_000L, "Duplicate World News")
      )
    )
    epgDb.commitStagingSwap(srcLo, emptyList(), nowMs - 86_400_000L, nowMs + 86_400_000L, nowMs)

    val hiPk = epgDb.getChannelPk(srcHi, "news.hi")!!
    val shiftPk = epgDb.getChannelPk(srcHi, "shift.ch")!!
    val loPk = epgDb.getChannelPk(srcLo, "news.lo")!!

    // Map cat.dup to BOTH srcHi (priority 10) and srcLo (priority 50) -> srcHi must win (no dup!)
    epgDb.upsertChannelMapEntry(EpgChannelMapEntry("cat.dup", srcHi, hiPk, matchTier = 2, sourcePriority = 10, updatedAtMs = nowMs))
    epgDb.upsertChannelMapEntry(EpgChannelMapEntry("cat.dup", srcLo, loPk, matchTier = 1, sourcePriority = 50, updatedAtMs = nowMs))
    // Map cat.shift with +120m effective shift
    epgDb.upsertChannelMapEntry(EpgChannelMapEntry("cat.shift", srcHi, shiftPk, matchTier = 0, sourcePriority = 10, effectiveShiftMin = 120, updatedAtMs = nowMs))

    val hits = epgDb.searchPrograms("World News", nowMs = nowMs, limit = 30)
    assertEquals(2, hits.size)
    // cat.dup wins from srcHi, cat.shift appears with shifted display times
    val dupHit = hits.first { it.channelId == "cat.dup" }
    assertEquals(srcHi, dupHit.sourceId)
    assertEquals("Evening World News", dupHit.title)
    assertEquals("Live Desk", dupHit.subTitle)

    val shiftHit = hits.first { it.channelId == "cat.shift" }
    assertEquals(120, shiftHit.effectiveShiftMin)
    assertEquals(nowMs - 5_400_000L + 120 * 60_000L, shiftHit.startEpochMs)
    assertEquals(nowMs - 1_800_000L + 120 * 60_000L, shiftHit.endEpochMs)

    // Guard rails: < 3 chars, non-Latin normalizing to empty, wildcards, invalid nowMs
    assertTrue(epgDb.searchPrograms("ne", nowMs).isEmpty())
    assertTrue(epgDb.searchPrograms("a!b", nowMs).isEmpty())
    assertTrue(epgDb.searchPrograms("समाचार", nowMs).isEmpty())
    assertTrue(epgDb.searchPrograms("%%%", nowMs).isEmpty())
    assertTrue(epgDb.searchPrograms("World News", -1L).isEmpty())
    assertTrue(epgDb.searchPrograms("World News", EpgCacheDb.MAX_EPOCH_MS + 1L).isEmpty())

    // Verify EXPLAIN QUERY PLAN against the exact production SEARCH_PROGRAMS_SQL query
    val planLines = mutableListOf<String>()
    epgDb.readableDatabase.rawQuery(
      "EXPLAIN QUERY PLAN ${EpgCacheDb.SEARCH_PROGRAMS_SQL}",
      arrayOf("%world news%", (nowMs - 43_200_000L).toString(), nowMs.toString(), "30")
    ).use { c ->
      while (c.moveToNext()) {
        val detailIdx = c.getColumnIndex("detail")
        if (detailIdx >= 0) planLines.add(c.getString(detailIdx).lowercase())
      }
    }
    val planText = planLines.joinToString("\n")
    assertTrue("Expected idx_epg_programs_title_window in plan: $planText", planText.contains("idx_epg_programs_title_window"))
    assertTrue("Expected idx_epg_channel_map_pk in plan: $planText", planText.contains("idx_epg_channel_map_pk"))
  }
}
