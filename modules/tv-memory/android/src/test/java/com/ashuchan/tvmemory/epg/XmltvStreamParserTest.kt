package com.ashuchan.tvmemory.epg

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.nio.charset.StandardCharsets

@RunWith(RobolectricTestRunner::class)
class XmltvStreamParserTest {

  private val parser = XmltvStreamParser()

  private fun stringToStream(xml: String): InputStream {
    return ByteArrayInputStream(xml.toByteArray(StandardCharsets.UTF_8))
  }

  @Test
  fun testNormalXmltvParsingChannelsAndPrograms() = runBlocking {
    val xml = """
      <?xml version="1.0" encoding="UTF-8"?>
      <tv>
        <channel id="ch-1">
          <display-name>News 24</display-name>
          <icon src="https://example.com/news24.png" />
        </channel>
        <channel id="ch-2">
          <display-name>Sports HD</display-name>
        </channel>
        <programme start="20270101120000 +0000" stop="20270101130000 +0000" channel="ch-1">
          <title lang="en">Afternoon Report</title>
          <desc>Breaking news &amp; analysis</desc>
          <category>News</category>
          <episode-num system="xmltv_ns">0.1.</episode-num>
          <icon src="https://example.com/report.png" />
        </programme>
      </tv>
    """.trimIndent()

    val options = XmltvParseOptions(
      nowMs = 1798804800000L, // 2027-01-01 12:00:00 UTC
      retentionPastMs = 24 * 3600_000L,
      retentionFutureMs = 24 * 3600_000L
    )

    val result = parser.parse(
      stream = stringToStream(xml),
      options = options
    )

    assertEquals(2, result.channels.size)
    assertEquals(1, result.programs.size)

    assertEquals("ch-1", result.channels[0].id)
    assertEquals("News 24", result.channels[0].displayName)
    assertEquals("https://example.com/news24.png", result.channels[0].iconUrl)

    assertEquals("ch-2", result.channels[1].id)
    assertEquals("Sports HD", result.channels[1].displayName)
    assertNull(result.channels[1].iconUrl)

    val prog = result.programs[0]
    assertEquals("ch-1", prog.channelId)
    assertEquals("Afternoon Report", prog.title)
    assertEquals("Breaking news & analysis", prog.description)
    assertEquals("News", prog.category)
    assertEquals("S01E02", prog.episodeLabel)
    assertEquals("https://example.com/report.png", prog.iconUrl)
    assertEquals(1798804800000L, prog.startEpochMs)
    assertEquals(1798808400000L, prog.endEpochMs)
  }

  @Test
  fun testXxeDoctypeRejection() = runBlocking {
    val xml = """
      <?xml version="1.0" encoding="UTF-8"?>
      <!DOCTYPE tv SYSTEM "http://127.0.0.1:8080/evil.dtd">
      <tv>
        <channel id="ch-1"><display-name>Test</display-name></channel>
      </tv>
    """.trimIndent()

    try {
      parser.parse(stringToStream(xml))
      fail("Expected EpgCodedException(EPG_XXE_BLOCKED)")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_XXE_BLOCKED, e.errorCode)
    }
  }

  @Test
  fun testXxeEntityDeclRejection() = runBlocking {
    val xml = """
      <?xml version="1.0" encoding="UTF-8"?>
      <!DOCTYPE tv [
        <!ENTITY secret SYSTEM "file:///etc/passwd">
      ]>
      <tv>
        <channel id="ch-1"><display-name>&secret;</display-name></channel>
      </tv>
    """.trimIndent()

    try {
      parser.parse(stringToStream(xml))
      fail("Expected EpgCodedException(EPG_XXE_BLOCKED)")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_XXE_BLOCKED, e.errorCode)
    }
  }

  @Test
  fun testNumericCharacterReferencesAndPredefinedEntitiesAllowed() = runBlocking {
    val xml = """
      <tv>
        <channel id="ch-1">
          <display-name>A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos; &#65; &#x42;</display-name>
        </channel>
      </tv>
    """.trimIndent()

    val result = parser.parse(stringToStream(xml))
    assertEquals(1, result.channels.size)
    assertEquals("A & B <C> \"D\" 'E' A B", result.channels[0].displayName)
  }

  @Test
  fun testNestingDepthLimit() = runBlocking {
    val sb = StringBuilder("<tv>")
    for (i in 1..20) sb.append("<nested$i>")
    sb.append("test")
    for (i in 20 downTo 1) sb.append("</nested$i>")
    sb.append("</tv>")

    try {
      parser.parse(stringToStream(sb.toString()))
      fail("Expected EpgCodedException(EPG_XML_MALFORMED) for nesting depth > 16")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_XML_MALFORMED, e.errorCode)
    }
  }

  @Test
  fun testAttributeCountLimit() = runBlocking {
    val sb = StringBuilder("<tv><channel id=\"ch1\" ")
    for (i in 1..35) {
      sb.append("attr$i=\"val$i\" ")
    }
    sb.append("><display-name>Ch1</display-name></channel></tv>")

    try {
      parser.parse(stringToStream(sb.toString()))
      fail("Expected EpgCodedException(EPG_XML_MALFORMED) for attrs > 32")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_XML_MALFORMED, e.errorCode)
    }
  }

  @Test
  fun testChannelCapAt20000() = runBlocking {
    val sb = StringBuilder("<tv>")
    for (i in 1..20050) {
      sb.append("<channel id=\"ch-$i\"><display-name>Ch $i</display-name></channel>")
    }
    sb.append("</tv>")

    val result = parser.parse(stream = stringToStream(sb.toString()))
    assertEquals(20000, result.channels.size)
  }

  @Test
  fun testMissingStopResolvedBySubsequentProgramOrEof() = runBlocking {
    val xml = """
      <tv>
        <channel id="ch-1"><display-name>Ch 1</display-name></channel>
        <programme start="20270101120000 +0000" channel="ch-1">
          <title>Program One</title>
        </programme>
        <programme start="20270101133000 +0000" channel="ch-1">
          <title>Program Two</title>
        </programme>
      </tv>
    """.trimIndent()

    val options = XmltvParseOptions(
      nowMs = 1798804800000L,
      retentionPastMs = 24 * 3600_000L,
      retentionFutureMs = 24 * 3600_000L
    )

    val result = parser.parse(stringToStream(xml), options)
    assertEquals(2, result.programs.size)

    // Program 1 stop resolved to Program 2 start
    assertEquals("Program One", result.programs[0].title)
    assertEquals(1798804800000L, result.programs[0].startEpochMs) // 12:00
    assertEquals(1798810200000L, result.programs[0].endEpochMs)   // 13:30

    // Program 2 stop resolved at EOF to start + 1h
    assertEquals("Program Two", result.programs[1].title)
    assertEquals(1798810200000L, result.programs[1].startEpochMs) // 13:30
    assertEquals(1798813800000L, result.programs[1].endEpochMs)   // 14:30
  }

  @Test
  fun testStopBeforeStartClampedToOneHour() = runBlocking {
    val xml = """
      <tv>
        <programme start="20270101120000 +0000" stop="20270101110000 +0000" channel="ch-1">
          <title>Inverted Times</title>
        </programme>
      </tv>
    """.trimIndent()

    val options = XmltvParseOptions(
      nowMs = 1798804800000L,
      retentionPastMs = 24 * 3600_000L,
      retentionFutureMs = 24 * 3600_000L
    )

    val result = parser.parse(stringToStream(xml), options)
    assertEquals(1, result.programs.size)
    assertEquals(1798804800000L, result.programs[0].startEpochMs)
    assertEquals(1798804800000L + 3600_000L, result.programs[0].endEpochMs)
  }

  @Test
  fun testTimeWindowFilteringWithTvgShift() = runBlocking {
    // Window: nowMs = 1798804800000 (12:00), past = 1h, future = 2h
    // Channel has shift of +2 hours (120 minutes)
    val options = XmltvParseOptions(
      nowMs = 1798804800000L,
      retentionPastMs = 1 * 3600_000L,
      retentionFutureMs = 2 * 3600_000L,
      channelShiftMap = mapOf("ch-shift" to 120)
    )

    val xml = """
      <tv>
        <programme start="20270101080000 +0000" stop="20270101090000 +0000" channel="ch-shift">
          <title>Early Program</title>
        </programme>
        <programme start="20270101100000 +0000" stop="20270101110000 +0000" channel="ch-shift">
          <title>Shifted In Program</title>
        </programme>
      </tv>
    """.trimIndent()

    val result = parser.parse(stringToStream(xml), options)
    assertEquals(1, result.programs.size)
    assertEquals("Shifted In Program", result.programs[0].title)
  }

  @Test
  fun testIconSsrfFiltering() = runBlocking {
    val xml = """
      <tv>
        <channel id="ch-1">
          <display-name>Ch1</display-name>
          <icon src="http://127.0.0.1/logo.png" />
        </channel>
        <channel id="ch-2">
          <display-name>Ch2</display-name>
          <icon src="http://localhost:8080/logo.png" />
        </channel>
        <channel id="ch-3">
          <display-name>Ch3</display-name>
          <icon src="https://cdn.example.com/logo.png" />
        </channel>
      </tv>
    """.trimIndent()

    val result = parser.parse(stringToStream(xml))
    assertEquals(3, result.channels.size)
    assertNull(result.channels[0].iconUrl) // 127.0.0.1 blocked
    assertNull(result.channels[1].iconUrl) // localhost blocked
    assertEquals("https://cdn.example.com/logo.png", result.channels[2].iconUrl)
  }

  @Test
  fun testTimestampParserGregorianAndOffsets() {
    // Standard UTC
    val ts1 = XmltvTimestampParser.parse("20270101120000 +0000")
    assertEquals(1798804800000L, ts1)

    // Positive offset +0530 (IST)
    val ts2 = XmltvTimestampParser.parse("20270101120000 +0530")
    assertEquals(1798804800000L - (5 * 3600 + 30 * 60) * 1000L, ts2)

    // Negative offset -0500 (EST)
    val ts3 = XmltvTimestampParser.parse("20270101120000 -0500")
    assertEquals(1798804800000L + (5 * 3600) * 1000L, ts3)

    // Optional seconds (12 digits)
    val ts4 = XmltvTimestampParser.parse("202701011200 +0000")
    assertEquals(1798804800000L, ts4)

    // Default UTC when offset omitted
    val ts5 = XmltvTimestampParser.parse("20270101120000")
    assertEquals(1798804800000L, ts5)

    // Leap year 2028-02-29
    val tsLeap = XmltvTimestampParser.parse("20280229000000 +0000")
    assertTrue(tsLeap > 0L)

    // Non-leap year 2027-02-29 (invalid)
    val tsInvalidLeap = XmltvTimestampParser.parse("20270229000000 +0000")
    assertEquals(-1L, tsInvalidLeap)

    // Invalid format
    assertEquals(-1L, XmltvTimestampParser.parse("invalid-timestamp"))
    assertEquals(-1L, XmltvTimestampParser.parse("2027"))
    assertEquals(-1L, XmltvTimestampParser.parse(null))
  }

  @Test
  fun testEpisodeParserXmltvNs() {
    // 0-indexed xmltv_ns
    assertEquals("S02E05", XmltvEpisodeParser.parseXmltvNs("1.4."))
    assertEquals("S01E01", XmltvEpisodeParser.parseXmltvNs("0.0."))
    assertEquals("E06", XmltvEpisodeParser.parseXmltvNs(".5."))
    assertEquals("S03", XmltvEpisodeParser.parseXmltvNs("2.."))
    assertEquals("S02E05", XmltvEpisodeParser.parseXmltvNs(" 1 . 4 . 0/1 "))
    assertNull(XmltvEpisodeParser.parseXmltvNs(null))
    assertNull(XmltvEpisodeParser.parseXmltvNs(""))
    assertNull(XmltvEpisodeParser.parseXmltvNs("invalid"))
  }

  @Test
  fun testCooperativeCancellationResponsiveness() = runBlocking {
    val infiniteStream = object : InputStream() {
      private val header = "<tv>".toByteArray(StandardCharsets.UTF_8)
      private val item = "<channel id=\"ch\"><display-name>Ch</display-name></channel>".toByteArray(StandardCharsets.UTF_8)
      private var hIdx = 0
      private var iIdx = 0
      override fun read(): Int {
        if (hIdx < header.size) return header[hIdx++].toInt() and 0xFF
        val b = item[iIdx++].toInt() and 0xFF
        if (iIdx >= item.size) iIdx = 0
        return b
      }
    }

    var cancelled = false
    val job = launch(Dispatchers.Default) {
      try {
        parser.parse(infiniteStream)
      } catch (e: CancellationException) {
        cancelled = true
        throw e
      }
    }

    // Wait briefly for parsing loop to be running, then cancel
    delay(20)
    job.cancelAndJoin()
    assertTrue(cancelled)
  }
}
