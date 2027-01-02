package com.ashuchan.tvmemory

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File

@RunWith(RobolectricTestRunner::class)
class CatalogCacheDbTest {

  private lateinit var context: Context
  private lateinit var db: CatalogCacheDb
  private lateinit var vault: CatalogUrlVault

  @Before
  fun setUp() {
    context = ApplicationProvider.getApplicationContext()
    val testDbFile = File(context.cacheDir, "test_catalog_${System.currentTimeMillis()}.db")
    db = CatalogCacheDb(context, testDbFile)
    vault = CatalogUrlVault(InMemoryCatalogCryptoBackend(isFallbackMemoryOnly = false))
  }

  @After
  fun tearDown() {
    db.close()
    if (db.dbFile.exists()) db.dbFile.delete()
  }

  @Test
  fun testAutoVacuumModeIsIncremental() {
    val mode = db.queryAutoVacuumMode()
    assertEquals(CatalogCacheDb.AUTO_VACUUM_INCREMENTAL, mode)
  }

  @Test
  fun testPlaylistLifecycleAndCascade() {
    val plId = "pl-test-1"
    val encUrl = vault.encryptPlaylistUrl("https://example.com/playlist.m3u", plId)

    db.upsertPlaylist(plId, "My Playlist", encUrl, "etag-123", 5)

    val pl = db.getPlaylist(plId)
    assertNotNull(pl)
    assertEquals("My Playlist", pl!!["name"])
    assertEquals("etag-123", pl["etag"])
    assertEquals(5, pl["channelCount"])

    val allPl = db.getPlaylists()
    assertEquals(1, allPl.size)

    val storedEncUrl = db.getPlaylistEncryptedUrl(plId)
    assertNotNull(storedEncUrl)
    assertEquals("https://example.com/playlist.m3u", vault.decryptPlaylistUrl(storedEncUrl, plId))

    // Insert channels and verify cascade delete
    val channels = listOf(
      ParsedChannel("ch-1", "Channel 1", "channel 1", "General", "general", null, "https://ex.com/1", null, null, 0)
    )
    db.insertStagingChannels(plId, channels, vault)
    db.swapStagingChannels(plId, "etag-123", minChannels = 1)

    val pagedBefore = db.getChannelsPaged(playlistId = plId)
    assertEquals(1, (pagedBefore["channels"] as List<*>).size)

    assertTrue(db.deletePlaylist(plId))
    assertNull(db.getPlaylist(plId))

    val pagedAfter = db.getChannelsPaged(playlistId = plId)
    assertEquals(0, (pagedAfter["channels"] as List<*>).size)
  }

  @Test
  fun testStagingChannelsAndAtomicSwap() {
    val plId = "pl-swap-1"
    val encUrl = vault.encryptPlaylistUrl("https://example.com/swap.m3u", plId)
    db.upsertPlaylist(plId, "Swap Playlist", encUrl)

    val channels = (1..5).map { i ->
      ParsedChannel(
        id = "ch-$i",
        name = "Channel $i",
        nameNorm = "channel $i",
        groupTitle = if (i % 2 == 0) "Sports" else "News",
        categoriesNorm = if (i % 2 == 0) "sports" else "news",
        logoUrl = "https://example.com/logo$i.png",
        streamUrl = "https://example.com/stream$i.m3u8",
        tvgId = "tvg-$i",
        channelNumber = 100 + i,
        sortOrder = i
      )
    }

    db.insertStagingChannels(plId, channels, vault)

    // Verify swap with insufficient channels fails if minChannels > count
    assertFalse(db.swapStagingChannels(plId, "etag-fail", minChannels = 10))

    // Re-insert and swap successfully
    db.insertStagingChannels(plId, channels, vault)
    assertTrue(db.swapStagingChannels(plId, "etag-ok", minChannels = 1))

    val playlist = db.getPlaylist(plId)
    assertNotNull(playlist)
    assertEquals(5, playlist!!["channelCount"])
    assertEquals("etag-ok", playlist["etag"])

    // Test on-demand stream URL decryption
    val streamUrl = db.getDecryptedStreamUrl("ch-1", vault)
    assertEquals("https://example.com/stream1.m3u8", streamUrl)
  }

  @Test
  fun testKeysetCursorPaginationAndLimitClamp() {
    val plId = "pl-page-1"
    db.upsertPlaylist(plId, "Paged Playlist", vault.encryptPlaylistUrl("https://ex.com/p.m3u", plId))

    val channels = (1..150).map { i ->
      ParsedChannel(
        id = "ch-%03d".format(i),
        name = "Channel $i",
        nameNorm = "channel $i",
        groupTitle = if (i <= 50) "Sports" else "Entertainment",
        categoriesNorm = if (i <= 50) "sports" else "entertainment",
        logoUrl = null,
        streamUrl = "https://example.com/stream$i.m3u8",
        tvgId = null,
        channelNumber = i,
        sortOrder = i
      )
    }
    db.insertStagingChannels(plId, channels, vault)
    db.swapStagingChannels(plId, "etag", 1)

    // Test limit clamping: requesting 500 must clamp to MAX_PAGE_LIMIT (120)
    val pageClamped = db.getChannelsPaged(playlistId = plId, limit = 500)
    val clampedList = pageClamped["channels"] as List<*>
    assertEquals(120, clampedList.size)
    assertTrue(pageClamped["hasMore"] as Boolean)
    assertNotNull(pageClamped["nextCursor"])

    // Test negative limit clamps to 1
    val pageMin = db.getChannelsPaged(playlistId = plId, limit = -5)
    assertEquals(1, (pageMin["channels"] as List<*>).size)

    // Test Keyset seek across pages of 50
    val page1 = db.getChannelsPaged(playlistId = plId, limit = 50)
    val list1 = page1["channels"] as List<Map<String, Any?>>
    assertEquals(50, list1.size)
    assertEquals("ch-001", list1[0]["id"])
    assertEquals("ch-050", list1[49]["id"])
    assertTrue(page1["hasMore"] as Boolean)

    val cursor = page1["nextCursor"] as String
    val cursorParts = cursor.split(":")
    val nextSortOrder = cursorParts[0].toInt()
    val nextId = cursorParts[1]

    val page2 = db.getChannelsPaged(
      playlistId = plId,
      cursorSortOrder = nextSortOrder,
      cursorId = nextId,
      limit = 50
    )
    val list2 = page2["channels"] as List<Map<String, Any?>>
    assertEquals(50, list2.size)
    assertEquals("ch-051", list2[0]["id"])
    assertEquals("ch-100", list2[49]["id"])

    // Test category filter
    val sportsPage = db.getChannelsPaged(playlistId = plId, category = "sports", limit = 100)
    val sportsList = sportsPage["channels"] as List<Map<String, Any?>>
    assertEquals(50, sportsList.size)
    assertEquals(50, sportsPage["totalCount"])

    // Partial keyset cursor does not crash and behaves safely
    val partialCursorPage = db.getChannelsPaged(playlistId = plId, cursorSortOrder = 10, cursorId = null, limit = 10)
    assertEquals(10, (partialCursorPage["channels"] as List<*>).size)
    assertEquals(150, partialCursorPage["totalCount"])
  }

  @Test
  fun testFts5Search() {
    val plId = "pl-fts-1"
    db.upsertPlaylist(plId, "FTS Playlist", vault.encryptPlaylistUrl("https://ex.com/f.m3u", plId))

    val channels = listOf(
      ParsedChannel("ch-1", "Star Sports 1 HD", "star sports 1 hd", "Sports", "sports", null, "https://ex.com/1", null, null, 1),
      ParsedChannel("ch-2", "Star Sports 2", "star sports 2", "Sports", "sports", null, "https://ex.com/2", null, null, 2),
      ParsedChannel("ch-3", "BBC World News", "bbc world news", "News", "news", null, "https://ex.com/3", null, null, 3),
      ParsedChannel("ch-4", "Sony Sports Ten", "sony sports ten", "Sports", "sports", null, "https://ex.com/4", null, null, 4)
    )
    db.insertStagingChannels(plId, channels, vault)
    db.swapStagingChannels(plId, "etag", 1)

    // Search query with prefix matching
    val results = db.searchChannels("star")
    assertEquals(2, results.size)
    assertTrue((results[0]["name"] as String).contains("Star"))

    // Search query with punctuation
    val punctResults = db.searchChannels("Sports: (HD)")
    assertTrue(punctResults.isNotEmpty())
    assertEquals("ch-1", punctResults[0]["id"]) // Star Sports 1 HD has "sports" and "hd"

    // Search query with blank / invalid input returns empty
    assertTrue(db.searchChannels("").isEmpty())
    assertTrue(db.searchChannels(":::---***").isEmpty())
  }

  @Test
  fun testFavoritesLifecycle() {
    assertFalse(db.isFavorite("ch-fav-1"))
    assertTrue(db.setFavorite("ch-fav-1", true, "iptv"))
    assertTrue(db.isFavorite("ch-fav-1"))

    val favs = db.getFavorites()
    assertEquals(1, favs.size)
    assertEquals("ch-fav-1", favs[0]["channelId"])
    assertEquals("iptv", favs[0]["source"])

    assertTrue(db.setFavorite("ch-fav-1", false))
    assertFalse(db.isFavorite("ch-fav-1"))
    assertEquals(0, db.getFavorites().size)
  }

  @Test
  fun testRecentlyWatchedCapTrigger() {
    // Insert 15 items sequentially
    for (i in 1..15) {
      db.recordRecentlyWatched(
        channelId = "ch-recent-$i",
        source = "iptv",
        name = "Recent Channel $i",
        logo = null
      )
      Thread.sleep(2) // ensure distinct timestamps
    }

    // Trigger must have capped the table to exactly 10 rows!
    val recents = db.getRecentlyWatched(limit = 10)
    assertEquals(10, recents.size)

    // Most recent is item 15, oldest in top 10 is item 6
    assertEquals("ch-recent-15", recents[0]["channelId"])
    assertEquals("ch-recent-6", recents[9]["channelId"])

    // Updating an existing recent item (re-watching item 7)
    db.recordRecentlyWatched(
      channelId = "ch-recent-7",
      source = "iptv",
      name = "Recent Channel 7 Updated",
      logo = null
    )

    val updatedRecents = db.getRecentlyWatched(limit = 10)
    assertEquals(10, updatedRecents.size)
    assertEquals("ch-recent-7", updatedRecents[0]["channelId"])

    // Clear recently watched
    assertTrue(db.clearRecentlyWatched())
    assertEquals(0, db.getRecentlyWatched().size)
  }

  @Test
  fun testCustomGroupsLifecycle() {
    val group = db.createCustomGroup("grp-1", "My Group")
    assertEquals("grp-1", group["id"])
    assertEquals("My Group", group["name"])

    assertTrue(db.renameCustomGroup("grp-1", "Renamed Group"))
    assertTrue(db.addChannelToCustomGroup("grp-1", "ch-101"))
    assertTrue(db.addChannelToCustomGroup("grp-1", "ch-102"))

    val groups = db.getCustomGroups()
    assertEquals(1, groups.size)
    assertEquals("Renamed Group", groups[0]["name"])
    val channels = groups[0]["channelIds"] as List<*>
    assertEquals(2, channels.size)
    assertTrue(channels.contains("ch-101"))

    assertTrue(db.removeChannelFromCustomGroup("grp-1", "ch-101"))
    val afterRemove = db.getCustomGroups()
    assertEquals(1, (afterRemove[0]["channelIds"] as List<*>).size)

    assertTrue(db.deleteCustomGroup("grp-1"))
    assertEquals(0, db.getCustomGroups().size)
  }

  @Test
  fun testPruneAndEnforceSizeCap() {
    db.upsertPlaylist("pl-prune-1", "Playlist 1", vault.encryptPlaylistUrl("https://ex.com/1", "pl-prune-1"))
    db.upsertPlaylist("pl-prune-2", "Playlist 2", vault.encryptPlaylistUrl("https://ex.com/2", "pl-prune-2"))

    val size = db.getDatabaseSize()
    assertTrue(size >= 0L)

    // With a generous cap, no playlists are pruned
    val deletedNone = db.pruneAndEnforceSizeCap(hardCapBytes = Long.MAX_VALUE)
    assertEquals(0, deletedNone)
    assertEquals(2, db.getPlaylists().size)

    // With non-positive cap (0L or negative), it rejects and preserves playlists
    val deletedZero = db.pruneAndEnforceSizeCap(hardCapBytes = 0L)
    assertEquals(0, deletedZero)
    assertEquals(2, db.getPlaylists().size)

    val deletedNegative = db.pruneAndEnforceSizeCap(hardCapBytes = -100L)
    assertEquals(0, deletedNegative)
    assertEquals(2, db.getPlaylists().size)

    // With small positive cap (1 byte), it prunes oldest playlists to trim
    val deleted = db.pruneAndEnforceSizeCap(hardCapBytes = 1L)
    assertTrue(deleted > 0)
    assertTrue(db.getPlaylists().size < 2)
  }

  @Test
  fun testUpsertPlaylistPreservesChannelsAcrossUpdates() {
    val plId = "pl-non-cascade"
    db.upsertPlaylist(plId, "Original Name", vault.encryptPlaylistUrl("https://ex.com/pl.m3u", plId))

    val channels = listOf(
      ParsedChannel("ch-persist-1", "Channel 1", "ch 1", "News", "news", null, "https://ex.com/1", null, null, 1),
      ParsedChannel("ch-persist-2", "Channel 2", "ch 2", "Sports", "sports", null, "https://ex.com/2", null, null, 2)
    )
    db.insertStagingChannels(plId, channels, vault)
    val swapped = db.swapStagingChannels(plId, "etag-1", 2)
    assertTrue(swapped)

    // Verify channels are present
    val pageBefore = db.getChannelsPaged(playlistId = plId)
    assertEquals(2, (pageBefore["channels"] as List<*>).size)

    // Call upsertPlaylist again with updated name/etag (simulating 304 or metadata refresh)
    db.upsertPlaylist(plId, "Updated Name", vault.encryptPlaylistUrl("https://ex.com/pl.m3u", plId), "etag-2", 2)

    // Channels MUST remain completely intact (no ON DELETE CASCADE wipe)
    val pageAfter = db.getChannelsPaged(playlistId = plId)
    assertEquals(2, (pageAfter["channels"] as List<*>).size)
    val pl = db.getPlaylist(plId)
    assertNotNull(pl)
    assertEquals("Updated Name", pl!!["name"])
    assertEquals("etag-2", pl["etag"])
  }

  @Test
  fun testVacuumAndCheckpointCachePreservesDurableData() {
    val plId = "pl-vacuum-test"
    db.upsertPlaylist(plId, "Vacuum Test", vault.encryptPlaylistUrl("https://ex.com/v.m3u", plId))

    val channels = listOf(
      ParsedChannel("ch-v-1", "V1", "v1", "News", "news", null, "https://ex.com/v1", null, null, 1)
    )
    db.insertStagingChannels(plId, channels, vault)
    db.swapStagingChannels(plId, "etag-v", 1)

    // Insert extra staging data that should be cleared by vacuumAndCheckpointCache
    db.insertStagingChannels(plId, listOf(
      ParsedChannel("ch-stage-temp", "Temp", "temp", "Temp", "temp", null, "https://ex.com/t", null, null, 99)
    ), vault)

    // Run vacuumAndCheckpointCache
    db.vacuumAndCheckpointCache()

    // Durable channel and playlist remain
    val pl = db.getPlaylist(plId)
    assertNotNull(pl)
    val page = db.getChannelsPaged(playlistId = plId)
    assertEquals(1, (page["channels"] as List<*>).size)
  }

  @Test
  fun testDatabaseSizeIncludesWalAndShm() {
    db.writableDatabase
    val baseSize = db.getDatabaseSize()
    assertTrue(baseSize > 0L)

    // Create a mock wal file next to db
    val walFile = File(db.dbFile.path + "-wal")
    val initialWalSize = if (walFile.exists()) walFile.length() else 0L
    walFile.writeBytes(ByteArray(2048) { 0x5A })

    val sizeWithWal = db.getDatabaseSize()
    assertTrue(sizeWithWal >= baseSize + 2048 - initialWalSize)

    if (walFile.exists()) walFile.delete()
  }

  @Test
  fun testMultiCategoryFiltering() {
    val plId = "pl-multicat"
    db.upsertPlaylist(plId, "MultiCat", vault.encryptPlaylistUrl("https://ex.com", plId))

    val channels = listOf(
      ParsedChannel("ch-multi-1", "Channel 1", "channel 1", "Sports", "sports;hd;live", null, "https://ex.com/1", null, null, 1),
      ParsedChannel("ch-multi-2", "Channel 2", "channel 2", "News", "news;live", null, "https://ex.com/2", null, null, 2),
      ParsedChannel("ch-multi-3", "Channel 3", "channel 3", "Movies", "movies;hd", null, "https://ex.com/3", null, null, 3)
    )
    db.insertStagingChannels(plId, channels, vault)
    db.swapStagingChannels(plId, "etag", 3)

    // Should match "sports" as prefix token
    val sports = db.getChannelsPaged(playlistId = plId, category = "sports")
    assertEquals(1, (sports["channels"] as List<*>).size)

    // Should match "live" as suffix and middle token
    val live = db.getChannelsPaged(playlistId = plId, category = "live")
    assertEquals(2, (live["channels"] as List<*>).size)

    // Should match "hd" as middle token and suffix token
    val hd = db.getChannelsPaged(playlistId = plId, category = "hd")
    assertEquals(2, (hd["channels"] as List<*>).size)
  }

  @Test
  fun testRecreateCorruptedDatabase() {
    db.upsertPlaylist("pl-corrupt", "Corrupt Test", vault.encryptPlaylistUrl("https://ex.com", "pl-corrupt"))
    assertEquals(1, db.getPlaylists().size)

    db.recreateCorruptedDatabase()
    // After recreation, tables are fresh and empty
    assertEquals(0, db.getPlaylists().size)
  }

  @Test
  fun testGetDecryptedStreamUrl() {
    val plId = "pl-dec-1"
    val encPl = vault.encryptPlaylistUrl("https://ex.com/pl.m3u", plId)
    db.upsertPlaylist(plId, "Dec Test", encPl)

    val rawUrl = "https://example.com/live/ch1.m3u8"
    val channel = ParsedChannel("ch-dec-1", "Dec Channel", "dec channel", "General", "general", null, rawUrl, null, null, 1)
    db.insertStagingChannels(plId, listOf(channel), vault)
    db.swapStagingChannels(plId, "etag", 1)

    val decrypted = db.getDecryptedStreamUrl("ch-dec-1", vault)
    assertEquals(rawUrl, decrypted)

    // Non-existent channel returns null
    assertNull(db.getDecryptedStreamUrl("non-existent-channel", vault))
  }

  @Test
  fun testCustomGroupItemsOrderingAndRemoval() {
    db.createCustomGroup("custom-grp-order", "Custom Ordering Group")
    db.addChannelToCustomGroup("custom-grp-order", "ch-order-1")
    db.addChannelToCustomGroup("custom-grp-order", "ch-order-2")
    db.addChannelToCustomGroup("custom-grp-order", "ch-order-3")

    val groups = db.getCustomGroups()
    val targetGroup = groups.firstOrNull { it["id"] == "custom-grp-order" }
    assertNotNull(targetGroup)
    val channelIds = targetGroup!!["channelIds"] as List<*>
    assertEquals(3, channelIds.size)
    assertEquals("ch-order-1", channelIds[0])
    assertEquals("ch-order-2", channelIds[1])
    assertEquals("ch-order-3", channelIds[2])

    assertTrue(db.removeChannelFromCustomGroup("custom-grp-order", "ch-order-2"))
    val afterRemoval = db.getCustomGroups().first { it["id"] == "custom-grp-order" }
    assertEquals(listOf("ch-order-1", "ch-order-3"), afterRemoval["channelIds"])
  }

  @Test
  fun testAutoVacuumMigrationOnOpen() {
    val legacyFile = File(context.cacheDir, "legacy_vacuum_test_${System.currentTimeMillis()}.db")
    val rawDb = android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(legacyFile, null)
    rawDb.execSQL("PRAGMA auto_vacuum = 0")
    rawDb.execSQL("CREATE TABLE test_tab (id INTEGER PRIMARY KEY, txt TEXT)")
    rawDb.close()

    val helper = CatalogCacheDb(context, legacyFile)
    assertEquals(CatalogCacheDb.AUTO_VACUUM_INCREMENTAL, helper.queryAutoVacuumMode())
    helper.close()
    if (legacyFile.exists()) legacyFile.delete()
  }

  @Test
  fun testGetChannelAndBatchResolutionAndCategories() {
    val plId = "pl-batch-test"
    db.upsertPlaylist(plId, "Batch Playlist", vault.encryptPlaylistUrl("https://ex.com/b.m3u", plId))

    val channels = listOf(
      ParsedChannel("ch-meta-1", "Channel One", "channel one", "Entertainment", "entertainment", "https://ex.com/logo1.png", "https://ex.com/1", "tvg-1", 101, 1),
      ParsedChannel("ch-meta-2", "Channel Two", "channel two", "News;Live", "news;live", null, "https://ex.com/2", null, null, 2),
      ParsedChannel("ch-meta-3", "Channel Three", "channel three", "Sports", "sports", null, "https://ex.com/3", null, null, 3)
    )
    db.insertStagingChannels(plId, channels, vault)
    db.swapStagingChannels(plId, "etag", 1)

    // Test getChannel single lookup
    val ch1 = db.getChannel("ch-meta-1")
    assertNotNull(ch1)
    assertEquals("ch-meta-1", ch1!!["id"])
    assertEquals("Channel One", ch1["name"])
    assertEquals("Entertainment", ch1["groupTitle"])
    assertEquals(listOf("entertainment"), ch1["categories"])
    assertEquals("https://ex.com/logo1.png", ch1["logoUrl"])
    assertEquals("tvg-1", ch1["tvgId"])
    assertEquals(101, ch1["channelNumber"])
    assertEquals(1, ch1["sortOrder"])

    assertNull(db.getChannel("non-existent-ch"))

    // Test getChannelsByIds batch lookup
    val batch = db.getChannelsByIds(listOf("ch-meta-1", "ch-meta-3", "unknown"))
    assertEquals(2, batch.size)
    assertEquals("ch-meta-1", batch[0]["id"])
    assertEquals("ch-meta-3", batch[1]["id"])
    assertEquals(emptyList<Map<String, Any?>>(), db.getChannelsByIds(emptyList()))

    // Test getCategories
    val categories = db.getCategories(plId)
    assertTrue(categories.contains("Entertainment"))
    assertTrue(categories.contains("News"))
    assertTrue(categories.contains("Sports"))
    assertTrue(categories.contains("live"))
  }

  @Test
  fun testV1ToV2MigrationPreservesUserData() {
    val legacyFile = File(context.cacheDir, "legacy_v1_migration_${System.currentTimeMillis()}.db")
    val rawDb = android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(legacyFile, null)
    rawDb.version = 1

    // Create v1 schema
    rawDb.execSQL("""
      CREATE TABLE playlists (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        url_enc BLOB NOT NULL,
        etag TEXT,
        channel_count INTEGER DEFAULT 0,
        last_synced_ms INTEGER NOT NULL,
        last_accessed_ms INTEGER NOT NULL
      )
    """.trimIndent())
    rawDb.execSQL("""
      CREATE TABLE channels (
        id TEXT PRIMARY KEY,
        playlist_id TEXT NOT NULL,
        name TEXT NOT NULL,
        name_norm TEXT NOT NULL,
        group_title TEXT NOT NULL,
        categories_norm TEXT NOT NULL,
        logo_url TEXT,
        stream_url_enc BLOB NOT NULL,
        tvg_id TEXT,
        channel_number INTEGER,
        sort_order INTEGER NOT NULL
      )
    """.trimIndent())
    rawDb.execSQL("""
      CREATE TABLE channels_staging (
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
        PRIMARY KEY (playlist_id, id)
      )
    """.trimIndent())
    rawDb.execSQL("""
      CREATE TABLE favorites (
        channel_id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        added_at_ms INTEGER NOT NULL
      )
    """.trimIndent())
    rawDb.execSQL("""
      CREATE TABLE custom_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL
      )
    """.trimIndent())
    rawDb.execSQL("""
      CREATE TABLE custom_group_items (
        group_id TEXT NOT NULL REFERENCES custom_groups(id) ON DELETE CASCADE,
        channel_id TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (group_id, channel_id)
      )
    """.trimIndent())

    // Populate user data
    rawDb.execSQL("INSERT INTO playlists (id, name, url_enc, last_synced_ms, last_accessed_ms) VALUES ('pl-1', 'Legacy Playlist', X'010203', 1000, 2000)")
    rawDb.execSQL("INSERT INTO channels (id, playlist_id, name, name_norm, group_title, categories_norm, stream_url_enc, sort_order) VALUES ('ch-1', 'pl-1', 'Channel 1', 'channel 1', 'News', 'news', X'0102', 1)")
    rawDb.execSQL("INSERT INTO favorites (channel_id, source, added_at_ms) VALUES ('ch-1', 'iptv', 3000)")
    rawDb.execSQL("INSERT INTO custom_groups (id, name, sort_order, created_at_ms) VALUES ('grp-1', 'My Group', 1, 4000)")
    rawDb.close()

    // Open with CatalogCacheDb (triggers onUpgrade from 1 to 2)
    val helper = CatalogCacheDb(context, legacyFile)
    assertEquals(2, helper.readableDatabase.version)

    // Verify existing data preserved
    val pl = helper.getPlaylist("pl-1")
    assertNotNull(pl)
    assertEquals("Legacy Playlist", pl!!["name"])

    val ch = helper.getChannel("ch-1")
    assertNotNull(ch)
    assertEquals("Channel 1", ch!!["name"])
    assertNull(ch["tvgName"]) // default NULL
    assertEquals(0, ch["tvgShiftMin"]) // default 0

    val favs = helper.getFavorites()
    assertEquals(1, favs.size)
    assertEquals("ch-1", favs[0]["channelId"])

    val groups = helper.getCustomGroups()
    assertEquals(1, groups.size)
    assertEquals("My Group", groups[0]["name"])

    // Verify new tables exist and are queryable
    val epgSources = helper.getEpgSourcesForPlaylist("pl-1")
    assertEquals(0, epgSources.size)

    helper.close()
    if (legacyFile.exists()) legacyFile.delete()
  }

  @Test
  fun testEpgSourcesAndOverridesCrud() {
    val plId = "pl-crud-epg"
    db.upsertPlaylist(plId, "EPG Playlist", vault.encryptPlaylistUrl("https://ex.com/p.m3u", plId))

    val epgEncrypted = vault.encryptEpgSourceUrl("https://epg.example.com/guide.xml", "src-1")

    // Insert EPG source
    db.upsertEpgSource(
      id = "src-1",
      name = "EPG Source 1",
      urlEnc = epgEncrypted,
      urlDisplay = "https://epg.example.com/guide.xml",
      origin = "playlist",
      playlistId = plId,
      enabled = true,
      priority = 10,
      allowLan = false
    )

    val sources = db.getEpgSourcesForPlaylist(plId)
    assertEquals(1, sources.size)
    val src = sources[0]
    assertEquals("src-1", src["id"])
    assertEquals(plId, src["playlistId"])
    assertEquals("https://epg.example.com/guide.xml", src["urlDisplay"])
    assertEquals(true, src["enabled"])
    assertEquals(10, src["priority"])
    assertEquals(false, src["allowLan"])
    assertEquals("idle", src["status"])

    // Update sync status
    db.updateEpgSourceSyncStatus("src-1", "success", etag = "etag-abc", programCount = 500, lastSyncedMs = 123456L)
    val updatedSrc = db.getEpgSource("src-1")
    assertNotNull(updatedSrc)
    assertEquals("success", updatedSrc!!["status"])
    assertEquals(123456L, updatedSrc["lastSyncedMs"])
    assertEquals("etag-abc", updatedSrc["etag"])
    assertEquals(500, updatedSrc["programCount"])

    // Insert channel override
    db.setChannelEpgOverride("ch-100", "src-1", "custom.tvg.id", -60)
    val override = db.getChannelEpgOverride("ch-100")
    assertNotNull(override)
    assertEquals("src-1", override!!["sourceId"])
    assertEquals("custom.tvg.id", override["xmltvId"])
    assertEquals(-60, override["timeShiftMin"])

    // Delete override
    assertTrue(db.clearChannelEpgOverride("ch-100"))
    assertNull(db.getChannelEpgOverride("ch-100"))

    // Delete EPG source
    assertTrue(db.deleteEpgSource("src-1"))
    assertNull(db.getEpgSource("src-1"))
  }

  @Test
  fun testUpsertEpgSourcePreservesUserSettings() {
    val plId = "pl-preserve"
    db.upsertPlaylist(plId, "Preserve Playlist", vault.encryptPlaylistUrl("https://ex.com/p.m3u", plId))

    val epgEncrypted = vault.encryptEpgSourceUrl("https://epg.com/guide.xml", "src-p1")

    // User customized settings: disabled, priority 99, allowLan = true
    db.upsertEpgSource(
      id = "src-p1",
      name = "Custom Name",
      urlEnc = epgEncrypted,
      urlDisplay = "https://epg.com/guide.xml",
      origin = "user",
      playlistId = plId,
      enabled = false,
      priority = 99,
      allowLan = true
    )

    // Re-sync with preserveUserSettings = true
    db.upsertEpgSource(
      id = "src-p1",
      name = "M3U Discovered Name",
      urlEnc = epgEncrypted,
      urlDisplay = "https://epg.com/guide.xml",
      origin = "playlist",
      playlistId = plId,
      enabled = true,
      priority = 1,
      allowLan = false,
      preserveUserSettings = true
    )

    val preserved = db.getEpgSource("src-p1")
    assertNotNull(preserved)
    assertEquals(false, preserved!!["enabled"]) // preserved false
    assertEquals(99, preserved["priority"]) // preserved 99
    assertEquals(true, preserved["allowLan"])  // preserved true

    // Overwrite without preserveUserSettings
    db.upsertEpgSource(
      id = "src-p1",
      name = "M3U Discovered Name",
      urlEnc = epgEncrypted,
      urlDisplay = "https://epg.com/guide.xml",
      origin = "playlist",
      playlistId = plId,
      enabled = true,
      priority = 5,
      allowLan = false,
      preserveUserSettings = false
    )

    val overwritten = db.getEpgSource("src-p1")
    assertNotNull(overwritten)
    assertEquals(true, overwritten!!["enabled"])
    assertEquals(5, overwritten["priority"])
    assertEquals(false, overwritten["allowLan"])
  }

  @Test
  fun testEpgSourcesCascadeOnPlaylistDelete() {
    val plId = "pl-cascade-epg"
    db.upsertPlaylist(plId, "Cascade Playlist", vault.encryptPlaylistUrl("https://ex.com/c.m3u", plId))

    val epgEnc = vault.encryptEpgSourceUrl("https://epg.com/g.xml", "src-c1")
    db.upsertEpgSource(
      id = "src-c1",
      name = "Src 1",
      urlEnc = epgEnc,
      urlDisplay = "https://epg.com/g.xml",
      origin = "playlist",
      playlistId = plId
    )

    val channels = listOf(
      ParsedChannel("ch-casc-1", "Channel 1", "channel 1", "News", "news", null, "https://ex.com/1", null, null, 0)
    )
    db.insertStagingChannels(plId, channels, vault)
    db.swapStagingChannels(plId, "etag", 1)

    db.setChannelEpgOverride("ch-casc-1", "src-c1", "target.tvg", 0)
    assertNotNull(db.getChannelEpgOverride("ch-casc-1"))

    // Delete playlist
    assertTrue(db.deletePlaylist(plId))

    // Epg source should be cascaded
    assertEquals(0, db.getEpgSourcesForPlaylist(plId).size)

    // Channel override for deleted playlist's channel should be cleaned up
    assertNull(db.getChannelEpgOverride("ch-casc-1"))
  }

  @Test
  fun testChannelFieldsWithTvgNameAndShift() {
    val plId = "pl-fields-test"
    db.upsertPlaylist(plId, "Fields Playlist", vault.encryptPlaylistUrl("https://ex.com/f.m3u", plId))

    val channels = listOf(
      ParsedChannel(
        id = "ch-f-1",
        name = "Channel F1",
        nameNorm = "channel f1",
        groupTitle = "HD",
        categoriesNorm = "hd",
        logoUrl = "https://ex.com/f1.png",
        streamUrl = "https://ex.com/f1.m3u8",
        tvgId = "tvg-f1",
        tvgName = "TVG Channel F1",
        tvgShiftMin = 120,
        channelNumber = 201,
        sortOrder = 1
      )
    )
    db.insertStagingChannels(plId, channels, vault)
    db.swapStagingChannels(plId, "etag", 1)

    // getChannel
    val ch = db.getChannel("ch-f-1")
    assertNotNull(ch)
    assertEquals("TVG Channel F1", ch!!["tvgName"])
    assertEquals(120, ch["tvgShiftMin"])

    // getChannelsPaged
    val paged = db.getChannelsPaged(playlistId = plId)
    val pagedList = paged["channels"] as List<Map<String, Any?>>
    assertEquals("TVG Channel F1", pagedList[0]["tvgName"])
    assertEquals(120, pagedList[0]["tvgShiftMin"])

    // getChannelsByIds
    val byIds = db.getChannelsByIds(listOf("ch-f-1"))
    assertEquals("TVG Channel F1", byIds[0]["tvgName"])
    assertEquals(120, byIds[0]["tvgShiftMin"])

    // searchChannels
    val searched = db.searchChannels("f1")
    assertEquals("TVG Channel F1", searched[0]["tvgName"])
    assertEquals(120, searched[0]["tvgShiftMin"])

    // getFavorites (enriched)
    db.setFavorite("ch-f-1", true, "iptv")
    val favs = db.getFavorites()
    assertEquals(1, favs.size)
    assertEquals("TVG Channel F1", favs[0]["tvgName"])
    assertEquals(120, favs[0]["tvgShiftMin"])
  }

  @Test
  fun testClearEpgSourceValidatorsPreservesStatusAndCounters() {
    val srcId = "src-validators"
    val enc = vault.encryptEpgSourceUrl("https://example.com/epg.xml", srcId)
    db.upsertEpgSource(srcId, "Val Src", enc, "https://example.com/epg.xml", origin = "user")
    db.updateEpgSourceSyncStatus(
      id = srcId,
      status = "error",
      etag = "\"abc-123\"",
      lastModified = "Mon, 01 Jan 2027 00:00:00 GMT",
      consecutiveFailures = 3,
      nextRetryAfterMs = 999999L,
      lastErrorCode = "EPG_HTTP_ERROR",
      matchedChannels = 12,
      programCount = 240,
      lastSyncedMs = 123456L
    )

    assertTrue(db.clearEpgSourceValidators(srcId))
    val updated = db.getEpgSource(srcId)!!
    assertNull(updated["etag"])
    assertNull(updated["lastModified"])
    assertEquals("error", updated["status"])
    assertEquals(3, updated["consecutiveFailures"])
    assertEquals(999999L, updated["nextRetryAfterMs"])
    assertEquals("EPG_HTTP_ERROR", updated["lastErrorCode"])
    assertEquals(12, updated["matchedChannels"])
    assertEquals(240, updated["programCount"])
    assertEquals(123456L, updated["lastSyncedMs"])
    assertFalse(db.clearEpgSourceValidators("missing-src"))
  }
}
