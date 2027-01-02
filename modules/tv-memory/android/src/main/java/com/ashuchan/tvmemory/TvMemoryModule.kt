package com.ashuchan.tvmemory

import android.app.ActivityManager
import android.content.ComponentCallbacks2
import android.content.Context
import android.database.sqlite.SQLiteException
import android.os.CancellationSignal
import android.os.Debug
import com.ashuchan.tvmemory.epg.EpgCacheDb
import com.ashuchan.tvmemory.epg.EpgCodedException
import com.ashuchan.tvmemory.epg.EpgErrorCode
import com.ashuchan.tvmemory.epg.EpgProgram
import com.ashuchan.tvmemory.epg.EpgSyncCoordinator
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.net.URI
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.cancellation.CancellationException

class TvMemoryModule : Module() {

  @Volatile
  private var dbInstance: CatalogCacheDb? = null

  @Volatile
  private var vaultInstance: CatalogUrlVault? = null

  @Volatile
  private var coordinatorInstance: CatalogSyncCoordinator? = null

  @Volatile
  private var epgDbInstance: EpgCacheDb? = null

  @Volatile
  private var epgCoordinatorInstance: EpgSyncCoordinator? = null

  private val governorListenerRegistered = AtomicBoolean(false)

  internal var trimEventDispatcherForTesting: ((Int) -> Unit)? = null

  private val governorTrimListener: (Int) -> Unit = { level ->
    emitMemoryTrimEvent(level)
  }

  internal fun registerGovernorTrimListener() {
    if (governorListenerRegistered.compareAndSet(false, true)) {
      TvMemoryGovernor.addTrimEventListener(governorTrimListener)
    }
  }

  internal fun unregisterGovernorTrimListener() {
    if (governorListenerRegistered.compareAndSet(true, false)) {
      TvMemoryGovernor.removeTrimEventListener(governorTrimListener)
    }
  }

  internal fun emitMemoryTrimEvent(level: Int) {
    trimEventDispatcherForTesting?.invoke(level)
    try {
      sendEvent("onMemoryTrim", mapOf("level" to level))
    } catch (_: Throwable) {
      // Expected in standalone unit tests without JS event dispatcher
    }
  }

  internal fun getDb(context: Context): CatalogCacheDb {
    return dbInstance ?: synchronized(this) {
      dbInstance ?: CatalogCacheDb(context).also {
        dbInstance = it
        registerCatalogTrimmer(context)
      }
    }
  }

  internal fun getVault(): CatalogUrlVault {
    return vaultInstance ?: synchronized(this) {
      vaultInstance ?: CatalogUrlVault().also { vaultInstance = it }
    }
  }

  internal fun getCoordinator(context: Context): CatalogSyncCoordinator {
    return coordinatorInstance ?: synchronized(this) {
      coordinatorInstance ?: CatalogSyncCoordinator(context, getDb(context), getVault()).also {
        coordinatorInstance = it
      }
    }
  }

  internal fun getEpgDb(context: Context): EpgCacheDb {
    return epgDbInstance ?: synchronized(this) {
      epgDbInstance ?: EpgCacheDb(context).also {
        epgDbInstance = it
        registerEpgTrimmer(context)
      }
    }
  }

  internal fun getEpgCoordinator(context: Context): EpgSyncCoordinator {
    return epgCoordinatorInstance ?: synchronized(this) {
      epgCoordinatorInstance ?: EpgSyncCoordinator(
        context = context,
        catalogDb = getDb(context),
        epgDb = getEpgDb(context),
        vault = getVault()
      ).also {
        epgCoordinatorInstance = it
      }
    }
  }

  internal fun setInstancesForTesting(
    db: CatalogCacheDb? = null,
    vault: CatalogUrlVault? = null,
    coordinator: CatalogSyncCoordinator? = null,
    epgDb: EpgCacheDb? = null,
    epgCoordinator: EpgSyncCoordinator? = null
  ) {
    dbInstance = db
    vaultInstance = vault
    coordinatorInstance = coordinator
    epgDbInstance = epgDb
    epgCoordinatorInstance = epgCoordinator
  }

  private fun registerEpgTrimmer(context: Context) {
    TvMemoryRegistry.registerTrimmer(object : TvMemoryRegistry.MemoryTrimmer {
      override val name: String = "EpgCacheDb"
      override val threadPolicy: TvMemoryRegistry.ThreadPolicy = TvMemoryRegistry.ThreadPolicy.IO
      override fun onTrim(level: Int) {
        val coordinator = epgCoordinatorInstance ?: return
        val epgDb = epgDbInstance ?: return

        // CANCEL-BEFORE-LOCK
        coordinator.onMemoryPressureTrim()

        val tier = TvMemoryGovernor.classifyTier(level)
        if (tier != PressureTier.NORMAL) {
          val budget = MemoryBudgetContract.getBudget(MemoryBudgetContract.getTier(context)).iptvEpgSqlite
          runBlocking(Dispatchers.IO) {
            coordinator.syncMutex.withLock {
              epgDb.pruneExpired(
                retentionPastMs = budget.retentionPastHours * 3600_000L,
                retentionFutureMs = budget.retentionFutureHours * 3600_000L,
                isEmergencyCap = (tier == PressureTier.CRITICAL)
              )
            }
          }
        }
      }
      override fun onLowMemory() {
        val coordinator = epgCoordinatorInstance ?: return
        val epgDb = epgDbInstance ?: return

        coordinator.onMemoryPressureTrim()

        val budget = MemoryBudgetContract.getBudget(MemoryBudgetContract.getTier(context)).iptvEpgSqlite
        runBlocking(Dispatchers.IO) {
          coordinator.syncMutex.withLock {
            epgDb.pruneExpired(
              retentionPastMs = budget.retentionPastHours * 3600_000L,
              retentionFutureMs = budget.retentionFutureHours * 3600_000L,
              isEmergencyCap = true
            )
          }
        }
      }
    })
  }

  private fun registerCatalogTrimmer(context: Context) {
    val tier = MemoryBudgetContract.getTier(context)
    val hardCap = MemoryBudgetContract.getBudget(tier).iptvSqliteCatalog.maxMb * 1024L * 1024L
    TvMemoryRegistry.registerTrimmer(object : TvMemoryRegistry.MemoryTrimmer {
      override val name: String = "CatalogCacheDb"
      override val threadPolicy: TvMemoryRegistry.ThreadPolicy = TvMemoryRegistry.ThreadPolicy.IO
      override fun onTrim(level: Int) {
        val currentDb = dbInstance ?: return
        if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) {
          currentDb.pruneAndEnforceSizeCap(hardCap)
        }
      }
      override fun onLowMemory() {
        val currentDb = dbInstance ?: return
        currentDb.pruneAndEnforceSizeCap(hardCap)
      }
    })
  }

  override fun definition() = ModuleDefinition {
    Name("TvMemory")

    Events("onMemoryTrim")

    OnCreate {
      registerGovernorTrimListener()
    }

    OnDestroy {
      unregisterGovernorTrimListener()
      epgCoordinatorInstance?.cancelPendingJobs()
    }

    Function("getCapabilities") {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
      getCapabilitiesMap(context)
    }

    Function("getStatus") {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
      getStatusMap(context)
    }

    Function("getBudget") {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
      getBudgetMap(context)
    }

    AsyncFunction("clearGlideCaches") {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
      clearGlideCachesMap(context)
    }

    AsyncFunction("trimMemory") { level: Int ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
      trimMemoryInternal(level, context)
    }

    // --- Stage 2C Governor & Live Diagnostics ---

    Function("getGovernorMode") {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
      if (context != null) TvMemoryGovernor.init(context)
      TvMemoryGovernor.getMode().key
    }

    Function("setGovernorMode") { modeStr: String ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
      if (context != null) {
        TvMemoryGovernor.setMode(context, GovernorMode.fromKey(modeStr))
        true
      } else false
    }

    Function("getPressureTier") {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
      if (context != null) TvMemoryGovernor.init(context)
      TvMemoryGovernor.getActivePressureTier().key
    }

    Function("getDiagnostics") {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
      if (context != null) TvMemoryGovernor.init(context)
      mapOf(
        "events" to TvMemoryGovernor.getEventSnapshot(),
        "governorMode" to TvMemoryGovernor.getMode().key,
        "activePressureTier" to TvMemoryGovernor.getActivePressureTier().key,
        "registeredTrimmers" to TvMemoryRegistry.getRegisteredTrimmerNames()
      )
    }

    Function("clearDiagnostics") {
      TvMemoryGovernor.clearEventLog()
      true
    }

    AsyncFunction("getProcessMemoryStats") {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
      runBlocking(Dispatchers.IO) {
        getProcessMemoryStatsMap(context)
      }
    }

    AsyncFunction("purgeAllCaches") {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
      runBlocking(Dispatchers.IO) {
        purgeAllCachesInternal(context)
      }
    }

    OnActivityEntersForeground {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
      context?.let { TvMemoryGovernor.onAppResume(it) }
    }

    // --- Stage 2A Catalog Ingestion & Sync ---
    AsyncFunction("catalogSyncPlaylist") { playlistId: String, url: String, name: String?, forceRefresh: Boolean? ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@AsyncFunction mapOf("status" to "error", "channelCount" to 0, "error" to "Context not available")
      runBlocking(Dispatchers.IO) {
        getCoordinator(context).syncPlaylist(
          playlistId = playlistId,
          url = url,
          name = name.orEmpty(),
          forceRefresh = forceRefresh ?: false
        )
      }
    }

    AsyncFunction("catalogIngestM3uContent") { playlistId: String, name: String, url: String, content: String ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@AsyncFunction mapOf("status" to "error", "channelCount" to 0, "error" to "Context not available")
      runBlocking(Dispatchers.IO) {
        getCoordinator(context).ingestM3uContent(
          playlistId = playlistId,
          name = name,
          url = url,
          content = content
        )
      }
    }

    Function("catalogGetPlaylists") {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function emptyList<Map<String, Any?>>()
      getDb(context).getPlaylists()
    }

    Function("catalogGetPlaylist") { playlistId: String ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function null
      getDb(context).getPlaylist(playlistId)
    }

    AsyncFunction("catalogDeletePlaylist") { playlistId: String ->
      runBlocking(Dispatchers.IO) {
        val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
          ?: return@runBlocking false
        val coordinator = getEpgCoordinator(context)
        coordinator.deletePlaylistEpgData(playlistId)
        getDb(context).deletePlaylist(playlistId)
      }
    }

    // --- Paged Channels & Search (Metadata only, <= 120 rows) ---

    Function("catalogGetChannelsPaged") { playlistId: String?, category: String?, cursorSortOrder: Int?, cursorId: String?, limit: Int? ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function mapOf("channels" to emptyList<Map<String, Any?>>(), "nextCursor" to null, "hasMore" to false, "totalCount" to 0)
      getDb(context).getChannelsPaged(
        playlistId = playlistId,
        category = category,
        cursorSortOrder = cursorSortOrder,
        cursorId = cursorId,
        limit = limit ?: 60
      )
    }

    Function("catalogSearchChannels") { query: String, limit: Int?, offset: Int? ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function emptyList<Map<String, Any?>>()
      getDb(context).searchChannels(
        query = query,
        limit = limit ?: 50,
        offset = offset ?: 0
      )
    }

    Function("catalogGetChannel") { channelId: String ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function null
      getDb(context).getChannel(channelId)
    }

    Function("catalogGetChannelsByIds") { channelIds: List<String> ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function emptyList<Map<String, Any?>>()
      getDb(context).getChannelsByIds(channelIds)
    }

    Function("catalogGetCategories") { playlistId: String? ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function emptyList<String>()
      getDb(context).getCategories(playlistId)
    }

    // --- On-Demand Stream URL Decryption ---

    Function("catalogGetDecryptedStreamUrl") { channelId: String ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function null
      getDb(context).getDecryptedStreamUrl(channelId, getVault())
    }

    // --- Favorites ---

    Function("catalogGetFavorites") {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function emptyList<Map<String, Any?>>()
      getDb(context).getFavorites()
    }

    Function("catalogSetFavorite") { channelId: String, isFavorite: Boolean, source: String? ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function false
      getDb(context).setFavorite(channelId, isFavorite, source ?: "iptv")
    }

    // --- Recently Watched (Bounded to 10 rows) ---

    Function("catalogGetRecentlyWatched") { limit: Int? ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function emptyList<Map<String, Any?>>()
      getDb(context).getRecentlyWatched(limit ?: 10)
    }

    Function("catalogRecordRecentlyWatched") { channelId: String, source: String?, name: String, logo: String? ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function false
      getDb(context).recordRecentlyWatched(
        channelId = channelId,
        source = source ?: "iptv",
        name = name,
        logo = logo
      )
    }

    Function("catalogClearRecentlyWatched") {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function false
      getDb(context).clearRecentlyWatched()
    }

    // --- Custom Groups ---

    Function("catalogGetCustomGroups") {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function emptyList<Map<String, Any?>>()
      getDb(context).getCustomGroups()
    }

    Function("catalogCreateCustomGroup") { id: String, name: String ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function mapOf("id" to id, "name" to name, "sortOrder" to 0, "createdAtMs" to 0L, "channelIds" to emptyList<String>())
      getDb(context).createCustomGroup(id, name)
    }

    Function("catalogRenameCustomGroup") { id: String, name: String ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function false
      getDb(context).renameCustomGroup(id, name)
    }

    Function("catalogDeleteCustomGroup") { id: String ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function false
      getDb(context).deleteCustomGroup(id)
    }

    Function("catalogAddChannelToCustomGroup") { groupId: String, channelId: String ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function false
      getDb(context).addChannelToCustomGroup(groupId, channelId)
    }

    Function("catalogRemoveChannelFromCustomGroup") { groupId: String, channelId: String ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function false
      getDb(context).removeChannelFromCustomGroup(groupId, channelId)
    }

    // --- Prune & Diagnostics ---

    Function("catalogPrune") { maxBytes: Long? ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function 0
      val tier = MemoryBudgetContract.getTier(context)
      val defaultHardCap = MemoryBudgetContract.getBudget(tier).iptvSqliteCatalog.maxMb * 1024L * 1024L
      getDb(context).pruneAndEnforceSizeCap(maxBytes ?: defaultHardCap)
    }

    Function("catalogGetDatabaseSize") {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function 0L
      getDb(context).getDatabaseSize()
    }

    // --- EPG Synchronization & Preemption APIs ---

    Function("epgAcquirePlaybackPreemption") { ownerId: String ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@Function false
      getEpgCoordinator(context).acquirePlaybackPreemption(ownerId)
    }

    Function("epgReleasePlaybackPreemption") { ownerId: String ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@Function false
      getEpgCoordinator(context).releasePlaybackPreemption(ownerId)
    }

    Function("epgIsPlaybackPreempted") {
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@Function false
      getEpgCoordinator(context).isPlaybackPreempted()
    }

    AsyncFunction("epgSyncSource") { sourceId: String, forceRefresh: Boolean? ->
      runBlocking(Dispatchers.IO) {
        val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
          ?: return@runBlocking mapOf("status" to "error", "error" to "Context not available")
        val res = getEpgCoordinator(context).syncSource(sourceId, forceRefresh ?: false)
        mapOf(
          "sourceId" to res.sourceId,
          "status" to res.status,
          "matchedChannels" to res.matchedChannels,
          "programCount" to res.programCount,
          "durationMs" to res.durationMs,
          "errorCode" to res.errorCode?.name
        )
      }
    }

    AsyncFunction("epgSyncAll") { forceRefresh: Boolean? ->
      runBlocking(Dispatchers.IO) {
        val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
          ?: return@runBlocking emptyList<Map<String, Any?>>()
        val coord = getEpgCoordinator(context)
        val sources = getDb(context).getEpgSources().filter { it["enabled"] == true }
        sources.map { src ->
          val id = src["id"] as String
          val res = coord.syncSource(id, forceRefresh ?: false)
          mapOf(
            "sourceId" to res.sourceId,
            "status" to res.status,
            "matchedChannels" to res.matchedChannels,
            "programCount" to res.programCount,
            "durationMs" to res.durationMs,
            "errorCode" to res.errorCode?.name
          )
        }
      }
    }

    AsyncFunction("epgGetNowNext") { channelId: String, nowMs: Double? ->
      runBlocking(Dispatchers.IO) {
        val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@runBlocking null
        val result = getEpgDb(context).getNowNext(channelId, nowMs?.toLong() ?: System.currentTimeMillis()) ?: return@runBlocking null
        mapOf(
          "channelId" to result.channelId,
          "matchTier" to result.matchTier,
          "effectiveShiftMin" to result.effectiveShiftMin,
          "now" to result.now?.let { serializeProgram(it) },
          "next" to result.next?.let { serializeProgram(it) }
        )
      }
    }

    AsyncFunction("epgGetGuideWindow") { channelIds: List<String>, windowStartMs: Double, windowEndMs: Double ->
      runBlocking(Dispatchers.IO) {
        val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@runBlocking emptyMap<String, List<Map<String, Any?>>>()
        val map = getEpgDb(context).getGuideWindow(channelIds, windowStartMs.toLong(), windowEndMs.toLong())
        map.mapValues { (_, progs) -> progs.map { serializeProgram(it) } }
      }
    }

    AsyncFunction("epgGetMode") {
      runBlocking(Dispatchers.IO) {
        val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@runBlocking "manual"
        getEpgCoordinator(context).getEpgMode()
      }
    }

    AsyncFunction("epgSetMode") { mode: String ->
      runBlocking(Dispatchers.IO) {
        val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@runBlocking false
        getEpgCoordinator(context).setEpgMode(mode)
      }
    }

    AsyncFunction("epgSetChannelOverride").Coroutine { channelId: String, sourceId: String, xmltvId: String, timeShiftMin: Int? ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@Coroutine false
      setChannelOverrideInternal(context, channelId, sourceId, xmltvId, timeShiftMin)
    }

    AsyncFunction("epgGetChannelOverride").Coroutine { channelId: String ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@Coroutine null
      getChannelOverrideInternal(context, channelId)
    }

    AsyncFunction("epgSearchSourceChannels").Coroutine { sourceId: String, query: String, limit: Int? ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@Coroutine emptyList<Map<String, Any?>>()
      searchSourceChannelsInternal(context, sourceId, query, limit)
    }

    AsyncFunction("epgSearchPrograms").Coroutine { query: String, nowMs: Double?, limit: Int? ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@Coroutine emptyList<Map<String, Any?>>()
      searchProgramsInternal(context, query, nowMs, limit)
    }

    AsyncFunction("epgClearChannelOverride").Coroutine { channelId: String ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@Coroutine false
      clearChannelOverrideInternal(context, channelId)
    }

    AsyncFunction("epgCancelAndPurge") {
      runBlocking(Dispatchers.IO) {
        val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@runBlocking false
        getEpgCoordinator(context).cancelAndPurge()
        true
      }
    }

    AsyncFunction("epgGetDatabaseSize") {
      runBlocking(Dispatchers.IO) {
        val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@runBlocking 0L
        getEpgDb(context).getDatabaseSize()
      }
    }

    AsyncFunction("epgGetSources") {
      runBlocking(Dispatchers.IO) {
        val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@runBlocking emptyList<Map<String, Any?>>()
        getDb(context).getEpgSources()
      }
    }

    AsyncFunction("epgAddSource") { name: String, url: String, allowLan: Boolean?, priority: Int? ->
      runBlocking(Dispatchers.IO) {
        val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@runBlocking null

        validateEpgAddSourceUrlOrThrow(url, allowLan == true)

        val vault = getVault()
        if (!vault.ensurePersistentKeyAvailable()) {
          throw EpgCodedException(EpgErrorCode.EPG_VAULT_UNAVAILABLE, "Keystore unavailable; refusing to persist in fallback mode")
        }

        val id = "user_" + CatalogHashUtils.sha256Hex("user:$url").take(16)
        val encUrl = vault.encryptEpgSourceUrl(url, id, context)
        val urlDisplay = CatalogUrlVault.maskUrlForDisplay(url)

        val db = getDb(context)
        db.upsertEpgSource(
          id = id,
          name = name.ifBlank { "EPG Source" },
          urlEnc = encUrl,
          urlDisplay = urlDisplay,
          origin = "user",
          allowLan = (allowLan == true),
          priority = priority ?: 100,
          enabled = true
        )

        db.getEpgSource(id)
      }
    }

    AsyncFunction("epgDeleteSource") { sourceId: String ->
      runBlocking(Dispatchers.IO) {
        val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@runBlocking false
        getEpgCoordinator(context).deleteSource(sourceId)
        true
      }
    }

    AsyncFunction("epgSetSourceEnabled") { sourceId: String, enabled: Boolean ->
      runBlocking(Dispatchers.IO) {
        val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@runBlocking false
        getEpgCoordinator(context).setSourceEnabled(sourceId, enabled)
        true
      }
    }

    AsyncFunction("epgSetSourcePriority") { sourceId: String, priority: Int ->
      runBlocking(Dispatchers.IO) {
        val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@runBlocking false
        getEpgCoordinator(context).setSourcePriority(sourceId, priority)
        true
      }
    }

    AsyncFunction("epgResetSourceQuarantine") { sourceId: String ->
      runBlocking(Dispatchers.IO) {
        val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext ?: return@runBlocking false
        getEpgCoordinator(context).resetSourceQuarantine(sourceId)
      }
    }

    AsyncFunction("epgValidateSourceUrl") { url: String, allowLan: Boolean? ->
      runBlocking(Dispatchers.IO) {
        validateEpgSourceUrlInternal(url, allowLan == true)
      }
    }
  }

  internal fun validateEpgSourceUrlInternal(
    url: String,
    allowLan: Boolean,
    dnsResolver: DnsResolver = SystemDnsResolver
  ): Map<String, Any?> {
    return try {
      val rawUri = URI(url)
      val scheme = rawUri.scheme?.lowercase() ?: ""
      if (scheme != "http" && scheme != "https") {
        return mapOf(
          "valid" to false,
          "isLan" to false,
          "errorCode" to "INVALID_SCHEME",
          "errorMessage" to "Protocol must be http or https"
        )
      }
      if (rawUri.rawUserInfo != null) {
        return mapOf(
          "valid" to false,
          "isLan" to false,
          "errorCode" to EpgErrorCode.EPG_SSRF_BLOCKED.name,
          "errorMessage" to "Credentials in URL are not allowed"
        )
      }
      if (rawUri.port == 5555) {
        return mapOf(
          "valid" to false,
          "isLan" to false,
          "errorCode" to "PORT_BLOCKED",
          "errorMessage" to "Port 5555 (ADB) is blocked"
        )
      }
      val host = SafeHttpFetcher.normalizeAndValidateHost(rawUri)
      val resolved = dnsResolver.resolve(host)
      if (resolved.isEmpty()) {
        return mapOf(
          "valid" to false,
          "isLan" to false,
          "errorCode" to "VALIDATION_FAILED",
          "errorMessage" to "Host did not resolve to any IP address"
        )
      }
      var isLan = false
      for (addr in resolved) {
        val verdict = IpAddressPolicy.evaluate(addr, IpPolicyMode.ALLOW_RFC1918_LAN)
        if (verdict == IpVerdict.DISALLOWED) {
          return mapOf(
            "valid" to false,
            "isLan" to false,
            "errorCode" to "IP_DISALLOWED",
            "errorMessage" to "Loopback or metadata IP blocked"
          )
        }
        if (verdict == IpVerdict.ALLOWED_LAN) isLan = true
      }
      val masked = CatalogUrlVault.maskUrlForDisplay(url)
      if (isLan && !allowLan) {
        return mapOf(
          "valid" to false,
          "isLan" to true,
          "maskedUrl" to masked,
          "errorCode" to EpgErrorCode.EPG_SSRF_BLOCKED.name,
          "errorMessage" to "Private LAN IP requires explicit opt-in"
        )
      }
      mapOf("valid" to true, "isLan" to isLan, "maskedUrl" to masked)
    } catch (e: EpgCodedException) {
      mapOf(
        "valid" to false,
        "isLan" to false,
        "errorCode" to e.errorCode.name,
        "errorMessage" to "URL failed security validation"
      )
    } catch (e: com.ashuchan.tvmemory.EpgCodedException) {
      // SafeHttpFetcher.kt defines a separate com.ashuchan.tvmemory.EpgCodedException
      mapOf(
        "valid" to false,
        "isLan" to false,
        "errorCode" to e.errorCode.name,
        "errorMessage" to "URL failed security validation"
      )
    } catch (_: Throwable) {
      mapOf(
        "valid" to false,
        "isLan" to false,
        "errorCode" to "VALIDATION_FAILED",
        "errorMessage" to "Invalid URL or host resolution failed"
      )
    }
  }

  internal fun validateEpgAddSourceUrlOrThrow(
    url: String,
    allowLan: Boolean,
    dnsResolver: DnsResolver = SystemDnsResolver
  ): Boolean {
    val rawUri = try {
      URI(url)
    } catch (_: Throwable) {
      throw EpgCodedException(EpgErrorCode.EPG_HTTP_ERROR, "Invalid URL format")
    }
    val scheme = rawUri.scheme?.lowercase() ?: ""
    if (scheme != "http" && scheme != "https") {
      throw EpgCodedException(EpgErrorCode.EPG_SSRF_BLOCKED, "Only HTTP and HTTPS protocols allowed")
    }
    if (rawUri.rawUserInfo != null) {
      throw EpgCodedException(EpgErrorCode.EPG_SSRF_BLOCKED, "Credentials in URL are not allowed")
    }
    if (rawUri.port == 5555) {
      throw EpgCodedException(EpgErrorCode.EPG_SSRF_BLOCKED, "Port 5555 (ADB daemon) is strictly forbidden")
    }
    val host = try {
      SafeHttpFetcher.normalizeAndValidateHost(rawUri)
    } catch (e: com.ashuchan.tvmemory.EpgCodedException) {
      val mapped = runCatching { EpgErrorCode.valueOf(e.errorCode.name) }.getOrDefault(EpgErrorCode.EPG_SSRF_BLOCKED)
      throw EpgCodedException(mapped, "Host failed security validation")
    }
    val resolved = dnsResolver.resolve(host)
    if (resolved.isEmpty()) {
      throw EpgCodedException(EpgErrorCode.EPG_SSRF_BLOCKED, "Host did not resolve to any IP address")
    }
    var isLan = false
    for (addr in resolved) {
      val verdict = IpAddressPolicy.evaluate(addr, IpPolicyMode.ALLOW_RFC1918_LAN)
      if (verdict == IpVerdict.DISALLOWED) {
        throw EpgCodedException(EpgErrorCode.EPG_SSRF_BLOCKED, "Disallowed IP address")
      }
      if (verdict == IpVerdict.ALLOWED_LAN) isLan = true
    }
    if (isLan && !allowLan) {
      throw EpgCodedException(EpgErrorCode.EPG_SSRF_BLOCKED, "Private LAN IP requires explicit opt-in")
    }
    return isLan
  }

  private fun serializeProgram(p: EpgProgram): Map<String, Any?> {
    return mapOf(
      "channelId" to p.channelId,
      "startEpochMs" to p.startEpochMs,
      "endEpochMs" to p.endEpochMs,
      "title" to p.title,
      "subTitle" to p.subTitle,
      "description" to p.description,
      "category" to p.category,
      "episodeLabel" to p.episodeLabel,
      "iconUrl" to p.iconUrl
    )
  }

  internal fun getCapabilitiesMap(context: Context?): Map<String, Any> {
    val isLowRam = if (context != null) MemoryBudgetContract.isLowRamDevice(context) else true
    val tier = if (context != null) MemoryBudgetContract.getTier(context).key else DeviceTier.LOW_RAM.key
    var totalMem = 1L * 1024L * 1024L * 1024L
    if (context != null) {
      val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
      val memInfo = ActivityManager.MemoryInfo()
      am?.getMemoryInfo(memInfo)
      if (memInfo.totalMem > 0L) {
        totalMem = memInfo.totalMem
      }
    }
    return mapOf(
      "isLowRamDevice" to isLowRam,
      "isOnline" to true,
      "totalMemBytes" to totalMem,
      "ramTier" to tier
    )
  }

  internal fun getStatusMap(context: Context?): Map<String, Any> {
    val isLowRam = if (context != null) MemoryBudgetContract.isLowRamDevice(context) else true
    val tier = if (context != null) MemoryBudgetContract.getTier(context).key else DeviceTier.LOW_RAM.key
    var totalMem = 1L * 1024L * 1024L * 1024L
    var availMem = 256L * 1024L * 1024L
    var threshold = 256L * 1024L * 1024L
    var lowMem = true
    if (context != null) {
      val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
      val memInfo = ActivityManager.MemoryInfo()
      am?.getMemoryInfo(memInfo)
      if (memInfo.totalMem > 0L) {
        totalMem = memInfo.totalMem
      }
      availMem = memInfo.availMem
      threshold = memInfo.threshold
      lowMem = memInfo.lowMemory
    }
    return mapOf(
      "isLowRamDevice" to isLowRam,
      "totalMemBytes" to totalMem,
      "availableMemBytes" to availMem,
      "thresholdBytes" to threshold,
      "lowMemory" to lowMem,
      "ramTier" to tier
    )
  }

  internal fun getBudgetMap(context: Context?): Map<String, Any> {
    val tier = if (context != null) MemoryBudgetContract.getTier(context) else DeviceTier.LOW_RAM
    val budget = MemoryBudgetContract.getBudget(tier)
    return mapOf(
      "processPss" to mapOf(
        "targetMb" to budget.processPss.targetMb,
        "maxCeilingMb" to budget.processPss.maxCeilingMb,
        "osCeilingMb" to budget.processPss.osCeilingMb
      ),
      "anonSwap" to mapOf(
        "targetMb" to budget.anonSwap.targetMb,
        "maxCeilingMb" to budget.anonSwap.maxCeilingMb
      ),
      "graphicsMemory" to mapOf(
        "targetMb" to budget.graphicsMemory.targetMb,
        "maxCeilingMb" to budget.graphicsMemory.maxCeilingMb
      ),
      "glideRam" to mapOf(
        "memoryCacheMb" to budget.glideRam.memoryCacheMb,
        "bitmapPoolMb" to budget.glideRam.bitmapPoolMb,
        "totalMb" to budget.glideRam.totalMb
      ),
      "glideDiskCache" to mapOf(
        "maxMb" to budget.glideDiskCache.maxMb,
        "directory" to budget.glideDiskCache.directory
      ),
      "iptvSqliteCatalog" to mapOf(
        "maxMb" to budget.iptvSqliteCatalog.maxMb,
        "autoVacuum" to budget.iptvSqliteCatalog.autoVacuum,
        "walMode" to budget.iptvSqliteCatalog.walMode
      ),
      "jiotvSqliteCatalog" to mapOf(
        "maxMb" to budget.jiotvSqliteCatalog.maxMb,
        "epgRetentionHours" to budget.jiotvSqliteCatalog.epgRetentionHours
      ),
      "iptvEpgSqlite" to mapOf(
        "maxMb" to budget.iptvEpgSqlite.maxMb,
        "retentionPastHours" to budget.iptvEpgSqlite.retentionPastHours,
        "retentionFutureHours" to budget.iptvEpgSqlite.retentionFutureHours,
        "maxCompressedMb" to budget.iptvEpgSqlite.maxCompressedMb,
        "maxDecompressedMb" to budget.iptvEpgSqlite.maxDecompressedMb,
        "maxProgramsPerSync" to budget.iptvEpgSqlite.maxProgramsPerSync
      ),
      "asyncStorage" to mapOf(
        "maxKb" to budget.asyncStorage.maxKb,
        "maxBytes" to budget.asyncStorage.maxBytes
      ),
      "tokenCoordinator" to mapOf(
        "maxEntries" to budget.tokenCoordinator.maxEntries
      ),
      "jioTvMedia3Buffer" to mapOf(
        "minBufferMs" to budget.jioTvMedia3Buffer.minBufferMs,
        "maxBufferMs" to budget.jioTvMedia3Buffer.maxBufferMs,
        "bufferForPlaybackMs" to budget.jioTvMedia3Buffer.bufferForPlaybackMs,
        "bufferForPlaybackAfterRebufferMs" to budget.jioTvMedia3Buffer.bufferForPlaybackAfterRebufferMs,
        "backBufferMs" to budget.jioTvMedia3Buffer.backBufferMs,
        "targetBufferBytes" to budget.jioTvMedia3Buffer.targetBufferBytes,
        "enableLivePreviews" to budget.jioTvMedia3Buffer.enableLivePreviews
      ),
      "flatList" to mapOf(
        "windowSize" to budget.flatList.windowSize,
        "removeClippedSubviews" to budget.flatList.removeClippedSubviews,
        "maxToRenderPerBatch" to budget.flatList.maxToRenderPerBatch,
        "initialNumToRender" to budget.flatList.initialNumToRender,
        "updateCellsBatchingPeriod" to budget.flatList.updateCellsBatchingPeriod,
        "cachePolicy" to budget.flatList.cachePolicy
      ),
      "imagePolicy" to mapOf(
        "cachePolicy" to "memory-disk",
        "format" to if (tier == DeviceTier.LOW_RAM) "RGB_565" else "ARGB_8888"
      ),
      "performanceTargets" to mapOf(
        "maxJankPercent" to budget.performanceTargets.maxJankPercent,
        "p95FrameTimeMs" to budget.performanceTargets.p95FrameTimeMs,
        "coldBootSplashCeilingMs" to budget.performanceTargets.coldBootSplashCeilingMs,
        "bypassIntroVideo" to budget.performanceTargets.bypassIntroVideo
      )
    )
  }

  internal fun clearGlideCachesMap(context: Context?): Map<String, Any> {
    return if (context != null) {
      TvMemoryRegistry.performLazyGlideTrim(context, ComponentCallbacks2.TRIM_MEMORY_COMPLETE)
      mapOf("cleared" to true, "bytesFreed" to 0)
    } else {
      mapOf("cleared" to false, "bytesFreed" to 0)
    }
  }

  internal fun trimMemoryInternal(level: Int, context: Context?): Boolean {
    if (context != null) {
      val enforced = TvMemoryGovernor.onTrimMemory(context, level)
      if (!governorListenerRegistered.get() || !enforced) {
        emitMemoryTrimEvent(level)
      }
    } else {
      TvMemoryRegistry.onTrimMemory(level)
      emitMemoryTrimEvent(level)
    }
    return true
  }

  internal fun getProcessMemoryStatsMap(context: Context?): Map<String, Any> {
    if (context != null) {
      TvMemoryGovernor.init(context)
      TvMemoryGovernor.deescalateTierIfHealthy(context, reason = "getProcessMemoryStats")
    }

    var pssKb = Debug.getPss()
    var anonSwapKb = 0L
    var graphicsKb = 0L

    try {
      val memInfo = Debug.MemoryInfo()
      Debug.getMemoryInfo(memInfo)
      if (memInfo.totalPss > 0) {
        pssKb = memInfo.totalPss.toLong()
      }
      val javaHeap = memInfo.getMemoryStat("summary.java-heap")?.toLongOrNull() ?: 0L
      val nativeHeap = memInfo.getMemoryStat("summary.native-heap")?.toLongOrNull() ?: 0L
      val privateOther = memInfo.getMemoryStat("summary.private-other")?.toLongOrNull() ?: 0L
      val swap = memInfo.getMemoryStat("summary.total-swap")?.toLongOrNull() ?: 0L
      anonSwapKb = javaHeap + nativeHeap + privateOther + swap
      graphicsKb = memInfo.getMemoryStat("summary.graphics")?.toLongOrNull() ?: (pssKb / 8L)
    } catch (_: Throwable) {}

    val catalogDbBytes = if (context != null) {
      val f = File(context.noBackupFilesDir, "doggytv_catalog.db")
      val wal = File(context.noBackupFilesDir, "doggytv_catalog.db-wal")
      val shm = File(context.noBackupFilesDir, "doggytv_catalog.db-shm")
      (if (f.exists()) f.length() else 0L) +
      (if (wal.exists()) wal.length() else 0L) +
      (if (shm.exists()) shm.length() else 0L)
    } else 0L

    val jioDbBytes = if (context != null) {
      val f = File(context.noBackupFilesDir, "jiotv_cache.db")
      val wal = File(context.noBackupFilesDir, "jiotv_cache.db-wal")
      val shm = File(context.noBackupFilesDir, "jiotv_cache.db-shm")
      (if (f.exists()) f.length() else 0L) +
      (if (wal.exists()) wal.length() else 0L) +
      (if (shm.exists()) shm.length() else 0L)
    } else 0L

    val epgDbBytes = if (context != null) {
      val f = File(context.noBackupFilesDir, "doggytv_epg.db")
      val wal = File(context.noBackupFilesDir, "doggytv_epg.db-wal")
      val shm = File(context.noBackupFilesDir, "doggytv_epg.db-shm")
      (if (f.exists()) f.length() else 0L) +
      (if (wal.exists()) wal.length() else 0L) +
      (if (shm.exists()) shm.length() else 0L)
    } else 0L

    val glideDiskBytes = if (context != null) {
      val dir = File(context.cacheDir, "image_manager_disk_cache")
      if (dir.exists() && dir.isDirectory) {
        dir.walkTopDown().filter { it.isFile }.map { it.length() }.sum()
      } else 0L
    } else 0L

    val asyncStorageBytes = if (context != null) {
      val dbFile = context.getDatabasePath("RKStorage")
      if (dbFile != null && dbFile.exists()) {
        val parent = dbFile.parentFile
        val wal = if (parent != null) File(parent, "RKStorage-wal") else null
        val shm = if (parent != null) File(parent, "RKStorage-shm") else null
        val journal = if (parent != null) File(parent, "RKStorage-journal") else null
        dbFile.length() +
          (if (wal?.exists() == true) wal.length() else 0L) +
          (if (shm?.exists() == true) shm.length() else 0L) +
          (if (journal?.exists() == true) journal.length() else 0L)
      } else {
        val dir = File(context.filesDir, "RKStorage")
        if (dir.exists() && dir.isDirectory) {
          dir.walkTopDown().filter { it.isFile }.map { it.length() }.sum()
        } else {
          val db = File(context.filesDir, "RKStorage.db")
          if (db.exists()) db.length() else 0L
        }
      }
    } else 0L

    return mapOf(
      "processPssBytes" to (pssKb * 1024L).coerceAtLeast(0L),
      "anonSwapBytes" to (anonSwapKb * 1024L).coerceAtLeast(0L),
      "graphicsBytes" to (graphicsKb * 1024L).coerceAtLeast(0L),
      "catalogDbBytes" to catalogDbBytes,
      "jioDbBytes" to jioDbBytes,
      "epgDbBytes" to epgDbBytes,
      "glideDiskBytes" to glideDiskBytes,
      "asyncStorageBytes" to asyncStorageBytes,
      "activePressureTier" to TvMemoryGovernor.getActivePressureTier().key,
      "governorMode" to TvMemoryGovernor.getMode().key
    )
  }

  internal fun purgeAllCachesInternal(context: Context?): Map<String, Any> {
    var bytesFreed = 0L
    if (context != null) {
      TvMemoryRegistry.performLazyGlideTrim(context, ComponentCallbacks2.TRIM_MEMORY_COMPLETE)
      TvMemoryRegistry.onLowMemory()

      val db = dbInstance
      if (db != null) {
        val initialSize = db.getDatabaseSize()
        db.vacuumAndCheckpointCache()
        val finalSize = db.getDatabaseSize()
        bytesFreed += (initialSize - finalSize).coerceAtLeast(0L)
      }

      val coord = getEpgCoordinator(context)
      val initialEpgBytes = getEpgDb(context).getDatabaseSize()
      runBlocking(Dispatchers.IO) {
        coord.cancelAndPurge()
      }
      bytesFreed += initialEpgBytes

      TvMemoryGovernor.onPostPurge(context, bytesFreed)
    }

    return mapOf(
      "cleared" to true,
      "bytesFreed" to bytesFreed
    )
  }

  @OptIn(kotlinx.coroutines.InternalCoroutinesApi::class)
  internal suspend fun <T> withCancellationSignal(block: (CancellationSignal) -> T): T {
    val signal = CancellationSignal()
    val job = currentCoroutineContext()[Job]
    // onCancelling = true fires immediately when cancel() is called while rawQuery() blocks.
    val handle = job?.invokeOnCompletion(onCancelling = true, invokeImmediately = true) { cause ->
      if (cause != null) {
        signal.cancel()
      }
    }
    try {
      if (!currentCoroutineContext().isActive) {
        signal.cancel()
        throw CancellationException("EPG_SEARCH_CANCELLED")
      }
      return block(signal)
    } finally {
      handle?.dispose()
    }
  }

  internal suspend fun <T> runDbFailClosed(fallback: T, block: suspend () -> T): T = try {
    withContext(Dispatchers.IO) { block() }
  } catch (ce: CancellationException) {
    throw ce
  } catch (_: SQLiteException) {
    fallback
  } catch (_: IllegalStateException) {
    fallback
  }

  internal suspend fun setChannelOverrideInternal(
    context: Context,
    channelId: String,
    sourceId: String,
    xmltvId: String,
    timeShiftMin: Int?
  ): Boolean = runDbFailClosed(false) {
    getEpgCoordinator(context).setChannelOverride(channelId, sourceId, xmltvId, timeShiftMin ?: 0)
  }

  internal suspend fun getChannelOverrideInternal(
    context: Context,
    channelId: String
  ): Map<String, Any?>? = runDbFailClosed(null) {
    getDb(context).getChannelEpgOverride(channelId)
  }

  internal suspend fun clearChannelOverrideInternal(
    context: Context,
    channelId: String
  ): Boolean = runDbFailClosed(false) {
    getEpgCoordinator(context).clearChannelOverride(channelId)
  }

  internal suspend fun searchSourceChannelsInternal(
    context: Context,
    sourceId: String,
    query: String,
    limit: Int?
  ): List<Map<String, Any?>> = runDbFailClosed(emptyList()) {
    withCancellationSignal { signal ->
      getEpgDb(context).searchSourceChannels(sourceId, query, limit ?: 30, signal).map { ch ->
        mapOf(
          "epgChannelPk" to ch.epgChannelPk.toDouble(),
          "sourceId" to ch.sourceId,
          "xmltvId" to ch.xmltvId,
          "displayName" to ch.displayName,
          "iconUrl" to ch.iconUrl
        )
      }
    }
  }

  internal suspend fun searchProgramsInternal(
    context: Context,
    query: String,
    nowMs: Double?,
    limit: Int?
  ): List<Map<String, Any?>> = runDbFailClosed(emptyList()) {
    // Guard non-finite doubles BEFORE .toLong() (Double.NaN.toLong() evaluates to 0L).
    if (nowMs != null && !nowMs.isFinite()) {
      return@runDbFailClosed emptyList()
    }
    val resolvedNowMs = if (nowMs != null) nowMs.toLong() else System.currentTimeMillis()
    if (resolvedNowMs < 0L || resolvedNowMs > EpgCacheDb.MAX_EPOCH_MS) {
      return@runDbFailClosed emptyList()
    }
    withCancellationSignal { signal ->
      getEpgDb(context).searchPrograms(query, resolvedNowMs, limit ?: EpgCacheDb.MAX_PROGRAM_SEARCH_LIMIT, signal).map { row ->
        mapOf(
          "channelId" to row.channelId,
          "sourceId" to row.sourceId,
          "startEpochMs" to row.startEpochMs.toDouble(),
          "endEpochMs" to row.endEpochMs.toDouble(),
          "title" to row.title,
          "subTitle" to row.subTitle,
          "category" to row.category,
          "episodeLabel" to row.episodeLabel,
          "effectiveShiftMin" to row.effectiveShiftMin,
          "matchTier" to row.matchTier
        )
      }
    }
  }
}
