package com.ashuchan.tvmemory

import android.app.ActivityManager
import android.content.ComponentCallbacks2
import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class TvMemoryModule : Module() {

  @Volatile
  private var dbInstance: CatalogCacheDb? = null

  @Volatile
  private var vaultInstance: CatalogUrlVault? = null

  @Volatile
  private var coordinatorInstance: CatalogSyncCoordinator? = null

  internal fun getDb(context: Context): CatalogCacheDb {
    return dbInstance ?: synchronized(this) {
      dbInstance ?: CatalogCacheDb(context).also {
        dbInstance = it
        registerCatalogTrimmer(it, context)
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

  internal fun setInstancesForTesting(
    db: CatalogCacheDb? = null,
    vault: CatalogUrlVault? = null,
    coordinator: CatalogSyncCoordinator? = null
  ) {
    dbInstance = db
    vaultInstance = vault
    coordinatorInstance = coordinator
  }

  private fun registerCatalogTrimmer(db: CatalogCacheDb, context: Context) {
    val tier = MemoryBudgetContract.getTier(context)
    val hardCap = MemoryBudgetContract.getBudget(tier).iptvSqliteCatalog.maxMb * 1024L * 1024L
    TvMemoryRegistry.registerTrimmer(object : TvMemoryRegistry.MemoryTrimmer {
      override val name: String = "CatalogCacheDb"
      override val threadPolicy: TvMemoryRegistry.ThreadPolicy = TvMemoryRegistry.ThreadPolicy.IO
      override fun onTrim(level: Int) {
        if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) {
          db.pruneAndEnforceSizeCap(hardCap)
        }
      }
      override fun onLowMemory() {
        db.pruneAndEnforceSizeCap(hardCap)
      }
    })
  }

  override fun definition() = ModuleDefinition {
    Name("TvMemory")

    Events("onMemoryTrim")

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

    // --- Stage 2A Catalog Ingestion & Sync ---
    // Note: runBlocking(Dispatchers.IO) guarantees background thread offloading while remaining
    // fully compatible with Expo Module DSL overloads across React Native versions and Robolectric.
    AsyncFunction("catalogSyncPlaylist") { playlistId: String, url: String, name: String?, forceRefresh: Boolean? ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@AsyncFunction mapOf("status" to "error", "channelCount" to 0, "error" to "Context not available")
      kotlinx.coroutines.runBlocking(kotlinx.coroutines.Dispatchers.IO) {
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
      kotlinx.coroutines.runBlocking(kotlinx.coroutines.Dispatchers.IO) {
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

    Function("catalogDeletePlaylist") { playlistId: String ->
      val context = appContext.reactContext ?: appContext.currentActivity?.applicationContext
        ?: return@Function false
      getDb(context).deletePlaylist(playlistId)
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
    TvMemoryRegistry.onTrimMemory(level)
    if (context != null) {
      TvMemoryRegistry.performLazyGlideTrim(context, level)
    }
    try {
      sendEvent("onMemoryTrim", mapOf("level" to level))
    } catch (_: Throwable) {
      // Expected in standalone unit tests without JS event dispatcher
    }
    return true
  }
}
