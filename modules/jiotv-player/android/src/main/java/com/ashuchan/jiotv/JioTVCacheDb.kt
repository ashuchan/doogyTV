package com.ashuchan.jiotv

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.util.JsonReader
import android.util.JsonToken
import java.io.File
import java.io.Reader

/**
 * OS SQLite WAL cache stored inside `noBackupFilesDir` (zero AsyncStorage pressure).
 * Sets `PRAGMA auto_vacuum = INCREMENTAL` BEFORE DDL (with out-of-transaction migration
 * from auto_vacuum != 2), enforces atomic >= 50-channel catalog swaps, escaped LIKE search,
 * normalized EPG WITHOUT ROWID storage, pruning, and a 25 MB hard ceiling.
 */
class JioTVCacheDb(
  context: Context,
  private val dbFile: File = File(context.noBackupFilesDir, DB_NAME),
  private val isLowRamDevice: Boolean = false,
  private val clockMs: () -> Long = System::currentTimeMillis
) : SQLiteOpenHelper(context, dbFile.absolutePath, null, DB_VERSION) {

  override fun onConfigure(db: SQLiteDatabase) {
    super.onConfigure(db)
    if (!db.isReadOnly) {
      db.execSQL("PRAGMA auto_vacuum = $AUTO_VACUUM_INCREMENTAL")
    }
    db.enableWriteAheadLogging()
  }

  override fun onCreate(db: SQLiteDatabase) {
    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS channels (
        channel_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        name_norm TEXT NOT NULL,
        category TEXT NOT NULL,
        category_norm TEXT NOT NULL,
        language TEXT NOT NULL,
        logo_url TEXT NOT NULL,
        is_hd INTEGER NOT NULL,
        drm_type TEXT NOT NULL,
        updated_epoch_ms INTEGER NOT NULL
      )
      """.trimIndent()
    )
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_channels_cat ON channels (category_norm)")
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_channels_name ON channels (name_norm)")

    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS epg_programs (
        channel_id TEXT NOT NULL,
        start_epoch_ms INTEGER NOT NULL,
        end_epoch_ms INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        category TEXT,
        PRIMARY KEY (channel_id, start_epoch_ms)
      ) WITHOUT ROWID
      """.trimIndent()
    )
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_epg_channel_window ON epg_programs (channel_id, start_epoch_ms, end_epoch_ms)")
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_epg_end_epoch ON epg_programs (end_epoch_ms)")

    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS epg_fetch_state (
        channel_id TEXT PRIMARY KEY,
        fetched_at_epoch_ms INTEGER NOT NULL,
        expires_at_epoch_ms INTEGER NOT NULL,
        etag TEXT
      )
      """.trimIndent()
    )
  }

  override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
    // Future schema migrations go here.
  }

  override fun onOpen(db: SQLiteDatabase) {
    super.onOpen(db)
    if (!db.isReadOnly && !db.inTransaction()) {
      val mode = queryAutoVacuumMode(db)
      if (mode != AUTO_VACUUM_INCREMENTAL) {
        // Must execute outside any transaction (and out of WAL mode) so SQLite rewrites the DB header.
        val wasWal = db.isWriteAheadLoggingEnabled
        if (wasWal) {
          db.disableWriteAheadLogging()
        }
        try {
          db.execSQL("PRAGMA auto_vacuum = $AUTO_VACUUM_INCREMENTAL")
          db.execSQL("VACUUM")
        } finally {
          if (wasWal) {
            db.enableWriteAheadLogging()
          }
        }
      }
    }
  }

  fun queryAutoVacuumMode(db: SQLiteDatabase = writableDatabase): Int =
    db.rawQuery("PRAGMA auto_vacuum", null).use { c ->
      if (c.moveToFirst()) c.getInt(0) else 0
    }

  /**
   * Streams catalog entries into a staging list and swaps atomically.
   * Rejects `< 50` channels so truncated upstream payloads never wipe a working cache.
   */
  fun swapCatalogAtomically(channels: List<JioCatalogChannel>, minChannels: Int = MIN_CATALOG_CHANNELS): Boolean {
    if (channels.size < minChannels) {
      return false
    }
    val db = writableDatabase
    val now = clockMs()
    db.beginTransaction()
    try {
      db.delete("channels", null, null)
      val cv = ContentValues(10)
      for (ch in channels) {
        cv.clear()
        cv.put("channel_id", ch.channelId)
        cv.put("name", ch.name)
        cv.put("name_norm", ch.name.lowercase())
        cv.put("category", ch.category)
        cv.put("category_norm", ch.category.lowercase())
        cv.put("language", ch.language)
        cv.put("logo_url", ch.logoUrl)
        cv.put("is_hd", if (ch.isHd) 1 else 0)
        cv.put("drm_type", ch.drmType.name)
        cv.put("updated_epoch_ms", if (ch.updatedEpochMs > 0L) ch.updatedEpochMs else now)
        db.insertWithOnConflict("channels", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
      }
      db.setTransactionSuccessful()
      return true
    } finally {
      db.endTransaction()
    }
  }

  fun parseAndSwapCatalogStream(reader: Reader, minChannels: Int = MIN_CATALOG_CHANNELS): Int {
    val parsed = ArrayList<JioCatalogChannel>(1024)
    val now = clockMs()
    JsonReader(reader).use { jr ->
      jr.beginObject()
      while (jr.hasNext()) {
        if (jr.nextName() == "result") {
          jr.beginArray()
          while (jr.hasNext()) {
            val ch = readChannelObject(jr, now)
            if (ch != null) parsed.add(ch)
          }
          jr.endArray()
        } else {
          jr.skipValue()
        }
      }
      jr.endObject()
    }
    return if (swapCatalogAtomically(parsed, minChannels)) parsed.size else 0
  }

  private fun JsonReader.readNullableString(): String? = when (peek()) {
    JsonToken.NULL -> {
      nextNull()
      null
    }
    JsonToken.STRING, JsonToken.NUMBER -> nextString()
    else -> {
      skipValue()
      null
    }
  }

  private fun JsonReader.readBooleanOrDefault(default: Boolean = false): Boolean = when (peek()) {
    JsonToken.NULL -> {
      nextNull()
      default
    }
    JsonToken.BOOLEAN -> nextBoolean()
    else -> {
      skipValue()
      default
    }
  }

  private fun readChannelObject(jr: JsonReader, nowMs: Long): JioCatalogChannel? {
    var id = ""
    var name = ""
    var category = "Others"
    var language = "Others"
    var logo = ""
    var isDrm = false
    jr.beginObject()
    while (jr.hasNext()) {
      when (jr.nextName()) {
        "channel_id" -> id = jr.readNullableString().orEmpty()
        "channel_name" -> name = jr.readNullableString()?.trim().orEmpty()
        "logoUrl" -> logo = jr.readNullableString()?.trim().orEmpty()
        "channelCategoryId" -> category = jr.readNullableString()?.takeIf { it.isNotBlank() } ?: "Others"
        "channelLanguageId" -> language = jr.readNullableString()?.takeIf { it.isNotBlank() } ?: "Others"
        "isDrm" -> isDrm = jr.readBooleanOrDefault(false)
        else -> jr.skipValue()
      }
    }
    jr.endObject()
    if (id.isBlank() || name.isBlank()) return null
    val resolvedLogo = when {
      logo.isBlank() -> ""
      logo.startsWith("https://", ignoreCase = true) -> logo
      logo.startsWith("http://", ignoreCase = true) -> ""
      else -> "https://jiotvimages.cdn.jio.com/dare_images/images/${logo.trimStart('/')}"
    }
    return JioCatalogChannel(
      channelId = id,
      name = name,
      category = category,
      language = language,
      logoUrl = resolvedLogo,
      isHd = name.contains("HD", ignoreCase = true),
      drmType = if (isDrm) JioDrmType.WIDEVINE else JioDrmType.NONE,
      updatedEpochMs = nowMs
    )
  }

  fun searchChannels(query: String, limit: Int = DEFAULT_SEARCH_LIMIT, offset: Int = 0): List<JioCatalogChannel> {
    val safeLimit = limit.coerceIn(1, MAX_SEARCH_LIMIT)
    val safeOffset = offset.coerceAtLeast(0)
    val norm = query.trim().lowercase()
    val sql = if (norm.isEmpty()) {
      "SELECT channel_id, name, category, language, logo_url, is_hd, drm_type, updated_epoch_ms FROM channels ORDER BY name_norm LIMIT ? OFFSET ?"
    } else {
      "SELECT channel_id, name, category, language, logo_url, is_hd, drm_type, updated_epoch_ms FROM channels WHERE name_norm LIKE ? ESCAPE '\\' OR category_norm LIKE ? ESCAPE '\\' ORDER BY name_norm LIMIT ? OFFSET ?"
    }
    val args = if (norm.isEmpty()) {
      arrayOf(safeLimit.toString(), safeOffset.toString())
    } else {
      val pat = "%${escapeLike(norm)}%"
      arrayOf(pat, pat, safeLimit.toString(), safeOffset.toString())
    }
    val out = ArrayList<JioCatalogChannel>(safeLimit)
    readableDatabase.rawQuery(sql, args).use { c ->
      while (c.moveToNext()) {
        out.add(
          JioCatalogChannel(
            channelId = c.getString(0),
            name = c.getString(1),
            category = c.getString(2),
            language = c.getString(3),
            logoUrl = c.getString(4),
            isHd = c.getInt(5) != 0,
            drmType = runCatching { JioDrmType.valueOf(c.getString(6)) }.getOrDefault(JioDrmType.NONE),
            updatedEpochMs = c.getLong(7)
          )
        )
      }
    }
    return out
  }

  fun listChannels(
    category: String? = null,
    language: String? = null,
    limit: Int = MAX_CATALOG_PAGE,
    offset: Int = 0
  ): List<JioCatalogChannel> {
    val safeLimit = limit.coerceIn(1, MAX_CATALOG_PAGE)
    val safeOffset = offset.coerceAtLeast(0)
    val clauses = ArrayList<String>(2)
    val args = ArrayList<String>(4)
    if (!category.isNullOrBlank()) {
      clauses.add("category_norm = ?")
      args.add(category.trim().lowercase())
    }
    if (!language.isNullOrBlank()) {
      clauses.add("LOWER(language) = ?")
      args.add(language.trim().lowercase())
    }
    val where = if (clauses.isEmpty()) "" else " WHERE ${clauses.joinToString(" AND ")}"
    args.add(safeLimit.toString())
    args.add(safeOffset.toString())
    val sql = "SELECT channel_id, name, category, language, logo_url, is_hd, drm_type, updated_epoch_ms FROM channels$where ORDER BY name_norm LIMIT ? OFFSET ?"
    val out = ArrayList<JioCatalogChannel>()
    readableDatabase.rawQuery(sql, args.toTypedArray()).use { c ->
      while (c.moveToNext()) {
        out.add(
          JioCatalogChannel(
            channelId = c.getString(0),
            name = c.getString(1),
            category = c.getString(2),
            language = c.getString(3),
            logoUrl = c.getString(4),
            isHd = c.getInt(5) != 0,
            drmType = runCatching { JioDrmType.valueOf(c.getString(6)) }.getOrDefault(JioDrmType.NONE),
            updatedEpochMs = c.getLong(7)
          )
        )
      }
    }
    return out
  }

  fun channelCount(): Int =
    readableDatabase.rawQuery("SELECT COUNT(*) FROM channels", null).use { c ->
      if (c.moveToFirst()) c.getInt(0) else 0
    }

  fun upsertEpgPrograms(channelId: String, programs: List<JioEpgProgram>, serverMaxAgeSec: Long? = null, etag: String? = null) {
    val now = clockMs()
    val lookaheadMs = if (isLowRamDevice) LOW_RAM_LOOKAHEAD_MS else STANDARD_LOOKAHEAD_MS
    val maxEnd = now + lookaheadMs
    val minEnd = now - PAST_RETENTION_MS
    val ttlMs = if (serverMaxAgeSec != null && serverMaxAgeSec > 0L) {
      (serverMaxAgeSec * 1000L).coerceIn(MIN_EPG_TTL_MS, MAX_EPG_TTL_MS)
    } else {
      DEFAULT_EPG_TTL_MS
    }

    val db = writableDatabase
    db.beginTransaction()
    try {
      val cv = ContentValues(6)
      for (p in programs) {
        if (p.endEpochMs <= minEnd || p.startEpochMs > maxEnd || p.endEpochMs <= p.startEpochMs) continue
        cv.clear()
        cv.put("channel_id", channelId)
        cv.put("start_epoch_ms", p.startEpochMs)
        cv.put("end_epoch_ms", p.endEpochMs)
        cv.put("title", p.title)
        cv.put("description", p.description)
        cv.put("category", p.category)
        db.insertWithOnConflict("epg_programs", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
      }
      val stateCv = ContentValues(4).apply {
        put("channel_id", channelId)
        put("fetched_at_epoch_ms", now)
        put("expires_at_epoch_ms", now + ttlMs)
        put("etag", etag)
      }
      db.insertWithOnConflict("epg_fetch_state", null, stateCv, SQLiteDatabase.CONFLICT_REPLACE)
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
    pruneAndEnforceSizeCap()
  }

  fun getEpgForChannel(channelId: String): JioEpgResult {
    val now = clockMs()
    val expiresAt = readableDatabase.rawQuery(
      "SELECT expires_at_epoch_ms FROM epg_fetch_state WHERE channel_id = ?",
      arrayOf(channelId)
    ).use { c -> if (c.moveToFirst()) c.getLong(0) else 0L }

    val programs = ArrayList<JioEpgProgram>()
    readableDatabase.rawQuery(
      "SELECT channel_id, start_epoch_ms, end_epoch_ms, title, description, category FROM epg_programs WHERE channel_id = ? AND end_epoch_ms > ? ORDER BY start_epoch_ms ASC",
      arrayOf(channelId, now.toString())
    ).use { c ->
      while (c.moveToNext()) {
        programs.add(
          JioEpgProgram(
            channelId = c.getString(0),
            startEpochMs = c.getLong(1),
            endEpochMs = c.getLong(2),
            title = c.getString(3),
            description = c.getString(4).orEmpty(),
            category = c.getString(5).orEmpty()
          )
        )
      }
    }
    val isStale = expiresAt == 0L || now >= expiresAt
    return JioEpgResult(programs, isStale)
  }

  /**
   * Cache-only batched window read for `/guide`.
   * Zero network calls, zero writes, forces `WITHOUT ROWID` PK range scan via
   * `+end_epoch_ms` and `CAST(? AS INTEGER)`, and filters against [windowStartMs]
   * (not `now`) so `-2h` shifts retain cached past programs.
   */
  fun getEpgWindowBatch(
    channelIds: List<String>,
    windowStartMs: Long,
    windowEndMs: Long
  ): Map<String, JioEpgResult> {
    val sanitized = sanitizeEpgBatchChannelIds(channelIds)
    if (sanitized.isEmpty() || windowStartMs < 0L || windowEndMs <= windowStartMs) {
      return emptyMap()
    }
    val effectiveEndMs = if (windowStartMs > Long.MAX_VALUE - MAX_EPG_WINDOW_SPAN_MS) {
      windowEndMs
    } else {
      minOf(windowEndMs, windowStartMs + MAX_EPG_WINDOW_SPAN_MS)
    }
    val lowerUtc = if (windowStartMs > MAX_PROGRAM_DURATION_MS) {
      windowStartMs - MAX_PROGRAM_DURATION_MS
    } else {
      0L
    }
    val sqlDb = readableDatabase
    if (!sqlDb.isOpen) return emptyMap()

    val placeholders = sanitized.joinToString(",") { "?" }
    val idArgs = sanitized.toTypedArray()
    val now = clockMs()

    val expiresByChannel = HashMap<String, Long>(sanitized.size)
    sqlDb.rawQuery(
      "SELECT channel_id, expires_at_epoch_ms FROM epg_fetch_state WHERE channel_id IN ($placeholders)",
      idArgs
    ).use { c ->
      while (c.moveToNext()) {
        expiresByChannel[c.getString(0)] = c.getLong(1)
      }
    }

    val programsByChannel = HashMap<String, ArrayList<JioEpgProgram>>(sanitized.size)
    val completedIds = HashSet<String>(sanitized.size)
    var prevId: String? = null
    var totalRows = 0
    var hitTotalCap = false

    val queryArgs = idArgs + arrayOf(
      lowerUtc.toString(),
      effectiveEndMs.toString(),
      windowStartMs.toString()
    )
    sqlDb.rawQuery(
      """
      SELECT channel_id, start_epoch_ms, end_epoch_ms, title, description, category
      FROM epg_programs
      WHERE channel_id IN ($placeholders)
        AND start_epoch_ms >= CAST(? AS INTEGER)
        AND start_epoch_ms < CAST(? AS INTEGER)
        AND +end_epoch_ms > CAST(? AS INTEGER)
      ORDER BY channel_id ASC, start_epoch_ms ASC
      """.trimIndent(),
      queryArgs
    ).use { c ->
      while (c.moveToNext()) {
        val chId = c.getString(0)
        if (chId != prevId) {
          val finishedPrev = prevId
          if (finishedPrev != null) {
            completedIds.add(finishedPrev)
          }
          prevId = chId
        }
        if (totalRows >= MAX_TOTAL_BATCH_ROWS) {
          hitTotalCap = true
          break
        }
        val list = programsByChannel.getOrPut(chId) { ArrayList() }
        if (list.size < MAX_PROGRAMS_PER_CHANNEL_WINDOW) {
          list.add(
            JioEpgProgram(
              channelId = chId,
              startEpochMs = c.getLong(1),
              endEpochMs = c.getLong(2),
              title = c.getString(3).orEmpty().take(MAX_BATCH_TITLE_LEN),
              description = c.getString(4).orEmpty().take(MAX_BATCH_DESCRIPTION_LEN),
              category = c.getString(5).orEmpty().take(MAX_BATCH_CATEGORY_LEN)
            )
          )
          totalRows += 1
        }
      }
    }
    val finalPrev = prevId
    if (!hitTotalCap && finalPrev != null) {
      completedIds.add(finalPrev)
    }

    val result = LinkedHashMap<String, JioEpgResult>(sanitized.size)
    for (id in sanitized) {
      val expiresAt = expiresByChannel[id] ?: 0L
      val truncated = hitTotalCap && id !in completedIds
      val isStale = truncated || expiresAt <= 0L || now >= expiresAt
      result[id] = JioEpgResult(programsByChannel[id] ?: emptyList(), isStale)
    }
    return result
  }

  fun pruneAndEnforceSizeCap(hardCapBytes: Long = HARD_CAP_BYTES): Int {
    val db = writableDatabase
    val now = clockMs()
    var deleted = db.delete("epg_programs", "end_epoch_ms < ?", arrayOf((now - PAST_RETENTION_MS).toString()))
    if (dbFile.exists() && dbFile.length() > hardCapBytes) {
      deleted += db.delete(
        "epg_programs",
        "end_epoch_ms < ? OR start_epoch_ms > ?",
        arrayOf((now - EMERGENCY_PAST_MS).toString(), (now + EMERGENCY_FUTURE_MS).toString())
      )
    }
    db.execSQL("PRAGMA incremental_vacuum(64)")
    return deleted
  }

  companion object {
    const val DB_NAME = "jiotv_cache.db"
    const val DB_VERSION = 1
    const val AUTO_VACUUM_INCREMENTAL = 2
    const val MIN_CATALOG_CHANNELS = 50
    const val DEFAULT_SEARCH_LIMIT = 50
    const val MAX_SEARCH_LIMIT = 50
    const val MAX_CATALOG_PAGE = 1500
    const val MAX_EPG_BATCH_CHANNELS = 120
    const val MAX_EPG_WINDOW_SPAN_MS = 24L * 3_600_000L
    const val MAX_PROGRAM_DURATION_MS = 24L * 3_600_000L
    const val MAX_PROGRAMS_PER_CHANNEL_WINDOW = 48
    const val MAX_TOTAL_BATCH_ROWS = 2_400
    const val MAX_CHANNEL_ID_LEN = 64
    const val MAX_SAFE_EPOCH_MS = 9_007_199_254_740_991.0
    const val MAX_BATCH_TITLE_LEN = 120
    const val MAX_BATCH_CATEGORY_LEN = 48
    const val MAX_BATCH_DESCRIPTION_LEN = 200
    const val PAST_RETENTION_MS = 2L * 3_600_000L
    const val STANDARD_LOOKAHEAD_MS = 48L * 3_600_000L
    const val LOW_RAM_LOOKAHEAD_MS = 24L * 3_600_000L
    const val EMERGENCY_PAST_MS = 1L * 3_600_000L
    const val EMERGENCY_FUTURE_MS = 12L * 3_600_000L
    const val MIN_EPG_TTL_MS = 1L * 3_600_000L
    const val DEFAULT_EPG_TTL_MS = 6L * 3_600_000L
    const val MAX_EPG_TTL_MS = 12L * 3_600_000L
    const val HARD_CAP_BYTES = 25L * 1024L * 1024L

    internal fun sanitizeEpgBatchChannelIds(channelIds: List<String>): List<String> {
      val seen = LinkedHashSet<String>()
      for (raw in channelIds) {
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || trimmed.length > MAX_CHANNEL_ID_LEN) continue
        seen.add(trimmed)
        if (seen.size >= MAX_EPG_BATCH_CHANNELS) break
      }
      return ArrayList(seen)
    }

    fun escapeLike(input: String): String =
      input.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
  }
}
