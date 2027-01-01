package com.ashuchan.tvmemory

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.StringReader

class M3uStreamParserTest {

  @Test
  fun testSafeUrlValidation() {
    // Valid URLs
    assertTrue(M3uStreamParser.isSafeHttpUrl("https://example.com/live.m3u8"))
    assertTrue(M3uStreamParser.isSafeHttpUrl("http://cdn.stream.tv:8080/live/ch1.m3u8?token=xyz"))
    assertTrue(M3uStreamParser.isSafeHttpUrl("https://sub.domain.tv/stream"))

    // Invalid protocols
    assertFalse(M3uStreamParser.isSafeHttpUrl("ftp://example.com/file"))
    assertFalse(M3uStreamParser.isSafeHttpUrl("file:///sdcard/test.m3u"))
    assertFalse(M3uStreamParser.isSafeHttpUrl("javascript:alert(1)"))

    // Length boundaries
    assertFalse(M3uStreamParser.isSafeHttpUrl("http://a"))
    assertFalse(M3uStreamParser.isSafeHttpUrl("https://" + "a".repeat(4100)))

    // Control characters / quotes
    assertFalse(M3uStreamParser.isSafeHttpUrl("https://example.com/path\nwith\nnewlines"))
    assertFalse(M3uStreamParser.isSafeHttpUrl("https://example.com/\"quoted\""))
    assertFalse(M3uStreamParser.isSafeHttpUrl("https://example.com/<tag>"))

    // Private / loopback hosts
    assertFalse(M3uStreamParser.isSafeHttpUrl("http://localhost:8080/stream"))
    assertFalse(M3uStreamParser.isSafeHttpUrl("http://127.0.0.1/stream"))
    assertFalse(M3uStreamParser.isSafeHttpUrl("http://10.0.0.5/stream"))
    assertFalse(M3uStreamParser.isSafeHttpUrl("http://192.168.1.1/stream"))
    assertFalse(M3uStreamParser.isSafeHttpUrl("http://172.16.0.1/stream"))
    assertFalse(M3uStreamParser.isSafeHttpUrl("http://100.64.0.1/stream")) // CGNAT
    assertFalse(M3uStreamParser.isSafeHttpUrl("http://224.0.0.1/stream")) // Multicast
    assertFalse(M3uStreamParser.isSafeHttpUrl("http://0.0.0.0/stream"))

    // SSRF userinfo bypass attempts
    assertFalse(M3uStreamParser.isSafeHttpUrl("http://admin:pass@127.0.0.1:8080/stream"))
    assertFalse(M3uStreamParser.isSafeHttpUrl("http://attacker.com@127.0.0.1/test.m3u"))
    assertFalse(M3uStreamParser.isSafeHttpUrl("http://user:pass@[::1]:8080/stream"))
    assertFalse(M3uStreamParser.isSafeHttpUrl("http://user:pass@192.168.1.1:8080/stream"))
    assertTrue(M3uStreamParser.isSafeHttpUrl("http://user:pass@example.com:8080/stream.m3u8"))
  }

  @Test
  fun testParseM3uWithoutHeader() {
    val content = """
      #EXTINF:-1,Channel 1
      https://example.com/stream1.m3u8
    """.trimIndent()

    val channels = M3uStreamParser.parseStream(StringReader(content))
    assertTrue(channels.isEmpty())
  }

  @Test
  fun testParseM3uValidContent() {
    val content = """
      #EXTM3U
      #EXTINF:-1 tvg-id="espn.hd" tvg-name="ESPN HD" tvg-logo="https://example.com/espn.png" group-title="Sports;HD" tvg-chno="101",ESPN HD
      https://stream.example.com/live.m3u8
      #EXTGRP:Sports
      #EXTINF:-1,Star Sports 1
      http://iptv.org/stream.ts
      #EXTINF:-1,Star Sports 1 Duplicate
      http://iptv.org/stream.ts
    """.trimIndent()

    val channels = M3uStreamParser.parseStream(StringReader(content))
    assertEquals(3, channels.size)

    val ch1 = channels[0]
    assertEquals("ESPN HD", ch1.name)
    assertEquals("Sports;HD", ch1.groupTitle)
    assertEquals("sports;hd", ch1.categoriesNorm)
    assertEquals("https://example.com/espn.png", ch1.logoUrl)
    assertEquals("espn.hd", ch1.tvgId)
    assertEquals(101, ch1.channelNumber)
    assertEquals("ch-g7hdshtf6yab", ch1.id) // matches test vector 1!

    val ch2 = channels[1]
    assertEquals("Star Sports 1", ch2.name)
    assertEquals("ch-16psi7amlvyol", ch2.id) // matches test vector 2!

    val ch3 = channels[2]
    assertEquals("Star Sports 1 Duplicate", ch3.name)
    assertNotNull(ch3.id)
  }

  @Test
  fun testParseM3uWithBatching() {
    val sb = StringBuilder()
    sb.append("#EXTM3U\n")
    for (i in 1..25) {
      sb.append("#EXTINF:-1,Channel $i\n")
      sb.append("https://example.com/stream$i.m3u8\n")
    }

    val batches = ArrayList<List<ParsedChannel>>()
    M3uStreamParser.parseStream(
      reader = StringReader(sb.toString()),
      batchSize = 10,
      onBatch = { batch, _ ->
        batches.add(batch)
      }
    )

    assertEquals(3, batches.size)
    assertEquals(10, batches[0].size)
    assertEquals(10, batches[1].size)
    assertEquals(5, batches[2].size)
  }

  @Test
  fun testHeaderExtractionXTvgUrlAndUrlTvg() {
    val m3u = """
      #EXTM3U x-tvg-url="https://epg1.example.com/guide.xml, https://epg2.example.com/guide.xml.gz" tvg-shift="2.5"
      #EXTINF:-1,Channel 1
      https://example.com/ch1.m3u8
    """.trimIndent()

    var extractedHeader: ParsedM3uHeader? = null
    val channels = M3uStreamParser.parseStream(
      reader = StringReader(m3u),
      onHeader = { extractedHeader = it }
    )

    assertEquals(1, channels.size)
    assertNotNull(extractedHeader)
    assertEquals(2, extractedHeader!!.epgUrls.size)
    assertEquals("https://epg1.example.com/guide.xml", extractedHeader!!.epgUrls[0])
    assertEquals("https://epg2.example.com/guide.xml.gz", extractedHeader!!.epgUrls[1])
    assertEquals(150, extractedHeader!!.defaultShiftMin) // 2.5 hours = 150 minutes

    // Channel inherits header shift
    assertEquals(150, channels[0].tvgShiftMin)
  }

  @Test
  fun testHeaderUrlTvgFallbackAndCapAtThreeUrls() {
    val m3u = """
      #EXTM3U url-tvg="https://epg1.com/g.xml, https://epg2.com/g.xml, https://epg3.com/g.xml, https://epg4.com/g.xml"
      #EXTINF:-1,Ch
      https://example.com/ch.m3u8
    """.trimIndent()

    var header: ParsedM3uHeader? = null
    M3uStreamParser.parseStream(
      reader = StringReader(m3u),
      onHeader = { header = it }
    )

    assertNotNull(header)
    assertEquals(3, header!!.epgUrls.size) // Capped at 3
    assertEquals("https://epg1.com/g.xml", header!!.epgUrls[0])
    assertEquals("https://epg2.com/g.xml", header!!.epgUrls[1])
    assertEquals("https://epg3.com/g.xml", header!!.epgUrls[2])
  }

  @Test
  fun testChannelTvgShiftAndTvgNameOverrides() {
    val m3u = """
      #EXTM3U tvg-shift="1"
      #EXTINF:-1 tvg-name="Custom TVG Name" tvg-shift="-2",Channel One
      https://example.com/ch1.m3u8
      #EXTINF:-1,Channel Two
      https://example.com/ch2.m3u8
    """.trimIndent()

    val channels = M3uStreamParser.parseStream(StringReader(m3u))
    assertEquals(2, channels.size)

    assertEquals("Custom TVG Name", channels[0].tvgName)
    assertEquals(-120, channels[0].tvgShiftMin) // Overridden to -2h (-120 min)

    assertNull(channels[1].tvgName)
    assertEquals(60, channels[1].tvgShiftMin) // Inherits header shift of 1h (60 min)
  }

  @Test
  fun testParseShiftToMinutesUtility() {
    assertEquals(0, M3uStreamParser.parseShiftToMinutes(null))
    assertEquals(0, M3uStreamParser.parseShiftToMinutes(""))
    assertEquals(0, M3uStreamParser.parseShiftToMinutes("abc"))

    assertEquals(120, M3uStreamParser.parseShiftToMinutes("2"))
    assertEquals(-60, M3uStreamParser.parseShiftToMinutes("-1"))
    assertEquals(90, M3uStreamParser.parseShiftToMinutes("+1.5"))

    // Clamping to [-720, +720]
    assertEquals(720, M3uStreamParser.parseShiftToMinutes("24"))
    assertEquals(-720, M3uStreamParser.parseShiftToMinutes("-24"))
  }
}
