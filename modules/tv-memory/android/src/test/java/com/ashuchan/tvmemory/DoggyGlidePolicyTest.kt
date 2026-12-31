package com.ashuchan.tvmemory

import android.content.ComponentCallbacks2
import androidx.test.core.app.ApplicationProvider
import com.bumptech.glide.Glide
import com.bumptech.glide.GlideBuilder
import com.bumptech.glide.load.DecodeFormat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class DoggyGlidePolicyTest {

  @Test
  fun testConfigCalculations() {
    val lowConfig = DoggyGlidePolicy.calculateConfig(DeviceTier.LOW_RAM)
    assertEquals(16L * 1024L * 1024L, lowConfig.memoryCacheBytes)
    assertEquals(8L * 1024L * 1024L, lowConfig.bitmapPoolBytes)
    assertEquals(40L * 1024L * 1024L, lowConfig.diskCacheBytes)
    assertEquals("image_manager_disk_cache", lowConfig.diskCacheDirectory)
    assertEquals(DecodeFormat.PREFER_RGB_565, lowConfig.decodeFormat)

    val stdConfig = DoggyGlidePolicy.calculateConfig(DeviceTier.STANDARD)
    assertEquals(32L * 1024L * 1024L, stdConfig.memoryCacheBytes)
    assertEquals(16L * 1024L * 1024L, stdConfig.bitmapPoolBytes)
    assertEquals(80L * 1024L * 1024L, stdConfig.diskCacheBytes)
    assertEquals("image_manager_disk_cache", stdConfig.diskCacheDirectory)
    assertEquals(DecodeFormat.PREFER_ARGB_8888, stdConfig.decodeFormat)

    val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    val contextConfig = DoggyGlidePolicy.calculateConfig(context)
    assertNotNull(contextConfig)
  }

  @Test
  fun testApplyBoundsToGlideBuilder() {
    val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    val builder = GlideBuilder()
    DoggyGlidePolicy.applyBounds(context, builder)
  }

  @Test
  fun testHandleTrimExecution() {
    val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    val glide = Glide.get(context)
    assertNotNull(glide)

    // Below UI_HIDDEN (e.g. RUNNING_MODERATE) no-ops
    DoggyGlidePolicy.handleTrim(glide, ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE)

    // UI_HIDDEN trims memory (level 20)
    DoggyGlidePolicy.handleTrim(glide, ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN)

    // BACKGROUND trims memory (level 40)
    DoggyGlidePolicy.handleTrim(glide, ComponentCallbacks2.TRIM_MEMORY_BACKGROUND)

    // MODERATE trims memory (level 60)
    DoggyGlidePolicy.handleTrim(glide, ComponentCallbacks2.TRIM_MEMORY_MODERATE)

    // RUNNING_CRITICAL clears memory (level 15)
    DoggyGlidePolicy.handleTrim(glide, ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)

    // COMPLETE clears memory (level 80)
    DoggyGlidePolicy.handleTrim(glide, ComponentCallbacks2.TRIM_MEMORY_COMPLETE)
  }
}
