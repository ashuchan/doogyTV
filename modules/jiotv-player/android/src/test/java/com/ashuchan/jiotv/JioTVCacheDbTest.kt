package com.ashuchan.jiotv

import android.content.Context
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.io.StringReader
import java.util.concurrent.atomic.AtomicLong

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class JioTVCacheDbTest {
  private lateinit var context: Context
  private lateinit var dbFile: File
  private lateinit var clock: AtomicLong
  private lateinit var db: JioTVCacheDb

  @Before
  fun setUp() {
    context = RuntimeEnvironment.getApplication()
    dbFile = File(context.noBackupFilesDir, "test_jiotv_cache.db")
    if (dbFile.exists()) dbFile.delete()
    clock = AtomicLong(1_700_000_000_000L)
    db = JioTVCacheDb(context, dbFile = dbFile, isLowRamDevice = false, clockMs = clock::get)
  }

  @After
  fun tearDown() {
    db.close()
    if (dbFile.exists()) dbFile.delete()
    File("${dbFile.absolutePath}-wal").delete()
    File("${dbFile.absolutePath}-shm").delete()
  }

  @Test
  fun autoVacuumIncrementalConfiguredInNoBackupFilesDir() {
    assertTrue(dbFile.absolutePath.startsWith(context.noBackupFilesDir.absolutePath))
    assertEquals(JioTVCacheDb.AUTO_VACUUM_INCREMENTAL, db.queryAutoVacuumMode())
  }

  @Test
  fun onOpen_migratesExistingAutoVacuumNoneToIncrementalOutOfTransaction() {
    val legacyFile = File(context.noBackupFilesDir, "legacy_jiotv_cache.db")
    if (legacyFile.exists()) legacyFile.delete()
    try {
      val raw = android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(legacyFile, null)
      try {
        raw.execSQL("PRAGMA auto_vacuum = 0")
        raw.execSQL("VACUUM")
        raw.execSQL("CREATE TABLE legacy_marker (id INTEGER PRIMARY KEY)")
        raw.rawQuery("PRAGMA auto_vacuum", null).use { c ->
          assertTrue(c.moveToFirst())
          assertEquals(0, c.getInt(0))
        }
      } finally {
        raw.close()
      }

      val migratedDb = JioTVCacheDb(context, dbFile = legacyFile, isLowRamDevice = false, clockMs = clock::get)
      try {
        assertEquals(JioTVCacheDb.AUTO_VACUUM_INCREMENTAL, migratedDb.queryAutoVacuumMode())
      } finally {
        migratedDb.close()
      }
    } finally {
      legacyFile.delete()
      File("${legacyFile.absolutePath}-wal").delete()
      File("${legacyFile.absolutePath}-shm").delete()
    }
  }

  @Test
  fun swapCatalogAtomically_rejectsBelow50AndSupportsStreamingJsonReader() {
    val tooFew = (1..49).map {
      JioCatalogChannel("$it", "Chan $it", "News", "Hindi", "https://jiotv.cdn.jio.com/$it.png", false)
    }
    assertFalse(db.swapCatalogAtomically(tooFew))
    assertEquals(0, db.channelCount())

    val jsonItems = (1..60).joinToString(",") { i ->
      val special = if (i == 1) "Star%One_HD" else "Channel $i"
      """{"channel_id":"$i","channel_name":"$special","logoUrl":"logo_$i.png","channelCategoryId":"5","channelLanguageId":"1","isDrm":${i % 2 == 0},"extra":{"ignored":true}}"""
    }
    val json = """{"result":[$jsonItems],"meta":{"ok":true}}"""
    val swapped = db.parseAndSwapCatalogStream(StringReader(json))
    assertEquals(60, swapped)
    assertEquals(60, db.channelCount())

    // Truncated refresh (< 50) must NOT wipe existing 60 channels.
    assertFalse(db.swapCatalogAtomically(tooFew))
    assertEquals(60, db.channelCount())

    // Escaped LIKE search handles % and _ literally and caps limit at 50.
    val literal = db.searchChannels("%One_")
    assertEquals(1, literal.size)
    assertEquals("1", literal[0].channelId)
    assertTrue(literal[0].isHd)
    assertEquals("https://jiotvimages.cdn.jio.com/dare_images/images/logo_1.png", literal[0].logoUrl)

    val allCapped = db.searchChannels("", limit = 200)
    assertEquals(50, allCapped.size)
    val page2 = db.searchChannels("", limit = 50, offset = 50)
    assertEquals(10, page2.size)
  }

  @Test
  fun parseAndSwapCatalogStream_handlesNullFieldsAndLogoEdgeCases() {
    val items = buildList {
      add("""{"channel_id":"null-all","channel_name":"Null Fields","logoUrl":null,"channelCategoryId":null,"channelLanguageId":null,"isDrm":null}""")
      add("""{"channel_id":"blank-logo","channel_name":"Blank Logo","logoUrl":"   ","channelCategoryId":"","channelLanguageId":"","isDrm":false}""")
      add("""{"channel_id":"http-logo","channel_name":"Http Logo","logoUrl":"http://insecure.example.com/a.png","channelCategoryId":"5","channelLanguageId":"1","isDrm":true}""")
      add("""{"channel_id":"https-logo","channel_name":"Https Logo","logoUrl":"https://cdn.jio.com/a.png","channelCategoryId":"5","channelLanguageId":"1","isDrm":false}""")
      add("""{"channel_id":"slash-logo","channel_name":"Slash Logo","logoUrl":"/rel.png","channelCategoryId":"5","channelLanguageId":"1","isDrm":false}""")
      // Missing/null id or name entries must be skipped cleanly without aborting the swap.
      add("""{"channel_id":null,"channel_name":"No Id","logoUrl":"x.png"}""")
      add("""{"channel_id":"no-name","channel_name":null,"logoUrl":"x.png"}""")
      for (i in 1..50) {
        add("""{"channel_id":"c-$i","channel_name":"Chan $i","logoUrl":"logo_$i.png","channelCategoryId":"5","channelLanguageId":"1","isDrm":false}""")
      }
    }
    val json = """{"result":[${items.joinToString(",")}]}"""
    val swapped = db.parseAndSwapCatalogStream(StringReader(json))
    assertEquals(55, swapped)
    assertEquals(55, db.channelCount())

    val nullAll = db.searchChannels("Null Fields").single()
    assertEquals("", nullAll.logoUrl)
    assertEquals("Others", nullAll.category)
    assertEquals("Others", nullAll.language)
    assertEquals(JioDrmType.NONE, nullAll.drmType)

    assertEquals("", db.searchChannels("Blank Logo").single().logoUrl)
    assertEquals("", db.searchChannels("Http Logo").single().logoUrl)
    assertEquals(JioDrmType.WIDEVINE, db.searchChannels("Http Logo").single().drmType)
    assertEquals("https://cdn.jio.com/a.png", db.searchChannels("Https Logo").single().logoUrl)
    assertEquals(
      "https://jiotvimages.cdn.jio.com/dare_images/images/rel.png",
      db.searchChannels("Slash Logo").single().logoUrl
    )
  }

  @Test
  fun epg_upsertPruneStaleReadAndTtlClamp() {
    val now = clock.get()
    val programs = listOf(
      // Too old (> 2h ago): should be skipped on insert
      JioEpgProgram("173", now - 4 * 3_600_000L, now - 3 * 3_600_000L, "Old Show"),
      // Current program
      JioEpgProgram("173", now - 1_800_000L, now + 1_800_000L, "Live News", "Desc", "News"),
      // Next program
      JioEpgProgram("173", now + 1_800_000L, now + 5_400_000L, "Evening Show", "Desc 2", "News"),
      // Beyond 48h lookahead: should be skipped
      JioEpgProgram("173", now + 60 * 3_600_000L, now + 61 * 3_600_000L, "Too Far")
    )
    // Server max-age=1800s (30m) gets clamped up to 1h minimum.
    db.upsertEpgPrograms("173", programs, serverMaxAgeSec = 1_800L, etag = "v1")

    val fresh = db.getEpgForChannel("173")
    assertFalse(fresh.isStale)
    assertEquals(2, fresh.programs.size)
    assertEquals("Live News", fresh.programs[0].title)

    // Advance 45 min: still within 1h clamped minimum TTL.
    clock.addAndGet(45 * 60_000L)
    assertFalse(db.getEpgForChannel("173").isStale)

    // Advance another 20 min (65 min total): now stale, but still returns unexpired program.
    clock.addAndGet(20 * 60_000L)
    val stale = db.getEpgForChannel("173")
    assertTrue(stale.isStale)
    assertEquals(1, stale.programs.size)
    assertEquals("Evening Show", stale.programs[0].title)

    // Advance 5h: prune deletes expired programs.
    clock.addAndGet(5 * 3_600_000L)
    val deleted = db.pruneAndEnforceSizeCap(hardCapBytes = 0L)
    assertTrue(deleted >= 1)
    assertEquals(0, db.getEpgForChannel("173").programs.size)
  }

  @Test
  fun getEpgWindowBatch_handlesSanitizationPastRetentionFreshEmptyAndCaps() {
    val now = clock.get()
    val hour = 3_600_000L

    // Channel "100": past program ending 1h ago (inside 2h retention) + live program
    db.upsertEpgPrograms(
      "100",
      listOf(
        JioEpgProgram("100", now - 2 * hour, now - hour, "Past Show".repeat(20), "D".repeat(250), "C".repeat(80)),
        JioEpgProgram("100", now - 1_800_000L, now + 1_800_000L, "Live Show", "Live desc", "News")
      ),
      serverMaxAgeSec = 7_200L
    )
    // Channel "200": fresh fetch state, zero programs in shifted window
    db.upsertEpgPrograms("200", emptyList(), serverMaxAgeSec = 7_200L)
    // Channel "300": expired fetch state with program inside window (stale-while-revalidate)
    db.upsertEpgPrograms(
      "300",
      listOf(JioEpgProgram("300", now + 2 * hour, now + 3 * hour, "Later Show")),
      serverMaxAgeSec = 3_600L
    )
    // Channel "400": > 48 programs to verify per-channel cap
    val dense = (0 until 55).map { idx ->
      JioEpgProgram("400", now + idx * 60_000L, now + (idx + 1) * 60_000L, "Show $idx")
    }
    db.upsertEpgPrograms("400", dense, serverMaxAgeSec = 7_200L)

    // Empty and invalid window checks
    assertTrue(db.getEpgWindowBatch(emptyList(), now, now + hour).isEmpty())
    assertTrue(db.getEpgWindowBatch(listOf("  ", "x".repeat(65)), now, now + hour).isEmpty())
    assertTrue(db.getEpgWindowBatch(listOf("100"), -1L, now).isEmpty())
    assertTrue(db.getEpgWindowBatch(listOf("100"), now, now).isEmpty())

    // -2h shift must retain "Past Show" even though end_epoch_ms < now
    val batch = db.getEpgWindowBatch(
      listOf(" 100 ", "100", "200", "400", "missing", "   "),
      now - 2 * hour,
      now + 3 * hour
    )
    assertEquals(listOf("100", "200", "400", "missing"), batch.keys.toList())
    val ch100 = batch.getValue("100")
    assertFalse(ch100.isStale)
    assertEquals(2, ch100.programs.size)
    assertEquals(JioTVCacheDb.MAX_BATCH_TITLE_LEN, ch100.programs[0].title.length)
    assertEquals(JioTVCacheDb.MAX_BATCH_DESCRIPTION_LEN, ch100.programs[0].description.length)
    assertEquals(JioTVCacheDb.MAX_BATCH_CATEGORY_LEN, ch100.programs[0].category.length)
    assertEquals("Live Show", ch100.programs[1].title)

    val ch200 = batch.getValue("200")
    assertFalse(ch200.isStale)
    assertTrue(ch200.programs.isEmpty())

    val ch400 = batch.getValue("400")
    assertFalse(ch400.isStale)
    assertEquals(JioTVCacheDb.MAX_PROGRAMS_PER_CHANNEL_WINDOW, ch400.programs.size)

    val missing = batch.getValue("missing")
    assertTrue(missing.isStale)
    assertTrue(missing.programs.isEmpty())

    // Advance 90m: "300" expires (stale = true) while still returning its cached program
    clock.addAndGet(90 * 60_000L)
    val staleBatch = db.getEpgWindowBatch(listOf("300"), now, now + 4 * hour)
    assertTrue(staleBatch.getValue("300").isStale)
    assertEquals(1, staleBatch.getValue("300").programs.size)

    // Verify sanitizeEpgBatchChannelIds enforces <= 120 unique IDs preserving order
    val over = (1..150).map { "ch-$it" }
    val sanitized = JioTVCacheDb.sanitizeEpgBatchChannelIds(over)
    assertEquals(JioTVCacheDb.MAX_EPG_BATCH_CHANNELS, sanitized.size)
    assertEquals("ch-1", sanitized.first())
    assertEquals("ch-120", sanitized.last())
  }

  @Test
  fun getEpgWindowBatch_marksTruncatedAndUnvisitedChannelsStaleAtTotalCap() {
    val now = clock.get()
    val hour = 3_600_000L
    // Insert 52 channels x 48 programs = 2496 rows (> 2400 MAX_TOTAL_BATCH_ROWS)
    val ids = (1..52).map { String.format("c%02d", it) }
    for (id in ids) {
      val progs = (0 until 48).map { idx ->
        JioEpgProgram(id, now + idx * 60_000L, now + (idx + 1) * 60_000L, "$id-$idx")
      }
      db.upsertEpgPrograms(id, progs, serverMaxAgeSec = 7_200L)
    }

    val batch = db.getEpgWindowBatch(ids, now, now + 2 * hour)
    assertEquals(52, batch.size)
    // c01..c50 fit in 50 * 48 = 2400; c51 hits cap break; c52 is unvisited -> both stale.
    assertFalse(batch.getValue("c01").isStale)
    assertTrue(batch.getValue("c51").isStale)
    assertTrue(batch.getValue("c52").isStale)
    assertEquals(0, batch.getValue("c52").programs.size)
  }

  @Test
  fun getEpgWindowBatch_queryPlanUsesPrimaryKeyWithoutFullTableScan() {
    val now = clock.get()
    val planLines = ArrayList<String>()
    db.readableDatabase.rawQuery(
      """
      EXPLAIN QUERY PLAN
      SELECT channel_id, start_epoch_ms, end_epoch_ms, title, description, category
      FROM epg_programs
      WHERE channel_id IN (?, ?)
        AND start_epoch_ms >= CAST(? AS INTEGER)
        AND start_epoch_ms < CAST(? AS INTEGER)
        AND +end_epoch_ms > CAST(? AS INTEGER)
      ORDER BY channel_id ASC, start_epoch_ms ASC
      """.trimIndent(),
      arrayOf("100", "200", (now - 86_400_000L).toString(), (now + 9_000_000L).toString(), now.toString())
    ).use { c ->
      while (c.moveToNext()) {
        planLines.add(c.getString(3))
      }
    }
    val joined = planLines.joinToString(" | ")
    assertTrue("Expected PRIMARY KEY search, got: $joined", joined.contains("PRIMARY KEY"))
    assertFalse("Unexpected SCAN TABLE in plan: $joined", joined.contains("SCAN TABLE epg_programs"))
  }

  @Test
  fun getEpgWindowBatch_handlesOverflowWindowSpanSafely() {
    val start = Long.MAX_VALUE - 1_000L
    val res = db.getEpgWindowBatch(listOf("100"), start, Long.MAX_VALUE)
    assertTrue(res.containsKey("100"))
    assertTrue(res.getValue("100").isStale)
  }
}
