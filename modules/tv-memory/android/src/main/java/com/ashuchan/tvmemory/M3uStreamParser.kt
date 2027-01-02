package com.ashuchan.tvmemory

import java.io.BufferedReader
import java.io.Reader

data class ParsedChannel(
  val id: String,
  val name: String,
  val nameNorm: String,
  val groupTitle: String,
  val categoriesNorm: String,
  val logoUrl: String?,
  val streamUrl: String,
  val tvgId: String?,
  val channelNumber: Int?,
  val sortOrder: Int,
  val tvgName: String? = null,
  val tvgShiftMin: Int = 0
)

data class ParsedM3uHeader(
  val epgUrls: List<String> = emptyList(),
  val defaultShiftMin: Int = 0
)

/**
 * Streaming line-by-line M3U parser running strictly on Dispatchers.IO.
 *
 * Implements deterministic channel ID generation matching utils/m3u-parser.ts,
 * safe URL validation, and batching to eliminate 55–95 MB Hermes memory spikes.
 */
object M3uStreamParser {
  const val DEFAULT_MAX_CHANNELS = 25000
  const val DEFAULT_BATCH_SIZE = 500

  private val ATTR_REGEX = Regex("""([a-zA-Z0-9-]+)="([^"]*)"""")

  fun parseShiftToMinutes(raw: String?): Int {
    if (raw.isNullOrBlank()) return 0
    val hours = raw.trim().toFloatOrNull() ?: return 0
    return Math.round(hours * 60f).coerceIn(-720, 720)
  }

  fun isSafeHttpUrl(rawUrl: String): Boolean {
    val len = rawUrl.length
    if (len < 10 || len > 4096) return false

    val isHttp = rawUrl.startsWith("http://", ignoreCase = true)
    val isHttps = !isHttp && rawUrl.startsWith("https://", ignoreCase = true)
    if (!isHttp && !isHttps) return false

    val colonIdx = if (isHttps) 5 else 4
    if (rawUrl[colonIdx] != ':' || rawUrl[colonIdx + 1] != '/' || rawUrl[colonIdx + 2] != '/') {
      return false
    }

    // Reject control chars, whitespace, quotes, angle brackets
    for (i in 0 until len) {
      val c = rawUrl[i].code
      if (c <= 32 || c == 127 || c == 34 || c == 60 || c == 62) {
        return false
      }
    }

    val hostStart = colonIdx + 3
    if (hostStart >= len) return false
    val firstHostChar = rawUrl[hostStart]
    if (firstHostChar == '/' || firstHostChar == ':' || firstHostChar == '?' || firstHostChar == '#') {
      return false
    }

    // Extract authority between scheme and path/query/fragment
    var authEnd = len
    for (i in hostStart until len) {
      val c = rawUrl[i]
      if (c == '/' || c == '?' || c == '#') {
        authEnd = i
        break
      }
    }
    val authority = rawUrl.substring(hostStart, authEnd)
    val atIdx = authority.lastIndexOf('@')
    val hostPort = if (atIdx != -1) authority.substring(atIdx + 1) else authority
    if (hostPort.isEmpty()) return false

    val host = if (hostPort.startsWith("[")) {
      val closeBracket = hostPort.indexOf(']')
      if (closeBracket == -1) return false
      hostPort.substring(1, closeBracket)
    } else {
      val colonInHostPort = hostPort.indexOf(':')
      if (colonInHostPort != -1) hostPort.substring(0, colonInHostPort) else hostPort
    }.lowercase().trimEnd('.')

    if (host.isEmpty() || isPrivateOrLoopbackHost(host)) return false

    return true
  }

  private fun isPrivateOrLoopbackHost(host: String): Boolean {
    if (host.isEmpty() || host.contains("%")) return true
    if (host == "localhost" || host.endsWith(".local") || host == "0.0.0.0" || host == "::1" || host == "::") {
      return true
    }

    // Check IPv4 addresses
    val parts = host.split('.')
    if (parts.size == 4) {
      val octets = parts.mapNotNull { it.toIntOrNull() }
      if (octets.size == 4 && octets.all { it in 0..255 }) {
        val a = octets[0]
        val b = octets[1]
        // 127.0.0.0/8, 10.0.0.0/8, 0.0.0.0/8
        if (a == 127 || a == 10 || a == 0) return true
        // 100.64.0.0/10 (CGNAT)
        if (a == 100 && b in 64..127) return true
        // 192.168.0.0/16
        if (a == 192 && b == 168) return true
        // 169.254.0.0/16
        if (a == 169 && b == 254) return true
        // 172.16.0.0/12
        if (a == 172 && b in 16..31) return true
        // Multicast / reserved (224+)
        if (a >= 224) return true
      }
    }
    return false
  }

  fun parseStream(
    reader: Reader,
    maxChannels: Int = DEFAULT_MAX_CHANNELS,
    batchSize: Int = DEFAULT_BATCH_SIZE,
    onBatch: ((List<ParsedChannel>, Boolean) -> Unit)? = null
  ): List<ParsedChannel> = parseStream(reader, maxChannels, batchSize, null, onBatch)

  fun parseStream(
    reader: Reader,
    maxChannels: Int = DEFAULT_MAX_CHANNELS,
    batchSize: Int = DEFAULT_BATCH_SIZE,
    onHeader: ((ParsedM3uHeader) -> Unit)? = null,
    onBatch: ((List<ParsedChannel>, Boolean) -> Unit)? = null
  ): List<ParsedChannel> {
    val bufferedReader = if (reader is BufferedReader) reader else BufferedReader(reader, 32768)
    val seenKeyCounts = HashMap<String, Int>(4096)
    val allChannels = if (onBatch == null) ArrayList<ParsedChannel>(1024) else null
    val batch = ArrayList<ParsedChannel>(batchSize)

    var currentName: String? = null
    var currentGroup = "General"
    var currentLogo: String? = null
    var currentTvgId: String? = null
    var currentChannelNumber: Int? = null
    var currentTvgName: String? = null
    var currentTvgShift: Int? = null
    var sortOrder = 0

    var headerShiftMin = 0

    var line = bufferedReader.readLine()
    // First non-empty line must contain #EXTM3U
    var foundHeader = false
    while (line != null) {
      val trimmed = line.trim()
      if (trimmed.isNotEmpty()) {
        if (trimmed.contains("#EXTM3U", ignoreCase = true)) {
          foundHeader = true
          val epgUrls = mutableListOf<String>()
          for (match in ATTR_REGEX.findAll(trimmed)) {
            val key = match.groupValues[1].lowercase()
            val value = match.groupValues[2]
            when (key) {
              "x-tvg-url", "url-tvg" -> {
                val urls = value.split(',', ';', ' ')
                  .map { it.trim() }
                  .filter { it.isNotEmpty() && isSafeHttpUrl(it) }
                for (u in urls) {
                  if (epgUrls.size < 3 && !epgUrls.contains(u)) {
                    epgUrls.add(u)
                  }
                }
              }
              "tvg-shift" -> {
                headerShiftMin = parseShiftToMinutes(value)
              }
            }
          }
          onHeader?.invoke(ParsedM3uHeader(epgUrls, headerShiftMin))
        }
        break
      }
      line = bufferedReader.readLine()
    }

    if (!foundHeader) {
      return emptyList()
    }

    while (line != null && sortOrder < maxChannels) {
      val trimmed = line.trim()
      if (trimmed.startsWith("#EXTINF:", ignoreCase = true)) {
        val parsed = parseExtInf(trimmed)
        currentName = parsed.name
        currentGroup = parsed.group
        currentLogo = parsed.logo
        currentTvgId = parsed.tvgId
        currentChannelNumber = parsed.channelNumber
        currentTvgName = parsed.tvgName
        currentTvgShift = parsed.tvgShiftMin
      } else if (trimmed.startsWith("#EXTGRP:", ignoreCase = true)) {
        val grp = trimmed.substring(8).trim()
        if (grp.isNotEmpty()) {
          currentGroup = grp
        }
      } else if (!trimmed.startsWith("#") && trimmed.isNotEmpty() && currentName != null) {
        val streamUrl = trimmed
        if (isSafeHttpUrl(streamUrl)) {
          val name = if (currentName.isNullOrBlank()) "Live Stream ${sortOrder + 1}" else currentName.trim()
          val baseKey = CatalogHashUtils.computeKeyHash(streamUrl, name)
          val dupIndex = seenKeyCounts[baseKey] ?: 0
          seenKeyCounts[baseKey] = dupIndex + 1
          val channelId = CatalogHashUtils.hashChannelId(streamUrl, name, dupIndex)

          val categoriesNorm = currentGroup.split(";")
            .map { it.trim().lowercase() }
            .filter { it.isNotEmpty() }
            .joinToString(";")
            .ifEmpty { "general" }

          val effectiveShift = currentTvgShift ?: headerShiftMin
          val channel = ParsedChannel(
            id = channelId,
            name = name,
            nameNorm = name.lowercase(),
            groupTitle = currentGroup,
            categoriesNorm = categoriesNorm,
            logoUrl = currentLogo,
            streamUrl = streamUrl,
            tvgId = currentTvgId,
            channelNumber = currentChannelNumber,
            sortOrder = sortOrder,
            tvgName = currentTvgName,
            tvgShiftMin = effectiveShift
          )

          sortOrder++
          if (onBatch != null) {
            batch.add(channel)
            if (batch.size >= batchSize) {
              onBatch(ArrayList(batch), false)
              batch.clear()
            }
          } else {
            allChannels?.add(channel)
          }
        }
        currentName = null
        currentGroup = "General"
        currentLogo = null
        currentTvgId = null
        currentChannelNumber = null
        currentTvgName = null
        currentTvgShift = null
      }
      line = bufferedReader.readLine()
    }

    if (onBatch != null && batch.isNotEmpty()) {
      onBatch(batch, true)
    }

    return allChannels ?: emptyList()
  }

  private data class ExtInfResult(
    val name: String,
    val group: String,
    val logo: String?,
    val tvgId: String?,
    val channelNumber: Int?,
    val tvgName: String?,
    val tvgShiftMin: Int?
  )

  private fun parseExtInf(line: String): ExtInfResult {
    var name = ""
    var group = "General"
    var logo: String? = null
    var tvgId: String? = null
    var channelNumber: Int? = null
    var tvgName: String? = null
    var tvgShiftMin: Int? = null

    val commaIndex = line.lastIndexOf(',')
    if (commaIndex != -1) {
      name = line.substring(commaIndex + 1).trim()
    }

    for (match in ATTR_REGEX.findAll(line)) {
      val key = match.groupValues[1].lowercase()
      val value = match.groupValues[2]
      when (key) {
        "tvg-logo", "logo" -> {
          if (isSafeHttpUrl(value)) {
            logo = value
          }
        }
        "group-title" -> {
          val grp = value.trim()
          if (grp.isNotEmpty()) {
            group = grp
          }
        }
        "tvg-id" -> tvgId = value.trim().takeIf { it.isNotEmpty() }
        "tvg-chno", "channel-number" -> channelNumber = value.trim().toIntOrNull()
        "tvg-name" -> tvgName = value.trim().takeIf { it.isNotEmpty() }
        "tvg-shift" -> tvgShiftMin = parseShiftToMinutes(value)
      }
    }

    return ExtInfResult(name, group, logo, tvgId, channelNumber, tvgName, tvgShiftMin)
  }
}
