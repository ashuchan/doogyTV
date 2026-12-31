package com.ashuchan.tvmemory

enum class DeviceTier(val key: String) {
  LOW_RAM("lowRam"),
  STANDARD("standard");

  companion object {
    fun fromKey(key: String): DeviceTier =
      entries.firstOrNull { it.key == key } ?: STANDARD
  }
}
