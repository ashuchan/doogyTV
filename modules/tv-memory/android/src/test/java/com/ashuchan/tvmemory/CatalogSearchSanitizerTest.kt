package com.ashuchan.tvmemory

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CatalogSearchSanitizerTest {

  @Test
  fun testNullAndBlank() {
    assertNull(CatalogSearchSanitizer.sanitizeForFts5(null))
    assertNull(CatalogSearchSanitizer.sanitizeForFts5(""))
    assertNull(CatalogSearchSanitizer.sanitizeForFts5("   "))
    assertNull(CatalogSearchSanitizer.sanitizeForFts5(":::---***\"\"\""))
  }

  @Test
  fun testSimpleQuery() {
    val res = CatalogSearchSanitizer.sanitizeForFts5("sports")
    assertEquals("\"sports\"*", res)
  }

  @Test
  fun testMultipleWordsWithPunctuation() {
    val res = CatalogSearchSanitizer.sanitizeForFts5("Star: Sports-1 (HD)")
    assertEquals("\"star\"* \"sports\"* \"1\"* \"hd\"*", res)
  }

  @Test
  fun testUnicodeQuery() {
    val res = CatalogSearchSanitizer.sanitizeForFts5("हिंदी न्यूज़")
    assertEquals("\"हिंदी\"* \"न्यूज़\"*", res)
  }
}
