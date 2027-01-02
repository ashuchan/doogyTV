package com.ashuchan.tvmemory.epg

import com.ashuchan.tvmemory.M3uStreamParser
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.xmlpull.v1.XmlPullParser
import org.xmlpull.v1.XmlPullParserFactory
import java.io.InputStream
import kotlin.math.max
import kotlin.math.min

class XmltvStreamParser : EpgStreamParser {

  companion object {
    const val MAX_NESTING_DEPTH = 16
    const val MAX_ATTRS_PER_TAG = 32
    const val MAX_TEXT_LENGTH = 4096
    const val TOKEN_CHECK_INTERVAL = 250
    const val DEFAULT_PROGRAM_DURATION_MS = 3_600_000L // 1 hour
    const val MAX_PROGRAM_DURATION_MS = 14_400_000L    // 4 hours
    const val BATCH_SIZE = 500

    private val PREDEFINED_ENTITIES = setOf("amp", "lt", "gt", "quot", "apos")
  }

  override suspend fun parse(
    stream: InputStream,
    options: XmltvParseOptions,
    onChannelBatch: (suspend (List<ParsedXmltvChannel>) -> Unit)?,
    onProgramBatch: (suspend (List<ParsedXmltvProgram>) -> Unit)?
  ): XmltvParseResult {
    val factory = XmlPullParserFactory.newInstance().apply {
      isNamespaceAware = false
      setFeature(XmlPullParser.FEATURE_PROCESS_DOCDECL, false)
      setFeature(XmlPullParser.FEATURE_VALIDATION, false)
    }
    val parser = factory.newPullParser()

    // Fail-closed verification
    if (parser.getFeature(XmlPullParser.FEATURE_PROCESS_DOCDECL) ||
      parser.getFeature(XmlPullParser.FEATURE_VALIDATION)
    ) {
      throw SecurityException("XmlPullParser failed to disable FEATURE_PROCESS_DOCDECL or FEATURE_VALIDATION")
    }

    parser.setInput(stream, null)

    // Calculate shift-expanded retention window
    val maxShiftMinutes = options.channelShiftMap.values.maxOrNull() ?: 0
    val minShiftMinutes = options.channelShiftMap.values.minOrNull() ?: 0
    val maxPosShiftMs = max(0, maxShiftMinutes) * 60_000L
    val minNegShiftMs = min(0, minShiftMinutes) * 60_000L
    val winStart = options.nowMs - options.retentionPastMs - maxPosShiftMs
    val winEnd = options.nowMs + options.retentionFutureMs - minNegShiftMs

    val allChannels = mutableListOf<ParsedXmltvChannel>()
    val allPrograms = mutableListOf<ParsedXmltvProgram>()
    val channelBatch = mutableListOf<ParsedXmltvChannel>()
    val programBatch = mutableListOf<ParsedXmltvProgram>()
    var totalProgramsParsed = 0

    // Missing stop map: channelId -> ParsedXmltvProgram
    val pendingStopMap = HashMap<String, ParsedXmltvProgram>(512)

    var tokenCount = 0

    // Channel state
    var inChannel = false
    var curChannelId: String? = null
    val curChannelDisplayNames = mutableListOf<String>()
    var curChannelIcon: String? = null

    // Programme state
    var inProgramme = false
    var curProgChannel: String? = null
    var curProgStart: Long = -1L
    var curProgStop: Long = -1L
    var curProgTitle: String? = null
    var curProgSubTitle: String? = null
    var curProgDesc: String? = null
    var curProgCategory: String? = null
    var curProgEpisode: String? = null
    var curProgIcon: String? = null

    var currentTag: String? = null
    var currentEpisodeSystem: String? = null
    val textBuffer = StringBuilder(512)

    suspend fun emitProgram(prog: ParsedXmltvProgram) {
      if (totalProgramsParsed >= options.maxProgramsPerSync) return
      // Window check before counting against maxProgramsPerSync
      if (prog.endEpochMs > winStart && prog.startEpochMs < winEnd) {
        totalProgramsParsed++
        if (onProgramBatch != null) {
          programBatch.add(prog)
          if (programBatch.size >= BATCH_SIZE) {
            onProgramBatch(ArrayList(programBatch))
            programBatch.clear()
          }
        } else {
          allPrograms.add(prog)
        }
      }
    }

    suspend fun emitChannel(ch: ParsedXmltvChannel) {
      if (onChannelBatch != null) {
        channelBatch.add(ch)
        if (channelBatch.size >= BATCH_SIZE) {
          onChannelBatch(ArrayList(channelBatch))
          channelBatch.clear()
        }
      } else {
        allChannels.add(ch)
      }
    }

    var eventType = parser.eventType
    while (eventType != XmlPullParser.END_DOCUMENT) {
      if (++tokenCount % TOKEN_CHECK_INTERVAL == 0) {
        currentCoroutineContext().ensureActive()
      }

      when (eventType) {
        XmlPullParser.DOCDECL -> {
          throw EpgCodedException(
            EpgErrorCode.EPG_XXE_BLOCKED,
            "DOCTYPE declaration rejected in XMLTV feed"
          )
        }
        XmlPullParser.ENTITY_REF -> {
          val name = parser.name
          if (name != null) {
            if (name in PREDEFINED_ENTITIES || name.startsWith("#")) {
              val resolved = parser.text ?: throw EpgCodedException(
                EpgErrorCode.EPG_XXE_BLOCKED,
                "Unresolved XML entity reference: &$name;"
              )
              val remaining = MAX_TEXT_LENGTH - textBuffer.length
              if (remaining > 0) {
                textBuffer.append(resolved.take(remaining))
              }
            } else {
              throw EpgCodedException(
                EpgErrorCode.EPG_XXE_BLOCKED,
                "Custom entity reference rejected: &$name;"
              )
            }
          }
        }
        XmlPullParser.START_TAG -> {
          if (parser.depth > MAX_NESTING_DEPTH) {
            throw EpgCodedException(
              EpgErrorCode.EPG_XML_MALFORMED,
              "XML nesting depth exceeded $MAX_NESTING_DEPTH at line ${parser.lineNumber}"
            )
          }
          if (parser.attributeCount > MAX_ATTRS_PER_TAG) {
            throw EpgCodedException(
              EpgErrorCode.EPG_XML_MALFORMED,
              "Tag ${parser.name} exceeds $MAX_ATTRS_PER_TAG attributes"
            )
          }

          currentTag = parser.name
          textBuffer.setLength(0)

          when (currentTag) {
            "channel" -> {
              if (allChannels.size + channelBatch.size < options.maxChannels) {
                inChannel = true
                curChannelId = parser.getAttributeValue(null, "id")?.trim()
                curChannelDisplayNames.clear()
                curChannelIcon = null
              }
            }
            "icon" -> {
              val src = parser.getAttributeValue(null, "src")?.trim()
              val safeSrc = if (src != null && src.length <= 512 && M3uStreamParser.isSafeHttpUrl(src)) {
                src
              } else {
                null
              }
              if (inChannel && curChannelIcon == null) {
                curChannelIcon = safeSrc
              } else if (inProgramme && curProgIcon == null) {
                curProgIcon = safeSrc
              }
            }
            "programme" -> {
              inProgramme = true
              curProgChannel = parser.getAttributeValue(null, "channel")?.trim()
              curProgStart = XmltvTimestampParser.parse(parser.getAttributeValue(null, "start"))
              curProgStop = XmltvTimestampParser.parse(parser.getAttributeValue(null, "stop"))
              // Guard against inverted stop timestamp (stop <= start)
              if (curProgStop > 0 && curProgStop <= curProgStart) {
                curProgStop = curProgStart + DEFAULT_PROGRAM_DURATION_MS
              }
              curProgTitle = null
              curProgSubTitle = null
              curProgDesc = null
              curProgCategory = null
              curProgEpisode = null
              curProgIcon = null
            }
            "episode-num" -> {
              currentEpisodeSystem = parser.getAttributeValue(null, "system")?.trim()?.lowercase()
            }
          }
        }
        XmlPullParser.TEXT, XmlPullParser.CDSECT -> {
          val text = parser.text
          if (text != null) {
            val remaining = MAX_TEXT_LENGTH - textBuffer.length
            if (remaining > 0) {
              textBuffer.append(text.take(remaining))
            }
          }
        }
        XmlPullParser.END_TAG -> {
          val tag = parser.name
          val text = textBuffer.toString().trim()

          when (tag) {
            "display-name" -> {
              if (inChannel && text.isNotEmpty()) {
                curChannelDisplayNames.add(text)
              }
            }
            "title" -> if (inProgramme && curProgTitle == null && text.isNotEmpty()) curProgTitle = text
            "sub-title" -> if (inProgramme && curProgSubTitle == null && text.isNotEmpty()) curProgSubTitle = text
            "desc" -> if (inProgramme && curProgDesc == null && text.isNotEmpty()) curProgDesc = text
            "category" -> if (inProgramme && curProgCategory == null && text.isNotEmpty()) curProgCategory = text
            "episode-num" -> {
              if (inProgramme && curProgEpisode == null && currentEpisodeSystem == "xmltv_ns") {
                curProgEpisode = XmltvEpisodeParser.parseXmltvNs(text)
              }
            }
            "channel" -> {
              if (inChannel && !curChannelId.isNullOrEmpty()) {
                val primaryName = curChannelDisplayNames.firstOrNull() ?: curChannelId!!
                emitChannel(
                  ParsedXmltvChannel(
                    id = curChannelId!!,
                    displayName = primaryName,
                    displayNames = ArrayList(curChannelDisplayNames),
                    iconUrl = curChannelIcon
                  )
                )
              }
              inChannel = false
            }
            "programme" -> {
              if (inProgramme && !curProgChannel.isNullOrEmpty() && curProgStart > 0 && !curProgTitle.isNullOrEmpty()) {
                val chId = curProgChannel!!
                val filter = options.filterChannelIds
                if (filter == null || filter.contains(chId)) {
                  // Resolve prior pending program for this channel if any
                  pendingStopMap.remove(chId)?.let { prior ->
                    val resolvedEnd = if (curProgStart > prior.startEpochMs) {
                      min(curProgStart, prior.startEpochMs + MAX_PROGRAM_DURATION_MS)
                    } else {
                      prior.startEpochMs + DEFAULT_PROGRAM_DURATION_MS
                    }
                    emitProgram(prior.copy(endEpochMs = resolvedEnd))
                  }

                  if (curProgStop > curProgStart) {
                    emitProgram(
                      ParsedXmltvProgram(
                        channelId = chId,
                        startEpochMs = curProgStart,
                        endEpochMs = curProgStop,
                        title = curProgTitle!!,
                        subTitle = curProgSubTitle,
                        description = curProgDesc,
                        category = curProgCategory,
                        episodeLabel = curProgEpisode,
                        iconUrl = curProgIcon
                      )
                    )
                  } else {
                    // Missing stop: buffer into pendingStopMap
                    pendingStopMap[chId] = ParsedXmltvProgram(
                      channelId = chId,
                      startEpochMs = curProgStart,
                      endEpochMs = curProgStart + DEFAULT_PROGRAM_DURATION_MS,
                      title = curProgTitle!!,
                      subTitle = curProgSubTitle,
                      description = curProgDesc,
                      category = curProgCategory,
                      episodeLabel = curProgEpisode,
                      iconUrl = curProgIcon
                    )
                  }
                }
              }
              inProgramme = false
            }
          }
          currentTag = null
          textBuffer.setLength(0)
        }
      }
      eventType = parser.nextToken()
    }

    // Flush any remaining programs in pendingStopMap
    for (prior in pendingStopMap.values) {
      emitProgram(prior)
    }
    pendingStopMap.clear()

    // Flush remaining batches
    if (channelBatch.isNotEmpty()) {
      onChannelBatch?.invoke(ArrayList(channelBatch))
      channelBatch.clear()
    }
    if (programBatch.isNotEmpty()) {
      onProgramBatch?.invoke(ArrayList(programBatch))
      programBatch.clear()
    }

    return XmltvParseResult(
      channels = allChannels,
      programs = allPrograms,
      totalProgramsParsed = totalProgramsParsed
    )
  }
}
