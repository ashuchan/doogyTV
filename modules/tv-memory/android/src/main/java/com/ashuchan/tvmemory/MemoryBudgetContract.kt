package com.ashuchan.tvmemory

import android.app.ActivityManager
import android.content.Context
import android.util.Log

data class ProcessBudget(
  val targetMb: Int,
  val maxCeilingMb: Int,
  val osCeilingMb: Int
)

data class AnonSwapBudget(
  val targetMb: Int,
  val maxCeilingMb: Int
)

data class GraphicsMemoryBudget(
  val targetMb: Int,
  val maxCeilingMb: Int
)

data class GlideRamBudget(
  val memoryCacheMb: Int,
  val bitmapPoolMb: Int,
  val totalMb: Int
)

data class GlideDiskCacheBudget(
  val maxMb: Int,
  val directory: String
)

data class IptvSqliteBudget(
  val maxMb: Int,
  val autoVacuum: String,
  val walMode: Boolean
)

data class JioTvSqliteBudget(
  val maxMb: Int,
  val epgRetentionHours: Int
)

data class IptvEpgSqliteBudget(
  val maxMb: Int,
  val retentionPastHours: Int,
  val retentionFutureHours: Int,
  val maxCompressedMb: Int,
  val maxDecompressedMb: Int,
  val maxProgramsPerSync: Int
)

data class AsyncStorageBudget(
  val maxKb: Int,
  val maxBytes: Long
)

data class TokenCoordinatorBudget(
  val maxEntries: Int
)

data class JioTvMedia3BufferBudget(
  val minBufferMs: Int,
  val maxBufferMs: Int,
  val bufferForPlaybackMs: Int,
  val bufferForPlaybackAfterRebufferMs: Int,
  val backBufferMs: Int,
  val targetBufferBytes: Int,
  val enableLivePreviews: Boolean
)

data class FlatListBudget(
  val windowSize: Int,
  val removeClippedSubviews: Boolean,
  val maxToRenderPerBatch: Int,
  val initialNumToRender: Int,
  val updateCellsBatchingPeriod: Int,
  val cachePolicy: String
)

data class PerformanceTargetsBudget(
  val maxJankPercent: Double,
  val p95FrameTimeMs: Double,
  val coldBootSplashCeilingMs: Long,
  val bypassIntroVideo: Boolean
)

data class TierBudget(
  val tier: DeviceTier,
  val processPss: ProcessBudget,
  val anonSwap: AnonSwapBudget,
  val graphicsMemory: GraphicsMemoryBudget,
  val glideRam: GlideRamBudget,
  val glideDiskCache: GlideDiskCacheBudget,
  val iptvSqliteCatalog: IptvSqliteBudget,
  val jiotvSqliteCatalog: JioTvSqliteBudget,
  val iptvEpgSqlite: IptvEpgSqliteBudget,
  val asyncStorage: AsyncStorageBudget,
  val tokenCoordinator: TokenCoordinatorBudget,
  val jioTvMedia3Buffer: JioTvMedia3BufferBudget,
  val flatList: FlatListBudget,
  val performanceTargets: PerformanceTargetsBudget
)

object MemoryBudgetContract {
  private const val TAG = "MemoryBudgetContract"
  const val LOW_RAM_TOTAL_MEM_BYTES_CEILING = 1717986918L // 1.6 GB
  const val LOW_RAM_TOTAL_MEM_MB_CEILING = 1600

  val LOW_RAM = TierBudget(
    tier = DeviceTier.LOW_RAM,
    processPss = ProcessBudget(targetMb = 210, maxCeilingMb = 260, osCeilingMb = 280),
    anonSwap = AnonSwapBudget(targetMb = 120, maxCeilingMb = 160),
    graphicsMemory = GraphicsMemoryBudget(targetMb = 35, maxCeilingMb = 40),
    glideRam = GlideRamBudget(memoryCacheMb = 16, bitmapPoolMb = 8, totalMb = 24),
    glideDiskCache = GlideDiskCacheBudget(maxMb = 40, directory = "image_manager_disk_cache"),
    iptvSqliteCatalog = IptvSqliteBudget(maxMb = 15, autoVacuum = "INCREMENTAL", walMode = true),
    jiotvSqliteCatalog = JioTvSqliteBudget(maxMb = 25, epgRetentionHours = 24),
    iptvEpgSqlite = IptvEpgSqliteBudget(
      maxMb = 12,
      retentionPastHours = 2,
      retentionFutureHours = 24,
      maxCompressedMb = 12,
      maxDecompressedMb = 64,
      maxProgramsPerSync = 25000
    ),
    asyncStorage = AsyncStorageBudget(maxKb = 512, maxBytes = 524288L),
    tokenCoordinator = TokenCoordinatorBudget(maxEntries = 64),
    jioTvMedia3Buffer = JioTvMedia3BufferBudget(
      minBufferMs = 4000,
      maxBufferMs = 12000,
      bufferForPlaybackMs = 1000,
      bufferForPlaybackAfterRebufferMs = 2000,
      backBufferMs = 0,
      targetBufferBytes = 12582912,
      enableLivePreviews = false
    ),
    flatList = FlatListBudget(
      windowSize = 5,
      removeClippedSubviews = false,
      maxToRenderPerBatch = 5,
      initialNumToRender = 6,
      updateCellsBatchingPeriod = 50,
      cachePolicy = "memory-disk"
    ),
    performanceTargets = PerformanceTargetsBudget(
      maxJankPercent = 15.0,
      p95FrameTimeMs = 24.0,
      coldBootSplashCeilingMs = 3500L,
      bypassIntroVideo = true
    )
  )

  val STANDARD = TierBudget(
    tier = DeviceTier.STANDARD,
    processPss = ProcessBudget(targetMb = 300, maxCeilingMb = 360, osCeilingMb = 384),
    anonSwap = AnonSwapBudget(targetMb = 180, maxCeilingMb = 220),
    graphicsMemory = GraphicsMemoryBudget(targetMb = 48, maxCeilingMb = 64),
    glideRam = GlideRamBudget(memoryCacheMb = 32, bitmapPoolMb = 16, totalMb = 48),
    glideDiskCache = GlideDiskCacheBudget(maxMb = 80, directory = "image_manager_disk_cache"),
    iptvSqliteCatalog = IptvSqliteBudget(maxMb = 25, autoVacuum = "INCREMENTAL", walMode = true),
    jiotvSqliteCatalog = JioTvSqliteBudget(maxMb = 25, epgRetentionHours = 48),
    iptvEpgSqlite = IptvEpgSqliteBudget(
      maxMb = 24,
      retentionPastHours = 4,
      retentionFutureHours = 48,
      maxCompressedMb = 24,
      maxDecompressedMb = 128,
      maxProgramsPerSync = 60000
    ),
    asyncStorage = AsyncStorageBudget(maxKb = 1024, maxBytes = 1048576L),
    tokenCoordinator = TokenCoordinatorBudget(maxEntries = 64),
    jioTvMedia3Buffer = JioTvMedia3BufferBudget(
      minBufferMs = 5000,
      maxBufferMs = 20000,
      bufferForPlaybackMs = 1500,
      bufferForPlaybackAfterRebufferMs = 3000,
      backBufferMs = 5000,
      targetBufferBytes = 20971520,
      enableLivePreviews = true
    ),
    flatList = FlatListBudget(
      windowSize = 7,
      removeClippedSubviews = false,
      maxToRenderPerBatch = 8,
      initialNumToRender = 8,
      updateCellsBatchingPeriod = 50,
      cachePolicy = "memory-disk"
    ),
    performanceTargets = PerformanceTargetsBudget(
      maxJankPercent = 10.0,
      p95FrameTimeMs = 16.6,
      coldBootSplashCeilingMs = 3500L,
      bypassIntroVideo = false
    )
  )

  fun resolveTier(totalMemBytes: Long, isLowRamDevice: Boolean): DeviceTier {
    if (isLowRamDevice) return DeviceTier.LOW_RAM
    if (totalMemBytes <= 0L) return DeviceTier.LOW_RAM
    return if (totalMemBytes <= LOW_RAM_TOTAL_MEM_BYTES_CEILING) {
      DeviceTier.LOW_RAM
    } else {
      DeviceTier.STANDARD
    }
  }

  fun isLowRamDevice(context: Context): Boolean {
    return try {
      val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
      if (am == null) {
        Log.w(TAG, "ActivityManager is null, failing closed to low-RAM")
        true
      } else {
        val memInfo = ActivityManager.MemoryInfo()
        am.getMemoryInfo(memInfo)
        resolveTier(memInfo.totalMem, am.isLowRamDevice) == DeviceTier.LOW_RAM
      }
    } catch (t: Throwable) {
      Log.e(TAG, "Failed to resolve low-RAM status, failing closed to low-RAM", t)
      true
    }
  }

  fun getTier(context: Context): DeviceTier {
    return if (isLowRamDevice(context)) DeviceTier.LOW_RAM else DeviceTier.STANDARD
  }

  fun getBudget(tier: DeviceTier): TierBudget {
    return when (tier) {
      DeviceTier.LOW_RAM -> LOW_RAM
      DeviceTier.STANDARD -> STANDARD
    }
  }

  fun getBudget(context: Context): TierBudget {
    return getBudget(getTier(context))
  }
}
