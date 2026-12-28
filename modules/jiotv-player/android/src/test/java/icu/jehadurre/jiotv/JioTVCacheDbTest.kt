package icu.jehadurre.jiotv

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
}
