package com.ashuchan.tvmemory.epg

import java.util.Locale

object XmltvEpisodeParser {

  /**
   * Converts 0-indexed xmltv_ns string (e.g. " 1 . 4 / 12 . 0/1 ") into "S02E05".
   * Returns null if unparseable or blank.
   */
  fun parseXmltvNs(raw: String?): String? {
    if (raw.isNullOrBlank()) return null
    val parts = raw.split('.')
    if (parts.isEmpty()) return null

    val series = extractLeadingIndex(parts[0])
    val episode = if (parts.size > 1) extractLeadingIndex(parts[1]) else null

    return when {
      series != null && episode != null -> String.format(Locale.US, "S%02dE%02d", series + 1, episode + 1)
      episode != null -> String.format(Locale.US, "E%02d", episode + 1)
      series != null -> String.format(Locale.US, "S%02d", series + 1)
      else -> null
    }
  }

  private fun extractLeadingIndex(part: String): Int? {
    val trimmed = part.trim()
    if (trimmed.isEmpty()) return null
    var idx = 0
    while (idx < trimmed.length && trimmed[idx] in '0'..'9') idx++
    if (idx == 0) return null
    return trimmed.substring(0, idx).toIntOrNull()
  }
}
