package com.ashuchan.jiotv

import android.database.sqlite.SQLiteException
import expo.modules.kotlin.exception.CodedException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class JioTVModuleTest {
  private fun assertThrowsEpgError(startMs: Double, endMs: Double) {
    try {
      validateEpgWindowArgs(startMs, endMs)
      fail("Expected JioCodedException(JIO_EPG_ERROR) for ($startMs, $endMs)")
    } catch (e: JioCodedException) {
      assertEquals(JioErrorCode.JIO_EPG_ERROR, e.code)
    }
  }

  @Test
  fun validateEpgWindowArgs_acceptsValidAndExact24HourSpan() {
    val base = 1_700_000_000_000.0
    val pair = validateEpgWindowArgs(base, base + 9_000_000.0)
    assertEquals(1_700_000_000_000L to 1_700_009_000_000L, pair)

    val exact24h = validateEpgWindowArgs(base, base + JioTVCacheDb.MAX_EPG_WINDOW_SPAN_MS.toDouble())
    assertEquals(
      base.toLong() to (base.toLong() + JioTVCacheDb.MAX_EPG_WINDOW_SPAN_MS),
      exact24h
    )

    val zeroStart = validateEpgWindowArgs(0.0, 1.0)
    assertEquals(0L to 1L, zeroStart)
  }

  @Test
  fun validateEpgWindowArgs_rejectsInvalidBoundsNonFiniteAndSubMsTruncation() {
    val base = 1_700_000_000_000.0
    assertThrowsEpgError(Double.NaN, base)
    assertThrowsEpgError(base, Double.NaN)
    assertThrowsEpgError(Double.POSITIVE_INFINITY, base + 1000.0)
    assertThrowsEpgError(base, Double.POSITIVE_INFINITY)
    assertThrowsEpgError(Double.NEGATIVE_INFINITY, base)
    assertThrowsEpgError(-1.0, base)
    assertThrowsEpgError(base, JioTVCacheDb.MAX_SAFE_EPOCH_MS + 1.0)
    assertThrowsEpgError(base, base)
    assertThrowsEpgError(base + 10.0, base)
    assertThrowsEpgError(base, base + JioTVCacheDb.MAX_EPG_WINDOW_SPAN_MS.toDouble() + 1.0)
    // Sub-millisecond truncation: 100.9 - 100.1 > 0 as Double, but both truncate to 100L
    assertThrowsEpgError(100.1, 100.9)
  }

  @Test
  fun serializeEpg_and_serializeEpgBatch_omitInnerChannelIdAndUseDoubleTimestamps() {
    val p = JioEpgProgram(
      channelId = "173",
      startEpochMs = 1_700_000_000_000L,
      endEpochMs = 1_700_001_800_000L,
      title = "Prime News",
      description = "Evening bulletin",
      category = "News"
    )
    val single = serializeEpg(JioEpgResult(listOf(p), isStale = false))
    assertEquals(false, single["isStale"])
    @Suppress("UNCHECKED_CAST")
    val programs = single["programs"] as List<Map<String, Any>>
    assertEquals(1, programs.size)
    assertFalse(programs[0].containsKey("channelId"))
    assertEquals("Prime News", programs[0]["title"])
    assertEquals("Evening bulletin", programs[0]["description"])
    assertEquals("News", programs[0]["category"])
    assertEquals(1_700_000_000_000.0, programs[0]["startEpochMs"])
    assertEquals(1_700_001_800_000.0, programs[0]["endEpochMs"])

    val batch = serializeEpgBatch(
      mapOf(
        "173" to JioEpgResult(listOf(p), isStale = false),
        "200" to JioEpgResult(emptyList(), isStale = true)
      )
    )
    assertEquals(setOf("173", "200"), batch.keys)
    assertEquals(false, batch.getValue("173")["isStale"])
    assertEquals(true, batch.getValue("200")["isStale"])
    assertTrue((batch.getValue("200")["programs"] as List<*>).isEmpty())
  }

  @Test
  fun executeGetEpgWindowBatch_skipsFetcherWhenSanitizedEmpty() {
    var called = false
    val base = 1_700_000_000_000.0
    val result = executeGetEpgWindowBatch(
      channelIds = listOf("", "   ", "a".repeat(JioTVCacheDb.MAX_CHANNEL_ID_LEN + 1)),
      windowStartMs = base,
      windowEndMs = base + 3_600_000.0
    ) { _, _, _ ->
      called = true
      emptyMap()
    }
    assertFalse(called)
    assertTrue(result.isEmpty())
  }

  @Test
  fun executeGetEpgWindowBatch_serializesResultsAndMapsStorageErrors() {
    val base = 1_700_000_000_000.0
    var receivedIds: List<String> = emptyList()
    val p = JioEpgProgram(
      channelId = "173",
      startEpochMs = base.toLong(),
      endEpochMs = base.toLong() + 1_800_000L,
      title = "Live Match",
      description = "Final",
      category = "Sports"
    )
    val ok = executeGetEpgWindowBatch(
      channelIds = listOf(" 173 ", "173", ""),
      windowStartMs = base,
      windowEndMs = base + 3_600_000.0
    ) { ids, start, end ->
      receivedIds = ids
      assertEquals(base.toLong(), start)
      assertEquals(base.toLong() + 3_600_000L, end)
      mapOf("173" to JioEpgResult(listOf(p), isStale = false))
    }
    assertEquals(listOf("173"), receivedIds)
    assertEquals(false, ok.getValue("173")["isStale"])

    try {
      executeGetEpgWindowBatch(listOf("173"), base, base + 3_600_000.0) { _, _, _ ->
        throw SQLiteException("boom")
      }
      fail("Expected CodedException for SQLiteException")
    } catch (e: CodedException) {
      assertEquals(JioErrorCode.JIO_EPG_ERROR.name, e.code)
    }

    try {
      executeGetEpgWindowBatch(listOf("173"), base, base + 3_600_000.0) { _, _, _ ->
        throw IllegalStateException("closed")
      }
      fail("Expected CodedException for IllegalStateException")
    } catch (e: CodedException) {
      assertEquals(JioErrorCode.JIO_EPG_ERROR.name, e.code)
    }
  }
}
