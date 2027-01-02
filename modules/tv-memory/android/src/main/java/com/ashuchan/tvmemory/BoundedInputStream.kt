package com.ashuchan.tvmemory

import kotlinx.coroutines.ensureActive
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.io.PushbackInputStream
import java.util.zip.GZIPInputStream
import kotlin.coroutines.CoroutineContext

/**
 * FilterInputStream that enforces:
 * 1. Compressed byte cap (on raw network input stream)
 * 2. Single-layer gzip verification (sniffs 0x1F 0x8B, rejects nested 0x1F 0x8B)
 * 3. Decompressed byte cap
 * 4. 100:1 expansion ratio breaker once decompressed bytes exceed 2 MB
 * 5. Coroutine cancellation cooperativeness via CoroutineContext.ensureActive()
 */
class BoundedInputStream private constructor(
  private val countingRawStream: CountingInputStream,
  private val effectiveStream: InputStream,
  private val isGzip: Boolean,
  private val maxCompressedBytes: Long,
  private val maxDecompressedBytes: Long,
  private val coroutineContext: CoroutineContext?
) : InputStream() {

  private var decompressedBytesRead = 0L

  val rawBytesRead: Long
    get() = countingRawStream.bytesRead

  val totalDecompressedBytesRead: Long
    get() = decompressedBytesRead

  val isCompressed: Boolean
    get() = isGzip

  @Throws(IOException::class)
  override fun read(): Int {
    coroutineContext?.ensureActive()
    checkCompressedCap()

    val b = effectiveStream.read()
    if (b != -1) {
      decompressedBytesRead++
      checkDecompressedBounds()
    }
    return b
  }

  @Throws(IOException::class)
  override fun read(b: ByteArray, off: Int, len: Int): Int {
    coroutineContext?.ensureActive()
    checkCompressedCap()

    val count = effectiveStream.read(b, off, len)
    if (count > 0) {
      decompressedBytesRead += count
      checkDecompressedBounds()
    }
    return count
  }

  @Throws(IOException::class)
  override fun skip(n: Long): Long {
    coroutineContext?.ensureActive()
    checkCompressedCap()

    val count = effectiveStream.skip(n)
    if (count > 0) {
      decompressedBytesRead += count
      checkDecompressedBounds()
    }
    return count
  }

  @Throws(IOException::class)
  override fun available(): Int = effectiveStream.available()

  @Throws(IOException::class)
  override fun close() {
    effectiveStream.close()
  }

  @Throws(IOException::class)
  private fun checkCompressedCap() {
    if (countingRawStream.bytesRead > maxCompressedBytes) {
      throw EpgCodedException(
        EpgErrorCode.EPG_SIZE_LIMIT,
        "Compressed input exceeded cap of $maxCompressedBytes bytes (read ${countingRawStream.bytesRead})"
      )
    }
  }

  @Throws(IOException::class)
  private fun checkDecompressedBounds() {
    checkCompressedCap()

    if (decompressedBytesRead > maxDecompressedBytes) {
      throw EpgCodedException(
        EpgErrorCode.EPG_SIZE_LIMIT,
        "Decompressed stream exceeded cap of $maxDecompressedBytes bytes (read $decompressedBytesRead)"
      )
    }

    // Ratio breaker: check after 2 MB decompressed
    if (isGzip && decompressedBytesRead > RATIO_CHECK_THRESHOLD_BYTES) {
      val compressed = countingRawStream.bytesRead.coerceAtLeast(1L)
      val ratio = decompressedBytesRead.toDouble() / compressed.toDouble()
      if (ratio > MAX_RATIO) {
        throw EpgCodedException(
          EpgErrorCode.EPG_GZIP_BOMB,
          "Gzip decompression ratio $ratio exceeded safety limit of $MAX_RATIO:1"
        )
      }
    }
  }

  /**
   * Internal counting wrapper around the raw network stream.
   */
  private class CountingInputStream(stream: InputStream) : FilterInputStream(stream) {
    var bytesRead: Long = 0L
      private set

    override fun read(): Int {
      val b = super.read()
      if (b != -1) bytesRead++
      return b
    }

    override fun read(b: ByteArray, off: Int, len: Int): Int {
      val count = super.read(b, off, len)
      if (count > 0) bytesRead += count
      return count
    }

    override fun skip(n: Long): Long {
      val count = super.skip(n)
      if (count > 0) bytesRead += count
      return count
    }
  }

  companion object {
    const val RATIO_CHECK_THRESHOLD_BYTES = 2L * 1024L * 1024L // 2 MB
    const val MAX_RATIO = 100.0

    @Throws(IOException::class)
    fun create(
      rawStream: InputStream,
      maxCompressedBytes: Long,
      maxDecompressedBytes: Long,
      coroutineContext: CoroutineContext? = null
    ): BoundedInputStream {
      val countingStream = CountingInputStream(rawStream)
      val pushback = PushbackInputStream(countingStream, 2)

      val b1 = pushback.read()
      val b2 = if (b1 != -1) pushback.read() else -1

      val isGzip = (b1 == 0x1F && b2 == 0x8B)

      val streamToRead: InputStream
      if (isGzip) {
        pushback.unread(b2)
        pushback.unread(b1)
        val gzipStream = GZIPInputStream(pushback)

        // Check for nested gzip bomb: inspect first 2 bytes of decompressed stream
        val decompPushback = PushbackInputStream(gzipStream, 2)
        val d1 = decompPushback.read()
        val d2 = if (d1 != -1) decompPushback.read() else -1
        if (d1 == 0x1F && d2 == 0x8B) {
          throw EpgCodedException(
            EpgErrorCode.EPG_GZIP_BOMB,
            "Nested gzip stream detected; multiple compression layers are rejected"
          )
        }
        if (d2 != -1) decompPushback.unread(d2)
        if (d1 != -1) decompPushback.unread(d1)
        streamToRead = decompPushback
      } else {
        if (b2 != -1) pushback.unread(b2)
        if (b1 != -1) pushback.unread(b1)
        streamToRead = pushback
      }

      return BoundedInputStream(
        countingRawStream = countingStream,
        effectiveStream = streamToRead,
        isGzip = isGzip,
        maxCompressedBytes = maxCompressedBytes,
        maxDecompressedBytes = maxDecompressedBytes,
        coroutineContext = coroutineContext
      )
    }
  }
}
