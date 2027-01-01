package com.ashuchan.tvmemory

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.util.zip.GZIPOutputStream

@RunWith(RobolectricTestRunner::class)
class BoundedInputStreamTest {

  @Test
  fun testPlainStreamReadWithinBounds() {
    val data = "Hello World Plain Stream".toByteArray(Charsets.UTF_8)
    val stream = BoundedInputStream.create(
      rawStream = ByteArrayInputStream(data),
      maxCompressedBytes = 1000,
      maxDecompressedBytes = 1000
    )

    val readData = stream.readBytes()
    assertArrayEquals(data, readData)
    assertEquals(data.size.toLong(), stream.rawBytesRead)
    assertEquals(data.size.toLong(), stream.totalDecompressedBytesRead)
    assertEquals(false, stream.isCompressed)
  }

  @Test
  fun testExceedingCompressedCapThrowsSizeLimit() {
    val data = ByteArray(200) { 0x41 }
    val stream = BoundedInputStream.create(
      rawStream = ByteArrayInputStream(data),
      maxCompressedBytes = 100,
      maxDecompressedBytes = 500
    )

    try {
      stream.readBytes()
      fail("Expected EpgCodedException(EPG_SIZE_LIMIT)")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_SIZE_LIMIT, e.errorCode)
    }
  }

  @Test
  fun testSingleLayerGzipDecompression() {
    val original = "Decoded XMLTV channel data repeated... ".repeat(50).toByteArray(Charsets.UTF_8)
    val compressed = compressGzip(original)

    val stream = BoundedInputStream.create(
      rawStream = ByteArrayInputStream(compressed),
      maxCompressedBytes = 10000,
      maxDecompressedBytes = 50000
    )

    assertTrue(stream.isCompressed)
    val result = stream.readBytes()
    assertArrayEquals(original, result)
  }

  @Test
  fun testNestedGzipRejectedImmediately() {
    val payload = "Inner payload".toByteArray(Charsets.UTF_8)
    val layer1 = compressGzip(payload)
    val layer2 = compressGzip(layer1)

    try {
      BoundedInputStream.create(
        rawStream = ByteArrayInputStream(layer2),
        maxCompressedBytes = 10000,
        maxDecompressedBytes = 50000
      )
      fail("Expected EpgCodedException(EPG_GZIP_BOMB) for nested gzip")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_GZIP_BOMB, e.errorCode)
      assertTrue(e.message!!.contains("Nested gzip"))
    }
  }

  @Test
  fun testGzipBombRatioBreaker() {
    // Generate an artificial stream that yields huge decompressed zeroes for very few compressed bytes
    // Gzip of 2.5 MB of zeroes is ~2.5 KB (ratio > 1000:1)
    val zeroes = ByteArray(2_500_000) { 0 }
    val compressed = compressGzip(zeroes)
    assertTrue("Compressed size should be very small (< 25 KB)", compressed.size < 25000)

    val stream = BoundedInputStream.create(
      rawStream = ByteArrayInputStream(compressed),
      maxCompressedBytes = 100_000,
      maxDecompressedBytes = 10_000_000
    )

    try {
      stream.readBytes()
      fail("Expected EpgCodedException(EPG_GZIP_BOMB) when ratio > 100:1 after 2 MB")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_GZIP_BOMB, e.errorCode)
      assertTrue(e.message!!.contains("ratio"))
    }
  }

  @Test
  fun testSingleByteReadAndAvailable() {
    val data = "ByteByByte".toByteArray(Charsets.UTF_8)
    val stream = BoundedInputStream.create(
      rawStream = ByteArrayInputStream(data),
      maxCompressedBytes = 1000,
      maxDecompressedBytes = 1000
    )

    assertTrue(stream.available() > 0)
    val b = stream.read()
    assertEquals('B'.code, b)
    assertEquals(1L, stream.totalDecompressedBytesRead)

    val remaining = stream.readBytes()
    assertEquals("yteByByte", String(remaining, Charsets.UTF_8))
    stream.close()
  }

  @Test
  fun testUncompressedDecompressedCapExceeded() {
    val data = ByteArray(100) { 0x42 }
    val stream = BoundedInputStream.create(
      rawStream = ByteArrayInputStream(data),
      maxCompressedBytes = 1000,
      maxDecompressedBytes = 50
    )

    try {
      stream.readBytes()
      fail("Expected EpgCodedException(EPG_SIZE_LIMIT) on uncompressed stream exceeding maxDecompressedBytes")
    } catch (e: EpgCodedException) {
      assertEquals(EpgErrorCode.EPG_SIZE_LIMIT, e.errorCode)
    }
  }

  @Test
  fun testStreamSkip() {
    val data = "0123456789ABCDEF".toByteArray(Charsets.UTF_8)
    val stream = BoundedInputStream.create(
      rawStream = ByteArrayInputStream(data),
      maxCompressedBytes = 1000,
      maxDecompressedBytes = 1000
    )

    val skipped = stream.skip(10)
    assertEquals(10L, skipped)
    assertEquals(10L, stream.totalDecompressedBytesRead)
    val remaining = stream.readBytes()
    assertEquals("ABCDEF", String(remaining, Charsets.UTF_8))
  }

  private fun compressGzip(data: ByteArray): ByteArray {
    val baos = ByteArrayOutputStream()
    GZIPOutputStream(baos).use { gz ->
      gz.write(data)
    }
    return baos.toByteArray()
  }
}
