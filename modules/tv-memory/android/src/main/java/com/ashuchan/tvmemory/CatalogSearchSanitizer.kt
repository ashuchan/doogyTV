package com.ashuchan.tvmemory

/**
 * Sanitizes user search queries for SQLite FTS5 prefix search.
 *
 * Strips special characters (quotes, colons, hyphens, parentheses, operators)
 * to prevent FTS5 syntax errors, and wraps alphanumeric tokens as prefix matches ("$token"*).
 */
object CatalogSearchSanitizer {
  private val NON_ALPHANUMERIC = Regex("[^\\p{L}\\p{M}\\p{N}\\s]+")
  private val WHITESPACE = Regex("\\s+")

  fun sanitizeForFts5(rawQuery: String?): String? {
    if (rawQuery.isNullOrBlank()) return null

    // Strip special characters, keeping letters, digits, and whitespace
    val cleaned = NON_ALPHANUMERIC.replace(rawQuery, " ").trim()
    if (cleaned.isEmpty()) return null

    val tokens = cleaned.split(WHITESPACE)
      .map { it.trim().lowercase() }
      .filter { it.isNotEmpty() }

    if (tokens.isEmpty()) return null

    // Format tokens as prefix matches: "token"*
    return tokens.joinToString(" ") { "\"$it\"*" }
  }
}
