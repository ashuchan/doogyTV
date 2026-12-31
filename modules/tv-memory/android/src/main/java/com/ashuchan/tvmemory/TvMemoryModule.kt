package com.ashuchan.tvmemory

import android.app.ActivityManager
import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class TvMemoryModule : Module() {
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
      TvMemoryRegistry.performLazyGlideTrim(context, android.content.ComponentCallbacks2.TRIM_MEMORY_COMPLETE)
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
