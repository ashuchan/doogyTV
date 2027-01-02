package com.ashuchan.tvmemory

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.GZIPOutputStream

@RunWith(RobolectricTestRunner::class)
class CatalogSyncCoordinatorTest {

  private lateinit var context: Context
  private lateinit var db: CatalogCacheDb
  private lateinit var vault: CatalogUrlVault
  private lateinit var coordinator: CatalogSyncCoordinator

  @Before
  fun setUp() {
    context = ApplicationProvider.getApplicationContext()
    val testDbFile = File(context.cacheDir, "test_coord_${System.currentTimeMillis()}.db")
    db = CatalogCacheDb(context, testDbFile)
    vault = CatalogUrlVault(InMemoryCatalogCryptoBackend())
    coordinator = CatalogSyncCoordinator(context, db, vault)
  }

  @After
  fun tearDown() {
    db.close()
    if (db.dbFile.exists()) db.dbFile.delete()
  }

  @Test
  fun testSanitizeEtag() {
    assertNull(CatalogSyncCoordinator.sanitizeEtag(null))
    assertNull(CatalogSyncCoordinator.sanitizeEtag(""))
    assertNull(CatalogSyncCoordinator.sanitizeEtag("   "))
    assertNull(CatalogSyncCoordinator.sanitizeEtag("a".repeat(300)))

    assertEquals("W/\"12345\"", CatalogSyncCoordinator.sanitizeEtag("W/\"12345\"\r\n"))
    assertEquals("clean-etag", CatalogSyncCoordinator.sanitizeEtag("  clean-etag\n  "))
  }

  @Test
  fun testIngestM3uContentSuccess() = runBlocking {
    val m3u = """
      #EXTM3U
      #EXTINF:-1 tvg-id="ch1" group-title="News",News 24
      https://example.com/news24.m3u8
      #EXTINF:-1 tvg-id="ch2" group-title="Sports",Live Sports
      https://example.com/sports.m3u8
    """.trimIndent()

    val res = coordinator.ingestM3uContent(
      playlistId = "pl-direct-1",
      name = "Direct Ingest",
      url = "https://example.com/direct.m3u",
      content = m3u
    )

    assertEquals("synced", res["status"])
    assertEquals(2, res["channelCount"])

    val playlist = db.getPlaylist("pl-direct-1")
    assertNotNull(playlist)
    assertEquals(2, playlist!!["channelCount"])

    val page = db.getChannelsPaged(playlistId = "pl-direct-1")
    assertEquals(2, (page["channels"] as List<*>).size)
  }

  @Test
  fun testIngestM3uContentEmptyOrInvalid() = runBlocking {
    val resEmpty = coordinator.ingestM3uContent("pl-1", "Name", "https://ex.com", "")
    assertEquals("error", resEmpty["status"])

    val resInvalid = coordinator.ingestM3uContent(
      "pl-2",
      "Name",
      "https://ex.com",
      "Just random non-m3u text"
    )
    assertEquals("error", resInvalid["status"])
  }

  @Test
  fun testSyncPlaylistUnsafeUrl() = runBlocking {
    val resUnsafe = coordinator.syncPlaylist("pl-bad", "ftp://example.com/bad.m3u")
    assertEquals("error", resUnsafe["status"])
    assertEquals("Invalid or unsafe playlist URL", resUnsafe["error"])

    val resLoopback = coordinator.syncPlaylist("pl-loop", "http://127.0.0.1/bad.m3u")
    assertEquals("error", resLoopback["status"])
  }

  @Test
  fun testSyncPlaylist200Success() = runBlocking {
    val m3u = """
      #EXTM3U
      #EXTINF:-1 tvg-id="c1" group-title="News",News 1
      https://example.com/c1.m3u8
      #EXTINF:-1 tvg-id="c2" group-title="Sports",Sports 1
      https://example.com/c2.m3u8
    """.trimIndent()

    val testCoordinator = CatalogSyncCoordinator(
      context = context,
      db = db,
      vault = vault,
      urlConnectionFactory = { url ->
        FakeHttpURLConnection(
          url = url,
          responseCodeVal = 200,
          responseBody = m3u.toByteArray(Charsets.UTF_8),
          headers = mapOf("ETag" to "\"etag-v1\"")
        )
      }
    )

    val res = testCoordinator.syncPlaylist("pl-sync-1", "https://example.com/sync.m3u", "Sync Test")
    assertEquals("synced", res["status"])
    assertEquals(2, res["channelCount"])
    assertEquals("\"etag-v1\"", res["etag"])

    val pl = db.getPlaylist("pl-sync-1")
    assertNotNull(pl)
    assertEquals(2, pl!!["channelCount"])
  }

  @Test
  fun testSyncPlaylist304NotModified() = runBlocking {
    val encUrl = vault.encryptPlaylistUrl("https://example.com/sync304.m3u", "pl-304")
    db.upsertPlaylist("pl-304", "Sync 304", encUrl, etag = "\"etag-304\"", channelCount = 5)

    val testCoordinator = CatalogSyncCoordinator(
      context = context,
      db = db,
      vault = vault,
      urlConnectionFactory = { url ->
        FakeHttpURLConnection(
          url = url,
          responseCodeVal = 304,
          responseBody = ByteArray(0)
        )
      }
    )

    val res = testCoordinator.syncPlaylist("pl-304", "https://example.com/sync304.m3u", "Sync 304")
    assertEquals("not_modified", res["status"])
    assertEquals(5, res["channelCount"])
    assertEquals("\"etag-304\"", res["etag"])
  }

  @Test
  fun testSyncPlaylistHttpError() = runBlocking {
    val testCoordinator = CatalogSyncCoordinator(
      context = context,
      db = db,
      vault = vault,
      urlConnectionFactory = { url ->
        FakeHttpURLConnection(
          url = url,
          responseCodeVal = 500,
          responseBody = "Internal Server Error".toByteArray(Charsets.UTF_8)
        )
      }
    )

    val res = testCoordinator.syncPlaylist("pl-err", "https://example.com/err.m3u")
    assertEquals("error", res["status"])
    assertEquals("HTTP 500 from server", res["error"])
  }

  @Test
  fun testSyncPlaylistGzipContent() = runBlocking {
    val m3u = """
      #EXTM3U
      #EXTINF:-1 tvg-id="c-gz" group-title="Music",MTV
      https://example.com/mtv.m3u8
    """.trimIndent()

    val bos = ByteArrayOutputStream()
    GZIPOutputStream(bos).use { it.write(m3u.toByteArray(Charsets.UTF_8)) }
    val gzipped = bos.toByteArray()

    val testCoordinator = CatalogSyncCoordinator(
      context = context,
      db = db,
      vault = vault,
      urlConnectionFactory = { url ->
        FakeHttpURLConnection(
          url = url,
          responseCodeVal = 200,
          responseBody = gzipped,
          headers = mapOf("ETag" to "gz-tag"),
          contentEncodingVal = "gzip"
        )
      }
    )

    val res = testCoordinator.syncPlaylist("pl-gz", "https://example.com/gz.m3u")
    assertEquals("synced", res["status"])
    assertEquals(1, res["channelCount"])
  }

  @Test
  fun testSyncPlaylistEmptyM3u() = runBlocking {
    val testCoordinator = CatalogSyncCoordinator(
      context = context,
      db = db,
      vault = vault,
      urlConnectionFactory = { url ->
        FakeHttpURLConnection(
          url = url,
          responseCodeVal = 200,
          responseBody = "#EXTM3U\n".toByteArray(Charsets.UTF_8)
        )
      }
    )

    val res = testCoordinator.syncPlaylist("pl-empty", "https://example.com/empty.m3u")
    assertEquals("error", res["status"])
    assertEquals("No valid channels parsed from M3U stream", res["error"])
  }

  @Test
  fun testSyncPlaylistNetworkException() = runBlocking {
    val testCoordinator = CatalogSyncCoordinator(
      context = context,
      db = db,
      vault = vault,
      urlConnectionFactory = { _ ->
        throw java.io.IOException("Connection refused")
      }
    )

    val res = testCoordinator.syncPlaylist("pl-fail", "https://example.com/fail.m3u")
    assertEquals("error", res["status"])
    assertEquals("Connection refused", res["error"])
  }

  @Test
  fun testAutoDiscoverEpgSourcesWhenVaultPersistent() = runBlocking {
    val persistentVault = CatalogUrlVault(InMemoryCatalogCryptoBackend(isFallbackMemoryOnly = false))
    val persistentCoord = CatalogSyncCoordinator(context, db, persistentVault)

    val m3u = """
      #EXTM3U x-tvg-url="https://epg.example.com/guide.xml.gz"
      #EXTINF:-1 tvg-id="ch1",Channel 1
      https://example.com/ch1.m3u8
    """.trimIndent()

    val res = persistentCoord.ingestM3uContent(
      playlistId = "pl-auto-epg-1",
      name = "Auto EPG Playlist",
      url = "https://example.com/list.m3u",
      content = m3u
    )

    assertEquals("synced", res["status"])
    assertEquals(1, res["channelCount"])

    val sources = db.getEpgSourcesForPlaylist("pl-auto-epg-1")
    assertEquals(1, sources.size)
    val src = sources[0]
    assertEquals("pl-auto-epg-1", src["playlistId"])
    assertEquals("playlist", src["origin"])
    assertEquals("https://epg.example.com/guide.xml.gz", src["urlDisplay"])
    assertEquals(true, src["enabled"])
    assertEquals(100, src["priority"])
    assertEquals(false, src["allowLan"])
  }

  @Test
  fun testAutoDiscoverEpgSourcesVaultUnavailableIsolation() = runBlocking {
    // vault is memory-only (from setUp())
    val m3u = """
      #EXTM3U x-tvg-url="https://epg.example.com/guide.xml"
      #EXTINF:-1 tvg-id="ch1",Channel 1
      https://example.com/ch1.m3u8
    """.trimIndent()

    // Must succeed without throwing or failing sync
    val res = coordinator.ingestM3uContent(
      playlistId = "pl-vault-iso",
      name = "Vault Isolation",
      url = "https://example.com/list.m3u",
      content = m3u
    )

    assertEquals("synced", res["status"])
    assertEquals(1, res["channelCount"])

    // Sources were safely skipped due to vault unavailability
    val sources = db.getEpgSourcesForPlaylist("pl-vault-iso")
    assertEquals(0, sources.size)
  }

  @Test
  fun testAutoDiscoverEpgSourcesCapLimits() = runBlocking {
    val persistentVault = CatalogUrlVault(InMemoryCatalogCryptoBackend(isFallbackMemoryOnly = false))
    val persistentCoord = CatalogSyncCoordinator(context, db, persistentVault)

    // Provide 4 URLs in header (should be capped at 3)
    val m3u = """
      #EXTM3U x-tvg-url="https://epg1.com/g.xml, https://epg2.com/g.xml, https://epg3.com/g.xml, https://epg4.com/g.xml"
      #EXTINF:-1,Ch1
      https://example.com/ch1.m3u8
    """.trimIndent()

    val res = persistentCoord.ingestM3uContent(
      playlistId = "pl-capped",
      name = "Capped EPG",
      url = "https://example.com/list.m3u",
      content = m3u
    )

    assertEquals("synced", res["status"])
    val sources = db.getEpgSourcesForPlaylist("pl-capped")
    assertEquals(3, sources.size)
  }

  private class FakeHttpURLConnection(
    url: URL,
    private val responseCodeVal: Int,
    private val responseBody: ByteArray = ByteArray(0),
    private val headers: Map<String, String> = emptyMap(),
    private val contentEncodingVal: String? = null
  ) : HttpURLConnection(url) {
    override fun disconnect() {}
    override fun usingProxy(): Boolean = false
    override fun connect() {}
    override fun getResponseCode(): Int = responseCodeVal
    override fun getInputStream(): InputStream = ByteArrayInputStream(responseBody)
    override fun getHeaderField(name: String?): String? = headers[name]
    override fun getContentEncoding(): String? = contentEncodingVal
  }
}
