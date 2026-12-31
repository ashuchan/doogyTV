package com.ashuchan.tvmemory

import android.content.ComponentCallbacks2
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.bumptech.glide.Glide
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.util.concurrent.CopyOnWriteArrayList

object TvMemoryRegistry {
  private const val TAG = "TvMemoryRegistry"

  enum class ThreadPolicy {
    MAIN,
    IO
  }

  interface MemoryTrimmer {
    val name: String
    val threadPolicy: ThreadPolicy
    fun onTrim(level: Int)
    fun onLowMemory()
  }

  private val trimmers = CopyOnWriteArrayList<MemoryTrimmer>()
  private val mainHandler = Handler(Looper.getMainLooper())
  private val ioScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

  fun registerTrimmer(trimmer: MemoryTrimmer) {
    synchronized(this) {
      trimmers.removeAll { it.name == trimmer.name }
      trimmers.add(trimmer)
    }
  }

  fun unregisterTrimmer(trimmer: MemoryTrimmer) {
    synchronized(this) {
      trimmers.removeAll { it.name == trimmer.name }
    }
  }

  fun unregisterTrimmerByName(name: String) {
    synchronized(this) {
      trimmers.removeAll { it.name == name }
    }
  }

  fun getRegisteredTrimmerNames(): List<String> = trimmers.map { it.name }

  fun onTrimMemory(level: Int) {
    for (trimmer in trimmers) {
      dispatchTrimmerAction(trimmer) { trimmer.onTrim(level) }
    }
  }

  fun onLowMemory() {
    for (trimmer in trimmers) {
      dispatchTrimmerAction(trimmer) { trimmer.onLowMemory() }
    }
  }

  fun performLazyGlideTrim(context: Context, level: Int) {
    try {
      if (!Glide.isInitialized()) {
        Log.d(TAG, "Glide is not initialized, skipping lazy trim")
        return
      }

      val appContext = context.applicationContext
      postOnMain {
        try {
          if (Glide.isInitialized()) {
            if (level >= ComponentCallbacks2.TRIM_MEMORY_COMPLETE ||
                level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL) {
              Glide.get(appContext).clearMemory()
            } else if (level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
              Glide.get(appContext).trimMemory(level)
            }
          }
        } catch (t: Throwable) {
          Log.e(TAG, "Error trimming Glide memory", t)
        }
      }

      if (level >= ComponentCallbacks2.TRIM_MEMORY_COMPLETE) {
        ioScope.launch {
          try {
            if (Glide.isInitialized()) {
              Glide.get(appContext).clearDiskCache()
            }
          } catch (t: Throwable) {
            Log.e(TAG, "Error clearing Glide disk cache on IO thread", t)
          }
        }
      }
    } catch (t: Throwable) {
      Log.e(TAG, "Error in performLazyGlideTrim", t)
    }
  }

  fun postOnMain(action: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      try {
        action()
      } catch (t: Throwable) {
        Log.e(TAG, "Exception during main action", t)
      }
    } else {
      mainHandler.post {
        try {
          action()
        } catch (t: Throwable) {
          Log.e(TAG, "Exception during posted main action", t)
        }
      }
    }
  }

  private fun dispatchTrimmerAction(trimmer: MemoryTrimmer, action: () -> Unit) {
    when (trimmer.threadPolicy) {
      ThreadPolicy.MAIN -> {
        postOnMain {
          try {
            action()
          } catch (t: Throwable) {
            Log.e(TAG, "Trimmer '${trimmer.name}' failed during execution on MAIN thread", t)
          }
        }
      }
      ThreadPolicy.IO -> {
        ioScope.launch {
          try {
            action()
          } catch (t: Throwable) {
            Log.e(TAG, "Trimmer '${trimmer.name}' failed during execution on IO thread", t)
          }
        }
      }
    }
  }

  fun clearAllForTesting() {
    trimmers.clear()
  }
}
