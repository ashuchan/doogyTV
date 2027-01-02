package com.ashuchan.tvmemory.epg

import android.content.Context
import android.content.SharedPreferences
import android.database.sqlite.SQLiteConstraintException
import android.util.Log
import com.ashuchan.tvmemory.CatalogCacheDb
import com.ashuchan.tvmemory.CatalogUrlVault
import com.ashuchan.tvmemory.DeviceTier
import com.ashuchan.tvmemory.IpPolicyMode
import com.ashuchan.tvmemory.MemoryBudgetContract
import com.ashuchan.tvmemory.SafeHttpFetcher
import java.io.File
import java.net.HttpURLConnection
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

data class EpgSyncResult(
  val sourceId: String,
  val status: String, // "success", "not_modified", "disabled", "preempted", "backoff", "quarantined", "error"
  val matchedChannels: Int = 0,
  val programCount: Int = 0,
  val durationMs: Long = 0L,
  val errorCode: EpgErrorCode? = null
)

class EpgSyncCoordinator(
  private val context: Context,
  val catalogDb: CatalogCacheDb,
  val epgDb: EpgCacheDb,
  val vault: CatalogUrlVault = CatalogUrlVault(),
  private val fetcher: SafeHttpFetcher = SafeHttpFetcher(context = context),
  private val parser: EpgStreamParser = XmltvStreamParser(),
  private val matcher: IEpgChannelMatcher = EpgChannelMatcher,
  private val prefs: SharedPreferences = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE),
  private val clockMs: () -> Long = System::currentTimeMillis,
  private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
  private val syncScope: CoroutineScope = CoroutineScope(SupervisorJob() + ioDispatcher)
) {

  companion object {
    private const val TAG = "EpgSyncCoordinator"
    const val PREFS_NAME = "doggytv_epg_prefs"
    const val KEY_EPG_MODE = "epg_mode"
    const val MODE_OFF = "off"
    const val MODE_MANUAL = "manual"
    const val MODE_AUTO = "auto"
    const val MIN_DISK_SPACE_BYTES = 50L * 1024L * 1024L // 50 MB
    const val MAX_CONSECUTIVE_FAILURES_BEFORE_QUARANTINE = 5
    const val MAX_OVERRIDE_ID_LEN = 256
    const val MAX_TIME_SHIFT_MIN = 720
  }

  val syncMutex = Mutex()
  private val activeSyncJob = AtomicReference<Job?>()
  private val activeSourceId = AtomicReference<String?>()
  private val playbackPreemptOwners = ConcurrentHashMap.newKeySet<String>()

  // --- Mode & Preemption Controls ---

  fun getEpgMode(): String {
    val mode = prefs.getString(KEY_EPG_MODE, MODE_MANUAL) ?: MODE_MANUAL
    return when (mode.lowercase()) {
      MODE_OFF -> MODE_OFF
      MODE_AUTO -> MODE_AUTO
      else -> MODE_MANUAL
    }
  }

  fun setEpgMode(mode: String): Boolean {
    val normalized = when (mode.lowercase()) {
      MODE_OFF -> MODE_OFF
      MODE_AUTO -> MODE_AUTO
      else -> MODE_MANUAL
    }
    return prefs.edit().putString(KEY_EPG_MODE, normalized).commit()
  }

  fun isPlaybackPreempted(): Boolean = playbackPreemptOwners.isNotEmpty()

  fun cancelPendingJobs() {
    // Keep the SupervisorJob alive while cancelling queued/active child sync coroutines.
    syncScope.coroutineContext.cancelChildren()
    activeSyncJob.getAndSet(null)?.cancel(CancellationException("EPG_PREEMPTED"))
  }

  fun acquirePlaybackPreemption(ownerId: String): Boolean {
    val added = playbackPreemptOwners.add(ownerId)
    if (added) {
      cancelPendingJobs()
    }
    return true
  }

  fun releasePlaybackPreemption(ownerId: String): Boolean {
    return playbackPreemptOwners.remove(ownerId)
  }

  internal fun onMemoryPressureTrim() {
    // Rule: CANCEL-BEFORE-LOCK
    cancelPendingJobs()
  }

  fun getActiveSyncSourceId(): String? = activeSourceId.get()

  // --- Sync Orchestration ---

  suspend fun syncSource(sourceId: String, forceRefresh: Boolean = false): EpgSyncResult = withContext(ioDispatcher) {
    val startTime = clockMs()

    if (getEpgMode() == MODE_OFF) {
      return@withContext EpgSyncResult(sourceId, status = "disabled")
    }

    if (isPlaybackPreempted()) {
      return@withContext EpgSyncResult(sourceId, status = "preempted", errorCode = EpgErrorCode.EPG_PREEMPTED)
    }

    if (context.noBackupFilesDir.usableSpace < MIN_DISK_SPACE_BYTES) {
      return@withContext EpgSyncResult(sourceId, status = "error", errorCode = EpgErrorCode.EPG_DISK_LOW)
    }

    val source = catalogDb.getEpgSource(sourceId)
      ?: return@withContext EpgSyncResult(sourceId, status = "error", errorCode = EpgErrorCode.EPG_HTTP_ERROR)

    if (source["enabled"] != true) {
      return@withContext EpgSyncResult(sourceId, status = "disabled")
    }

    val nextRetryMs = (source["nextRetryAfterMs"] as? Number)?.toLong() ?: 0L
    if (!forceRefresh && nextRetryMs > clockMs()) {
      val consec = (source["consecutiveFailures"] as? Number)?.toInt() ?: 0
      val status = if (consec >= MAX_CONSECUTIVE_FAILURES_BEFORE_QUARANTINE) "quarantined" else "backoff"
      return@withContext EpgSyncResult(sourceId, status = status, errorCode = EpgErrorCode.EPG_QUARANTINED)
    }

    val encryptedUrl = catalogDb.getEpgSourceEncryptedUrl(sourceId)
      ?: return@withContext EpgSyncResult(sourceId, status = "error", errorCode = EpgErrorCode.EPG_VAULT_UNAVAILABLE)

    if (vault.isMemoryOnly) {
      return@withContext EpgSyncResult(sourceId, status = "error", errorCode = EpgErrorCode.EPG_VAULT_UNAVAILABLE)
    }

    val url = vault.decryptEpgSourceUrl(encryptedUrl, sourceId)
      ?: return@withContext EpgSyncResult(sourceId, status = "error", errorCode = EpgErrorCode.EPG_VAULT_UNAVAILABLE)

    syncMutex.withLock {
      activeSourceId.set(sourceId)
      val job = currentCoroutineContext()[Job]
      activeSyncJob.set(job)

      try {
        catalogDb.updateEpgSourceSyncStatus(sourceId, status = "syncing")

        val hasExistingPrograms = epgDb.hasProgramsForSource(sourceId)
        val headers = mutableMapOf<String, String>()
        if (!forceRefresh && hasExistingPrograms) {
          (source["etag"] as? String)?.takeIf { it.isNotBlank() }?.let { headers["If-None-Match"] = it }
          (source["lastModified"] as? String)?.takeIf { it.isNotBlank() }?.let { headers["If-Modified-Since"] = it }
        }

        val tier = MemoryBudgetContract.getTier(context)
        val budget = MemoryBudgetContract.getBudget(tier).iptvEpgSqlite
        val allowLan = source["allowLan"] == true
        val policyMode = if (allowLan) IpPolicyMode.ALLOW_RFC1918_LAN else IpPolicyMode.PUBLIC_ONLY

        epgDb.clearStaging(sourceId)

        var swapResult: EpgSwapResult? = null
        var newEtag: String? = null
        var newLastMod: String? = null
        var isNotModified = false

        fetcher.fetchStream(
          url = url,
          policyMode = policyMode,
          headers = headers,
          maxCompressedBytes = budget.maxCompressedMb * 1024L * 1024L,
          maxDecompressedBytes = budget.maxDecompressedMb * 1024L * 1024L
        ) { response ->
          currentCoroutineContext().ensureActive()

          if (response.responseCode == HttpURLConnection.HTTP_NOT_MODIFIED) {
            isNotModified = true
            catalogDb.updateEpgSourceSyncStatus(
              id = sourceId,
              status = "idle",
              consecutiveFailures = 0,
              nextRetryAfterMs = 0L,
              lastSyncedMs = clockMs()
            )
            swapResult = EpgSwapResult(
              success = true,
              matchedChannels = (source["matchedChannels"] as? Number)?.toInt() ?: 0,
              programCount = (source["programCount"] as? Number)?.toInt() ?: 0
            )
            return@fetchStream
          }

          if (response.responseCode !in 200..299) {
            throw EpgCodedException(EpgErrorCode.EPG_HTTP_ERROR, "HTTP ${response.responseCode}")
          }

          newEtag = response.getHeader("ETag")
          newLastMod = response.getHeader("Last-Modified")

          val sourceOverrides = catalogDb.getChannelEpgOverrides()
          val channelShiftMap = HashMap<String, Int>()
          for (ov in sourceOverrides) {
            if (ov["sourceId"] != sourceId) continue
            val chId = ov["channelId"] as? String ?: continue
            val shift = ((ov["timeShiftMin"] as? Number)?.toInt() ?: 0)
              .coerceIn(-MAX_TIME_SHIFT_MIN, MAX_TIME_SHIFT_MIN)
            channelShiftMap[chId] = shift
          }

          val parseOptions = XmltvParseOptions(
            nowMs = clockMs(),
            retentionPastMs = budget.retentionPastHours * 3600_000L,
            retentionFutureMs = budget.retentionFutureHours * 3600_000L,
            maxProgramsPerSync = budget.maxProgramsPerSync,
            channelShiftMap = channelShiftMap
          )

          val stagedChannels = mutableListOf<ParsedXmltvChannel>()

          parser.parse(
            stream = response.stream,
            options = parseOptions,
            onChannelBatch = { channels ->
              currentCoroutineContext().ensureActive()
              epgDb.stageChannels(sourceId, channels)
              stagedChannels.addAll(channels)
            },
            onProgramBatch = { programs ->
              currentCoroutineContext().ensureActive()
              epgDb.stagePrograms(sourceId, programs)
            }
          )

          currentCoroutineContext().ensureActive()

          // Match channels
          val catalogChannels = catalogDb.getCatalogChannelsForEpg()
          val overridesList = catalogDb.getChannelEpgOverrides()
          val overridesMap = mutableMapOf<String, ChannelOverrideInput>()
          for (ov in overridesList) {
            val chId = ov["channelId"] as? String ?: continue
            val srcId = ov["sourceId"] as? String ?: continue
            val xId = ov["xmltvId"] as? String ?: continue
            val shift = (ov["timeShiftMin"] as? Number)?.toInt() ?: 0
            overridesMap[chId] = ChannelOverrideInput(chId, srcId, xId, shift)
          }

          val epgChannelInputs = stagedChannels.map {
            EpgChannelInput(
              epgChannelPk = 0L, // will be resolved in commitStagingSwap
              xmltvId = it.id,
              displayName = it.displayName,
              displayNames = it.displayNames
            )
          }

          val priority = (source["priority"] as? Number)?.toInt() ?: 100
          val mapEntries = matcher.matchChannels(
            catalogChannels = catalogChannels,
            epgChannels = epgChannelInputs,
            overrides = overridesMap,
            sourceId = sourceId,
            sourcePriority = priority,
            nowMs = clockMs()
          )

          // Re-verify source still exists and enabled before swap
          val recheck = catalogDb.getEpgSource(sourceId)
          if (recheck == null || recheck["enabled"] != true) {
            epgDb.clearStaging(sourceId)
            swapResult = EpgSwapResult(success = false, rolledBack = true)
            return@fetchStream
          }

          swapResult = epgDb.commitStagingSwap(
            sourceId = sourceId,
            channelMapEntries = mapEntries,
            windowStartMs = clockMs() - parseOptions.retentionPastMs,
            windowEndMs = clockMs() + parseOptions.retentionFutureMs,
            nowMs = clockMs()
          )
        }

        if (swapResult?.rolledBack == true) {
          return@withLock EpgSyncResult(sourceId, status = "disabled")
        }

        if (isNotModified) {
          return@withLock EpgSyncResult(
            sourceId = sourceId,
            status = "not_modified",
            matchedChannels = swapResult?.matchedChannels ?: 0,
            programCount = swapResult?.programCount ?: 0,
            durationMs = clockMs() - startTime
          )
        }

        val matched = swapResult?.matchedChannels ?: 0
        val programs = swapResult?.programCount ?: 0

        catalogDb.updateEpgSourceSyncStatus(
          id = sourceId,
          status = "idle",
          etag = newEtag ?: (source["etag"] as? String),
          lastModified = newLastMod ?: (source["lastModified"] as? String),
          consecutiveFailures = 0,
          nextRetryAfterMs = 0L,
          matchedChannels = matched,
          programCount = programs,
          lastSyncedMs = clockMs(),
          lastErrorCode = null
        )

        return@withLock EpgSyncResult(
          sourceId = sourceId,
          status = "success",
          matchedChannels = matched,
          programCount = programs,
          durationMs = clockMs() - startTime
        )

      } catch (ce: CancellationException) {
        epgDb.clearStaging(sourceId)
        catalogDb.updateEpgSourceSyncStatus(sourceId, status = "idle")
        return@withLock EpgSyncResult(sourceId, status = "preempted", errorCode = EpgErrorCode.EPG_PREEMPTED)

      } catch (t: Throwable) {
        epgDb.clearStaging(sourceId)
        val errorCode = (t as? EpgCodedException)?.errorCode ?: EpgErrorCode.EPG_NETWORK_ERROR

        val currentFailures = ((source["consecutiveFailures"] as? Number)?.toInt() ?: 0) + 1
        val delayMs = calculateBackoffDelay(currentFailures)
        val computedNextRetryMs = clockMs() + delayMs
        val newStatus = if (currentFailures >= MAX_CONSECUTIVE_FAILURES_BEFORE_QUARANTINE) "quarantined" else "error"

        catalogDb.updateEpgSourceSyncStatus(
          id = sourceId,
          status = newStatus,
          consecutiveFailures = currentFailures,
          nextRetryAfterMs = computedNextRetryMs,
          lastErrorCode = errorCode.name
        )

        return@withLock EpgSyncResult(
          sourceId = sourceId,
          status = if (currentFailures >= MAX_CONSECUTIVE_FAILURES_BEFORE_QUARANTINE) "quarantined" else "error",
          durationMs = clockMs() - startTime,
          errorCode = errorCode
        )
      } finally {
        activeSyncJob.set(null)
        activeSourceId.set(null)
      }
    }
  }

  fun calculateBackoffDelay(consecutiveFailures: Int): Long {
    return when (consecutiveFailures) {
      1 -> 15 * 60_000L      // 15 min
      2 -> 60 * 60_000L      // 1 hour
      3 -> 6 * 3600_000L     // 6 hours
      else -> 24 * 3600_000L // 24 hours
    }
  }

  // --- Cross-DB Deletions ---

  suspend fun deletePlaylistEpgData(playlistId: String) = withContext(ioDispatcher) {
    val channelIds = catalogDb.getChannelIdsForPlaylist(playlistId)
    val sources = catalogDb.getEpgSourcesForPlaylist(playlistId)
    val sourceIds = sources.mapNotNull { it["id"] as? String }
    if (sourceIds.isEmpty() && channelIds.isEmpty()) return@withContext

    val curActive = activeSourceId.get()
    if (curActive != null && curActive in sourceIds) {
      activeSyncJob.getAndSet(null)?.cancel(CancellationException("EPG_PREEMPTED"))
    }

    syncMutex.withLock {
      if (sourceIds.isNotEmpty()) {
        epgDb.deleteSourcesData(sourceIds)
      }
      if (channelIds.isNotEmpty()) {
        epgDb.deleteChannelMappings(channelIds)
      }
    }
  }

  suspend fun deleteSourceEpgData(sourceId: String) = withContext(ioDispatcher) {
    if (activeSourceId.get() == sourceId) {
      activeSyncJob.getAndSet(null)?.cancel(CancellationException("EPG_PREEMPTED"))
    }

    syncMutex.withLock {
      epgDb.deleteSourceData(sourceId)
    }
  }

  suspend fun deleteSource(sourceId: String) = withContext(ioDispatcher) {
    deleteSourceEpgData(sourceId)
    catalogDb.deleteEpgSource(sourceId)
  }

  suspend fun setSourceEnabled(sourceId: String, enabled: Boolean) = withContext(ioDispatcher) {
    if (!enabled) {
      deleteSourceEpgData(sourceId)
    }
    catalogDb.setEpgSourceEnabled(sourceId, enabled)
  }

  suspend fun setSourcePriority(sourceId: String, priority: Int) = withContext(ioDispatcher) {
    catalogDb.setEpgSourcePriority(sourceId, priority)
    syncMutex.withLock {
      epgDb.updateSourcePriority(sourceId, priority)
    }
  }

  suspend fun resetSourceQuarantine(sourceId: String): Boolean = withContext(ioDispatcher) {
    catalogDb.resetEpgSourceQuarantine(sourceId)
  }

  suspend fun cancelAndPurge() = withContext(ioDispatcher) {
    cancelPendingJobs()

    syncMutex.withLock {
      epgDb.purgeAll()

      val sources = catalogDb.getEpgSources()
      for (src in sources) {
        val id = src["id"] as? String ?: continue
        catalogDb.updateEpgSourceSyncStatus(
          id = id,
          status = "idle",
          etag = null,
          lastModified = null,
          consecutiveFailures = 0,
          nextRetryAfterMs = 0L,
          lastErrorCode = null,
          matchedChannels = 0,
          programCount = 0,
          lastSyncedMs = 0L
        )
      }
    }
  }

  // --- Tier-0 Override Handling ---

  suspend fun setChannelOverride(
    channelId: String,
    sourceId: String,
    xmltvId: String,
    timeShiftMin: Int
  ): Boolean = withContext(ioDispatcher) {
    val trimmedChannelId = channelId.trim()
    val trimmedSourceId = sourceId.trim()
    val trimmedXmltvId = xmltvId.trim()
    if (
      trimmedChannelId.isEmpty() || trimmedChannelId.length > MAX_OVERRIDE_ID_LEN ||
      trimmedSourceId.isEmpty() || trimmedSourceId.length > MAX_OVERRIDE_ID_LEN ||
      trimmedXmltvId.isEmpty() || trimmedXmltvId.length > MAX_OVERRIDE_ID_LEN
    ) {
      return@withContext false
    }

    if (catalogDb.getEpgSource(trimmedSourceId) == null) {
      return@withContext false
    }

    val clampedShift = timeShiftMin.coerceIn(-MAX_TIME_SHIFT_MIN, MAX_TIME_SHIFT_MIN)
    val nowMs = clockMs()

    val persisted = try {
      catalogDb.setChannelEpgOverride(trimmedChannelId, trimmedSourceId, trimmedXmltvId, clampedShift, nowMs)
    } catch (_: SQLiteConstraintException) {
      return@withContext false
    }
    if (!persisted) return@withContext false

    var needsSync = false
    var isEnabled = false
    val sourceExists = syncMutex.withLock {
      val currentSource = catalogDb.getEpgSource(trimmedSourceId) ?: return@withLock false
      val priority = (currentSource["priority"] as? Number)?.toInt() ?: 100
      isEnabled = currentSource["enabled"] == true
      val pk = epgDb.getChannelPk(trimmedSourceId, trimmedXmltvId)
      if (pk != null) {
        epgDb.setChannelOverride(
          EpgChannelMapEntry(
            catalogChannelId = trimmedChannelId,
            sourceId = trimmedSourceId,
            epgChannelPk = pk,
            matchTier = 0,
            sourcePriority = priority,
            effectiveShiftMin = clampedShift,
            updatedAtMs = nowMs
          )
        )
        val targetUtc = nowMs - (clampedShift * 60_000L)
        needsSync = !epgDb.hasProgramsCovering(pk, targetUtc)
      } else {
        // Clear any stale prior Tier-0 mapping while leaving the durable override persisted
        // so the next sync promotes the newly selected xmltvId to Tier 0.
        epgDb.removeChannelOverride(trimmedChannelId)
        reMatchChannelLocked(trimmedChannelId)
        needsSync = true
      }

      if (needsSync && isEnabled) {
        catalogDb.clearEpgSourceValidators(trimmedSourceId)
      }
      true
    }

    if (!sourceExists) return@withContext false

    if (needsSync && isEnabled && getEpgMode() != MODE_OFF && !isPlaybackPreempted()) {
      syncScope.launch {
        syncSource(trimmedSourceId, forceRefresh = true)
      }
    }
    true
  }

  suspend fun clearChannelOverride(channelId: String): Boolean = withContext(ioDispatcher) {
    val trimmedChannelId = channelId.trim()
    if (trimmedChannelId.isEmpty()) return@withContext false
    val removed = catalogDb.clearChannelEpgOverride(trimmedChannelId)
    syncMutex.withLock {
      epgDb.removeChannelOverride(trimmedChannelId)
      reMatchChannelLocked(trimmedChannelId)
    }
    removed
  }

  private fun reMatchChannelLocked(channelId: String) {
    val row = catalogDb.getChannel(channelId) ?: return
    val catalogChannel = CatalogChannelInput(
      id = row["id"] as? String ?: return,
      name = row["name"] as? String ?: "",
      tvgId = row["tvgId"] as? String,
      tvgName = row["tvgName"] as? String,
      tvgShiftMin = (row["tvgShiftMin"] as? Number)?.toInt() ?: 0
    )
    val catalogChannels = listOf(catalogChannel)

    val enabledSources = catalogDb.getEpgSources().filter { it["enabled"] == true }
    val nowMs = clockMs()
    val candidateEntries = mutableListOf<EpgChannelMapEntry>()
    for (src in enabledSources) {
      val sourceId = src["id"] as? String ?: continue
      val priority = (src["priority"] as? Number)?.toInt() ?: 100
      val epgChannels = epgDb.getSourceChannels(sourceId)
      val mapEntries = matcher.matchChannels(
        catalogChannels = catalogChannels,
        epgChannels = epgChannels,
        overrides = emptyMap(),
        sourceId = sourceId,
        sourcePriority = priority,
        nowMs = nowMs
      )
      candidateEntries.addAll(mapEntries)
    }
    val best = candidateEntries.minWithOrNull(
      compareBy<EpgChannelMapEntry> { it.sourcePriority }
        .thenBy { it.matchTier }
        .thenByDescending { it.updatedAtMs }
        .thenBy { it.sourceId }
    )
    if (best != null) {
      epgDb.upsertChannelMapEntry(best)
    }
  }
}
