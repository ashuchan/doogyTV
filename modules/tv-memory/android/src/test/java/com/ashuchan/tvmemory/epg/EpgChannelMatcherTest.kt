package com.ashuchan.tvmemory.epg

import org.junit.Assert.*
import org.junit.Test

class EpgChannelMatcherTest {

  @Test
  fun testNormalizeFunctions() {
    assertEquals("hbo.us", EpgChannelMatcher.normalizeId("  HBO.US  "))
    assertEquals("hbous", EpgChannelMatcher.stripIdQualifiers("hbo.us@feed"))
    assertEquals("hbous", EpgChannelMatcher.stripIdQualifiers("HBO.US [HD]"))
    assertEquals("sports 1", EpgChannelMatcher.normalizeChannelName("SPORTS 1 (HD)"))
    assertEquals("telecinco", EpgChannelMatcher.normalizeChannelName("Telecinco @FHD"))
    assertEquals("canal", EpgChannelMatcher.normalizeChannelName("Canál+"))
  }

  @Test
  fun testTier0ManualOverrideTakesPrecedence() {
    val catalog = listOf(
      CatalogChannelInput(id = "cat-1", name = "My Channel", tvgId = "ch.wrong")
    )
    val epg = listOf(
      EpgChannelInput(epgChannelPk = 101L, xmltvId = "ch.override", displayName = "Override Channel"),
      EpgChannelInput(epgChannelPk = 102L, xmltvId = "ch.wrong", displayName = "Wrong Channel")
    )
    val overrides = mapOf(
      "cat-1" to ChannelOverrideInput("cat-1", "src-1", "ch.override", timeShiftMin = 60)
    )

    val matches = EpgChannelMatcher.matchChannels(
      catalogChannels = catalog,
      epgChannels = epg,
      overrides = overrides,
      sourceId = "src-1",
      sourcePriority = 100
    )

    assertEquals(1, matches.size)
    val match = matches.first()
    assertEquals("cat-1", match.catalogChannelId)
    assertEquals(101L, match.epgChannelPk)
    assertEquals(0, match.matchTier) // Tier 0 override
    assertEquals(60, match.effectiveShiftMin)
  }

  @Test
  fun testTier1ExactTvgIdMatch() {
    val catalog = listOf(
      CatalogChannelInput(id = "cat-2", name = "Discovery", tvgId = "discovery.us", tvgShiftMin = 30)
    )
    val epg = listOf(
      EpgChannelInput(epgChannelPk = 201L, xmltvId = "Discovery.US", displayName = "Discovery Channel")
    )

    val matches = EpgChannelMatcher.matchChannels(
      catalogChannels = catalog,
      epgChannels = epg,
      overrides = emptyMap(),
      sourceId = "src-1",
      sourcePriority = 100
    )

    assertEquals(1, matches.size)
    val match = matches.first()
    assertEquals("cat-2", match.catalogChannelId)
    assertEquals(201L, match.epgChannelPk)
    assertEquals(1, match.matchTier)
    assertEquals(30, match.effectiveShiftMin)
  }

  @Test
  fun testTier2StrippedFeedQualifierMatch() {
    val catalog = listOf(
      CatalogChannelInput(id = "cat-3", name = "BBC One", tvgId = "bbcone@hd", tvgShiftMin = 0)
    )
    val epg = listOf(
      EpgChannelInput(epgChannelPk = 301L, xmltvId = "bbcone", displayName = "BBC One UK")
    )

    val matches = EpgChannelMatcher.matchChannels(
      catalogChannels = catalog,
      epgChannels = epg,
      overrides = emptyMap(),
      sourceId = "src-1",
      sourcePriority = 100
    )

    assertEquals(1, matches.size)
    val match = matches.first()
    assertEquals("cat-3", match.catalogChannelId)
    assertEquals(301L, match.epgChannelPk)
    assertEquals(2, match.matchTier)
  }

  @Test
  fun testTier3UnambiguousNormalizedNameMatch() {
    val catalog = listOf(
      CatalogChannelInput(id = "cat-4", name = "Star Plus (HD)", tvgId = null)
    )
    val epg = listOf(
      EpgChannelInput(epgChannelPk = 401L, xmltvId = "star.plus.in", displayName = "STAR PLUS")
    )

    val matches = EpgChannelMatcher.matchChannels(
      catalogChannels = catalog,
      epgChannels = epg,
      overrides = emptyMap(),
      sourceId = "src-1",
      sourcePriority = 100
    )

    assertEquals(1, matches.size)
    val match = matches.first()
    assertEquals("cat-4", match.catalogChannelId)
    assertEquals(401L, match.epgChannelPk)
    assertEquals(3, match.matchTier)
  }

  @Test
  fun testTier3RejectsAmbiguousNameMatches() {
    // Two catalog channels with the same normalized name
    val catalog = listOf(
      CatalogChannelInput(id = "cat-5a", name = "CNN East", tvgId = null),
      CatalogChannelInput(id = "cat-5b", name = "CNN West", tvgId = null)
    )
    val epg = listOf(
      EpgChannelInput(epgChannelPk = 501L, xmltvId = "cnn.feed", displayName = "CNN")
    )

    val matches = EpgChannelMatcher.matchChannels(
      catalogChannels = catalog,
      epgChannels = epg,
      overrides = emptyMap(),
      sourceId = "src-1",
      sourcePriority = 100
    )

    // CNN East and CNN West normalize to "cnn east" and "cnn west", which don't match "cnn"
    assertEquals(0, matches.size)

    // Now if both catalog channels had the exact same name "CNN"
    val dupCatalog = listOf(
      CatalogChannelInput(id = "cat-6a", name = "CNN [HD]", tvgId = null),
      CatalogChannelInput(id = "cat-6b", name = "CNN (SD)", tvgId = null)
    )
    val dupMatches = EpgChannelMatcher.matchChannels(
      catalogChannels = dupCatalog,
      epgChannels = epg,
      overrides = emptyMap(),
      sourceId = "src-1",
      sourcePriority = 100
    )

    // Because two catalog channels share the normalized name "cnn", it is ambiguous and must be rejected!
    assertEquals(0, dupMatches.size)
  }

  @Test
  fun testTier3DistinctMatchesWhenPkIsZero() {
    // When staging channels, epgChannelPk is 0L before commitStagingSwap
    val catalog = listOf(
      CatalogChannelInput(id = "cat-a", name = "Channel Alpha", tvgId = null),
      CatalogChannelInput(id = "cat-b", name = "Channel Beta", tvgId = null)
    )
    val epg = listOf(
      EpgChannelInput(epgChannelPk = 0L, xmltvId = "alpha.id", displayName = "Channel Alpha"),
      EpgChannelInput(epgChannelPk = 0L, xmltvId = "beta.id", displayName = "Channel Beta")
    )

    val matches = EpgChannelMatcher.matchChannels(
      catalogChannels = catalog,
      epgChannels = epg,
      overrides = emptyMap(),
      sourceId = "src-1",
      sourcePriority = 100
    )

    assertEquals(2, matches.size)
    val matchA = matches.find { it.catalogChannelId == "cat-a" }
    val matchB = matches.find { it.catalogChannelId == "cat-b" }
    assertNotNull(matchA)
    assertNotNull(matchB)
    assertEquals(3, matchA?.matchTier)
    assertEquals(3, matchB?.matchTier)
    assertEquals("alpha.id", matchA?.xmltvId)
    assertEquals("beta.id", matchB?.xmltvId)
  }
}
