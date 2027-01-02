package com.ashuchan.tvmemory.epg

object XmltvTimestampParser {

  /**
   * Parses XMLTV timestamp: YYYYMMDDHHmm[ss] [±HHMM|±HH:MM|Z|UTC]
   * Returns UTC epoch milliseconds, or -1L if invalid.
   */
  fun parse(raw: String?): Long {
    if (raw == null) return -1L
    val s = raw.trim()
    if (s.length < 12) return -1L

    val year = parseDigits(s, 0, 4)
    val month = parseDigits(s, 4, 6)
    val day = parseDigits(s, 6, 8)
    val hour = parseDigits(s, 8, 10)
    val minute = parseDigits(s, 10, 12)

    if (year < 1970 || month !in 1..12 || day !in 1..31 || hour !in 0..23 || minute !in 0..59) {
      return -1L
    }

    val maxDays = daysInMonth(year, month)
    if (day > maxDays) return -1L

    var idx = 12
    var second = 0
    if (s.length >= 14 && isDigit(s[12]) && isDigit(s[13])) {
      second = parseDigits(s, 12, 14)
      if (second !in 0..59) return -1L
      idx = 14
    }

    // Civil day calculation (Gregorian algorithm)
    var y = year
    var m = month
    if (m <= 2) {
      y -= 1
      m += 12
    }
    val era = (if (y >= 0) y else y - 399) / 400
    val yoe = y - era * 400
    val doy = (153 * (m - 3) + 2) / 5 + day - 1
    val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
    val epochDays = era * 146097L + doe - 719468L

    val localEpochMs = epochDays * 86_400_000L +
      hour * 3_600_000L +
      minute * 60_000L +
      second * 1_000L

    while (idx < s.length && s[idx] == ' ') idx++
    if (idx >= s.length) return localEpochMs

    val tzSign = s[idx]
    if (tzSign == '+' || tzSign == '-') {
      idx++
      var offH = 0
      var offM = 0
      if (idx + 4 <= s.length && isDigit(s[idx]) && isDigit(s[idx + 1]) &&
        isDigit(s[idx + 2]) && isDigit(s[idx + 3])
      ) {
        offH = parseDigits(s, idx, idx + 2)
        offM = parseDigits(s, idx + 2, idx + 4)
      } else if (idx + 5 <= s.length && isDigit(s[idx]) && isDigit(s[idx + 1]) &&
        s[idx + 2] == ':' && isDigit(s[idx + 3]) && isDigit(s[idx + 4])
      ) {
        offH = parseDigits(s, idx, idx + 2)
        offM = parseDigits(s, idx + 3, idx + 5)
      } else {
        return localEpochMs
      }
      val offsetMs = (offH * 60L + offM) * 60_000L
      return if (tzSign == '+') localEpochMs - offsetMs else localEpochMs + offsetMs
    } else if (s.regionMatches(idx, "Z", 0, 1, ignoreCase = true) ||
      s.regionMatches(idx, "UTC", 0, 3, ignoreCase = true)
    ) {
      return localEpochMs
    }

    return localEpochMs
  }

  private fun isLeapYear(y: Int): Boolean = (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0)

  private fun daysInMonth(year: Int, month: Int): Int = when (month) {
    1, 3, 5, 7, 8, 10, 12 -> 31
    4, 6, 9, 11 -> 30
    2 -> if (isLeapYear(year)) 29 else 28
    else -> 0
  }

  private fun parseDigits(s: String, from: Int, to: Int): Int {
    var v = 0
    for (i in from until to) {
      val c = s[i]
      if (c !in '0'..'9') return -1
      v = v * 10 + (c - '0')
    }
    return v
  }

  private fun isDigit(c: Char): Boolean = c in '0'..'9'
}
