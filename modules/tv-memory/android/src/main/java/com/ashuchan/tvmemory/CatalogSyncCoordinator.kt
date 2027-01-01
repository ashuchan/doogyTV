package com.ashuchan.tvmemory

import android.content.Context
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.InputStreamReader
import java.io.StringReader
import java.net.HttpURLConnection
import java.net.URL

/**
 * Coordinates HTTP conditional requests (ETag / If-None-Match), streaming parsing,
 * staging insertion, and atomic swaps on Dispatchers.IO.
 */
class CatalogSyncCoordinator(
  private val context: Context,
  val db: CatalogCacheDb,
  val vault: CatalogUrlVault,
  private val fetcher: SafeHttpFetcher = SafeHttpFetcher(context = context)
) {

  constructor(
    context: Context,
    db: CatalogCacheDb,
    vault: CatalogUrlVault,
    urlConnectionFactory: (URL) -> HttpURLConnection
  ) : this(
    context = context,
    db = db,
    vault = vault,
    fetcher = SafeHttpFetcher(
      context = context,
      dnsResolver = { host ->
        if (SafeHttpFetcher.isIpLiteral(host)) {
          listOf(java.net.InetAddress.getByName(host))
        } else {
          listOf(java.net.InetAddress.getByAddress(host, byteArrayOf(93.toByte(), 184.toByte(), 216.toByte(), 34.toByte())))
        }
      },
      connectionFactory = { urlConnectionFactory(it) }
    )
  )

  suspend fun syncPlaylist(
    playlistId: String,
    url: String,
    name: String = "",
    forceRefresh: Boolean = false
  ): Map<String, Any?> = withContext(Dispatchers.IO) {
    if (!M3uStreamParser.isSafeHttpUrl(url)) {
      return@withContext mapOf(
        "status" to "error",
        "channelCount" to 0,
        "error" to "Invalid or unsafe playlist URL"
      )
    }

    val existing = db.getPlaylist(playlistId)
    val playlistName = if (name.isNotBlank()) name else (existing?.get("name") as? String ?: "IPTV Playlist")
    val existingEtag = existing?.get("etag") as? String
    val existingCount = (existing?.get("channelCount") as? Number)?.toInt() ?: 0

    // Ensure playlist row exists with encrypted URL
    val encryptedUrl = vault.encryptPlaylistUrl(url, playlistId)
    db.upsertPlaylist(
      id = playlistId,
      name = playlistName,
      urlEnc = encryptedUrl,
      etag = existingEtag,
      channelCount = existingCount
    )

    val headers = mutableMapOf("User-Agent" to USER_AGENT)
    if (!forceRefresh && existingCount > 0 && !existingEtag.isNullOrBlank()) {
      val sanitizedEtag = sanitizeEtag(existingEtag)
      if (sanitizedEtag != null) {
        headers["If-None-Match"] = sanitizedEtag
      }
    }

    try {
      fetcher.fetchStream(
        url = url,
        policyMode = IpPolicyMode.PUBLIC_ONLY,
        headers = headers,
        maxCompressedBytes = 16L * 1024L * 1024L,
        maxDecompressedBytes = 64L * 1024L * 1024L
      ) { response ->
        if (response.responseCode == HttpURLConnection.HTTP_NOT_MODIFIED) {
          // 304 Not Modified: Touch timestamps, do not re-parse
          db.upsertPlaylist(
            id = playlistId,
            name = playlistName,
            urlEnc = encryptedUrl,
            etag = existingEtag,
            channelCount = existingCount
          )
          return@fetchStream mapOf(
            "status" to "not_modified",
            "channelCount" to existingCount,
            "etag" to existingEtag
          )
        }

        if (response.responseCode !in 200..299) {
          return@fetchStream mapOf(
            "status" to "error",
            "channelCount" to existingCount,
            "error" to "HTTP ${response.responseCode} from server"
          )
        }

        val newEtag = sanitizeEtag(response.getHeader("ETag"))
        db.clearStaging(playlistId)
        var totalParsed = 0

        InputStreamReader(response.stream, Charsets.UTF_8).use { reader ->
          M3uStreamParser.parseStream(
            reader = reader,
            onBatch = { batch, _ ->
              if (batch.isNotEmpty()) {
                db.insertStagingChannels(playlistId, batch, vault)
                totalParsed += batch.size
              }
            }
          )
        }

        if (totalParsed < 1) {
          db.clearStaging(playlistId)
          return@fetchStream mapOf(
            "status" to "error",
            "channelCount" to existingCount,
            "error" to "No valid channels parsed from M3U stream"
          )
        }

        val swapped = db.swapStagingChannels(playlistId, newEtag, minChannels = 1)
        if (swapped) {
          mapOf(
            "status" to "synced",
            "channelCount" to totalParsed,
            "etag" to newEtag
          )
        } else {
          mapOf(
            "status" to "error",
            "channelCount" to existingCount,
            "error" to "Failed to atomically swap staging channels"
          )
        }
      }
    } catch (e: Exception) {
      Log.e(TAG, "Sync failed for playlist $playlistId", e)
      db.clearStaging(playlistId)
      mapOf(
        "status" to "error",
        "channelCount" to existingCount,
        "error" to (e.message ?: "Unknown sync error")
      )
    }
  }

  suspend fun ingestM3uContent(
    playlistId: String,
    name: String,
    url: String,
    content: String
  ): Map<String, Any?> = withContext(Dispatchers.IO) {
    if (content.isBlank()) {
      return@withContext mapOf(
        "status" to "error",
        "channelCount" to 0,
        "error" to "Content is empty"
      )
    }

    val encryptedUrl = vault.encryptPlaylistUrl(url, playlistId)
    val playlistName = if (name.isNotBlank()) name else "IPTV Playlist"
    db.upsertPlaylist(
      id = playlistId,
      name = playlistName,
      urlEnc = encryptedUrl,
      etag = null,
      channelCount = 0
    )

    db.clearStaging(playlistId)
    var totalParsed = 0

    StringReader(content).use { reader ->
      M3uStreamParser.parseStream(
        reader = reader,
        onBatch = { batch, _ ->
          if (batch.isNotEmpty()) {
            db.insertStagingChannels(playlistId, batch, vault)
            totalParsed += batch.size
          }
        }
      )
    }

    if (totalParsed < 1) {
      db.clearStaging(playlistId)
      return@withContext mapOf(
        "status" to "error",
        "channelCount" to 0,
        "error" to "No valid channels found in M3U content"
      )
    }

    val swapped = db.swapStagingChannels(playlistId, null, minChannels = 1)
    if (swapped) {
      mapOf(
        "status" to "synced",
        "channelCount" to totalParsed,
        "etag" to null
      )
    } else {
      mapOf(
        "status" to "error",
        "channelCount" to 0,
        "error" to "Failed to swap staging channels"
      )
    }
  }

  companion object {
    private const val TAG = "CatalogSyncCoordinator"
    private const val CONNECT_TIMEOUT_MS = 20000
    private const val READ_TIMEOUT_MS = 30000
    private const val USER_AGENT = "DoggyTV/1.0 (Android TV)"

    fun sanitizeEtag(raw: String?): String? {
      if (raw.isNullOrBlank()) return null
      val stripped = raw.replace(Regex("[\\r\\n\\x00-\\x1F\\x7F]"), "").trim()
      return stripped.takeIf { it.isNotEmpty() && it.length <= 256 }
    }
  }
}
