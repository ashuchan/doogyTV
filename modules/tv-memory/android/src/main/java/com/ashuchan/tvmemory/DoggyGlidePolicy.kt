package com.ashuchan.tvmemory

import android.content.ComponentCallbacks2
import android.content.Context
import android.util.Log
import com.bumptech.glide.Glide
import com.bumptech.glide.GlideBuilder
import com.bumptech.glide.load.DecodeFormat
import com.bumptech.glide.load.engine.bitmap_recycle.LruBitmapPool
import com.bumptech.glide.load.engine.cache.InternalCacheDiskCacheFactory
import com.bumptech.glide.load.engine.cache.LruResourceCache
import com.bumptech.glide.request.RequestOptions

data class DoggyGlideConfig(
  val memoryCacheBytes: Long,
  val bitmapPoolBytes: Long,
  val diskCacheBytes: Long,
  val diskCacheDirectory: String,
  val decodeFormat: DecodeFormat
)

object DoggyGlidePolicy {
  private const val MB_TO_BYTES = 1024L * 1024L

  fun calculateConfig(tier: DeviceTier): DoggyGlideConfig {
    val budget = MemoryBudgetContract.getBudget(tier)
    val isLowRam = tier == DeviceTier.LOW_RAM

    /**
     * DecodeFormat behavior note (NIT-01):
     * Glide v4 automatically upgrades images containing alpha channels to ARGB_8888
     * even when PREFER_RGB_565 is configured. This halves pixel memory (2 Bpp vs 4 Bpp)
     * for opaque channel posters while preserving transparency for channel logos.
     */
    val format = if (isLowRam) {
      DecodeFormat.PREFER_RGB_565
    } else {
      DecodeFormat.PREFER_ARGB_8888
    }

    return DoggyGlideConfig(
      memoryCacheBytes = budget.glideRam.memoryCacheMb * MB_TO_BYTES,
      bitmapPoolBytes = budget.glideRam.bitmapPoolMb * MB_TO_BYTES,
      diskCacheBytes = budget.glideDiskCache.maxMb * MB_TO_BYTES,
      diskCacheDirectory = budget.glideDiskCache.directory,
      decodeFormat = format
    )
  }

  fun calculateConfig(context: Context): DoggyGlideConfig {
    return calculateConfig(MemoryBudgetContract.getTier(context))
  }

  fun applyBounds(context: Context, builder: GlideBuilder) {
    val config = calculateConfig(context)

    builder.setMemoryCache(LruResourceCache(config.memoryCacheBytes))
    builder.setBitmapPool(LruBitmapPool(config.bitmapPoolBytes))
    builder.setDiskCache(
      InternalCacheDiskCacheFactory(
        context,
        config.diskCacheDirectory,
        config.diskCacheBytes
      )
    )

    builder.setDefaultRequestOptions(
      RequestOptions()
        .format(config.decodeFormat)
        .disallowHardwareConfig()
    )

    builder.setLogLevel(Log.ERROR)
  }

  fun handleTrim(glide: Glide, level: Int) {
    when {
      level >= ComponentCallbacks2.TRIM_MEMORY_COMPLETE ||
      level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL -> {
        glide.clearMemory()
      }
      level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN -> {
        glide.trimMemory(level)
      }
    }
  }
}
