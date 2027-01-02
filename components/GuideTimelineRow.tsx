import React, { useMemo } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { computeNowNext, formatEpgTime } from "@/services/epg-service";
import type { EpgProgramItem } from "@/modules/tv-memory/src/types";
import type { Channel } from "@/types/channel";
import { TV_COLORS } from "@/utils/tv-utils";

export const GUIDE_ROW_HEIGHT = 72;
export const GUIDE_COMPACT_ROW_HEIGHT = 56;
export const GUIDE_RAIL_WIDTH = 180;
export const GUIDE_WINDOW_SLOTS = 5;
export const GUIDE_SLOT_MS = 30 * 60_000;
export const GUIDE_WINDOW_MS = GUIDE_WINDOW_SLOTS * GUIDE_SLOT_MS; // 2.5h = 9_000_000ms
export const NARROW_CELL_RATIO = 0.045;

export interface GuideSegment {
  readonly kind: "program" | "empty";
  readonly startEpochMs: number;
  readonly endEpochMs: number;
  readonly title: string;
  readonly program: EpgProgramItem | null;
}

export interface GuideProgramCellProps {
  segment: GuideSegment;
  windowDurationMs: number;
  isFocused: boolean;
  isLive: boolean;
  onPress: () => void;
}

export interface GuideTimelineRowProps {
  channel: Channel;
  rowIndex: number;
  segments: readonly GuideSegment[];
  programs: readonly EpgProgramItem[];
  windowStartMs: number;
  windowEndMs: number;
  referenceMs: number;
  nowMs: number;
  isRowFocused: boolean;
  focusedSegIdx: number;
  compactMode: boolean;
  onPressChannel: (channel: Channel, rowIndex: number) => void;
  onPressSegment: (channel: Channel, rowIndex: number, segIdx: number, segment: GuideSegment) => void;
}

const webNoOutline: any =
  Platform.OS === "web" ? { outlineStyle: "none", outlineWidth: 0 } : undefined;

function getMonogram(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "CH";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase();
}

/**
 * Pure sliding-window segment builder guaranteeing contiguous, non-overlapping,
 * strictly positive segments summing to exactly 100% of `[winStartMs, winEndMs]`.
 * Filters invalid/non-finite entries BEFORE sorting so NaN cannot break transitivity.
 */
export function buildWindowSegments(
  programs: readonly EpgProgramItem[] | undefined,
  winStartMs: number,
  winEndMs: number
): GuideSegment[] {
  if (!Number.isFinite(winStartMs) || !Number.isFinite(winEndMs) || winEndMs <= winStartMs) {
    return [];
  }

  const valid = (programs ?? [])
    .filter(
      (p) =>
        Number.isFinite(p.startEpochMs) &&
        Number.isFinite(p.endEpochMs) &&
        p.endEpochMs > p.startEpochMs
    )
    .sort((a, b) => a.startEpochMs - b.startEpochMs || b.endEpochMs - a.endEpochMs);

  const segments: GuideSegment[] = [];
  let cursor = winStartMs;

  for (let i = 0; i < valid.length; i++) {
    const p = valid[i];
    if (p.startEpochMs >= winEndMs) break;
    const clampedEnd = Math.min(p.endEpochMs, winEndMs);
    if (clampedEnd <= cursor) continue;
    const clampedStart = Math.max(p.startEpochMs, cursor);
    if (clampedStart > cursor) {
      segments.push({
        kind: "empty",
        startEpochMs: cursor,
        endEpochMs: clampedStart,
        title: "No schedule",
        program: null,
      });
    }
    segments.push({
      kind: "program",
      startEpochMs: clampedStart,
      endEpochMs: clampedEnd,
      title: p.title || "Untitled",
      program: p,
    });
    cursor = clampedEnd;
  }

  if (cursor < winEndMs) {
    segments.push({
      kind: "empty",
      startEpochMs: cursor,
      endEpochMs: winEndMs,
      title: "No schedule",
      program: null,
    });
  }

  return segments;
}

const GuideProgramCell = React.memo(
  function GuideProgramCell({
    segment,
    windowDurationMs,
    isFocused,
    isLive,
    onPress,
  }: GuideProgramCellProps) {
    const durationMs = Math.max(0, segment.endEpochMs - segment.startEpochMs);
    const ratio = windowDurationMs > 0 ? durationMs / windowDurationMs : 0;
    const showText = ratio >= NARROW_CELL_RATIO;
    const isEmpty = segment.kind === "empty";

    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          isEmpty
            ? "No schedule"
            : `${segment.title}, ${formatEpgTime(segment.startEpochMs)} to ${formatEpgTime(segment.endEpochMs)}`
        }
        accessibilityState={{ selected: isFocused }}
        onPress={onPress}
        style={[
          styles.cell,
          { flex: Math.max(1, durationMs) },
          isEmpty ? styles.cellEmpty : isLive ? styles.cellLive : styles.cellProgram,
          isFocused && styles.cellFocused,
          webNoOutline,
        ]}
      >
        {showText && (
          <Text
            style={[
              styles.cellTitle,
              isEmpty && styles.cellTitleEmpty,
              isFocused && styles.cellTitleFocused,
            ]}
            numberOfLines={1}
          >
            {segment.title}
          </Text>
        )}
        {showText && !isEmpty && (
          <Text style={styles.cellTime} numberOfLines={1}>
            {formatEpgTime(segment.startEpochMs)}
          </Text>
        )}
      </Pressable>
    );
  },
  (prev, next) =>
    prev.segment === next.segment &&
    prev.windowDurationMs === next.windowDurationMs &&
    prev.isFocused === next.isFocused &&
    prev.isLive === next.isLive &&
    prev.onPress === next.onPress
);

function areRowPropsEqual(prev: GuideTimelineRowProps, next: GuideTimelineRowProps): boolean {
  if (
    prev.channel !== next.channel ||
    prev.rowIndex !== next.rowIndex ||
    prev.segments !== next.segments ||
    prev.programs !== next.programs ||
    prev.windowStartMs !== next.windowStartMs ||
    prev.windowEndMs !== next.windowEndMs ||
    prev.referenceMs !== next.referenceMs ||
    prev.nowMs !== next.nowMs ||
    prev.isRowFocused !== next.isRowFocused ||
    prev.compactMode !== next.compactMode ||
    prev.onPressChannel !== next.onPressChannel ||
    prev.onPressSegment !== next.onPressSegment
  ) {
    return false;
  }
  // Only re-render when focused segment changes on the focused row.
  if (next.isRowFocused && prev.focusedSegIdx !== next.focusedSegIdx) {
    return false;
  }
  return true;
}

export const GuideTimelineRow = React.memo(function GuideTimelineRow({
  channel,
  rowIndex,
  segments,
  programs,
  windowStartMs,
  windowEndMs,
  referenceMs,
  nowMs,
  isRowFocused,
  focusedSegIdx,
  compactMode,
  onPressChannel,
  onPressSegment,
}: GuideTimelineRowProps) {
  const monogram = useMemo(() => getMonogram(channel.name), [channel.name]);

  const compactSummary = useMemo(() => {
    if (!compactMode) return null;
    return computeNowNext(programs, referenceMs);
  }, [compactMode, programs, referenceMs]);

  if (compactMode) {
    const nowTitle = compactSummary?.now?.title || "Live Program Broadcast";
    const nextTitle = compactSummary?.next?.title || "";
    return (
      <Pressable
        testID={`guide-compact-row-${rowIndex}`}
        accessibilityRole="button"
        accessibilityLabel={`${channel.name}, Now: ${nowTitle}${nextTitle ? `, Next: ${nextTitle}` : ""}`}
        accessibilityState={{ selected: isRowFocused }}
        onPress={() => onPressChannel(channel, rowIndex)}
        style={[
          styles.compactRow,
          isRowFocused && styles.compactRowFocused,
          webNoOutline,
        ]}
      >
        <View style={styles.monogramBadge}>
          <Text style={styles.monogramText} numberOfLines={1}>
            {monogram}
          </Text>
        </View>
        <View style={styles.compactChannelCol}>
          <Text style={styles.channelName} numberOfLines={1}>
            {channel.name}
          </Text>
        </View>
        <View style={styles.compactProgramsCol}>
          <Text style={styles.compactNowText} numberOfLines={1}>
            {`NOW: ${nowTitle}`}
          </Text>
          {nextTitle ? (
            <Text style={styles.compactNextText} numberOfLines={1}>
              {`NEXT: ${nextTitle}`}
            </Text>
          ) : null}
        </View>
      </Pressable>
    );
  }

  const windowDurationMs = Math.max(1, windowEndMs - windowStartMs);

  return (
    <View
      testID={`guide-row-${rowIndex}`}
      style={[styles.row, isRowFocused && styles.rowFocused]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Tune ${channel.name}`}
        onPress={() => onPressChannel(channel, rowIndex)}
        style={[styles.rail, webNoOutline]}
      >
        {channel.logo ? (
          <Image
            source={{ uri: channel.logo }}
            style={styles.logo}
            contentFit="contain"
            cachePolicy="memory-disk"
            allowDownscaling
            transition={0}
            recyclingKey={channel.id}
          />
        ) : (
          <View style={styles.monogramBadge}>
            <Text style={styles.monogramText} numberOfLines={1}>
              {monogram}
            </Text>
          </View>
        )}
        <Text
          style={[styles.channelName, isRowFocused && styles.channelNameFocused]}
          numberOfLines={1}
        >
          {channel.name}
        </Text>
      </Pressable>

      <View style={styles.track}>
        {segments.map((seg, segIdx) => {
          const isFocused = isRowFocused && focusedSegIdx === segIdx;
          const isLive =
            seg.kind === "program" &&
            seg.startEpochMs <= nowMs &&
            nowMs < seg.endEpochMs;
          return (
            <GuideProgramCell
              key={`${channel.id}-${seg.startEpochMs}-${seg.endEpochMs}-${seg.kind}`}
              segment={seg}
              windowDurationMs={windowDurationMs}
              isFocused={isFocused}
              isLive={isLive}
              onPress={() => onPressSegment(channel, rowIndex, segIdx, seg)}
            />
          );
        })}
      </View>
    </View>
  );
}, areRowPropsEqual);

const styles = StyleSheet.create({
  row: {
    height: GUIDE_ROW_HEIGHT,
    flexDirection: "row",
    alignItems: "stretch",
    borderBottomWidth: 1,
    borderBottomColor: "rgba(243, 239, 234, 0.08)",
    backgroundColor: TV_COLORS.canvas,
  },
  rowFocused: {
    backgroundColor: "rgba(242, 185, 75, 0.06)",
  },
  rail: {
    width: GUIDE_RAIL_WIDTH,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    backgroundColor: TV_COLORS.panel,
    borderRightWidth: 1,
    borderRightColor: "rgba(243, 239, 234, 0.11)",
  },
  logo: {
    width: 32,
    height: 32,
    borderRadius: 6,
    marginRight: 8,
    backgroundColor: TV_COLORS.chip,
  },
  monogramBadge: {
    width: 32,
    height: 32,
    borderRadius: 6,
    marginRight: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: TV_COLORS.chip,
  },
  monogramText: {
    color: TV_COLORS.textSecondary,
    fontSize: 14,
    fontWeight: "700",
  },
  channelName: {
    flex: 1,
    color: TV_COLORS.text,
    fontSize: 14,
    fontWeight: "600",
  },
  channelNameFocused: {
    color: TV_COLORS.focusRing,
  },
  track: {
    flex: 1,
    flexDirection: "row",
    alignItems: "stretch",
    overflow: "hidden",
    paddingVertical: 4,
    paddingHorizontal: 2,
    gap: 2,
  },
  cell: {
    minWidth: 0,
    overflow: "hidden",
    borderRadius: 6,
    borderWidth: 2.5,
    borderColor: "rgba(243, 239, 234, 0.11)",
    paddingHorizontal: 8,
    justifyContent: "center",
  },
  cellProgram: {
    backgroundColor: TV_COLORS.chip,
  },
  cellLive: {
    backgroundColor: "#2C3040",
  },
  cellEmpty: {
    backgroundColor: "rgba(26, 28, 36, 0.65)",
  },
  cellFocused: {
    borderColor: TV_COLORS.focusRing,
    backgroundColor: "rgba(242, 185, 75, 0.18)",
  },
  cellTitle: {
    color: TV_COLORS.text,
    fontSize: 14,
    fontWeight: "600",
  },
  cellTitleEmpty: {
    color: TV_COLORS.textSecondary,
    fontWeight: "400",
  },
  cellTitleFocused: {
    color: TV_COLORS.text,
  },
  cellTime: {
    color: TV_COLORS.textSecondary,
    fontSize: 14,
    marginTop: 2,
  },
  compactRow: {
    height: GUIDE_COMPACT_ROW_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    backgroundColor: TV_COLORS.panel,
    borderRadius: 8,
    borderWidth: 2.5,
    borderColor: "rgba(243, 239, 234, 0.08)",
    marginVertical: 0,
  },
  compactRowFocused: {
    borderColor: TV_COLORS.focusRing,
    backgroundColor: "rgba(242, 185, 75, 0.14)",
  },
  compactChannelCol: {
    width: 140,
    marginRight: 10,
  },
  compactProgramsCol: {
    flex: 1,
    justifyContent: "center",
    overflow: "hidden",
  },
  compactNowText: {
    color: TV_COLORS.text,
    fontSize: 14,
    fontWeight: "600",
  },
  compactNextText: {
    color: TV_COLORS.textSecondary,
    fontSize: 14,
  },
});

export default GuideTimelineRow;
