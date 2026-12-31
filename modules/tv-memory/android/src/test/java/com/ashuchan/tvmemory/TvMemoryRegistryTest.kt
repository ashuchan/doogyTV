package com.ashuchan.tvmemory

import android.content.ComponentCallbacks2
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.shadows.ShadowLooper
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

@RunWith(RobolectricTestRunner::class)
class TvMemoryRegistryTest {

  @Before
  fun setUp() {
    TvMemoryRegistry.clearAllForTesting()
  }

  @Test
  fun testEmptyRegistryNoOpsSafely() {
    TvMemoryRegistry.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
    TvMemoryRegistry.onLowMemory()
  }

  @Test
  fun testThreadPolicyDispatchAndExceptionContainment() {
    val mainExecuted = AtomicBoolean(false)
    val ioLatch = CountDownLatch(1)
    val lowMemExecuted = AtomicBoolean(false)

    val mainTrimmer = object : TvMemoryRegistry.MemoryTrimmer {
      override val name = "MainTrimmer"
      override val threadPolicy = TvMemoryRegistry.ThreadPolicy.MAIN
      override fun onTrim(level: Int) {
        mainExecuted.set(true)
      }
      override fun onLowMemory() {
        lowMemExecuted.set(true)
      }
    }

    val explodingTrimmer = object : TvMemoryRegistry.MemoryTrimmer {
      override val name = "ExplodingTrimmer"
      override val threadPolicy = TvMemoryRegistry.ThreadPolicy.MAIN
      override fun onTrim(level: Int) {
        throw RuntimeException("Simulated trimmer failure")
      }
      override fun onLowMemory() {
        throw RuntimeException("Simulated low memory trimmer failure")
      }
    }

    val ioTrimmer = object : TvMemoryRegistry.MemoryTrimmer {
      override val name = "IoTrimmer"
      override val threadPolicy = TvMemoryRegistry.ThreadPolicy.IO
      override fun onTrim(level: Int) {
        ioLatch.countDown()
      }
      override fun onLowMemory() {}
    }

    TvMemoryRegistry.registerTrimmer(explodingTrimmer)
    TvMemoryRegistry.registerTrimmer(mainTrimmer)
    TvMemoryRegistry.registerTrimmer(ioTrimmer)

    // Trigger onTrimMemory
    TvMemoryRegistry.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
    ShadowLooper.idleMainLooper()

    // Main trimmer must run despite exploding trimmer exception
    assertTrue("Main trimmer should execute", mainExecuted.get())
    // IO trimmer must receive event
    assertTrue("IO trimmer should execute", ioLatch.await(3, TimeUnit.SECONDS))

    // Trigger onLowMemory
    TvMemoryRegistry.onLowMemory()
    ShadowLooper.idleMainLooper()
    assertTrue("Main trimmer onLowMemory should execute", lowMemExecuted.get())

    // Unregister
    TvMemoryRegistry.unregisterTrimmer(mainTrimmer)
    mainExecuted.set(false)
    TvMemoryRegistry.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN)
    ShadowLooper.idleMainLooper()
    assertTrue("Unregistered trimmer should not execute", !mainExecuted.get())
  }

  @Test
  fun testLazyGlideTrimDoesNotCrashWhenGlideUninitialized() {
    val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    // Should safely no-op without initializing Glide or throwing
    TvMemoryRegistry.performLazyGlideTrim(context, ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
    ShadowLooper.idleMainLooper()
  }

  @Test
  fun testLazyGlideTrimWhenGlideInitialized() {
    val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    // Initialize Glide
    val glide = com.bumptech.glide.Glide.get(context)
    assertNotNull(glide)

    // Level RUNNING_MODERATE (< UI_HIDDEN)
    TvMemoryRegistry.performLazyGlideTrim(context, ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE)
    ShadowLooper.idleMainLooper()

    // Level UI_HIDDEN
    TvMemoryRegistry.performLazyGlideTrim(context, ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN)
    ShadowLooper.idleMainLooper()

    // Level RUNNING_CRITICAL
    TvMemoryRegistry.performLazyGlideTrim(context, ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
    ShadowLooper.idleMainLooper()

    // Level COMPLETE
    TvMemoryRegistry.performLazyGlideTrim(context, ComponentCallbacks2.TRIM_MEMORY_COMPLETE)
    ShadowLooper.idleMainLooper()
    Thread.sleep(500)
  }

  @Test
  fun testPostOnMainFromMainThread() {
    var executed = false
    TvMemoryRegistry.postOnMain {
      executed = true
    }
    assertTrue("Should execute immediately on main thread", executed)

    // Verify exception in action does not escape
    TvMemoryRegistry.postOnMain {
      throw RuntimeException("Intentional main thread failure")
    }
  }

  @Test
  fun testPostOnMainFromBackgroundThread() {
    val executed = AtomicBoolean(false)
    val latch = CountDownLatch(1)
    val thread = Thread {
      TvMemoryRegistry.postOnMain {
        executed.set(true)
        latch.countDown()
      }
      TvMemoryRegistry.postOnMain {
        throw RuntimeException("Intentional posted failure")
      }
    }
    thread.start()
    thread.join(2000)
    ShadowLooper.idleMainLooper()
    assertTrue(latch.await(2, TimeUnit.SECONDS))
    assertTrue(executed.get())
  }

  @Test
  fun testIoTrimmerExceptionHandling() {
    val ioExplodingTrimmer = object : TvMemoryRegistry.MemoryTrimmer {
      override val name = "IoExplodingTrimmer"
      override val threadPolicy = TvMemoryRegistry.ThreadPolicy.IO
      override fun onTrim(level: Int) {
        throw RuntimeException("Simulated IO trim error")
      }
      override fun onLowMemory() {
        throw RuntimeException("Simulated IO low memory error")
      }
    }
    TvMemoryRegistry.registerTrimmer(ioExplodingTrimmer)
    TvMemoryRegistry.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
    TvMemoryRegistry.onLowMemory()
  }
}
