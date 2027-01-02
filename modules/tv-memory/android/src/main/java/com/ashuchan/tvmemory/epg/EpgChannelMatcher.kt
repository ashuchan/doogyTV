package com.ashuchan.tvmemory.epg

import java.text.Normalizer
import java.util.Locale
import java.util.regex.Pattern

data class CatalogChannelInput(
  val id: String,
  val name: String,
  val tvgId: String? = null,
  val tvgName: String? = null,
  val tvgShiftMin: Int = 0
)

data class EpgChannelInput(
  val epgChannelPk: Long,
  val xmltvId: String,
  val displayName: String,
  val displayNames: List<String> = emptyList()
)

data class ChannelOverrideInput(
  val channelId: String,
  val sourceId: String,
  val xmltvId: String,
  val timeShiftMin: Int
)

interface IEpgChannelMatcher {
  fun matchChannels(
    catalogChannels: List<CatalogChannelInput>,
    epgChannels: List<EpgChannelInput>,
    overrides: Map<String, ChannelOverrideInput>,
    sourceId: String,
    sourcePriority: Int,
    nowMs: Long = System.currentTimeMillis()
  ): List<EpgChannelMapEntry>
}

object EpgChannelMatcher : IEpgChannelMatcher {

  private val FEED_TAG_REGEX = Pattern.compile(
    "(?i)\\s*(@(feed|sd|hd|fhd|4k|uhd|hevc|raw)\\b|\\+1|\\+2|\\[(hd|sd|fhd|4k)\\]|\\((hd|sd|fhd|4k)\\))"
  )
  private val DIACRITICS_REGEX = Pattern.compile("\\p{InCombiningDiacriticalMarks}+")
  private val PUNCTUATION_REGEX = Pattern.compile("[^a-z0-9\\s]")
  private val WHITESPACE_REGEX = Pattern.compile("\\s+")

  fun normalizeId(rawId: String): String = rawId.trim().lowercase(Locale.ROOT)

  fun stripIdQualifiers(rawId: String): String {
    val norm = normalizeId(rawId)
    val noFeed = FEED_TAG_REGEX.matcher(norm).replaceAll("")
    val noPunct = PUNCTUATION_REGEX.matcher(noFeed).replaceAll("")
    return WHITESPACE_REGEX.matcher(noPunct).replaceAll("").trim()
  }

  fun normalizeChannelName(rawName: String): String {
    if (rawName.isBlank()) return ""
    // 1. Lowercase
    var s = rawName.lowercase(Locale.ROOT)
    // 2. Strip feed/quality tags
    s = FEED_TAG_REGEX.matcher(s).replaceAll(" ")
    // 3. Decompose and remove diacritics
    s = Normalizer.normalize(s, Normalizer.Form.NFD)
    s = DIACRITICS_REGEX.matcher(s).replaceAll("")
    // 4. Strip punctuation and symbols
    s = PUNCTUATION_REGEX.matcher(s).replaceAll(" ")
    // 5. Collapse whitespace
    return WHITESPACE_REGEX.matcher(s).replaceAll(" ").trim()
  }

  override fun matchChannels(
    catalogChannels: List<CatalogChannelInput>,
    epgChannels: List<EpgChannelInput>,
    overrides: Map<String, ChannelOverrideInput>,
    sourceId: String,
    sourcePriority: Int,
    nowMs: Long
  ): List<EpgChannelMapEntry> {
    val matches = mutableListOf<EpgChannelMapEntry>()
    val unmatchedCatalog = mutableListOf<CatalogChannelInput>()

    // Lookups
    val epgByXmltvId = epgChannels.associateBy { normalizeId(it.xmltvId) }
    val epgByStrippedId = mutableMapOf<String, MutableList<EpgChannelInput>>()
    for (epg in epgChannels) {
      val stripped = stripIdQualifiers(epg.xmltvId)
      if (stripped.isNotEmpty()) {
        epgByStrippedId.getOrPut(stripped) { mutableListOf() }.add(epg)
      }
    }

    // Step 1: Tier 0 (Manual Override)
    for (cat in catalogChannels) {
      val override = overrides[cat.id]
      if (override != null && override.sourceId == sourceId) {
        val matchedEpg = epgByXmltvId[normalizeId(override.xmltvId)]
        if (matchedEpg != null) {
          matches.add(
            EpgChannelMapEntry(
              catalogChannelId = cat.id,
              sourceId = sourceId,
              epgChannelPk = matchedEpg.epgChannelPk,
              matchTier = 0,
              sourcePriority = sourcePriority,
              effectiveShiftMin = override.timeShiftMin,
              updatedAtMs = nowMs,
              xmltvId = matchedEpg.xmltvId
            )
          )
          continue
        }
      }
      unmatchedCatalog.add(cat)
    }

    // Step 2: Tier 1 (Exact tvg-id match)
    val unmatchedAfterTier1 = mutableListOf<CatalogChannelInput>()
    for (cat in unmatchedCatalog) {
      val tvgId = cat.tvgId?.takeIf { it.isNotBlank() }
      if (tvgId != null) {
        val matchedEpg = epgByXmltvId[normalizeId(tvgId)]
        if (matchedEpg != null) {
          matches.add(
            EpgChannelMapEntry(
              catalogChannelId = cat.id,
              sourceId = sourceId,
              epgChannelPk = matchedEpg.epgChannelPk,
              matchTier = 1,
              sourcePriority = sourcePriority,
              effectiveShiftMin = cat.tvgShiftMin,
              updatedAtMs = nowMs,
              xmltvId = matchedEpg.xmltvId
            )
          )
          continue
        }
      }
      unmatchedAfterTier1.add(cat)
    }

    // Step 3: Tier 2 (Stripped tvg-id match)
    val unmatchedAfterTier2 = mutableListOf<CatalogChannelInput>()
    for (cat in unmatchedAfterTier1) {
      val tvgId = cat.tvgId?.takeIf { it.isNotBlank() }
      if (tvgId != null) {
        val stripped = stripIdQualifiers(tvgId)
        val candidates = epgByStrippedId[stripped]
        if (candidates != null && candidates.size == 1) {
          val candidate = candidates.first()
          matches.add(
            EpgChannelMapEntry(
              catalogChannelId = cat.id,
              sourceId = sourceId,
              epgChannelPk = candidate.epgChannelPk,
              matchTier = 2,
              sourcePriority = sourcePriority,
              effectiveShiftMin = cat.tvgShiftMin,
              updatedAtMs = nowMs,
              xmltvId = candidate.xmltvId
            )
          )
          continue
        }
      }
      unmatchedAfterTier2.add(cat)
    }

    // Step 4: Tier 3 (Unambiguous 1:1 Normalized Name Matching)
    val catNameToChannels = mutableMapOf<String, MutableList<CatalogChannelInput>>()
    for (cat in unmatchedAfterTier2) {
      val n1 = normalizeChannelName(cat.name)
      if (n1.isNotEmpty()) catNameToChannels.getOrPut(n1) { mutableListOf() }.add(cat)
      val n2 = cat.tvgName?.let { normalizeChannelName(it) }
      if (!n2.isNullOrEmpty() && n2 != n1) catNameToChannels.getOrPut(n2) { mutableListOf() }.add(cat)
    }

    val epgNameToChannels = mutableMapOf<String, MutableList<EpgChannelInput>>()
    for (epg in epgChannels) {
      val names = (listOf(epg.displayName) + epg.displayNames)
        .map { normalizeChannelName(it) }
        .filter { it.isNotEmpty() }
        .distinct()
      for (name in names) {
        epgNameToChannels.getOrPut(name) { mutableListOf() }.add(epg)
      }
    }

    val assignedCatIds = mutableSetOf<String>()
    val assignedXmltvIds = mutableSetOf<String>()

    for (cat in unmatchedAfterTier2) {
      if (cat.id in assignedCatIds) continue
      val names = listOfNotNull(
        normalizeChannelName(cat.name).takeIf { it.isNotEmpty() },
        cat.tvgName?.let { normalizeChannelName(it) }?.takeIf { it.isNotEmpty() }
      ).distinct()

      var candidateEpg: EpgChannelInput? = null
      var isAmbiguous = false

      for (name in names) {
        val catList = catNameToChannels[name]
        val epgList = epgNameToChannels[name]

        // Strict 1:1 check: exactly 1 catalog channel and exactly 1 EPG channel share this name
        if (catList != null && catList.size == 1 && epgList != null && epgList.size == 1) {
          val candidate = epgList.first()
          if (candidateEpg == null || candidateEpg.xmltvId == candidate.xmltvId) {
            candidateEpg = candidate
          } else {
            // Collision between multiple candidate names
            isAmbiguous = true
            break
          }
        }
      }

      if (!isAmbiguous && candidateEpg != null && candidateEpg.xmltvId !in assignedXmltvIds) {
        assignedCatIds.add(cat.id)
        assignedXmltvIds.add(candidateEpg.xmltvId)
        matches.add(
          EpgChannelMapEntry(
            catalogChannelId = cat.id,
            sourceId = sourceId,
            epgChannelPk = candidateEpg.epgChannelPk,
            matchTier = 3,
            sourcePriority = sourcePriority,
            effectiveShiftMin = cat.tvgShiftMin,
            updatedAtMs = nowMs,
            xmltvId = candidateEpg.xmltvId
          )
        )
      }
    }

    return matches
  }
}
