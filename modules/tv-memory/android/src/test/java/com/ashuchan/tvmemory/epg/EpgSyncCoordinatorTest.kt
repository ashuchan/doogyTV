package com.ashuchan.tvmemory.epg

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.ashuchan.tvmemory.CatalogCacheDb
import com.ashuchan.tvmemory.CatalogUrlVault
import com.ashuchan.tvmemory.DefaultHttpConnectionFactory
import com.ashuchan.tvmemory.DnsResolver
import com.ashuchan.tvmemory.HttpConnectionFactory
import com.ashuchan.tvmemory.InMemoryCatalogCryptoBackend
import com.ashuchan.tvmemory.ParsedChannel
import com.ashuchan.tvmemory.SafeHttpFetcher
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayInputStream
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.URL

private class FakeHttpURLConnection(
  url: URL,
  private val responseCodeVal: Int = 200,
  private val responseBody: ByteArray = ByteArray(0),
  private val headers: Map<String, String> = emptyMap()
) : HttpURLConnection(url) {
  private var isConnected = false

  override fun connect() {
    isConnected = true
  }

  override fun disconnect() {
    isConnected = false
  }

  override fun usingProxy(): Boolean = false

  override fun getResponseCode(): Int = responseCodeVal

  override fun getInputStream(): InputStream = ByteArrayInputStream(responseBody)

  override fun getHeaderField(name: String?): String? = headers[name]

  override fun getHeaderFields(): Map<String, List<String>> =
    headers.mapValues { listOf(it.value) }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28])
class EpgSyncCoordinatorTest {

  private lateinit var context: Context
  private lateinit var catalogDbFile: File
  private lateinit var epgDbFile: File
  private lateinit var catalogDb: CatalogCacheDb
  private lateinit var epgDb: EpgCacheDb
  private lateinit var vault: CatalogUrlVault

  @Before
  fun setUp() {
    context = ApplicationProvider.getApplicationContext()
    catalogDbFile = File(context.noBackupFilesDir, "test_coord_cat.db")
    epgDbFile = File(context.noBackupFilesDir, "test_coord_epg.db")

    if (catalogDbFile.exists()) catalogDbFile.delete()
    if (epgDbFile.exists()) epgDbFile.delete()

    catalogDb = CatalogCacheDb(context, catalogDbFile)
    epgDb = EpgCacheDb(context, epgDbFile, isLowRam = true)
    vault = CatalogUrlVault(InMemoryCatalogCryptoBackend(isFallbackMemoryOnly = false))
  }

  @After
  fun tearDown() {
    catalogDb.close()
    epgDb.close()
    if (catalogDbFile.exists()) catalogDbFile.delete()
    if (epgDbFile.exists()) epgDbFile.delete()
  }

  @Test
  fun testEpgModeSettingAndOff() = runBlocking {
    val coordinator = EpgSyncCoordinator(
      context = context,
      catalogDb = catalogDb,
      epgDb = epgDb,
      vault = vault
    )

    assertEquals("manual", coordinator.getEpgMode())
    coordinator.setEpgMode("auto")
    assertEquals("auto", coordinator.getEpgMode())

    coordinator.setEpgMode("off")
    assertEquals("off", coordinator.getEpgMode())

    val result = coordinator.syncSource("src-1")
    assertEquals("disabled", result.status)
  }

  @Test
  fun testPlaybackPreemptionAcquireAndRelease() = runBlocking {
    val coordinator = EpgSyncCoordinator(
      context = context,
      catalogDb = catalogDb,
      epgDb = epgDb,
      vault = vault
    )

    assertFalse(coordinator.isPlaybackPreempted())

    coordinator.acquirePlaybackPreemption("player-1")
    assertTrue(coordinator.isPlaybackPreempted())

    val result = coordinator.syncSource("src-1")
    assertEquals("preempted", result.status)
    assertEquals(EpgErrorCode.EPG_PREEMPTED, result.errorCode)

    coordinator.releasePlaybackPreemption("player-1")
    assertFalse(coordinator.isPlaybackPreempted())
  }

  @Test
  fun testBackoffDelayCalculation() {
    val coordinator = EpgSyncCoordinator(
      context = context,
      catalogDb = catalogDb,
      epgDb = epgDb,
      vault = vault
    )

    assertEquals(15 * 60_000L, coordinator.calculateBackoffDelay(1))
    assertEquals(60 * 60_000L, coordinator.calculateBackoffDelay(2))
    assertEquals(6 * 3600_000L, coordinator.calculateBackoffDelay(3))
    assertEquals(24 * 3600_000L, coordinator.calculateBackoffDelay(4))
    assertEquals(24 * 3600_000L, coordinator.calculateBackoffDelay(5))
  }

  @Test
  fun testCrossDbDeletePlaylistEpgData() = runBlocking {
    val coordinator = EpgSyncCoordinator(
      context = context,
      catalogDb = catalogDb,
      epgDb = epgDb,
      vault = vault
    )

    // Set up playlist and epg source in catalogDb
    val plId = "pl-test-1"
    catalogDb.upsertPlaylist(plId, "Test PL", ByteArray(0))

    val sourceId = "src-test-1"
    val encUrl = vault.encryptEpgSourceUrl("https://example.com/epg.xml", sourceId)
    catalogDb.upsertEpgSource(sourceId, "Test EPG", encUrl, "https://example.com/epg.xml", origin = "playlist", playlistId = plId)

    // Stage and commit data in epgDb
    epgDb.stageChannels(sourceId, listOf(ParsedXmltvChannel("ch.1", "Channel 1")))
    epgDb.stagePrograms(sourceId, listOf(ParsedXmltvProgram("ch.1", 1000, 2000, "Show 1")))
    epgDb.commitStagingSwap(sourceId, emptyList(), 1000, 2000, 1000)

    assertEquals(1, epgDb.getProgramCountForSource(sourceId))

    // Call deletePlaylistEpgData before catalogDb deletes the playlist
    coordinator.deletePlaylistEpgData(plId)

    // epgDb should have 0 programs and 0 channels for this source!
    assertEquals(0, epgDb.getProgramCountForSource(sourceId))
    assertEquals(0, epgDb.getChannelCountForSource(sourceId))
  }

  @Test
  fun testCancelAndPurgeCleansEverything() = runBlocking {
    val coordinator = EpgSyncCoordinator(
      context = context,
      catalogDb = catalogDb,
      epgDb = epgDb,
      vault = vault
    )

    val sourceId = "src-purge-1"
    val encUrl = vault.encryptEpgSourceUrl("https://example.com/epg.xml", sourceId)
    catalogDb.upsertEpgSource(sourceId, "Purge EPG", encUrl, "https://example.com/epg.xml", origin = "user")

    epgDb.stageChannels(sourceId, listOf(ParsedXmltvChannel("ch.p", "Purge Ch")))
    epgDb.stagePrograms(sourceId, listOf(ParsedXmltvProgram("ch.p", 1000, 2000, "Purge Show")))
    epgDb.commitStagingSwap(sourceId, emptyList(), 1000, 2000, 1000)

    coordinator.cancelAndPurge()

    assertFalse(epgDbFile.exists())
    val src = catalogDb.getEpgSource(sourceId)
    assertNotNull(src)
    assertEquals(0, src!!["programCount"])
    assertEquals(0, src["matchedChannels"])
  }

  @Test
  fun testSetAndClearChannelOverride() = runBlocking {
    val coordinator = EpgSyncCoordinator(
      context = context,
      catalogDb = catalogDb,
      epgDb = epgDb,
      vault = vault
    )

    val sourceId = "src-ov-1"
    val encUrl = vault.encryptEpgSourceUrl("https://example.com/epg.xml", sourceId)
    catalogDb.upsertEpgSource(sourceId, "Override EPG", encUrl, "https://example.com/epg.xml", origin = "user")

    epgDb.stageChannels(sourceId, listOf(ParsedXmltvChannel("xml.1", "XML Channel")))
    epgDb.commitStagingSwap(sourceId, emptyList(), 1000, 2000, 1000)

    coordinator.setChannelOverride("cat.1", sourceId, "xml.1", 45)

    val ov = catalogDb.getChannelEpgOverride("cat.1")
    assertNotNull(ov)
    assertEquals("xml.1", ov!!["xmltvId"])
    assertEquals(45, ov["timeShiftMin"])

    coordinator.clearChannelOverride("cat.1")
    assertNull(catalogDb.getChannelEpgOverride("cat.1"))
  }

  @Test
  fun testSyncSourceSuccessfulFetchAndIngest() = runBlocking {
    val xmltv = """
      <?xml version="1.0" encoding="UTF-8"?>
      <tv>
        <channel id="news.1">
          <display-name>News One</display-name>
        </channel>
        <programme channel="news.1" start="20270101000000 +0000" stop="20270101010000 +0000">
          <title>Breaking News</title>
        </programme>
      </tv>
    """.trimIndent()

    val fakeDns = object : DnsResolver {
      override fun resolve(host: String): List<InetAddress> =
        listOf(InetAddress.getByAddress(host, byteArrayOf(93.toByte(), 184.toByte(), 216.toByte(), 34.toByte())))
    }

    val fakeFactory = object : HttpConnectionFactory {
      override fun openConnection(url: URL): HttpURLConnection {
        return FakeHttpURLConnection(
          url = url,
          responseCodeVal = 200,
          responseBody = xmltv.toByteArray(Charsets.UTF_8),
          headers = mapOf("ETag" to "\"epg-v1\"")
        )
      }
    }

    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = fakeDns,
      connectionFactory = fakeFactory
    )

    val coordinator = EpgSyncCoordinator(
      context = context,
      catalogDb = catalogDb,
      epgDb = epgDb,
      vault = vault,
      fetcher = fetcher,
      clockMs = { 1798762000000L }
    )

    val sourceId = "src-sync-1"
    val encUrl = vault.encryptEpgSourceUrl("https://example.com/epg.xml", sourceId)
    catalogDb.upsertEpgSource(sourceId, "Sync EPG", encUrl, "https://example.com/epg.xml", origin = "user")

    val result = coordinator.syncSource(sourceId, forceRefresh = true)
    assertEquals("success", result.status)
    assertEquals(1, result.programCount)
    assertEquals(1, epgDb.getProgramCountForSource(sourceId))
    assertEquals(1, epgDb.getChannelCountForSource(sourceId))

    val updatedSource = catalogDb.getEpgSource(sourceId)
    assertNotNull(updatedSource)
    assertEquals(1, updatedSource!!["programCount"])
    assertEquals("\"epg-v1\"", updatedSource["etag"])
  }

  @Test
  fun testSyncSource304NotModifiedReturnsNotModified() = runBlocking {
    val fakeFactory = object : HttpConnectionFactory {
      override fun openConnection(url: URL): HttpURLConnection {
        return FakeHttpURLConnection(
          url = url,
          responseCodeVal = 304,
          responseBody = ByteArray(0)
        )
      }
    }

    val fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = object : DnsResolver {
        override fun resolve(host: String): List<InetAddress> =
          listOf(InetAddress.getByAddress(host, byteArrayOf(93.toByte(), 184.toByte(), 216.toByte(), 34.toByte())))
      },
      connectionFactory = fakeFactory
    )

    val coordinator = EpgSyncCoordinator(
      context = context,
      catalogDb = catalogDb,
      epgDb = epgDb,
      vault = vault,
      fetcher = fetcher,
      clockMs = { 1798762000000L }
    )

    val sourceId = "src-sync-304"
    val encUrl = vault.encryptEpgSourceUrl("https://example.com/epg.xml", sourceId)
    catalogDb.upsertEpgSource(sourceId, "Sync 304", encUrl, "https://example.com/epg.xml", origin = "user")
    catalogDb.updateEpgSourceSyncStatus(sourceId, status = "idle", etag = "\"etag-1\"", programCount = 42, matchedChannels = 10)

    val result = coordinator.syncSource(sourceId, forceRefresh = false)
    assertEquals("not_modified", result.status)
    assertEquals(42, result.programCount)
    assertEquals(10, result.matchedChannels)
  }

  @Test
  fun testClearChannelOverrideReMatchesBestTierAndPriority() = runBlocking {
    val coordinator = EpgSyncCoordinator(
      context = context,
      catalogDb = catalogDb,
      epgDb = epgDb,
      vault = vault,
      clockMs = { 1000L }
    )

    val plId = "pl-rematch"
    catalogDb.upsertPlaylist(plId, "Rematch PL", ByteArray(0))
    val catChannel = ParsedChannel(
      id = "cat.1",
      name = "HBO [HD]",
      nameNorm = "hbo",
      groupTitle = "Movies",
      categoriesNorm = "movies",
      logoUrl = null,
      streamUrl = "https://example.com/stream.m3u8",
      tvgId = null,
      channelNumber = 1,
      sortOrder = 1
    )
    catalogDb.insertStagingChannels(plId, listOf(catChannel), vault)
    catalogDb.swapStagingChannels(plId, etag = null)

    val srcId1 = "src-1"
    val srcId2 = "src-2"
    val enc1 = vault.encryptEpgSourceUrl("https://example.com/1.xml", srcId1)
    val enc2 = vault.encryptEpgSourceUrl("https://example.com/2.xml", srcId2)
    catalogDb.upsertEpgSource(srcId1, "Src 1", enc1, "https://example.com/1.xml", origin = "user", priority = 50)
    catalogDb.upsertEpgSource(srcId2, "Src 2", enc2, "https://example.com/2.xml", origin = "user", priority = 100)

    epgDb.stageChannels(srcId1, listOf(ParsedXmltvChannel("x1", "HBO [HD]")))
    epgDb.stagePrograms(srcId1, listOf(ParsedXmltvProgram("x1", 1000, 2000, "Movie 1")))
    epgDb.commitStagingSwap(srcId1, emptyList(), 1000, 2000, 1000)

    epgDb.stageChannels(srcId2, listOf(ParsedXmltvChannel("x2", "HBO [HD]")))
    epgDb.stagePrograms(srcId2, listOf(ParsedXmltvProgram("x2", 1000, 2000, "Movie 2")))
    epgDb.commitStagingSwap(srcId2, emptyList(), 1000, 2000, 1000)

    // Set override to srcId2
    coordinator.setChannelOverride("cat.1", srcId2, "x2", 0)
    var nowNext = epgDb.getNowNext("cat.1", 1500)
    assertEquals(0, nowNext?.matchTier)

    // Clear override -> should rematch and pick srcId1 (priority 50 vs priority 100) with Tier 3!
    coordinator.clearChannelOverride("cat.1")
    nowNext = epgDb.getNowNext("cat.1", 1500)
    assertEquals(3, nowNext?.matchTier)
    assertNotNull(nowNext?.now)
    assertEquals("Movie 1", nowNext?.now?.title)
  }

  @Test
  fun testSetChannelOverrideValidatesInputsPreservesStatusAndHandlesMissingPk() = runBlocking {
    val testScope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.IO)
    val coordinator = EpgSyncCoordinator(
      context = context,
      catalogDb = catalogDb,
      epgDb = epgDb,
      vault = vault,
      clockMs = { 10_000L },
      syncScope = testScope
    )
    // Keep mode OFF so no real network call executes during override tests
    coordinator.setEpgMode(EpgSyncCoordinator.MODE_OFF)

    // Invalid / missing source inputs fail closed returning false
    assertFalse(coordinator.setChannelOverride("", "src-x", "x1", 0))
    assertFalse(coordinator.setChannelOverride("cat.1", "nonexistent", "x1", 0))
    assertFalse(coordinator.setChannelOverride("cat.1", "src-x", "", 0))
    assertFalse(coordinator.clearChannelOverride("   "))

    val srcId = "src-ov-preserve"
    val enc = vault.encryptEpgSourceUrl("https://example.com/ov.xml", srcId)
    catalogDb.upsertEpgSource(srcId, "OV Src", enc, "https://example.com/ov.xml", origin = "user", priority = 20)
    catalogDb.updateEpgSourceSyncStatus(
      id = srcId,
      status = "idle",
      etag = "\"v1\"",
      lastModified = "Mon, 01 Jan 2027 00:00:00 GMT",
      consecutiveFailures = 2,
      nextRetryAfterMs = 50000L,
      lastErrorCode = "EPG_HTTP_ERROR",
      matchedChannels = 5,
      programCount = 20,
      lastSyncedMs = 9000L
    )

    // pk == null -> persists durable override, clears ONLY etag/lastModified, preserves failure counters/status
    assertTrue(coordinator.setChannelOverride("cat.miss", srcId, "future.xmltv.id", 9999))
    val savedOv = catalogDb.getChannelEpgOverride("cat.miss")
    assertNotNull(savedOv)
    assertEquals(720, savedOv!!["timeShiftMin"]) // clamped to ±720
    val srcAfter = catalogDb.getEpgSource(srcId)!!
    assertNull(srcAfter["etag"])
    assertNull(srcAfter["lastModified"])
    assertEquals(2, srcAfter["consecutiveFailures"])
    assertEquals(20, srcAfter["programCount"])
    assertEquals(9000L, srcAfter["lastSyncedMs"])

    coordinator.cancelPendingJobs()
  }

  @Test
  fun testSyncSourceScopesChannelShiftMapBySourceId() = runBlocking {
    var capturedOptions: XmltvParseOptions? = null
    val spyParser = object : EpgStreamParser {
      override suspend fun parse(
        stream: java.io.InputStream,
        options: XmltvParseOptions,
        onChannelBatch: (suspend (List<ParsedXmltvChannel>) -> Unit)?,
        onProgramBatch: (suspend (List<ParsedXmltvProgram>) -> Unit)?
      ): XmltvParseResult {
        capturedOptions = options
        return XmltvParseResult(emptyList(), emptyList(), 0)
      }
    }
    val fakeFactory: (java.net.URL) -> java.net.HttpURLConnection = { url ->
      object : java.net.HttpURLConnection(url) {
        override fun disconnect() {}
        override fun usingProxy(): Boolean = false
        override fun connect() {}
        override fun getResponseCode(): Int = 200
        override fun getInputStream(): java.io.InputStream = java.io.ByteArrayInputStream(ByteArray(0))
      }
    }
    val fetcher = com.ashuchan.tvmemory.SafeHttpFetcher(
      context = context,
      dnsResolver = { listOf(java.net.InetAddress.getByAddress(byteArrayOf(93.toByte(), 184.toByte(), 216.toByte(), 34.toByte()))) },
      connectionFactory = fakeFactory
    )
    val coordinator = EpgSyncCoordinator(
      context = context,
      catalogDb = catalogDb,
      epgDb = epgDb,
      vault = vault,
      fetcher = fetcher,
      parser = spyParser,
      clockMs = { 1_700_000_000_000L }
    )

    val srcA = "src-shift-a"
    val srcB = "src-shift-b"
    catalogDb.upsertEpgSource(srcA, "A", vault.encryptEpgSourceUrl("https://example.com/a.xml", srcA), "https://example.com/a.xml", origin = "user")
    catalogDb.upsertEpgSource(srcB, "B", vault.encryptEpgSourceUrl("https://example.com/b.xml", srcB), "https://example.com/b.xml", origin = "user")
    catalogDb.setChannelEpgOverride("ch-a1", srcA, "x.shared", 180)
    catalogDb.setChannelEpgOverride("ch-a2", srcA, "x.shared", -240)
    catalogDb.setChannelEpgOverride("ch-b1", srcB, "x.other", 720)

    coordinator.syncSource(srcA, forceRefresh = true)
    assertEquals(mapOf("ch-a1" to 180, "ch-a2" to -240), capturedOptions?.channelShiftMap)
    coordinator.cancelPendingJobs()
  }
}
