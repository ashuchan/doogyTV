package com.ashuchan.tvmemory

/**
 * Deterministic hash utilities maintaining 100% bit-for-bit parity with
 * utils/m3u-parser.ts (`computeKeyHash` and `hashChannelId`).
 *
 * Preserves existing user favorites and custom group mappings.
 */
object CatalogHashUtils {
  private const val H1_SEED = 0xdeadbeef.toInt()
  private const val H2_SEED = 0x41c6ce57
  private const val C1 = -1640531535 // 2654435761.toInt()
  private const val C2 = 1597334677
  private const val AV1 = -2048144789 // 2246822507.toInt()
  private const val AV2 = -1028477387 // 3266489909.toInt()

  fun computeKeyHash(url: String, name: String): String {
    val len = url.length + 1 + name.length
    var h1 = H1_SEED xor len
    var h2 = H2_SEED xor len

    for (i in 0 until url.length) {
      val ch = url[i].code
      h1 = (h1 xor ch) * C1
      h2 = (h2 xor ch) * C2
    }

    val sep = 124 // '|'.code
    h1 = (h1 xor sep) * C1
    h2 = (h2 xor sep) * C2

    for (i in 0 until name.length) {
      val ch = name[i].code
      h1 = (h1 xor ch) * C1
      h2 = (h2 xor ch) * C2
    }

    // In-place sequential avalanche order matching JavaScript m3u-parser.ts
    h1 = ((h1 xor (h1 ushr 16)) * AV1) xor ((h2 xor (h2 ushr 13)) * AV2)
    h2 = ((h2 xor (h2 ushr 16)) * AV1) xor ((h1 xor (h1 ushr 13)) * AV2)

    return java.lang.Integer.toUnsignedString(h2, 36) + ":" + java.lang.Integer.toUnsignedString(h1, 36)
  }

  fun hashChannelId(url: String, name: String, duplicateIndex: Int): String {
    val input = "$url|$name|$duplicateIndex"
    val len = input.length
    var h1 = H1_SEED xor len
    var h2 = H2_SEED xor len

    for (i in 0 until len) {
      val ch = input[i].code
      h1 = (h1 xor ch) * C1
      h2 = (h2 xor ch) * C2
    }

    h1 = ((h1 xor (h1 ushr 16)) * AV1) xor ((h2 xor (h2 ushr 13)) * AV2)
    h2 = ((h2 xor (h2 ushr 16)) * AV1) xor ((h1 xor (h1 ushr 13)) * AV2)

    return "ch-" + java.lang.Integer.toUnsignedString(h2, 36) + java.lang.Integer.toUnsignedString(h1, 36)
  }

  fun sha256Hex(input: String): String {
    val md = java.security.MessageDigest.getInstance("SHA-256")
    val digest = md.digest(input.toByteArray(Charsets.UTF_8))
    val sb = StringBuilder(digest.size * 2)
    for (b in digest) {
      sb.append(String.format(java.util.Locale.US, "%02x", b))
    }
    return sb.toString()
  }
}
