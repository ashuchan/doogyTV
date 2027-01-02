package com.ashuchan.tvmemory.epg

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.os.CancellationSignal
import android.os.OperationCanceledException
import android.util.Log
import com.ashuchan.tvmemory.DeviceTier
import com.ashuchan.tvmemory.MemoryBudgetContract
import java.io.File
import kotlin.coroutines.cancellation.CancellationException

data class EpgProgram(
  val channelId: String,
  val startEpochMs: Long,
  val endEpochMs: Long,
  val title: String,
  val subTitle: String? = null,
  val description: String? = null,
  val category: String? = null,
  val episodeLabel: String? = null,
  val iconUrl: String? = null
)

data class EpgSourceChannelOption(
  val epgChannelPk: Long,
  val sourceId: String,
  val xmltvId: String,
  val displayName: String,
  val iconUrl: String? = null
)

data class EpgProgramSearchRow(
  val channelId: String,
  val sourceId: String,
  val startEpochMs: Long,
  val endEpochMs: Long,
  val title: String,
  val subTitle: String? = null,
  val category: String? = null,
  val episodeLabel: String? = null,
  val effectiveShiftMin: Int = 0,
  val matchTier: Int = -1
)

data class EpgNowNext(
  val channelId: String,
  val now: EpgProgram?,
  val next: EpgProgram?,
  val matchTier: Int,
  val effectiveShiftMin: Int = 0
)

data class EpgChannelMapEntry(
  val catalogChannelId: String,
  val sourceId: String,
  val epgChannelPk: Long,
  val matchTier: Int,
  val sourcePriority: Int,
  val effectiveShiftMin: Int = 0,
  val updatedAtMs: Long = System.currentTimeMillis(),
  val xmltvId: String? = null
)

data class EpgSwapResult(
  val success: Boolean,
  val rolledBack: Boolean = false,
  val matchedChannels: Int = 0,
  val programCount: Int = 0,
  val freelistDrained: Long = 0L
)

interface IEpgReader {
  fun getNowNext(catalogChannelId: String, nowMs: Long = System.currentTimeMillis()): EpgNowNext?
  fun getGuideWindow(catalogChannelIds: List<String>, windowStartMs: Long, windowEndMs: Long): Map<String, List<EpgProgram>>
  fun hasProgramsForSource(sourceId: String): Boolean
  fun getDatabaseSize(): Long
  fun getChannelCountForSource(sourceId: String): Int
  fun getProgramCountForSource(sourceId: String): Int
}

interface IEpgStagingWriter {
  fun clearStaging(sourceId: String)
  fun stageChannels(sourceId: String, channels: List<ParsedXmltvChannel>)
  fun stagePrograms(sourceId: String, programs: List<ParsedXmltvProgram>)
  fun commitStagingSwap(
    sourceId: String,
    channelMapEntries: List<EpgChannelMapEntry>,
    windowStartMs: Long,
    windowEndMs: Long,
    nowMs: Long = System.currentTimeMillis()
  ): EpgSwapResult
}

interface IEpgAdmin {
  fun pruneExpired(retentionPastMs: Long, retentionFutureMs: Long, nowMs: Long = System.currentTimeMillis(), isEmergencyCap: Boolean = false): Int
  fun deleteSourceData(sourceId: String)
  fun deleteSourcesData(sourceIds: List<String>)
  fun purgeAll()
  fun vacuumAndCheckpointCache(): Long
}

interface IEpgDatabase : IEpgReader, IEpgStagingWriter, IEpgAdmin

class EpgCacheDb(
  private val context: Context,
  val dbFile: File = File(context.noBackupFilesDir, DB_NAME),
  private val clockMs: () -> Long = System::currentTimeMillis,
  private val isLowRam: Boolean = MemoryBudgetContract.getTier(context) == DeviceTier.LOW_RAM
) : SQLiteOpenHelper(context, dbFile.absolutePath, null, DB_VERSION), IEpgDatabase {

  companion object {
    private const val TAG = "EpgCacheDb"
    const val DB_NAME = "doggytv_epg.db"
    const val DB_VERSION = 1
    const val AUTO_VACUUM_INCREMENTAL = 2
    const val JOURNAL_SIZE_LIMIT_BYTES = 2097152L // 2 MB
    const val BUSY_TIMEOUT_MS = 3000
    const val VACUUM_CHUNK_PAGES = 512
    const val MAX_VACUUM_CHUNKS = 64
    const val MAX_SOURCE_CHANNEL_SEARCH_LIMIT = 50
    const val MAX_PROGRAM_SEARCH_LIMIT = 30
    const val MAX_SEARCH_QUERY_LEN = 128
    const val MIN_PROGRAM_SEARCH_CHARS = 3
    const val MAX_SHIFT_WINDOW_MS = 43_200_000L // 12h (720 min)
    const val MAX_EPOCH_MS = 4_102_444_800_000L // 2100-01-01 UTC

    internal val SEARCH_PROGRAMS_SQL = """
      SELECT
        m.catalog_channel_id,
        m.source_id,
        p.start_epoch_ms + (m.effective_shift_min * 60000) AS disp_start_ms,
        p.end_epoch_ms + (m.effective_shift_min * 60000) AS disp_end_ms,
        p.title,
        p.sub_title,
        p.category,
        p.episode_label,
        m.effective_shift_min,
        m.match_tier
      FROM (
        SELECT p0.epg_channel_pk, p0.start_epoch_ms, p0.end_epoch_ms
        FROM epg_programs p0 INDEXED BY idx_epg_programs_title_window
        WHERE p0.title_norm LIKE ? ESCAPE '\'
          AND p0.end_epoch_ms > CAST(? AS INTEGER)
      ) hit
      CROSS JOIN epg_channel_map m ON m.epg_channel_pk = hit.epg_channel_pk
      CROSS JOIN epg_programs p ON p.epg_channel_pk = hit.epg_channel_pk AND p.start_epoch_ms = hit.start_epoch_ms
      WHERE (hit.end_epoch_ms + (m.effective_shift_min * 60000)) > CAST(? AS INTEGER)
        AND NOT EXISTS (
          SELECT 1 FROM epg_channel_map m2
          WHERE m2.catalog_channel_id = m.catalog_channel_id
            AND (
              (CASE WHEN m2.match_tier = 0 THEN 0 ELSE 1 END) < (CASE WHEN m.match_tier = 0 THEN 0 ELSE 1 END)
              OR ((CASE WHEN m2.match_tier = 0 THEN 0 ELSE 1 END) = (CASE WHEN m.match_tier = 0 THEN 0 ELSE 1 END)
                  AND (m2.source_priority < m.source_priority
                       OR (m2.source_priority = m.source_priority
                           AND (m2.match_tier < m.match_tier
                                OR (m2.match_tier = m.match_tier
                                    AND (m2.updated_at_ms > m.updated_at_ms
                                         OR (m2.updated_at_ms = m.updated_at_ms AND m2.source_id < m.source_id)))))))
            )
        )
      ORDER BY disp_start_ms ASC, m.catalog_channel_id ASC
      LIMIT CAST(? AS INTEGER)
    """.trimIndent()

    internal fun escapeLike(raw: String): String = raw
      .replace("\\", "\\\\") // Must escape backslash first.
      .replace("%", "\\%")
      .replace("_", "\\_")

    fun execPragmaQuery(db: SQLiteDatabase, sql: String): Long {
      return try {
        db.rawQuery(sql, null).use { cursor ->
          if (cursor.moveToFirst() && cursor.columnCount > 0 && !cursor.isNull(0)) {
            cursor.getLong(0)
          } else {
            0L
          }
        }
      } catch (e: Exception) {
        Log.w(TAG, "execPragmaQuery failed: $sql - ${e.message}")
        0L
      }
    }
  }

  fun execPragmaQuery(sql: String): Long = execPragmaQuery(writableDatabase, sql)

  override fun onConfigure(db: SQLiteDatabase) {
    super.onConfigure(db)
    db.setForeignKeyConstraintsEnabled(true)
    if (!db.isReadOnly) {
      try {
        db.execSQL("PRAGMA auto_vacuum = $AUTO_VACUUM_INCREMENTAL")
      } catch (e: Exception) {
        Log.w(TAG, "Failed to set PRAGMA auto_vacuum in onConfigure: ${e.message}")
      }
    }
    db.enableWriteAheadLogging()
  }

  override fun onCreate(db: SQLiteDatabase) {
    try {
      db.execSQL("PRAGMA auto_vacuum = $AUTO_VACUUM_INCREMENTAL")
    } catch (e: Exception) {
      Log.w(TAG, "Failed to set PRAGMA auto_vacuum in onCreate: ${e.message}")
    }
    createSchema(db)
  }

  override fun onOpen(db: SQLiteDatabase) {
    super.onOpen(db)
    if (!db.isReadOnly && !db.inTransaction()) {
      val currentAutoVacuum = execPragmaQuery(db, "PRAGMA auto_vacuum")
      if (currentAutoVacuum != AUTO_VACUUM_INCREMENTAL.toLong()) {
        val wasWal = db.isWriteAheadLoggingEnabled
        if (wasWal) db.disableWriteAheadLogging()
        try {
          db.execSQL("PRAGMA auto_vacuum = $AUTO_VACUUM_INCREMENTAL")
          db.execSQL("VACUUM")
        } catch (t: Throwable) {
          Log.w(TAG, "Incremental auto_vacuum migration failed: ${t.message}")
        } finally {
          if (wasWal) db.enableWriteAheadLogging()
        }
      }

      val cacheSizeKb = if (isLowRam) -1024 else -2048
      execPragmaQuery(db, "PRAGMA synchronous = NORMAL")
      execPragmaQuery(db, "PRAGMA journal_size_limit = $JOURNAL_SIZE_LIMIT_BYTES")
      execPragmaQuery(db, "PRAGMA cache_size = $cacheSizeKb")
      execPragmaQuery(db, "PRAGMA mmap_size = 0")
      execPragmaQuery(db, "PRAGMA busy_timeout = $BUSY_TIMEOUT_MS")
    }
  }

  override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
    // V1 initial schema
  }

  private fun createSchema(db: SQLiteDatabase) {
    // 1. epg_channels
    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS epg_channels (
        epg_channel_pk INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id TEXT NOT NULL,
        xmltv_id TEXT NOT NULL,
        xmltv_id_norm TEXT NOT NULL,
        display_name TEXT NOT NULL,
        display_names_norm TEXT NOT NULL,
        icon_url TEXT,
        UNIQUE(source_id, xmltv_id)
      )
      """.trimIndent()
    )
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_epg_channels_source ON epg_channels (source_id)")

    // 2. epg_programs (WITHOUT ROWID, FK cascade)
    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS epg_programs (
        epg_channel_pk INTEGER NOT NULL REFERENCES epg_channels(epg_channel_pk) ON DELETE CASCADE,
        start_epoch_ms INTEGER NOT NULL,
        end_epoch_ms INTEGER NOT NULL,
        title TEXT NOT NULL,
        title_norm TEXT NOT NULL,
        sub_title TEXT,
        description TEXT,
        category TEXT,
        episode_label TEXT,
        PRIMARY KEY(epg_channel_pk, start_epoch_ms)
      ) WITHOUT ROWID
      """.trimIndent()
    )
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_epg_programs_end ON epg_programs (end_epoch_ms)")
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_epg_programs_title_window ON epg_programs (title_norm, start_epoch_ms, end_epoch_ms)")

    // 3. epg_channel_map (WITHOUT ROWID, FK cascade)
    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS epg_channel_map (
        catalog_channel_id TEXT NOT NULL,
        source_id TEXT NOT NULL,
        epg_channel_pk INTEGER NOT NULL REFERENCES epg_channels(epg_channel_pk) ON DELETE CASCADE,
        match_tier INTEGER NOT NULL,
        source_priority INTEGER NOT NULL,
        effective_shift_min INTEGER NOT NULL DEFAULT 0,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY(catalog_channel_id, source_id)
      ) WITHOUT ROWID
      """.trimIndent()
    )
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_epg_channel_map_source ON epg_channel_map (source_id)")
    // CRITICAL: Eliminates 115x O(N*M) table scan during FK cascade
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_epg_channel_map_pk ON epg_channel_map (epg_channel_pk)")

    // 4. epg_sync_state
    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS epg_sync_state (
        source_id TEXT PRIMARY KEY,
        window_start_ms INTEGER NOT NULL,
        window_end_ms INTEGER NOT NULL,
        last_commit_ms INTEGER NOT NULL,
        program_count INTEGER NOT NULL DEFAULT 0,
        channel_count INTEGER NOT NULL DEFAULT 0
      )
      """.trimIndent()
    )

    // 5. Staging Tables (ephemeral)
    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS epg_channels_staging (
        source_id TEXT NOT NULL,
        xmltv_id TEXT NOT NULL,
        xmltv_id_norm TEXT NOT NULL,
        display_name TEXT NOT NULL,
        display_names_norm TEXT NOT NULL,
        icon_url TEXT,
        PRIMARY KEY(source_id, xmltv_id)
      )
      """.trimIndent()
    )

    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS epg_programs_staging (
        source_id TEXT NOT NULL,
        xmltv_id TEXT NOT NULL,
        start_epoch_ms INTEGER NOT NULL,
        end_epoch_ms INTEGER NOT NULL,
        title TEXT NOT NULL,
        title_norm TEXT NOT NULL,
        sub_title TEXT,
        description TEXT,
        category TEXT,
        episode_label TEXT,
        PRIMARY KEY(source_id, xmltv_id, start_epoch_ms)
      ) WITHOUT ROWID
      """.trimIndent()
    )
  }

  // --- Staging APIs ---

  override fun clearStaging(sourceId: String) {
    val db = writableDatabase
    db.delete("epg_channels_staging", "source_id = ?", arrayOf(sourceId))
    db.delete("epg_programs_staging", "source_id = ?", arrayOf(sourceId))
  }

  override fun stageChannels(sourceId: String, channels: List<ParsedXmltvChannel>) {
    if (channels.isEmpty()) return
    val db = writableDatabase
    db.beginTransaction()
    try {
      val stmt = db.compileStatement(
        """
        INSERT OR REPLACE INTO epg_channels_staging (
          source_id, xmltv_id, xmltv_id_norm, display_name, display_names_norm, icon_url
        ) VALUES (?, ?, ?, ?, ?, ?)
        """.trimIndent()
      )
      for (ch in channels) {
        stmt.clearBindings()
        stmt.bindString(1, sourceId)
        stmt.bindString(2, ch.id)
        stmt.bindString(3, EpgChannelMatcher.normalizeId(ch.id))
        stmt.bindString(4, ch.displayName)
        val allNames = (listOf(ch.displayName) + ch.displayNames)
          .map { EpgChannelMatcher.normalizeChannelName(it) }
          .filter { it.isNotBlank() }
          .distinct()
        stmt.bindString(5, allNames.joinToString("|"))
        if (ch.iconUrl != null) stmt.bindString(6, ch.iconUrl) else stmt.bindNull(6)
        stmt.executeInsert()
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  override fun stagePrograms(sourceId: String, programs: List<ParsedXmltvProgram>) {
    if (programs.isEmpty()) return
    val db = writableDatabase
    db.beginTransaction()
    try {
      val stmt = db.compileStatement(
        """
        INSERT OR REPLACE INTO epg_programs_staging (
          source_id, xmltv_id, start_epoch_ms, end_epoch_ms, title, title_norm,
          sub_title, description, category, episode_label
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """.trimIndent()
      )
      for (p in programs) {
        stmt.clearBindings()
        stmt.bindString(1, sourceId)
        stmt.bindString(2, p.channelId)
        stmt.bindLong(3, p.startEpochMs)
        stmt.bindLong(4, p.endEpochMs)
        stmt.bindString(5, p.title)
        stmt.bindString(6, EpgChannelMatcher.normalizeChannelName(p.title))
        if (p.subTitle != null) stmt.bindString(7, p.subTitle) else stmt.bindNull(7)
        if (p.description != null) stmt.bindString(8, p.description) else stmt.bindNull(8)
        if (p.category != null) stmt.bindString(9, p.category) else stmt.bindNull(9)
        if (p.episodeLabel != null) stmt.bindString(10, p.episodeLabel) else stmt.bindNull(10)
        stmt.executeInsert()
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  override fun commitStagingSwap(
    sourceId: String,
    channelMapEntries: List<EpgChannelMapEntry>,
    windowStartMs: Long,
    windowEndMs: Long,
    nowMs: Long
  ): EpgSwapResult {
    val db = writableDatabase
    var programCount = 0
    var channelCount = 0

    db.beginTransaction()
    try {
      // 1. Upsert channels from staging into epg_channels
      db.execSQL(
        """
        INSERT OR IGNORE INTO epg_channels (source_id, xmltv_id, xmltv_id_norm, display_name, display_names_norm, icon_url)
        SELECT source_id, xmltv_id, xmltv_id_norm, display_name, display_names_norm, icon_url
        FROM epg_channels_staging WHERE source_id = ?
        """.trimIndent(),
        arrayOf(sourceId)
      )

      // 2. Count channels for this source
      db.rawQuery("SELECT COUNT(*) FROM epg_channels WHERE source_id = ?", arrayOf(sourceId)).use { cursor ->
        if (cursor.moveToFirst()) channelCount = cursor.getInt(0)
      }

      // 3. Delete existing live programs for this source
      db.execSQL(
        """
        DELETE FROM epg_programs WHERE epg_channel_pk IN (
          SELECT epg_channel_pk FROM epg_channels WHERE source_id = ?
        )
        """.trimIndent(),
        arrayOf(sourceId)
      )

      // 4. Copy staged programs to live epg_programs resolving epg_channel_pk
      db.execSQL(
        """
        INSERT OR REPLACE INTO epg_programs (
          epg_channel_pk, start_epoch_ms, end_epoch_ms, title, title_norm,
          sub_title, description, category, episode_label
        )
        SELECT
          c.epg_channel_pk, p.start_epoch_ms, p.end_epoch_ms, p.title, p.title_norm,
          p.sub_title, p.description, p.category, p.episode_label
        FROM epg_programs_staging p
        JOIN epg_channels c ON c.source_id = p.source_id AND c.xmltv_id = p.xmltv_id
        WHERE p.source_id = ?
        """.trimIndent(),
        arrayOf(sourceId)
      )

      // 5. Count programs committed
      db.rawQuery(
        """
        SELECT COUNT(*) FROM epg_programs p
        JOIN epg_channels c ON c.epg_channel_pk = p.epg_channel_pk
        WHERE c.source_id = ?
        """.trimIndent(),
        arrayOf(sourceId)
      ).use { cursor ->
        if (cursor.moveToFirst()) programCount = cursor.getInt(0)
      }

      // 6. Replace channel map entries for this source
      db.delete("epg_channel_map", "source_id = ?", arrayOf(sourceId))
      if (channelMapEntries.isNotEmpty()) {
        val pkMap = mutableMapOf<String, Long>()
        db.rawQuery(
          "SELECT xmltv_id, epg_channel_pk FROM epg_channels WHERE source_id = ?",
          arrayOf(sourceId)
        ).use { cursor ->
          while (cursor.moveToNext()) {
            pkMap[cursor.getString(0)] = cursor.getLong(1)
          }
        }
        val mapStmt = db.compileStatement(
          """
          INSERT OR REPLACE INTO epg_channel_map (
            catalog_channel_id, source_id, epg_channel_pk, match_tier,
            source_priority, effective_shift_min, updated_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          """.trimIndent()
        )
        for (m in channelMapEntries) {
          val pk = if (m.epgChannelPk > 0L && pkMap.containsValue(m.epgChannelPk)) {
            m.epgChannelPk
          } else {
            m.xmltvId?.let { pkMap[it] } ?: 0L
          }
          if (pk <= 0L) continue
          mapStmt.clearBindings()
          mapStmt.bindString(1, m.catalogChannelId)
          mapStmt.bindString(2, m.sourceId)
          mapStmt.bindLong(3, pk)
          mapStmt.bindLong(4, m.matchTier.toLong())
          mapStmt.bindLong(5, m.sourcePriority.toLong())
          mapStmt.bindLong(6, m.effectiveShiftMin.toLong())
          mapStmt.bindLong(7, m.updatedAtMs)
          mapStmt.executeInsert()
        }
      }

      // 7. Update sync state
      val cv = ContentValues().apply {
        put("source_id", sourceId)
        put("window_start_ms", windowStartMs)
        put("window_end_ms", windowEndMs)
        put("last_commit_ms", nowMs)
        put("program_count", programCount)
        put("channel_count", channelCount)
      }
      db.insertWithOnConflict("epg_sync_state", null, cv, SQLiteDatabase.CONFLICT_REPLACE)

      // 8. Clear staging for this source
      clearStaging(sourceId)

      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }

    // 9. Ordered Reclaim: incremental_vacuum loop BEFORE wal_checkpoint(TRUNCATE)
    val drained = orderedReclaim(db)

    return EpgSwapResult(
      success = true,
      rolledBack = false,
      matchedChannels = channelMapEntries.size,
      programCount = programCount,
      freelistDrained = drained
    )
  }

  // --- Ordered Reclaim Helper ---

  private fun orderedReclaim(db: SQLiteDatabase): Long {
    var prevFreelist = execPragmaQuery(db, "PRAGMA freelist_count")
    var chunks = 0
    var totalDrained = 0L

    while (prevFreelist > 0L && chunks < MAX_VACUUM_CHUNKS) {
      execPragmaQuery(db, "PRAGMA incremental_vacuum($VACUUM_CHUNK_PAGES)")
      chunks++
      val nextFreelist = execPragmaQuery(db, "PRAGMA freelist_count")
      totalDrained += (prevFreelist - nextFreelist).coerceAtLeast(0L)
      if (nextFreelist >= prevFreelist || nextFreelist <= 0L) {
        break
      }
      prevFreelist = nextFreelist
    }

    execPragmaQuery(db, "PRAGMA wal_checkpoint(TRUNCATE)")
    return totalDrained
  }

  override fun vacuumAndCheckpointCache(): Long {
    return orderedReclaim(writableDatabase)
  }

  // --- Query APIs ---

  override fun getNowNext(catalogChannelId: String, nowMs: Long): EpgNowNext? {
    val db = readableDatabase

    // 1. Resolve winning channel mapping:
    // ORDER BY CASE WHEN match_tier = 0 THEN 0 ELSE 1 END ASC, source_priority ASC, match_tier ASC, updated_at_ms DESC
    var epgChannelPk = -1L
    var shiftMin = 0
    var matchTier = -1

    db.rawQuery(
      """
      SELECT epg_channel_pk, effective_shift_min, match_tier
      FROM epg_channel_map
      WHERE catalog_channel_id = ?
      ORDER BY
        CASE WHEN match_tier = 0 THEN 0 ELSE 1 END ASC,
        source_priority ASC,
        match_tier ASC,
        updated_at_ms DESC
      LIMIT 1
      """.trimIndent(),
      arrayOf(catalogChannelId)
    ).use { cursor ->
      if (cursor.moveToFirst()) {
        epgChannelPk = cursor.getLong(0)
        shiftMin = cursor.getInt(1)
        matchTier = cursor.getInt(2)
      }
    }

    if (epgChannelPk < 0) return null

    val shiftMs = shiftMin * 60_000L
    val targetUtc = nowMs - shiftMs
    val lowerUtc = targetUtc - 86_400_000L
    val upperUtc = targetUtc + 43_200_000L

    // 2. Fetch candidate programs using unary +end_epoch_ms to force PK range scan
    val candidates = mutableListOf<ParsedXmltvProgram>()
    db.rawQuery(
      """
      SELECT epg_channel_pk, start_epoch_ms, end_epoch_ms, title, sub_title, description, category, episode_label
      FROM epg_programs
      WHERE epg_channel_pk = ?
        AND start_epoch_ms >= ?
        AND start_epoch_ms <= ?
        AND +end_epoch_ms > CAST(? AS INTEGER)
      ORDER BY start_epoch_ms ASC
      LIMIT 10
      """.trimIndent(),
      arrayOf(epgChannelPk.toString(), lowerUtc.toString(), upperUtc.toString(), targetUtc.toString())
    ).use { cursor ->
      while (cursor.moveToNext()) {
        candidates.add(
          ParsedXmltvProgram(
            channelId = catalogChannelId,
            startEpochMs = cursor.getLong(1),
            endEpochMs = cursor.getLong(2),
            title = cursor.getString(3),
            subTitle = if (cursor.isNull(4)) null else cursor.getString(4),
            description = if (cursor.isNull(5)) null else cursor.getString(5),
            category = if (cursor.isNull(6)) null else cursor.getString(6),
            episodeLabel = if (cursor.isNull(7)) null else cursor.getString(7)
          )
        )
      }
    }

    // 3. Match 'now' and 'next'
    // now: rawStart <= targetUtc < rawEnd
    val nowProg = candidates.firstOrNull { it.startEpochMs <= targetUtc && targetUtc < it.endEpochMs }

    // next: rawStart >= now.rawEnd (or rawStart > targetUtc if now == null)
    val nextProg = if (nowProg != null) {
      candidates.firstOrNull { it.startEpochMs >= nowProg.endEpochMs }
        ?: candidates.firstOrNull { it.startEpochMs > targetUtc && it != nowProg }
    } else {
      candidates.firstOrNull { it.startEpochMs > targetUtc }
    }

    return EpgNowNext(
      channelId = catalogChannelId,
      now = nowProg?.let { toShiftedProgram(catalogChannelId, it, shiftMs) },
      next = nextProg?.let { toShiftedProgram(catalogChannelId, it, shiftMs) },
      matchTier = matchTier,
      effectiveShiftMin = shiftMin
    )
  }

  override fun getGuideWindow(
    catalogChannelIds: List<String>,
    windowStartMs: Long,
    windowEndMs: Long
  ): Map<String, List<EpgProgram>> {
    if (catalogChannelIds.isEmpty()) return emptyMap()
    val db = readableDatabase
    val result = mutableMapOf<String, List<EpgProgram>>()

    for (catId in catalogChannelIds) {
      var epgChannelPk = -1L
      var shiftMin = 0

      db.rawQuery(
        """
        SELECT epg_channel_pk, effective_shift_min
        FROM epg_channel_map
        WHERE catalog_channel_id = ?
        ORDER BY
          CASE WHEN match_tier = 0 THEN 0 ELSE 1 END ASC,
          source_priority ASC,
          match_tier ASC,
          updated_at_ms DESC
        LIMIT 1
        """.trimIndent(),
        arrayOf(catId)
      ).use { cursor ->
        if (cursor.moveToFirst()) {
          epgChannelPk = cursor.getLong(0)
          shiftMin = cursor.getInt(1)
        }
      }

      if (epgChannelPk < 0) {
        result[catId] = emptyList()
        continue
      }

      val shiftMs = shiftMin * 60_000L
      val targetStartUtc = windowStartMs - shiftMs
      val targetEndUtc = windowEndMs - shiftMs
      val lowerUtc = targetStartUtc - 86_400_000L

      val progs = mutableListOf<EpgProgram>()
      db.rawQuery(
        """
        SELECT start_epoch_ms, end_epoch_ms, title, sub_title, description, category, episode_label
        FROM epg_programs
        WHERE epg_channel_pk = ?
          AND start_epoch_ms >= ?
          AND start_epoch_ms < ?
          AND +end_epoch_ms > CAST(? AS INTEGER)
        ORDER BY start_epoch_ms ASC
        """.trimIndent(),
        arrayOf(epgChannelPk.toString(), lowerUtc.toString(), targetEndUtc.toString(), targetStartUtc.toString())
      ).use { cursor ->
        while (cursor.moveToNext()) {
          val rawStart = cursor.getLong(0)
          val rawEnd = cursor.getLong(1)
          if (rawStart < targetEndUtc && rawEnd > targetStartUtc) {
            progs.add(
              EpgProgram(
                channelId = catId,
                startEpochMs = rawStart + shiftMs,
                endEpochMs = rawEnd + shiftMs,
                title = cursor.getString(2),
                subTitle = if (cursor.isNull(3)) null else cursor.getString(3),
                description = if (cursor.isNull(4)) null else cursor.getString(4),
                category = if (cursor.isNull(5)) null else cursor.getString(5),
                episodeLabel = if (cursor.isNull(6)) null else cursor.getString(6)
              )
            )
          }
        }
      }
      result[catId] = progs
    }

    return result
  }

  private fun toShiftedProgram(channelId: String, p: ParsedXmltvProgram, shiftMs: Long): EpgProgram {
    return EpgProgram(
      channelId = channelId,
      startEpochMs = p.startEpochMs + shiftMs,
      endEpochMs = p.endEpochMs + shiftMs,
      title = p.title,
      subTitle = p.subTitle,
      description = p.description,
      category = p.category,
      episodeLabel = p.episodeLabel,
      iconUrl = p.iconUrl
    )
  }

  override fun hasProgramsForSource(sourceId: String): Boolean {
    val db = readableDatabase
    db.rawQuery(
      """
      SELECT 1 FROM epg_programs p
      JOIN epg_channels c ON c.epg_channel_pk = p.epg_channel_pk
      WHERE c.source_id = ?
      LIMIT 1
      """.trimIndent(),
      arrayOf(sourceId)
    ).use { cursor ->
      return cursor.moveToFirst()
    }
  }

  override fun getChannelCountForSource(sourceId: String): Int {
    val db = readableDatabase
    db.rawQuery("SELECT COUNT(*) FROM epg_channels WHERE source_id = ?", arrayOf(sourceId)).use { cursor ->
      return if (cursor.moveToFirst()) cursor.getInt(0) else 0
    }
  }

  override fun getProgramCountForSource(sourceId: String): Int {
    val db = readableDatabase
    db.rawQuery(
      """
      SELECT COUNT(*) FROM epg_programs p
      JOIN epg_channels c ON c.epg_channel_pk = p.epg_channel_pk
      WHERE c.source_id = ?
      """.trimIndent(),
      arrayOf(sourceId)
    ).use { cursor ->
      return if (cursor.moveToFirst()) cursor.getInt(0) else 0
    }
  }

  fun getSourceChannelPkMap(sourceId: String): Map<String, Long> {
    val db = readableDatabase
    val map = mutableMapOf<String, Long>()
    db.rawQuery(
      "SELECT xmltv_id, epg_channel_pk FROM epg_channels WHERE source_id = ?",
      arrayOf(sourceId)
    ).use { cursor ->
      while (cursor.moveToNext()) {
        map[cursor.getString(0)] = cursor.getLong(1)
      }
    }
    return map
  }

  fun getSourceChannels(sourceId: String): List<EpgChannelInput> {
    val db = readableDatabase
    val list = mutableListOf<EpgChannelInput>()
    db.rawQuery(
      "SELECT epg_channel_pk, xmltv_id, display_name, display_names_norm FROM epg_channels WHERE source_id = ?",
      arrayOf(sourceId)
    ).use { cursor ->
      while (cursor.moveToNext()) {
        val pk = cursor.getLong(0)
        val xmltvId = cursor.getString(1)
        val displayName = cursor.getString(2)
        val namesNorm = if (cursor.isNull(3)) "" else cursor.getString(3)
        val displayNames = namesNorm.split("|").filter { it.isNotBlank() }
        list.add(EpgChannelInput(pk, xmltvId, displayName, displayNames))
      }
    }
    return list
  }

  /**
   * Resolves a single EPG channel PK via UNIQUE(source_id, xmltv_id), falling back to normalized ID
   * (bounded scan of idx_epg_channels_source) to match EpgChannelMatcher case-insensitive semantics.
   */
  fun getChannelPk(sourceId: String, xmltvId: String): Long? {
    if (sourceId.isBlank() || xmltvId.isBlank()) return null
    val db = readableDatabase
    db.rawQuery(
      "SELECT epg_channel_pk FROM epg_channels WHERE source_id = ? AND xmltv_id = ? LIMIT 1",
      arrayOf(sourceId, xmltvId)
    ).use { cursor ->
      if (cursor.moveToFirst()) return cursor.getLong(0)
    }

    val normId = EpgChannelMatcher.normalizeId(xmltvId)
    if (normId.isEmpty()) return null
    db.rawQuery(
      "SELECT epg_channel_pk FROM epg_channels WHERE source_id = ? AND xmltv_id_norm = ? ORDER BY epg_channel_pk ASC LIMIT 1",
      arrayOf(sourceId, normId)
    ).use { cursor ->
      if (cursor.moveToFirst()) return cursor.getLong(0)
    }
    return null
  }

  /**
   * Bounded XMLTV channel picker query for a single source. Touches only epg_channels (never epg_sources URLs).
   */
  fun searchSourceChannels(
    sourceId: String,
    query: String,
    limit: Int = 30,
    signal: CancellationSignal? = null
  ): List<EpgSourceChannelOption> {
    if (sourceId.isBlank()) return emptyList()
    val safeLimit = limit.coerceIn(1, MAX_SOURCE_CHANNEL_SEARCH_LIMIT)
    val trimmed = query.trim().take(MAX_SEARCH_QUERY_LEN)
    val idNorm = if (trimmed.isNotEmpty()) EpgChannelMatcher.normalizeId(trimmed) else ""
    val nameNorm = if (trimmed.isNotEmpty()) EpgChannelMatcher.normalizeChannelName(trimmed) else ""

    val whereParts = mutableListOf<String>()
    val args = mutableListOf<String>(sourceId)
    if (idNorm.isNotEmpty()) {
      whereParts.add("xmltv_id_norm LIKE ? ESCAPE '\\'")
      args.add("%${escapeLike(idNorm)}%")
    }
    if (nameNorm.isNotEmpty()) {
      whereParts.add("display_names_norm LIKE ? ESCAPE '\\'")
      args.add("%${escapeLike(nameNorm)}%")
    }
    val filterSql = if (whereParts.isNotEmpty()) " AND (${whereParts.joinToString(" OR ")})" else ""
    args.add(safeLimit.toString())

    val sql = """
      SELECT epg_channel_pk, source_id, xmltv_id, display_name, icon_url
      FROM epg_channels
      WHERE source_id = ?$filterSql
      ORDER BY display_name ASC, xmltv_id ASC
      LIMIT CAST(? AS INTEGER)
    """.trimIndent()

    val out = ArrayList<EpgSourceChannelOption>()
    try {
      readableDatabase.rawQuery(sql, args.toTypedArray(), signal).use { c ->
        while (c.moveToNext() && out.size < safeLimit) {
          if (signal?.isCanceled == true) throw CancellationException("EPG_SEARCH_CANCELLED")
          out.add(
            EpgSourceChannelOption(
              epgChannelPk = c.getLong(0),
              sourceId = c.getString(1),
              xmltvId = c.getString(2),
              displayName = c.getString(3),
              iconUrl = if (c.isNull(4)) null else c.getString(4)
            )
          )
        }
      }
    } catch (e: OperationCanceledException) {
      throw CancellationException("EPG_SEARCH_CANCELLED").apply { initCause(e) }
    }
    return out
  }

  /**
   * Bounded live/upcoming program title search using the covering index idx_epg_programs_title_window
   * (zero FTS on API 24/28, zero description column). ASCII-Latin normalization matches stored title_norm.
   */
  fun searchPrograms(
    query: String,
    nowMs: Long = clockMs(),
    limit: Int = MAX_PROGRAM_SEARCH_LIMIT,
    signal: CancellationSignal? = null
  ): List<EpgProgramSearchRow> {
    if (nowMs < 0L || nowMs > MAX_EPOCH_MS) return emptyList()
    val trimmed = query.trim().take(MAX_SEARCH_QUERY_LEN)
    val norm = EpgChannelMatcher.normalizeChannelName(trimmed)
    if (norm.count { !it.isWhitespace() } < MIN_PROGRAM_SEARCH_CHARS) return emptyList()

    val safeLimit = limit.coerceIn(1, MAX_PROGRAM_SEARCH_LIMIT)
    val pattern = "%${escapeLike(norm)}%"
    val coarseEndLower = (nowMs - MAX_SHIFT_WINDOW_MS).toString()

    val args = arrayOf(pattern, coarseEndLower, nowMs.toString(), safeLimit.toString())
    val out = ArrayList<EpgProgramSearchRow>()
    try {
      readableDatabase.rawQuery(SEARCH_PROGRAMS_SQL, args, signal).use { c ->
        while (c.moveToNext() && out.size < safeLimit) {
          if (signal?.isCanceled == true) throw CancellationException("EPG_SEARCH_CANCELLED")
          out.add(
            EpgProgramSearchRow(
              channelId = c.getString(0),
              sourceId = c.getString(1),
              startEpochMs = c.getLong(2),
              endEpochMs = c.getLong(3),
              title = c.getString(4),
              subTitle = if (c.isNull(5)) null else c.getString(5),
              category = if (c.isNull(6)) null else c.getString(6),
              episodeLabel = if (c.isNull(7)) null else c.getString(7),
              effectiveShiftMin = c.getInt(8),
              matchTier = c.getInt(9)
            )
          )
        }
      }
    } catch (e: OperationCanceledException) {
      throw CancellationException("EPG_SEARCH_CANCELLED").apply { initCause(e) }
    }
    return out
  }

  fun getDatabaseFile(): File = dbFile

  // --- Admin & Pruning APIs ---

  override fun getDatabaseSize(): Long {
    if (!dbFile.exists()) return 0L
    var size = dbFile.length()
    val wal = File(dbFile.path + "-wal")
    if (wal.exists()) size += wal.length()
    val shm = File(dbFile.path + "-shm")
    if (shm.exists()) size += shm.length()
    return size
  }

  override fun pruneExpired(
    retentionPastMs: Long,
    retentionFutureMs: Long,
    nowMs: Long,
    isEmergencyCap: Boolean
  ): Int {
    val db = writableDatabase
    var deleted = 0

    // Symmetric shift calculation
    var maxPosShiftMin = 0
    var minNegShiftMin = 0
    db.rawQuery(
      "SELECT MAX(effective_shift_min), MIN(effective_shift_min) FROM epg_channel_map",
      null
    ).use { cursor ->
      if (cursor.moveToFirst()) {
        if (!cursor.isNull(0)) maxPosShiftMin = maxOf(0, cursor.getInt(0))
        if (!cursor.isNull(1)) minNegShiftMin = minOf(0, cursor.getInt(1))
      }
    }

    val maxPosShiftMs = maxPosShiftMin * 60_000L
    val minNegShiftMs = minNegShiftMin * 60_000L
    val pastCutoff = nowMs - retentionPastMs - maxPosShiftMs

    db.beginTransaction()
    try {
      deleted += db.delete("epg_programs", "end_epoch_ms < ?", arrayOf(pastCutoff.toString()))

      if (isEmergencyCap) {
        val emergencyFutureCutoff = nowMs + (12 * 3600_000L) - minNegShiftMs
        deleted += db.delete("epg_programs", "start_epoch_ms > ?", arrayOf(emergencyFutureCutoff.toString()))
      }

      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }

    if (deleted > 0) {
      orderedReclaim(db)
    }
    return deleted
  }

  override fun deleteSourceData(sourceId: String) {
    val db = writableDatabase
    db.beginTransaction()
    try {
      db.delete("epg_channel_map", "source_id = ?", arrayOf(sourceId))
      db.delete("epg_sync_state", "source_id = ?", arrayOf(sourceId))
      db.delete("epg_channels", "source_id = ?", arrayOf(sourceId))
      clearStaging(sourceId)
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
    orderedReclaim(db)
  }

  fun updateSourcePriority(sourceId: String, priority: Int) {
    val cv = ContentValues(1).apply { put("source_priority", priority) }
    writableDatabase.update("epg_channel_map", cv, "source_id = ?", arrayOf(sourceId))
  }

  override fun deleteSourcesData(sourceIds: List<String>) {
    if (sourceIds.isEmpty()) return
    val db = writableDatabase
    db.beginTransaction()
    try {
      for (id in sourceIds) {
        db.delete("epg_channel_map", "source_id = ?", arrayOf(id))
        db.delete("epg_sync_state", "source_id = ?", arrayOf(id))
        db.delete("epg_channels", "source_id = ?", arrayOf(id))
        clearStaging(id)
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
    orderedReclaim(db)
  }

  override fun purgeAll() {
    try {
      close()
    } catch (e: Exception) {
      Log.w(TAG, "Error closing epg db in purgeAll: ${e.message}")
    }
    val files = listOf(dbFile, File(dbFile.path + "-wal"), File(dbFile.path + "-shm"))
    for (f in files) {
      if (f.exists()) {
        f.delete()
      }
    }
  }

  fun deleteChannelMappings(catalogChannelIds: List<String>) {
    if (catalogChannelIds.isEmpty()) return
    val db = writableDatabase
    db.beginTransaction()
    try {
      for (chunk in catalogChannelIds.chunked(500)) {
        val placeholders = chunk.joinToString(",") { "?" }
        db.delete("epg_channel_map", "catalog_channel_id IN ($placeholders)", chunk.toTypedArray())
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  fun removeChannelOverride(channelId: String) {
    val db = writableDatabase
    db.delete("epg_channel_map", "catalog_channel_id = ? AND match_tier = 0", arrayOf(channelId))
  }

  fun upsertChannelMapEntry(entry: EpgChannelMapEntry) {
    val db = writableDatabase
    val cv = ContentValues().apply {
      put("catalog_channel_id", entry.catalogChannelId)
      put("source_id", entry.sourceId)
      put("epg_channel_pk", entry.epgChannelPk)
      put("match_tier", entry.matchTier)
      put("source_priority", entry.sourcePriority)
      put("effective_shift_min", entry.effectiveShiftMin)
      put("updated_at_ms", entry.updatedAtMs)
    }
    db.insertWithOnConflict("epg_channel_map", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
  }

  fun setChannelOverride(entry: EpgChannelMapEntry) {
    val db = writableDatabase
    db.beginTransaction()
    try {
      // Delete any existing Tier 0 mapping for this catalog channel
      db.delete("epg_channel_map", "catalog_channel_id = ? AND match_tier = 0", arrayOf(entry.catalogChannelId))
      upsertChannelMapEntry(entry)
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  fun hasProgramsCovering(epgChannelPk: Long, targetUtcMs: Long): Boolean {
    val db = readableDatabase
    db.rawQuery(
      """
      SELECT 1 FROM epg_programs
      WHERE epg_channel_pk = ?
        AND start_epoch_ms <= ?
        AND +end_epoch_ms > CAST(? AS INTEGER)
      LIMIT 1
      """.trimIndent(),
      arrayOf(epgChannelPk.toString(), targetUtcMs.toString(), targetUtcMs.toString())
    ).use { cursor ->
      return cursor.moveToFirst()
    }
  }
}
