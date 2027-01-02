package com.ashuchan.tvmemory

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.util.Log
import com.ashuchan.tvmemory.epg.CatalogChannelInput
import java.io.File

/**
 * High-performance OS SQLite WAL catalog cache stored in `noBackupFilesDir`.
 *
 * Implements relational DDL, FTS5 external content search with BM25 ranking,
 * keyset cursor pagination (limit <= 120), atomic staging swaps,
 * auto_vacuum = INCREMENTAL (2) with out-of-transaction migration,
 * and zero expo-sqlite dependencies.
 */
class CatalogCacheDb(
  context: Context,
  val dbFile: File = File(context.noBackupFilesDir, DB_NAME),
  private val clockMs: () -> Long = System::currentTimeMillis
) : SQLiteOpenHelper(context, dbFile.absolutePath, null, DB_VERSION) {

  enum class FtsMode {
    FTS5,
    FTS4,
    NONE
  }

  @Volatile
  private var ftsMode: FtsMode? = null

  private fun hasCompileOption(db: SQLiteDatabase, option: String): Boolean {
    return try {
      db.rawQuery("PRAGMA compile_options", null).use { c ->
        while (c.moveToNext()) {
          if (option.equals(c.getString(0), ignoreCase = true)) {
            return@use true
          }
        }
        false
      }
    } catch (_: Exception) {
      false
    }
  }

  private fun dropFtsArtifacts(db: SQLiteDatabase) {
    for (sql in listOf(
      "DROP TRIGGER IF EXISTS trg_channels_ai",
      "DROP TRIGGER IF EXISTS trg_channels_ad",
      "DROP TRIGGER IF EXISTS trg_channels_bd",
      "DROP TRIGGER IF EXISTS trg_channels_bu",
      "DROP TRIGGER IF EXISTS trg_channels_au",
      "DROP TABLE IF EXISTS channels_fts"
    )) {
      try {
        db.execSQL(sql)
      } catch (_: Exception) {}
    }
  }

  private fun createFtsTable(db: SQLiteDatabase) {
    if (hasCompileOption(db, "ENABLE_FTS5")) {
      try {
        db.execSQL(
          """
          CREATE VIRTUAL TABLE IF NOT EXISTS channels_fts USING fts5(
            name,
            group_title,
            categories_norm,
            content='channels',
            content_rowid='rowid',
            tokenize='unicode61 remove_diacritics 2'
          )
          """.trimIndent()
        )
        db.execSQL(
          """
          CREATE TRIGGER IF NOT EXISTS trg_channels_ai AFTER INSERT ON channels BEGIN
            INSERT INTO channels_fts(rowid, name, group_title, categories_norm)
            VALUES (new.rowid, new.name, new.group_title, new.categories_norm);
          END
          """.trimIndent()
        )
        db.execSQL(
          """
          CREATE TRIGGER IF NOT EXISTS trg_channels_ad AFTER DELETE ON channels BEGIN
            INSERT INTO channels_fts(channels_fts, rowid, name, group_title, categories_norm)
            VALUES ('delete', old.rowid, old.name, old.group_title, old.categories_norm);
          END
          """.trimIndent()
        )
        db.execSQL(
          """
          CREATE TRIGGER IF NOT EXISTS trg_channels_au AFTER UPDATE ON channels BEGIN
            INSERT INTO channels_fts(channels_fts, rowid, name, group_title, categories_norm)
            VALUES ('delete', old.rowid, old.name, old.group_title, old.categories_norm);
            INSERT INTO channels_fts(rowid, name, group_title, categories_norm)
            VALUES (new.rowid, new.name, new.group_title, new.categories_norm);
          END
          """.trimIndent()
        )
        ftsMode = FtsMode.FTS5
        return
      } catch (e: Exception) {
        Log.w(TAG, "FTS5 not supported in this SQLite runtime, falling back to FTS4: ${e.message}")
        dropFtsArtifacts(db)
      }
    } else {
      Log.i(TAG, "ENABLE_FTS5 not present in SQLite compile_options; using FTS4 fallback")
    }

    try {
      db.execSQL(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS channels_fts USING fts4(
          content='channels',
          name,
          group_title,
          categories_norm
        )
        """.trimIndent()
      )
      db.execSQL(
        """
        CREATE TRIGGER IF NOT EXISTS trg_channels_ai AFTER INSERT ON channels BEGIN
          INSERT INTO channels_fts(docid, name, group_title, categories_norm)
          VALUES (new.rowid, new.name, new.group_title, new.categories_norm);
        END
        """.trimIndent()
      )
      db.execSQL(
        """
        CREATE TRIGGER IF NOT EXISTS trg_channels_bd BEFORE DELETE ON channels BEGIN
          DELETE FROM channels_fts WHERE docid = old.rowid;
        END
        """.trimIndent()
      )
      db.execSQL(
        """
        CREATE TRIGGER IF NOT EXISTS trg_channels_bu BEFORE UPDATE ON channels BEGIN
          DELETE FROM channels_fts WHERE docid = old.rowid;
        END
        """.trimIndent()
      )
      db.execSQL(
        """
        CREATE TRIGGER IF NOT EXISTS trg_channels_au AFTER UPDATE ON channels BEGIN
          INSERT INTO channels_fts(docid, name, group_title, categories_norm)
          VALUES (new.rowid, new.name, new.group_title, new.categories_norm);
        END
        """.trimIndent()
      )
      ftsMode = FtsMode.FTS4
    } catch (e4: Exception) {
      Log.e(TAG, "FTS4 also failed, full text search disabled: ${e4.message}")
      dropFtsArtifacts(db)
      ftsMode = FtsMode.NONE
    }
  }

  fun getFtsMode(): FtsMode {
    ftsMode?.let { return it }
    synchronized(this) {
      ftsMode?.let { return it }
      try {
        readableDatabase.rawQuery(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'channels_fts'",
          null
        ).use { c ->
          if (c.moveToFirst()) {
            val sql = c.getString(0)?.lowercase() ?: ""
            ftsMode = when {
              sql.contains("fts5") -> FtsMode.FTS5
              sql.contains("fts4") -> FtsMode.FTS4
              else -> FtsMode.NONE
            }
            return ftsMode!!
          }
        }
      } catch (_: Exception) {}
      ftsMode = FtsMode.NONE
      return FtsMode.NONE
    }
  }

  override fun onConfigure(db: SQLiteDatabase) {
    super.onConfigure(db)
    db.setForeignKeyConstraintsEnabled(true)
    if (!db.isReadOnly) {
      db.execSQL("PRAGMA auto_vacuum = $AUTO_VACUUM_INCREMENTAL")
    }
    db.enableWriteAheadLogging()
  }

  override fun onCreate(db: SQLiteDatabase) {
    // 1. Playlists table
    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS playlists (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        url_enc BLOB NOT NULL,
        etag TEXT,
        channel_count INTEGER NOT NULL DEFAULT 0,
        last_synced_ms INTEGER NOT NULL DEFAULT 0,
        last_accessed_ms INTEGER NOT NULL DEFAULT 0
      )
      """.trimIndent()
    )
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_playlists_accessed ON playlists (last_accessed_ms DESC)")

    // 2. Channels table
    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS channels (
        id TEXT PRIMARY KEY,
        playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        name_norm TEXT NOT NULL,
        group_title TEXT NOT NULL DEFAULT 'General',
        categories_norm TEXT NOT NULL DEFAULT 'general',
        logo_url TEXT,
        stream_url_enc BLOB NOT NULL,
        tvg_id TEXT,
        channel_number INTEGER,
        sort_order INTEGER NOT NULL,
        tvg_name TEXT,
        tvg_shift_min INTEGER NOT NULL DEFAULT 0
      )
      """.trimIndent()
    )
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_channels_playlist_sort ON channels (playlist_id, sort_order ASC, id ASC)")
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_channels_playlist_cat ON channels (playlist_id, categories_norm, sort_order ASC, id ASC)")
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_channels_norm ON channels (name_norm)")
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_channels_tvg_id ON channels (tvg_id)")

    // 3. Staging channels table (for atomic swaps)
    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS channels_staging (
        id TEXT NOT NULL,
        playlist_id TEXT NOT NULL,
        name TEXT NOT NULL,
        name_norm TEXT NOT NULL,
        group_title TEXT NOT NULL DEFAULT 'General',
        categories_norm TEXT NOT NULL DEFAULT 'general',
        logo_url TEXT,
        stream_url_enc BLOB NOT NULL,
        tvg_id TEXT,
        channel_number INTEGER,
        sort_order INTEGER NOT NULL,
        tvg_name TEXT,
        tvg_shift_min INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (playlist_id, id)
      )
      """.trimIndent()
    )

    // 4. FTS Virtual Table for sub-5ms search (FTS5 with FTS4 fallback)
    createFtsTable(db)

    // 5. Favorites table
    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS favorites (
        channel_id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        added_at_ms INTEGER NOT NULL
      )
      """.trimIndent()
    )
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_favorites_added ON favorites (added_at_ms DESC)")

    // 6. Recently watched table (hard-capped to 10 rows)
    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS recently_watched (
        channel_id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        last_watched_ms INTEGER NOT NULL,
        name_snapshot TEXT NOT NULL,
        logo_snapshot TEXT
      )
      """.trimIndent()
    )
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_recently_watched_time ON recently_watched (last_watched_ms DESC)")

    // Triggers bounding recently_watched to top 10 most recent
    db.execSQL(
      """
      CREATE TRIGGER IF NOT EXISTS trg_recently_watched_cap_insert AFTER INSERT ON recently_watched BEGIN
        DELETE FROM recently_watched WHERE channel_id NOT IN (
          SELECT channel_id FROM recently_watched ORDER BY last_watched_ms DESC LIMIT 10
        );
      END
      """.trimIndent()
    )
    db.execSQL(
      """
      CREATE TRIGGER IF NOT EXISTS trg_recently_watched_cap_update AFTER UPDATE ON recently_watched BEGIN
        DELETE FROM recently_watched WHERE channel_id NOT IN (
          SELECT channel_id FROM recently_watched ORDER BY last_watched_ms DESC LIMIT 10
        );
      END
      """.trimIndent()
    )

    // 7. Custom groups & custom group items
    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS custom_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL
      )
      """.trimIndent()
    )
    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS custom_group_items (
        group_id TEXT NOT NULL REFERENCES custom_groups(id) ON DELETE CASCADE,
        channel_id TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (group_id, channel_id)
      )
      """.trimIndent()
    )
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_custom_group_items_chan ON custom_group_items (channel_id)")

    // 8 & 9. Durable EPG tables
    createEpgTables(db)
  }

  override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
    if (oldVersion < 2) {
      db.execSQL("ALTER TABLE channels ADD COLUMN tvg_name TEXT")
      db.execSQL("ALTER TABLE channels ADD COLUMN tvg_shift_min INTEGER NOT NULL DEFAULT 0")
      db.execSQL("CREATE INDEX IF NOT EXISTS idx_channels_tvg_id ON channels (tvg_id)")

      try {
        db.execSQL("ALTER TABLE channels_staging ADD COLUMN tvg_name TEXT")
        db.execSQL("ALTER TABLE channels_staging ADD COLUMN tvg_shift_min INTEGER NOT NULL DEFAULT 0")
      } catch (_: Throwable) {
        // staging table may not exist in legacy bare schemas
      }

      createEpgTables(db)
    }
  }

  private fun createEpgTables(db: SQLiteDatabase) {
    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS epg_sources (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        url_enc BLOB NOT NULL,
        url_display TEXT NOT NULL,
        origin TEXT NOT NULL CHECK(origin IN ('user', 'playlist')),
        playlist_id TEXT REFERENCES playlists(id) ON DELETE CASCADE,
        allow_lan INTEGER NOT NULL DEFAULT 0,
        priority INTEGER NOT NULL DEFAULT 100,
        enabled INTEGER NOT NULL DEFAULT 1,
        etag TEXT,
        last_modified TEXT,
        last_synced_ms INTEGER NOT NULL DEFAULT 0,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        next_retry_after_ms INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'idle',
        last_error_code TEXT,
        matched_channels INTEGER NOT NULL DEFAULT 0,
        program_count INTEGER NOT NULL DEFAULT 0
      )
      """.trimIndent()
    )
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_epg_sources_playlist ON epg_sources (playlist_id)")

    db.execSQL(
      """
      CREATE TABLE IF NOT EXISTS channel_epg_overrides (
        channel_id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL REFERENCES epg_sources(id) ON DELETE CASCADE,
        xmltv_id TEXT NOT NULL,
        time_shift_min INTEGER NOT NULL DEFAULT 0,
        updated_at_ms INTEGER NOT NULL
      )
      """.trimIndent()
    )
    db.execSQL("CREATE INDEX IF NOT EXISTS idx_channel_epg_overrides_source ON channel_epg_overrides (source_id)")
  }

  override fun onOpen(db: SQLiteDatabase) {
    super.onOpen(db)
    if (!db.isReadOnly && !db.inTransaction()) {
      val mode = queryAutoVacuumMode(db)
      if (mode != AUTO_VACUUM_INCREMENTAL) {
        val wasWal = db.isWriteAheadLoggingEnabled
        if (wasWal) {
          db.disableWriteAheadLogging()
        }
        try {
          db.execSQL("PRAGMA auto_vacuum = $AUTO_VACUUM_INCREMENTAL")
          db.execSQL("VACUUM")
        } catch (t: Throwable) {
          Log.w(TAG, "Incremental auto_vacuum migration failed: ${t.message}")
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

  // --- Playlists API ---

  fun upsertPlaylist(
    id: String,
    name: String,
    urlEnc: ByteArray,
    etag: String? = null,
    channelCount: Int = 0
  ) {
    val now = clockMs()
    val cv = ContentValues(7).apply {
      put("name", name)
      put("url_enc", urlEnc)
      put("etag", etag)
      put("channel_count", channelCount)
      put("last_synced_ms", now)
      put("last_accessed_ms", now)
    }
    val db = writableDatabase
    db.beginTransaction()
    try {
      val updated = db.update("playlists", cv, "id = ?", arrayOf(id))
      if (updated == 0) {
        cv.put("id", id)
        db.insert("playlists", null, cv)
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  fun getPlaylists(): List<Map<String, Any?>> {
    val out = ArrayList<Map<String, Any?>>()
    readableDatabase.rawQuery(
      "SELECT id, name, etag, channel_count, last_synced_ms, last_accessed_ms FROM playlists ORDER BY last_accessed_ms DESC",
      null
    ).use { c ->
      while (c.moveToNext()) {
        out.add(
          mapOf(
            "id" to c.getString(0),
            "name" to c.getString(1),
            "etag" to c.getString(2),
            "channelCount" to c.getInt(3),
            "lastSyncedMs" to c.getLong(4),
            "lastAccessedMs" to c.getLong(5)
          )
        )
      }
    }
    return out
  }

  fun getPlaylist(id: String): Map<String, Any?>? {
    readableDatabase.rawQuery(
      "SELECT id, name, etag, channel_count, last_synced_ms, last_accessed_ms FROM playlists WHERE id = ?",
      arrayOf(id)
    ).use { c ->
      if (c.moveToFirst()) {
        return mapOf(
          "id" to c.getString(0),
          "name" to c.getString(1),
          "etag" to c.getString(2),
          "channelCount" to c.getInt(3),
          "lastSyncedMs" to c.getLong(4),
          "lastAccessedMs" to c.getLong(5)
        )
      }
    }
    return null
  }

  fun getPlaylistEncryptedUrl(id: String): ByteArray? {
    readableDatabase.rawQuery("SELECT url_enc FROM playlists WHERE id = ?", arrayOf(id)).use { c ->
      if (c.moveToFirst()) return c.getBlob(0)
    }
    return null
  }

  fun getChannelIdsForPlaylist(playlistId: String): List<String> {
    val db = readableDatabase
    val result = mutableListOf<String>()
    db.rawQuery("SELECT id FROM channels WHERE playlist_id = ?", arrayOf(playlistId)).use { cursor ->
      while (cursor.moveToNext()) {
        result.add(cursor.getString(0))
      }
    }
    return result
  }

  fun deletePlaylist(id: String): Boolean {
    val db = writableDatabase
    db.beginTransaction()
    val count = try {
      db.delete(
        "channel_epg_overrides",
        "channel_id IN (SELECT id FROM channels WHERE playlist_id = ?)",
        arrayOf(id)
      )
      db.delete("channels", "playlist_id = ?", arrayOf(id))
      db.delete("channels_staging", "playlist_id = ?", arrayOf(id))
      val plCount = db.delete("playlists", "id = ?", arrayOf(id))
      db.setTransactionSuccessful()
      plCount
    } finally {
      db.endTransaction()
    }
    if (count > 0) {
      execPragmaQuery(db, "PRAGMA incremental_vacuum(20)")
    }
    return count > 0
  }

  // --- Staging & Atomic Swaps ---

  fun insertStagingChannels(
    playlistId: String,
    channels: List<ParsedChannel>,
    vault: CatalogUrlVault
  ) {
    val db = writableDatabase
    db.beginTransaction()
    try {
      val cv = ContentValues(13)
      for (ch in channels) {
        cv.clear()
        cv.put("id", ch.id)
        cv.put("playlist_id", playlistId)
        cv.put("name", ch.name)
        cv.put("name_norm", ch.nameNorm)
        cv.put("group_title", ch.groupTitle)
        cv.put("categories_norm", ch.categoriesNorm)
        cv.put("logo_url", ch.logoUrl)
        cv.put("stream_url_enc", vault.encryptStreamUrl(ch.streamUrl, ch.id))
        cv.put("tvg_id", ch.tvgId)
        cv.put("channel_number", ch.channelNumber)
        cv.put("sort_order", ch.sortOrder)
        cv.put("tvg_name", ch.tvgName)
        cv.put("tvg_shift_min", ch.tvgShiftMin)
        db.insertWithOnConflict("channels_staging", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  fun clearStaging(playlistId: String) {
    writableDatabase.delete("channels_staging", "playlist_id = ?", arrayOf(playlistId))
  }

  fun swapStagingChannels(
    playlistId: String,
    etag: String?,
    minChannels: Int = 1
  ): Boolean {
    val db = writableDatabase
    val stagingCount = db.rawQuery(
      "SELECT COUNT(*) FROM channels_staging WHERE playlist_id = ?",
      arrayOf(playlistId)
    ).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }

    if (stagingCount < minChannels) {
      clearStaging(playlistId)
      return false
    }

    val now = clockMs()
    db.beginTransaction()
    try {
      // Delete existing live channels for this playlist (FTS triggers handle channels_fts cleanup)
      db.delete("channels", "playlist_id = ?", arrayOf(playlistId))

      // Promote staging channels to live channels
      db.execSQL(
        """
        INSERT INTO channels (
          id, playlist_id, name, name_norm, group_title, categories_norm,
          logo_url, stream_url_enc, tvg_id, channel_number, sort_order,
          tvg_name, tvg_shift_min
        )
        SELECT
          id, playlist_id, name, name_norm, group_title, categories_norm,
          logo_url, stream_url_enc, tvg_id, channel_number, sort_order,
          tvg_name, tvg_shift_min
        FROM channels_staging
        WHERE playlist_id = ?
        """.trimIndent(),
        arrayOf(playlistId)
      )

      // Clear staging
      db.delete("channels_staging", "playlist_id = ?", arrayOf(playlistId))

      // Update playlist metadata
      val cv = ContentValues(4).apply {
        put("channel_count", stagingCount)
        put("etag", etag)
        put("last_synced_ms", now)
        put("last_accessed_ms", now)
      }
      db.update("playlists", cv, "id = ?", arrayOf(playlistId))

      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }

    // Incremental vacuum after swap
    execPragmaQuery(db, "PRAGMA incremental_vacuum(20)")
    return true
  }

  // --- Keyset Cursor-Paged Channel Queries ---

  fun getChannelsPaged(
    playlistId: String? = null,
    category: String? = null,
    cursorSortOrder: Int? = null,
    cursorId: String? = null,
    limit: Int = 60
  ): Map<String, Any?> {
    val safeLimit = limit.coerceIn(1, MAX_PAGE_LIMIT)
    val clauses = ArrayList<String>(4)
    val args = ArrayList<String>(6)

    if (!playlistId.isNullOrBlank()) {
      clauses.add("playlist_id = ?")
      args.add(playlistId)
    }

    if (!category.isNullOrBlank()) {
      val cat = category.trim().lowercase()
      clauses.add("(categories_norm = ? OR categories_norm LIKE ? OR categories_norm LIKE ? OR categories_norm LIKE ?)")
      args.add(cat)
      args.add("$cat;%")
      args.add("%;$cat")
      args.add("%;$cat;%")
    }

    val hasCursor = cursorSortOrder != null && !cursorId.isNullOrBlank()
    if (hasCursor) {
      clauses.add("(sort_order > ? OR (sort_order = ? AND id > ?))")
      args.add(cursorSortOrder.toString())
      args.add(cursorSortOrder.toString())
      args.add(cursorId!!)
    }

    val where = if (clauses.isEmpty()) "" else " WHERE " + clauses.joinToString(" AND ")
    val sql = """
      SELECT id, playlist_id, name, group_title, categories_norm, logo_url, tvg_id, channel_number, sort_order, tvg_name, tvg_shift_min
      FROM channels$where
      ORDER BY sort_order ASC, id ASC
      LIMIT ?
    """.trimIndent()

    args.add((safeLimit + 1).toString())

    val db = readableDatabase
    val channels = ArrayList<Map<String, Any?>>(safeLimit)
    var nextCursorSortOrder: Int? = null
    var nextCursorId: String? = null
    var hasMore = false

    db.rawQuery(sql, args.toTypedArray()).use { c ->
      var index = 0
      while (c.moveToNext()) {
        if (index < safeLimit) {
          channels.add(
            mapOf(
              "id" to c.getString(0),
              "playlistId" to c.getString(1),
              "name" to c.getString(2),
              "groupTitle" to c.getString(3),
              "categories" to c.getString(4).split(";").filter { it.isNotEmpty() },
              "logoUrl" to c.getString(5),
              "tvgId" to c.getString(6),
              "channelNumber" to if (c.isNull(7)) null else c.getInt(7),
              "sortOrder" to c.getInt(8),
              "tvgName" to c.getString(9),
              "tvgShiftMin" to if (c.isNull(10)) 0 else c.getInt(10)
            )
          )
          nextCursorSortOrder = c.getInt(8)
          nextCursorId = c.getString(0)
        } else {
          hasMore = true
        }
        index++
      }
    }

    val nextCursor = if (hasMore && nextCursorSortOrder != null && nextCursorId != null) {
      "$nextCursorSortOrder:$nextCursorId"
    } else {
      null
    }

    // Total count for context
    val countWhere = if (clauses.isEmpty()) "" else {
      // Exclude cursor clause from total count
      val baseClauses = clauses.filter { !it.contains("sort_order >") }
      if (baseClauses.isEmpty()) "" else " WHERE " + baseClauses.joinToString(" AND ")
    }
    val countArgs = args.subList(0, if (hasCursor) args.size - 4 else args.size - 1)
    val totalCount = db.rawQuery(
      "SELECT COUNT(*) FROM channels$countWhere",
      countArgs.toTypedArray()
    ).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }

    return mapOf(
      "channels" to channels,
      "nextCursor" to nextCursor,
      "hasMore" to hasMore,
      "totalCount" to totalCount
    )
  }

  // --- FTS Search (FTS5 / FTS4 / Fallback) ---

  fun searchChannels(query: String, limit: Int = 50, offset: Int = 0): List<Map<String, Any?>> {
    val safeLimit = limit.coerceIn(1, MAX_PAGE_LIMIT)
    val safeOffset = offset.coerceAtLeast(0)
    val sanitized = CatalogSearchSanitizer.sanitizeForFts5(query) ?: return emptyList()

    val currentFtsMode = getFtsMode()
    val (sql, args) = when (currentFtsMode) {
      FtsMode.FTS5 -> {
        val querySql = """
          SELECT c.id, c.playlist_id, c.name, c.group_title, c.categories_norm, c.logo_url, c.tvg_id, c.channel_number, c.sort_order, c.tvg_name, c.tvg_shift_min
          FROM channels c
          JOIN channels_fts f ON f.rowid = c.rowid
          WHERE channels_fts MATCH ?
          ORDER BY bm25(channels_fts, 10.0, 2.0, 1.0) ASC
          LIMIT ? OFFSET ?
        """.trimIndent()
        Pair(querySql, arrayOf(sanitized, safeLimit.toString(), safeOffset.toString()))
      }
      FtsMode.FTS4 -> {
        val querySql = """
          SELECT c.id, c.playlist_id, c.name, c.group_title, c.categories_norm, c.logo_url, c.tvg_id, c.channel_number, c.sort_order, c.tvg_name, c.tvg_shift_min
          FROM channels c
          JOIN channels_fts f ON f.docid = c.rowid
          WHERE channels_fts MATCH ?
          ORDER BY c.sort_order ASC, c.id ASC
          LIMIT ? OFFSET ?
        """.trimIndent()
        Pair(querySql, arrayOf(sanitized, safeLimit.toString(), safeOffset.toString()))
      }
      FtsMode.NONE -> {
        val querySql = """
          SELECT c.id, c.playlist_id, c.name, c.group_title, c.categories_norm, c.logo_url, c.tvg_id, c.channel_number, c.sort_order, c.tvg_name, c.tvg_shift_min
          FROM channels c
          WHERE c.name_norm LIKE ? OR c.group_title LIKE ?
          ORDER BY c.sort_order ASC, c.id ASC
          LIMIT ? OFFSET ?
        """.trimIndent()
        val wildcard = "%${query.trim().lowercase()}%"
        Pair(querySql, arrayOf(wildcard, wildcard, safeLimit.toString(), safeOffset.toString()))
      }
    }

    val out = ArrayList<Map<String, Any?>>(safeLimit)
    readableDatabase.rawQuery(sql, args).use { c ->
      while (c.moveToNext()) {
        out.add(
          mapOf(
            "id" to c.getString(0),
            "playlistId" to c.getString(1),
            "name" to c.getString(2),
            "groupTitle" to c.getString(3),
            "categories" to c.getString(4).split(";").filter { it.isNotEmpty() },
            "logoUrl" to c.getString(5),
            "tvgId" to c.getString(6),
            "channelNumber" to if (c.isNull(7)) null else c.getInt(7),
            "sortOrder" to c.getInt(8),
            "tvgName" to c.getString(9),
            "tvgShiftMin" to if (c.isNull(10)) 0 else c.getInt(10)
          )
        )
      }
    }
    return out
  }

  // --- Channel Metadata & Batch Resolution (Stage 2B) ---

  fun getChannel(id: String): Map<String, Any?>? {
    val sql = """
      SELECT id, playlist_id, name, group_title, categories_norm, logo_url, tvg_id, channel_number, sort_order, tvg_name, tvg_shift_min
      FROM channels WHERE id = ?
    """.trimIndent()
    readableDatabase.rawQuery(sql, arrayOf(id)).use { c ->
      if (c.moveToFirst()) {
        return mapOf(
          "id" to c.getString(0),
          "playlistId" to c.getString(1),
          "name" to c.getString(2),
          "groupTitle" to c.getString(3),
          "categories" to c.getString(4).split(";").filter { it.isNotEmpty() },
          "logoUrl" to c.getString(5),
          "tvgId" to c.getString(6),
          "channelNumber" to if (c.isNull(7)) null else c.getInt(7),
          "sortOrder" to c.getInt(8),
          "tvgName" to c.getString(9),
          "tvgShiftMin" to if (c.isNull(10)) 0 else c.getInt(10)
        )
      }
    }
    return null
  }

  fun getChannelsByIds(ids: List<String>): List<Map<String, Any?>> {
    if (ids.isEmpty()) return emptyList()
    val distinctIds = ids.distinct().take(120)
    val placeholders = distinctIds.joinToString(",") { "?" }
    val sql = """
      SELECT id, playlist_id, name, group_title, categories_norm, logo_url, tvg_id, channel_number, sort_order, tvg_name, tvg_shift_min
      FROM channels WHERE id IN ($placeholders)
      ORDER BY sort_order ASC, id ASC
    """.trimIndent()

    val out = ArrayList<Map<String, Any?>>(distinctIds.size)
    readableDatabase.rawQuery(sql, distinctIds.toTypedArray()).use { c ->
      while (c.moveToNext()) {
        out.add(
          mapOf(
            "id" to c.getString(0),
            "playlistId" to c.getString(1),
            "name" to c.getString(2),
            "groupTitle" to c.getString(3),
            "categories" to c.getString(4).split(";").filter { it.isNotEmpty() },
            "logoUrl" to c.getString(5),
            "tvgId" to c.getString(6),
            "channelNumber" to if (c.isNull(7)) null else c.getInt(7),
            "sortOrder" to c.getInt(8),
            "tvgName" to c.getString(9),
            "tvgShiftMin" to if (c.isNull(10)) 0 else c.getInt(10)
          )
        )
      }
    }
    return out
  }

  fun getCategories(playlistId: String? = null): List<String> {
    val (sql, args) = if (!playlistId.isNullOrBlank()) {
      Pair("SELECT DISTINCT group_title, categories_norm FROM channels WHERE playlist_id = ?", arrayOf(playlistId))
    } else {
      Pair("SELECT DISTINCT group_title, categories_norm FROM channels", emptyArray<String>())
    }

    val categories = LinkedHashSet<String>()
    readableDatabase.rawQuery(sql, args).use { c ->
      while (c.moveToNext()) {
        val group = c.getString(0)
        if (!group.isNullOrBlank()) {
          group.split(";").forEach { g ->
            val trimmed = g.trim()
            if (trimmed.isNotEmpty()) {
              categories.add(trimmed)
            }
          }
        }
        val catsNorm = c.getString(1)
        if (!catsNorm.isNullOrBlank()) {
          catsNorm.split(";").forEach { cat ->
            val trimmed = cat.trim()
            if (trimmed.isNotEmpty()) {
              categories.add(trimmed)
            }
          }
        }
      }
    }
    return categories.sorted()
  }

  // --- Decrypted Stream URL On-Demand ---

  fun getDecryptedStreamUrl(channelId: String, vault: CatalogUrlVault): String? {
    val blob = readableDatabase.rawQuery(
      "SELECT stream_url_enc FROM channels WHERE id = ?",
      arrayOf(channelId)
    ).use { c ->
      if (c.moveToFirst()) c.getBlob(0) else null
    } ?: return null

    return vault.decryptStreamUrl(blob, channelId)
  }

  // --- Favorites ---

  fun getFavorites(): List<Map<String, Any?>> {
    val sql = """
      SELECT f.channel_id, f.source, f.added_at_ms,
             c.name, c.logo_url, c.group_title, c.categories_norm, c.playlist_id, c.tvg_id, c.channel_number, c.sort_order,
             c.tvg_name, c.tvg_shift_min
      FROM favorites f
      LEFT JOIN channels c ON c.id = f.channel_id
      ORDER BY f.added_at_ms DESC
    """.trimIndent()

    val out = ArrayList<Map<String, Any?>>()
    readableDatabase.rawQuery(sql, null).use { c ->
      while (c.moveToNext()) {
        val channelId = c.getString(0)
        val source = c.getString(1)
        val addedAt = c.getLong(2)
        val name = c.getString(3) ?: channelId
        val logoUrl = c.getString(4)
        val groupTitle = c.getString(5) ?: "Favorites"
        val categories = c.getString(6)?.split(";")?.filter { it.isNotEmpty() } ?: listOf("favorites")
        val playlistId = c.getString(7) ?: ""
        val tvgId = c.getString(8)
        val channelNumber = if (c.isNull(9)) null else c.getInt(9)
        val sortOrder = if (c.isNull(10)) 0 else c.getInt(10)
        val tvgName = c.getString(11)
        val tvgShiftMin = if (c.isNull(12)) 0 else c.getInt(12)

        out.add(
          mapOf(
            "channelId" to channelId,
            "source" to source,
            "addedAtMs" to addedAt,
            "name" to name,
            "logoUrl" to logoUrl,
            "groupTitle" to groupTitle,
            "categories" to categories,
            "playlistId" to playlistId,
            "tvgId" to tvgId,
            "channelNumber" to channelNumber,
            "sortOrder" to sortOrder,
            "tvgName" to tvgName,
            "tvgShiftMin" to tvgShiftMin
          )
        )
      }
    }
    return out
  }

  fun setFavorite(channelId: String, isFavorite: Boolean, source: String = "iptv"): Boolean {
    val db = writableDatabase
    return if (isFavorite) {
      val cv = ContentValues(3).apply {
        put("channel_id", channelId)
        put("source", source)
        put("added_at_ms", clockMs())
      }
      db.insertWithOnConflict("favorites", null, cv, SQLiteDatabase.CONFLICT_REPLACE) >= 0
    } else {
      db.delete("favorites", "channel_id = ?", arrayOf(channelId)) > 0
    }
  }

  fun isFavorite(channelId: String): Boolean =
    readableDatabase.rawQuery(
      "SELECT 1 FROM favorites WHERE channel_id = ?",
      arrayOf(channelId)
    ).use { c -> c.moveToFirst() }

  // --- Recently Watched ---

  fun getRecentlyWatched(limit: Int = 10): List<Map<String, Any?>> {
    val safeLimit = limit.coerceIn(1, 10)
    val sql = """
      SELECT r.channel_id, r.source, r.last_watched_ms, r.name_snapshot, r.logo_snapshot,
             c.group_title, c.categories_norm, c.playlist_id, c.tvg_id, c.channel_number, c.sort_order
      FROM recently_watched r
      LEFT JOIN channels c ON c.id = r.channel_id
      ORDER BY r.last_watched_ms DESC
      LIMIT ?
    """.trimIndent()

    val out = ArrayList<Map<String, Any?>>(safeLimit)
    readableDatabase.rawQuery(sql, arrayOf(safeLimit.toString())).use { c ->
      while (c.moveToNext()) {
        val channelId = c.getString(0)
        val source = c.getString(1)
        val lastWatched = c.getLong(2)
        val name = c.getString(3)
        val logoUrl = c.getString(4)
        val groupTitle = c.getString(5) ?: "Recent"
        val categories = c.getString(6)?.split(";")?.filter { it.isNotEmpty() } ?: listOf("recent")
        val playlistId = c.getString(7) ?: ""
        val tvgId = c.getString(8)
        val channelNumber = if (c.isNull(9)) null else c.getInt(9)
        val sortOrder = if (c.isNull(10)) 0 else c.getInt(10)

        out.add(
          mapOf(
            "channelId" to channelId,
            "source" to source,
            "lastWatchedMs" to lastWatched,
            "name" to name,
            "logoUrl" to logoUrl,
            "groupTitle" to groupTitle,
            "categories" to categories,
            "playlistId" to playlistId,
            "tvgId" to tvgId,
            "channelNumber" to channelNumber,
            "sortOrder" to sortOrder
          )
        )
      }
    }
    return out
  }

  fun recordRecentlyWatched(
    channelId: String,
    source: String = "iptv",
    name: String,
    logo: String? = null
  ): Boolean {
    val cv = ContentValues(5).apply {
      put("channel_id", channelId)
      put("source", source)
      put("last_watched_ms", clockMs())
      put("name_snapshot", name)
      put("logo_snapshot", logo)
    }
    return writableDatabase.insertWithOnConflict(
      "recently_watched",
      null,
      cv,
      SQLiteDatabase.CONFLICT_REPLACE
    ) >= 0
  }

  fun clearRecentlyWatched(): Boolean {
    val db = writableDatabase
    val count = db.delete("recently_watched", null, null)
    return count >= 0
  }

  // --- Custom Groups ---

  fun getCustomGroups(): List<Map<String, Any?>> {
    val db = readableDatabase
    val groups = ArrayList<Map<String, Any?>>()
    db.rawQuery(
      "SELECT id, name, sort_order, created_at_ms FROM custom_groups ORDER BY sort_order ASC, name ASC",
      null
    ).use { c ->
      while (c.moveToNext()) {
        val groupId = c.getString(0)
        val channelIds = ArrayList<String>()
        db.rawQuery(
          "SELECT channel_id FROM custom_group_items WHERE group_id = ? ORDER BY sort_order ASC",
          arrayOf(groupId)
        ).use { ic ->
          while (ic.moveToNext()) {
            channelIds.add(ic.getString(0))
          }
        }
        groups.add(
          mapOf(
            "id" to groupId,
            "name" to c.getString(1),
            "sortOrder" to c.getInt(2),
            "createdAtMs" to c.getLong(3),
            "channelIds" to channelIds
          )
        )
      }
    }
    return groups
  }

  fun createCustomGroup(id: String, name: String): Map<String, Any?> {
    val now = clockMs()
    val maxOrder = readableDatabase.rawQuery(
      "SELECT MAX(sort_order) FROM custom_groups",
      null
    ).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }

    val cv = ContentValues(4).apply {
      put("id", id)
      put("name", name)
      put("sort_order", maxOrder + 1)
      put("created_at_ms", now)
    }
    writableDatabase.insertWithOnConflict("custom_groups", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    return mapOf(
      "id" to id,
      "name" to name,
      "sortOrder" to maxOrder + 1,
      "createdAtMs" to now,
      "channelIds" to emptyList<String>()
    )
  }

  fun renameCustomGroup(id: String, name: String): Boolean {
    val cv = ContentValues(1).apply { put("name", name) }
    return writableDatabase.update("custom_groups", cv, "id = ?", arrayOf(id)) > 0
  }

  fun deleteCustomGroup(id: String): Boolean =
    writableDatabase.delete("custom_groups", "id = ?", arrayOf(id)) > 0

  fun addChannelToCustomGroup(groupId: String, channelId: String): Boolean {
    val db = writableDatabase
    val maxOrder = db.rawQuery(
      "SELECT MAX(sort_order) FROM custom_group_items WHERE group_id = ?",
      arrayOf(groupId)
    ).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }

    val cv = ContentValues(3).apply {
      put("group_id", groupId)
      put("channel_id", channelId)
      put("sort_order", maxOrder + 1)
    }
    return db.insertWithOnConflict("custom_group_items", null, cv, SQLiteDatabase.CONFLICT_REPLACE) >= 0
  }

  fun removeChannelFromCustomGroup(groupId: String, channelId: String): Boolean =
    writableDatabase.delete(
      "custom_group_items",
      "group_id = ? AND channel_id = ?",
      arrayOf(groupId, channelId)
    ) > 0

  // --- Pruning, Memory Trim & Diagnostics ---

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

  fun execPragmaQuery(sql: String): Long = execPragmaQuery(writableDatabase, sql)

  fun getDatabaseSize(): Long {
    if (!dbFile.exists()) return 0L
    var size = dbFile.length()
    val wal = File(dbFile.path + "-wal")
    if (wal.exists()) size += wal.length()
    val shm = File(dbFile.path + "-shm")
    if (shm.exists()) size += shm.length()
    return size
  }

  fun vacuumAndCheckpointCache() {
    val db = writableDatabase
    // 1. Clear staging channels
    try {
      db.delete("channels_staging", null, null)
    } catch (e: Exception) {
      Log.w(TAG, "Failed to clear channels_staging: ${e.message}")
    }

    // 2. Monotonic freelist drain loop
    var prevFreelist = execPragmaQuery(db, "PRAGMA freelist_count")
    var chunks = 0
    while (prevFreelist > 0L && chunks < 64) {
      execPragmaQuery(db, "PRAGMA incremental_vacuum(512)")
      chunks++
      val nextFreelist = execPragmaQuery(db, "PRAGMA freelist_count")
      // Monotonic guard: if freelist didn't strictly decrease, stop immediately
      if (nextFreelist >= prevFreelist || nextFreelist <= 0L) {
        break
      }
      prevFreelist = nextFreelist
    }

    // 3. Truncate checkpoint to reset WAL size
    execPragmaQuery(db, "PRAGMA wal_checkpoint(TRUNCATE)")
  }

  fun pruneAndEnforceSizeCap(hardCapBytes: Long = DEFAULT_HARD_CAP_BYTES): Int {
    if (hardCapBytes <= 0L) {
      Log.w(TAG, "pruneAndEnforceSizeCap called with non-positive hardCapBytes=$hardCapBytes; returning 0")
      return 0
    }
    val db = writableDatabase
    var deleted = 0

    if (getDatabaseSize() > hardCapBytes) {
      // Find oldest accessed playlists to delete
      val candidateIds = ArrayList<String>()
      db.rawQuery(
        "SELECT id FROM playlists ORDER BY last_accessed_ms ASC",
        null
      ).use { c ->
        while (c.moveToNext()) {
          candidateIds.add(c.getString(0))
        }
      }

      for (plId in candidateIds) {
        if (getDatabaseSize() <= hardCapBytes) break
        if (deletePlaylist(plId)) {
          deleted++
          vacuumAndCheckpointCache()
        }
        if (getDatabaseSize() <= hardCapBytes) break
      }
    }

    vacuumAndCheckpointCache()
    return deleted
  }

  // --- EPG Sources & Overrides (v2) ---

  fun upsertEpgSource(
    id: String,
    name: String,
    urlEnc: ByteArray,
    urlDisplay: String,
    origin: String,
    playlistId: String? = null,
    allowLan: Boolean = false,
    priority: Int = 100,
    enabled: Boolean = true,
    etag: String? = null,
    lastModified: String? = null,
    lastSyncedMs: Long = 0L,
    consecutiveFailures: Int = 0,
    nextRetryAfterMs: Long = 0L,
    status: String = "idle",
    lastErrorCode: String? = null,
    matchedChannels: Int = 0,
    programCount: Int = 0,
    preserveUserSettings: Boolean = false
  ) {
    val db = writableDatabase
    db.beginTransaction()
    try {
      val cv = ContentValues().apply {
        put("name", name)
        put("url_enc", urlEnc)
        put("url_display", urlDisplay)
        put("origin", origin)
        put("playlist_id", playlistId)
        put("etag", etag)
        put("last_modified", lastModified)
        put("last_synced_ms", lastSyncedMs)
        put("consecutive_failures", consecutiveFailures)
        put("next_retry_after_ms", nextRetryAfterMs)
        put("status", status)
        put("last_error_code", lastErrorCode)
        put("matched_channels", matchedChannels)
        put("program_count", programCount)
      }
      if (!preserveUserSettings) {
        cv.put("allow_lan", if (allowLan) 1 else 0)
        cv.put("priority", priority)
        cv.put("enabled", if (enabled) 1 else 0)
      }
      val updated = db.update("epg_sources", cv, "id = ?", arrayOf(id))
      if (updated == 0) {
        cv.put("id", id)
        cv.put("allow_lan", if (allowLan) 1 else 0)
        cv.put("priority", priority)
        cv.put("enabled", if (enabled) 1 else 0)
        db.insert("epg_sources", null, cv)
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  fun getEpgSources(): List<Map<String, Any?>> {
    val list = ArrayList<Map<String, Any?>>()
    readableDatabase.rawQuery(
      """
      SELECT id, name, url_display, origin, playlist_id, allow_lan, priority, enabled,
             etag, last_modified, last_synced_ms, consecutive_failures, next_retry_after_ms,
             status, last_error_code, matched_channels, program_count
      FROM epg_sources
      ORDER BY priority ASC, id ASC
      """.trimIndent(),
      null
    ).use { c ->
      while (c.moveToNext()) {
        list.add(cursorToEpgSourceMap(c))
      }
    }
    return list
  }

  fun getEpgSource(id: String): Map<String, Any?>? {
    readableDatabase.rawQuery(
      """
      SELECT id, name, url_display, origin, playlist_id, allow_lan, priority, enabled,
             etag, last_modified, last_synced_ms, consecutive_failures, next_retry_after_ms,
             status, last_error_code, matched_channels, program_count
      FROM epg_sources WHERE id = ?
      """.trimIndent(),
      arrayOf(id)
    ).use { c ->
      if (c.moveToFirst()) return cursorToEpgSourceMap(c)
    }
    return null
  }

  fun getEpgSourceEncryptedUrl(id: String): ByteArray? {
    readableDatabase.rawQuery("SELECT url_enc FROM epg_sources WHERE id = ?", arrayOf(id)).use { c ->
      if (c.moveToFirst()) return c.getBlob(0)
    }
    return null
  }

  fun deleteEpgSource(id: String): Boolean {
    return writableDatabase.delete("epg_sources", "id = ?", arrayOf(id)) > 0
  }

  fun setEpgSourceEnabled(id: String, enabled: Boolean): Boolean {
    val cv = ContentValues(1).apply { put("enabled", if (enabled) 1 else 0) }
    return writableDatabase.update("epg_sources", cv, "id = ?", arrayOf(id)) > 0
  }

  fun setEpgSourcePriority(id: String, priority: Int): Boolean {
    val cv = ContentValues(1).apply { put("priority", priority) }
    return writableDatabase.update("epg_sources", cv, "id = ?", arrayOf(id)) > 0
  }

  fun getEpgSourceCount(): Int {
    return readableDatabase.rawQuery("SELECT COUNT(*) FROM epg_sources", null).use { c ->
      if (c.moveToFirst()) c.getInt(0) else 0
    }
  }

  fun getEpgSourcesForPlaylist(playlistId: String): List<Map<String, Any?>> {
    val list = ArrayList<Map<String, Any?>>()
    readableDatabase.rawQuery(
      """
      SELECT id, name, url_display, origin, playlist_id, allow_lan, priority, enabled,
             etag, last_modified, last_synced_ms, consecutive_failures, next_retry_after_ms,
             status, last_error_code, matched_channels, program_count
      FROM epg_sources WHERE playlist_id = ?
      ORDER BY priority ASC, id ASC
      """.trimIndent(),
      arrayOf(playlistId)
    ).use { c ->
      while (c.moveToNext()) {
        list.add(cursorToEpgSourceMap(c))
      }
    }
    return list
  }

  fun updateEpgSourceSyncStatus(
    id: String,
    status: String,
    etag: String? = null,
    lastModified: String? = null,
    consecutiveFailures: Int = 0,
    nextRetryAfterMs: Long = 0L,
    lastErrorCode: String? = null,
    matchedChannels: Int = 0,
    programCount: Int = 0,
    lastSyncedMs: Long = clockMs()
  ): Boolean {
    val cv = ContentValues().apply {
      put("status", status)
      put("etag", etag)
      put("last_modified", lastModified)
      put("consecutive_failures", consecutiveFailures)
      put("next_retry_after_ms", nextRetryAfterMs)
      put("last_error_code", lastErrorCode)
      put("matched_channels", matchedChannels)
      put("program_count", programCount)
      put("last_synced_ms", lastSyncedMs)
    }
    return writableDatabase.update("epg_sources", cv, "id = ?", arrayOf(id)) > 0
  }

  fun resetEpgSourceQuarantine(id: String): Boolean {
    val cv = ContentValues().apply {
      put("consecutive_failures", 0)
      put("next_retry_after_ms", 0L)
      put("status", "idle")
      putNull("last_error_code")
    }
    return writableDatabase.update("epg_sources", cv, "id = ?", arrayOf(id)) > 0
  }

  /**
   * Clears HTTP conditional validators only, preserving sync status, failure counters,
   * quarantine backoff, and last-synced metrics.
   */
  fun clearEpgSourceValidators(id: String): Boolean {
    val cv = ContentValues(2).apply {
      putNull("etag")
      putNull("last_modified")
    }
    return writableDatabase.update("epg_sources", cv, "id = ?", arrayOf(id)) > 0
  }

  fun setChannelEpgOverride(
    channelId: String,
    sourceId: String,
    xmltvId: String,
    timeShiftMin: Int = 0,
    updatedAtMs: Long = clockMs()
  ): Boolean {
    val db = writableDatabase
    db.beginTransaction()
    try {
      val cv = ContentValues(4).apply {
        put("source_id", sourceId)
        put("xmltv_id", xmltvId)
        put("time_shift_min", timeShiftMin)
        put("updated_at_ms", updatedAtMs)
      }
      val updated = db.update("channel_epg_overrides", cv, "channel_id = ?", arrayOf(channelId))
      if (updated == 0) {
        cv.put("channel_id", channelId)
        db.insert("channel_epg_overrides", null, cv)
      }
      db.setTransactionSuccessful()
      return true
    } finally {
      db.endTransaction()
    }
  }

  fun getChannelEpgOverride(channelId: String): Map<String, Any?>? {
    readableDatabase.rawQuery(
      "SELECT channel_id, source_id, xmltv_id, time_shift_min, updated_at_ms FROM channel_epg_overrides WHERE channel_id = ?",
      arrayOf(channelId)
    ).use { c ->
      if (c.moveToFirst()) {
        return mapOf(
          "channelId" to c.getString(0),
          "sourceId" to c.getString(1),
          "xmltvId" to c.getString(2),
          "timeShiftMin" to c.getInt(3),
          "updatedAtMs" to c.getLong(4)
        )
      }
    }
    return null
  }

  fun getChannelEpgOverrides(): List<Map<String, Any?>> {
    val list = ArrayList<Map<String, Any?>>()
    readableDatabase.rawQuery(
      "SELECT channel_id, source_id, xmltv_id, time_shift_min, updated_at_ms FROM channel_epg_overrides ORDER BY updated_at_ms DESC",
      null
    ).use { c ->
      while (c.moveToNext()) {
        list.add(
          mapOf(
            "channelId" to c.getString(0),
            "sourceId" to c.getString(1),
            "xmltvId" to c.getString(2),
            "timeShiftMin" to c.getInt(3),
            "updatedAtMs" to c.getLong(4)
          )
        )
      }
    }
    return list
  }

  fun clearChannelEpgOverride(channelId: String): Boolean {
    return writableDatabase.delete("channel_epg_overrides", "channel_id = ?", arrayOf(channelId)) > 0
  }

  fun getCatalogChannelsForEpg(): List<CatalogChannelInput> {
    val list = ArrayList<CatalogChannelInput>()
    readableDatabase.rawQuery(
      "SELECT id, name, tvg_id, tvg_name, tvg_shift_min FROM channels",
      null
    ).use { cursor ->
      while (cursor.moveToNext()) {
        list.add(
          CatalogChannelInput(
            id = cursor.getString(0),
            name = cursor.getString(1),
            tvgId = if (cursor.isNull(2)) null else cursor.getString(2),
            tvgName = if (cursor.isNull(3)) null else cursor.getString(3),
            tvgShiftMin = if (cursor.isNull(4)) 0 else cursor.getInt(4)
          )
        )
      }
    }
    return list
  }

  private fun cursorToEpgSourceMap(c: android.database.Cursor): Map<String, Any?> {
    return mapOf(
      "id" to c.getString(0),
      "name" to c.getString(1),
      "urlDisplay" to c.getString(2),
      "origin" to c.getString(3),
      "playlistId" to c.getString(4),
      "allowLan" to (c.getInt(5) == 1),
      "priority" to c.getInt(6),
      "enabled" to (c.getInt(7) == 1),
      "etag" to c.getString(8),
      "lastModified" to c.getString(9),
      "lastSyncedMs" to c.getLong(10),
      "consecutiveFailures" to c.getInt(11),
      "nextRetryAfterMs" to c.getLong(12),
      "status" to c.getString(13),
      "lastErrorCode" to c.getString(14),
      "matchedChannels" to c.getInt(15),
      "programCount" to c.getInt(16)
    )
  }

  fun recreateCorruptedDatabase() {
    ftsMode = null
    try {
      close()
    } catch (_: Throwable) {}
    try {
      if (dbFile.exists()) dbFile.delete()
      val wal = File(dbFile.path + "-wal")
      if (wal.exists()) wal.delete()
      val shm = File(dbFile.path + "-shm")
      if (shm.exists()) shm.delete()
    } catch (e: Exception) {
      Log.e(TAG, "Failed to clean up corrupted database files", e)
    }
    writableDatabase // Triggers onCreate cleanly
  }

  companion object {
    private const val TAG = "CatalogCacheDb"
    const val DB_NAME = "doggytv_catalog.db"
    const val DB_VERSION = 2
    const val AUTO_VACUUM_INCREMENTAL = 2
    const val MAX_PAGE_LIMIT = 120
    const val DEFAULT_HARD_CAP_BYTES = 15L * 1024L * 1024L // 15 MB for Low-RAM
  }
}
