package com.ashuchan.tvmemory

import android.app.ActivityManager
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.SharedPreferences
import android.os.Debug
import android.util.Log
import java.util.concurrent.CopyOnWriteArrayList

enum class GovernorMode(val key: String) {
  ENFORCE("enforce"),
  OBSERVE("observe"),
  OFF("off");

  companion object {
    fun fromKey(key: String?): GovernorMode =
      entries.firstOrNull { it.key.equals(key, ignoreCase = true) } ?: ENFORCE
  }
}

enum class PressureTier(val key: String) {
  NORMAL("normal"),
  TIGHT("tight"),
  CRITICAL("critical");

  companion object {
    fun fromKey(key: String?): PressureTier =
      entries.firstOrNull { it.key.equals(key, ignoreCase = true) } ?: NORMAL
  }
}

enum class GovernorEventType {
  TRIM_MEMORY,
  LOW_MEMORY,
  MODE_CHANGE,
  PURGE_ALL,
  TIER_RECOVERY,
  MANUAL_TRIM,
  VAULT_FALLBACK
}

enum class GovernorEventSource {
  SYSTEM,
  GLIDE,
  IPTV_CATALOG,
  IPTV_EPG,
  JIOTV_CACHE,
  TOKEN_COORD,
  PREVIEW,
  USER
}

data class TvMemoryEvent(
  val timestampMs: Long,
  val eventType: GovernorEventType,
  val source: GovernorEventSource,
  val level: Int,
  val governorMode: GovernorMode,
  val pressureTier: PressureTier,
  val availableMemBytes: Long,
  val totalMemBytes: Long,
  val lowMemory: Boolean,
  val actionSummary: String
) {
  fun toMap(): Map<String, Any> = mapOf(
    "timestampMs" to timestampMs,
    "eventType" to eventType.name,
    "source" to source.name,
    "level" to level,
    "governorMode" to governorMode.key,
    "pressureTier" to pressureTier.key,
    "availableMemBytes" to availableMemBytes,
    "totalMemBytes" to totalMemBytes,
    "lowMemory" to lowMemory,
    "actionSummary" to actionSummary
  )
}

class TvMemoryDiagnosticsRing(
  private val capacity: Int = DEFAULT_CAPACITY
) {
  private val lock = Any()
  private val buffer = ArrayDeque<TvMemoryEvent>(capacity)

  fun record(event: TvMemoryEvent) {
    synchronized(lock) {
      if (buffer.size >= capacity) {
        buffer.removeFirst()
      }
      buffer.addLast(event)
    }
  }

  fun snapshot(): List<Map<String, Any>> = synchronized(lock) {
    buffer.map { it.toMap() }
  }

  fun clear() {
    synchronized(lock) {
      buffer.clear()
    }
  }

  val size: Int get() = synchronized(lock) { buffer.size }

  companion object {
    const val DEFAULT_CAPACITY = 200
  }
}

object TvMemoryGovernor {
  private const val TAG = "TvMemoryGovernor"
  private const val PREFS_NAME = "doggytv_memory_governor"
  private const val KEY_MODE = "governor_mode"

  @Volatile private var mode: GovernorMode = GovernorMode.ENFORCE
  @Volatile private var activePressureTier: PressureTier = PressureTier.NORMAL
  @Volatile private var initialized: Boolean = false

  private val diagnosticsRing = TvMemoryDiagnosticsRing(TvMemoryDiagnosticsRing.DEFAULT_CAPACITY)
  private val trimEventListeners = CopyOnWriteArrayList<(Int) -> Unit>()

  fun addTrimEventListener(listener: (Int) -> Unit) {
    if (!trimEventListeners.contains(listener)) {
      trimEventListeners.add(listener)
    }
  }

  fun removeTrimEventListener(listener: (Int) -> Unit) {
    trimEventListeners.remove(listener)
  }

  private fun notifyTrimEventListeners(level: Int) {
    for (listener in trimEventListeners) {
      try {
        listener(level)
      } catch (t: Throwable) {
        Log.w(TAG, "Trim event listener failed for level=$level", t)
      }
    }
  }

  fun init(context: Context) {
    if (initialized) return
    synchronized(this) {
      if (!initialized) {
        val prefs = getPrefs(context)
        val saved = prefs.getString(KEY_MODE, GovernorMode.ENFORCE.key)
        mode = GovernorMode.fromKey(saved)
        initialized = true
      }
    }
  }

  fun getMode(): GovernorMode = mode

  fun setMode(context: Context, nextMode: GovernorMode) {
    mode = nextMode
    getPrefs(context).edit().putString(KEY_MODE, nextMode.key).apply()
    recordEvent(
      context = context,
      eventType = GovernorEventType.MODE_CHANGE,
      source = GovernorEventSource.USER,
      level = 0,
      tier = activePressureTier,
      summary = "Governor mode changed to ${nextMode.key}"
    )
  }

  fun getActivePressureTier(): PressureTier = activePressureTier

  fun classifyTier(level: Int): PressureTier = when (level) {
    ComponentCallbacks2.TRIM_MEMORY_COMPLETE,
    ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL -> PressureTier.CRITICAL
    ComponentCallbacks2.TRIM_MEMORY_MODERATE,
    ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW,
    ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE -> PressureTier.TIGHT
    else -> PressureTier.NORMAL
  }

  fun onTrimMemory(context: Context, level: Int): Boolean {
    init(context)
    val nextTier = classifyTier(level)
    activePressureTier = nextTier

    if (mode == GovernorMode.OFF) {
      return false
    }

    val summary = when (mode) {
      GovernorMode.OBSERVE -> "Observed trim level $level (tier ${nextTier.key}, enforcement suppressed)"
      else -> {
        TvMemoryRegistry.onTrimMemory(level)
        TvMemoryRegistry.performLazyGlideTrim(context, level)
        "Enforced trim level $level (tier ${nextTier.key}) across registered trimmers & Glide"
      }
    }

    Log.i(TAG, "onTrimMemory: level=$level summary=$summary")

    recordEvent(
      context = context,
      eventType = GovernorEventType.TRIM_MEMORY,
      source = GovernorEventSource.SYSTEM,
      level = level,
      tier = nextTier,
      summary = summary
    )

    if (mode == GovernorMode.ENFORCE) {
      notifyTrimEventListeners(level)
    }

    return mode == GovernorMode.ENFORCE
  }

  fun onLowMemory(context: Context): Boolean {
    init(context)
    activePressureTier = PressureTier.CRITICAL

    if (mode == GovernorMode.OFF) {
      return false
    }

    val summary = when (mode) {
      GovernorMode.OBSERVE -> "Observed onLowMemory (CRITICAL, enforcement suppressed)"
      else -> {
        TvMemoryRegistry.onLowMemory()
        TvMemoryRegistry.performLazyGlideTrim(context, ComponentCallbacks2.TRIM_MEMORY_COMPLETE)
        "Enforced onLowMemory (CRITICAL) across all trimmers & Glide"
      }
    }

    Log.i(TAG, "onLowMemory: summary=$summary")

    recordEvent(
      context = context,
      eventType = GovernorEventType.LOW_MEMORY,
      source = GovernorEventSource.SYSTEM,
      level = ComponentCallbacks2.TRIM_MEMORY_COMPLETE,
      tier = PressureTier.CRITICAL,
      summary = summary
    )

    if (mode == GovernorMode.ENFORCE) {
      notifyTrimEventListeners(ComponentCallbacks2.TRIM_MEMORY_COMPLETE)
    }

    return mode == GovernorMode.ENFORCE
  }

  fun onAppResume(context: Context) {
    init(context)
    deescalateTierIfHealthy(context, reason = "onAppResume")
  }

  fun onPostPurge(context: Context, bytesFreed: Long) {
    init(context)
    activePressureTier = PressureTier.NORMAL
    recordEvent(
      context = context,
      eventType = GovernorEventType.PURGE_ALL,
      source = GovernorEventSource.USER,
      level = 0,
      tier = PressureTier.NORMAL,
      summary = "Purged caches successfully (freed $bytesFreed bytes, reset to NORMAL)"
    )
  }

  fun recordManualTrim(context: Context, level: Int, summary: String) {
    init(context)
    val nextTier = classifyTier(level)
    activePressureTier = nextTier
    recordEvent(
      context = context,
      eventType = GovernorEventType.MANUAL_TRIM,
      source = GovernorEventSource.USER,
      level = level,
      tier = nextTier,
      summary = summary
    )
  }

  fun deescalateTierIfHealthy(
    context: Context,
    reason: String = "check",
    pssProvider: (() -> Long)? = null
  ): Boolean {
    if (activePressureTier == PressureTier.NORMAL) return false
    try {
      val tier = MemoryBudgetContract.getTier(context)
      val budget = MemoryBudgetContract.getBudget(tier)
      val targetMb = budget.processPss.targetMb

      val rawPss = pssProvider?.invoke() ?: Debug.getPss()
      val pssMb = (rawPss / 1024L).toInt()
      if (pssMb in 0 until targetMb) {
        val prev = activePressureTier
        activePressureTier = PressureTier.NORMAL
        recordEvent(
          context = context,
          eventType = GovernorEventType.TIER_RECOVERY,
          source = GovernorEventSource.SYSTEM,
          level = 0,
          tier = PressureTier.NORMAL,
          summary = "Pressure tier recovered from ${prev.key} to NORMAL ($reason: PSS ${pssMb}MB < target ${targetMb}MB)"
        )
        return true
      }
    } catch (t: Throwable) {
      Log.d(TAG, "deescalateTierIfHealthy error: ${t.message}")
    }
    return false
  }

  fun getEventSnapshot(): List<Map<String, Any>> = diagnosticsRing.snapshot()

  fun clearEventLog() {
    diagnosticsRing.clear()
  }

  internal fun recordSubsystemEvent(
    context: Context,
    eventType: GovernorEventType,
    source: GovernorEventSource,
    level: Int = 0,
    summary: String
  ) {
    init(context)
    recordEvent(
      context = context,
      eventType = eventType,
      source = source,
      level = level,
      tier = activePressureTier,
      summary = summary
    )
  }

  private fun recordEvent(
    context: Context,
    eventType: GovernorEventType,
    source: GovernorEventSource,
    level: Int,
    tier: PressureTier,
    summary: String
  ) {
    try {
      val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
      val memInfo = ActivityManager.MemoryInfo()
      am?.getMemoryInfo(memInfo)

      diagnosticsRing.record(
        TvMemoryEvent(
          timestampMs = System.currentTimeMillis(),
          eventType = eventType,
          source = source,
          level = level,
          governorMode = mode,
          pressureTier = tier,
          availableMemBytes = memInfo.availMem,
          totalMemBytes = memInfo.totalMem,
          lowMemory = memInfo.lowMemory,
          actionSummary = summary
        )
      )
    } catch (t: Throwable) {
      Log.e(TAG, "Failed to record memory event", t)
    }
  }

  private fun getPrefs(context: Context): SharedPreferences =
    context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  internal fun resetForTesting() {
    mode = GovernorMode.ENFORCE
    activePressureTier = PressureTier.NORMAL
    initialized = false
    diagnosticsRing.clear()
    trimEventListeners.clear()
  }
}
