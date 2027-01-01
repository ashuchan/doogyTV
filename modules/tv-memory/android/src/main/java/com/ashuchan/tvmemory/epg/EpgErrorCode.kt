package com.ashuchan.tvmemory.epg

enum class EpgErrorCode {
  EPG_NETWORK_ERROR,
  EPG_HTTP_ERROR,
  EPG_SSRF_BLOCKED,
  EPG_REDIRECT_LIMIT,
  EPG_DOWNGRADE_BLOCKED,
  EPG_SIZE_LIMIT,
  EPG_GZIP_BOMB,
  EPG_XML_MALFORMED,
  EPG_XXE_BLOCKED,
  EPG_DISK_LOW,
  EPG_VAULT_UNAVAILABLE,
  EPG_PREEMPTED,
  EPG_QUARANTINED;

  fun toUserMessage(): String = when (this) {
    EPG_NETWORK_ERROR -> "Network connection failed while fetching EPG guide."
    EPG_HTTP_ERROR -> "EPG server returned an HTTP error."
    EPG_SSRF_BLOCKED -> "EPG URL was blocked by local network security policy."
    EPG_REDIRECT_LIMIT -> "EPG fetch exceeded maximum redirect limit."
    EPG_DOWNGRADE_BLOCKED -> "EPG HTTPS to HTTP downgrade was blocked."
    EPG_SIZE_LIMIT -> "EPG guide exceeds memory or channel capacity limit."
    EPG_GZIP_BOMB -> "EPG compressed payload ratio exceeded safety limits."
    EPG_XML_MALFORMED -> "EPG XML guide format is invalid or corrupted."
    EPG_XXE_BLOCKED -> "EPG XML guide contains forbidden external entity or DTD."
    EPG_DISK_LOW -> "Storage space is too low to store EPG program guide."
    EPG_VAULT_UNAVAILABLE -> "Secure storage is in temporary memory-only mode; cannot store EPG source."
    EPG_PREEMPTED -> "EPG sync was preempted by media playback or memory pressure."
    EPG_QUARANTINED -> "EPG source quarantined after repeated consecutive sync failures."
  }
}
