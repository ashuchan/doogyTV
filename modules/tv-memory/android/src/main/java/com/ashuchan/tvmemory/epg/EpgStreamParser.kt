package com.ashuchan.tvmemory.epg

import java.io.InputStream

data class ParsedXmltvChannel(
  val id: String,
  val displayName: String,
  val displayNames: List<String> = emptyList(),
  val iconUrl: String? = null
)

data class ParsedXmltvProgram(
  val channelId: String,
  val startEpochMs: Long,
  val endEpochMs: Long,
  val title: String,
  val subTitle: String? = null,
  val description: String? = null,
  val category: String? = null,
  val episodeLabel: String? = null,
  val iconUrl: String? = null
)

data class XmltvParseOptions(
  val nowMs: Long = System.currentTimeMillis(),
  val retentionPastMs: Long = 4 * 3600_000L,
  val retentionFutureMs: Long = 48 * 3600_000L,
  val maxProgramsPerSync: Int = 60000,
  val maxChannels: Int = 20000,
  val channelShiftMap: Map<String, Int> = emptyMap(),
  val filterChannelIds: Set<String>? = null
)

data class XmltvParseResult(
  val channels: List<ParsedXmltvChannel>,
  val programs: List<ParsedXmltvProgram>,
  val totalProgramsParsed: Int = 0
)

interface EpgStreamParser {
  suspend fun parse(
    stream: InputStream,
    options: XmltvParseOptions = XmltvParseOptions(),
    onChannelBatch: (suspend (List<ParsedXmltvChannel>) -> Unit)? = null,
    onProgramBatch: (suspend (List<ParsedXmltvProgram>) -> Unit)? = null
  ): XmltvParseResult
}
