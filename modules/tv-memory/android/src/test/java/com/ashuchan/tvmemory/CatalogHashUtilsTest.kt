package com.ashuchan.tvmemory

import org.junit.Assert.assertEquals
import org.junit.Test

class CatalogHashUtilsTest {

  @Test
  fun testVector1() {
    val url = "https://stream.example.com/live.m3u8"
    val name = "ESPN HD"
    val key = CatalogHashUtils.computeKeyHash(url, name)
    assertEquals("kd3g2r:1pjxs7e", key)

    val id0 = CatalogHashUtils.hashChannelId(url, name, 0)
    assertEquals("ch-g7hdshtf6yab", id0)

    val id1 = CatalogHashUtils.hashChannelId(url, name, 1)
    assertEquals("ch-lynofjxyovn5", id1)
  }

  @Test
  fun testVector2() {
    val url = "http://iptv.org/stream.ts"
    val name = "Star Sports 1"
    val key = CatalogHashUtils.computeKeyHash(url, name)
    assertEquals("eq3o9w:1drz7vb", key)

    val id0 = CatalogHashUtils.hashChannelId(url, name, 0)
    assertEquals("ch-16psi7amlvyol", id0)
  }

  @Test
  fun testVector3Unicode() {
    val url = "https://tv.com/stream"
    val name = "हिंदी न्यूज़"
    val key = CatalogHashUtils.computeKeyHash(url, name)
    assertEquals("1pq9aqc:1u8x2c", key)

    val id0 = CatalogHashUtils.hashChannelId(url, name, 0)
    assertEquals("ch-nhc9ai1toxp57", id0)
  }

  @Test
  fun testVector4Empty() {
    val url = ""
    val name = ""
    val key = CatalogHashUtils.computeKeyHash(url, name)
    assertEquals("22z84p:1vhy744", key)

    val id0 = CatalogHashUtils.hashChannelId(url, name, 0)
    assertEquals("ch-jpl0jr14ja8ub", id0)
  }

  @Test
  fun testVector5() {
    val id = CatalogHashUtils.hashChannelId("https://example.com/stream.m3u8", "Channel 1", 0)
    assertEquals("ch-1dvoqxs3j3va7", id)
  }
}
