import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  StyleProp,
  StyleSheet,
  Text,
  View,
  ViewStyle,
} from "react-native";
import { Clock } from "lucide-react-native";
import { useTheme } from "@/context/theme-context";
import { computeProgramProgress, epgService } from "@/services/epg-service";
import type { EpgProgramItem } from "@/modules/tv-memory/src/types";
import type { Channel } from "@/types/channel";

export interface EpgNowNextPanelProps {
  channel: Channel | null;
  isTV?: boolean;
  style?: StyleProp<ViewStyle>;
  onProgramBoundary?: () => void;
}

function formatTime(epochMs: number): string {
  const d = new Date(epochMs);
  const hours = d.getHours();
  const minutes = d.getMinutes().toString().padStart(2, "0");
  const ampm = hours >= 12 ? "PM" : "AM";
  const h12 = hours % 12 || 12;
  return `${h12}:${minutes} ${ampm}`;
}

export function EpgNowNextPanel({
  channel,
  isTV = true,
  style,
  onProgramBoundary,
}: EpgNowNextPanelProps) {
  const { colors } = useTheme();
  const [nowProgram, setNowProgram] = useState<EpgProgramItem | null>(null);
  const [nextProgram, setNextProgram] = useState<EpgProgramItem | null>(null);
  const [, setLoading] = useState(false);

  const dwellTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const boundaryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchEpg = useCallback(
    async (targetChannel: Channel) => {
      setLoading(true);
      try {
        const data = await epgService.getNowNext(targetChannel);
        setNowProgram(data?.now ?? null);
        setNextProgram(data?.next ?? null);
      } catch {
        setNowProgram(null);
        setNextProgram(null);
      } finally {
        setLoading(false);
      }
    },
    []
  );

  // 1. 300 ms dwell timer on channel focus change
  useEffect(() => {
    if (dwellTimerRef.current) clearTimeout(dwellTimerRef.current);
    if (boundaryTimerRef.current) clearTimeout(boundaryTimerRef.current);

    if (!channel?.id) {
      setNowProgram(null);
      setNextProgram(null);
      return;
    }

    dwellTimerRef.current = setTimeout(() => {
      fetchEpg(channel);
    }, 300);

    return () => {
      if (dwellTimerRef.current) clearTimeout(dwellTimerRef.current);
      if (boundaryTimerRef.current) clearTimeout(boundaryTimerRef.current);
    };
  }, [channel, fetchEpg]);

  // 2. 0 Hz boundary timer (scheduled strictly at endEpochMs + 1000, clamped to <= 24h)
  useEffect(() => {
    if (boundaryTimerRef.current) clearTimeout(boundaryTimerRef.current);
    if (!nowProgram || !channel) return;

    const nowMs = Date.now();
    const rawDelay = nowProgram.endEpochMs - nowMs + 1000;
    // Clamp between 1 second and 24 hours (prevents 32-bit signed integer timer overflow)
    const delayMs = Math.max(1000, Math.min(rawDelay, 24 * 3600 * 1000));

    boundaryTimerRef.current = setTimeout(() => {
      fetchEpg(channel);
      onProgramBoundary?.();
    }, delayMs);

    return () => {
      if (boundaryTimerRef.current) clearTimeout(boundaryTimerRef.current);
    };
  }, [nowProgram, channel, fetchEpg, onProgramBoundary]);

  const hasNow = Boolean(nowProgram?.title);
  const fallbackTitle = "Live Program Broadcast";
  const fallbackDescription =
    "Press OK to play fullscreen, Left/Right to switch columns, Menu for options.";

  const title = hasNow ? nowProgram!.title : fallbackTitle;
  const description = hasNow
    ? nowProgram?.description || nowProgram?.subTitle || "No program details available."
    : fallbackDescription;

  const progress = useMemo(() => {
    return hasNow ? computeProgramProgress(nowProgram) : 0;
  }, [hasNow, nowProgram]);

  const timeRange = useMemo(() => {
    if (!nowProgram) return "";
    return `${formatTime(nowProgram.startEpochMs)} - ${formatTime(nowProgram.endEpochMs)}`;
  }, [nowProgram]);

  const nextTime = useMemo(() => {
    if (!nextProgram) return "";
    return formatTime(nextProgram.startEpochMs);
  }, [nextProgram]);

  return (
    <View style={[styles.container, style]}>
      {/* Active Program Header */}
      <View style={styles.programHeaderRow}>
        <Text
          style={[styles.epgTitle, { color: colors.text, fontSize: isTV ? 18 : 16 }]}
          numberOfLines={1}
        >
          {title}
        </Text>
      </View>

      {/* Progress & Time Range (if active program) */}
      {hasNow && (
        <View style={styles.progressContainer}>
          <View style={[styles.progressBarTrack, { backgroundColor: colors.border }]}>
            <View
              style={[
                styles.progressBarFill,
                {
                  backgroundColor: colors.primary,
                  width: `${Math.round(progress * 100)}%`,
                },
              ]}
            />
          </View>
          <View style={styles.timeRow}>
            <Clock size={12} color={colors.textSecondary} style={{ marginRight: 4 }} />
            <Text style={[styles.timeText, { color: colors.textSecondary }]}>{timeRange}</Text>
          </View>
        </View>
      )}

      {/* Program Description */}
      <Text
        style={[
          styles.epgDescription,
          { color: colors.textSecondary, fontSize: isTV ? 14 : 13 },
        ]}
        numberOfLines={hasNow ? 2 : 3}
      >
        {description}
      </Text>

      {/* Upcoming / Next Program */}
      {Boolean(nextProgram?.title) && (
        <View style={[styles.nextProgramRow, { borderTopColor: colors.border }]}>
          <Text style={[styles.nextLabel, { color: colors.primary }]}>NEXT</Text>
          <Text
            style={[styles.nextTitle, { color: colors.text }]}
            numberOfLines={1}
          >
            {nextProgram!.title}
          </Text>
          {Boolean(nextTime) && (
            <Text style={[styles.nextTimeText, { color: colors.textSecondary }]}>
              {nextTime}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: "100%",
    paddingTop: 4,
  },
  programHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  epgTitle: {
    fontWeight: "600",
    letterSpacing: 0.2,
    flex: 1,
  },
  progressContainer: {
    marginTop: 6,
    marginBottom: 4,
  },
  progressBarTrack: {
    height: 4,
    borderRadius: 2,
    overflow: "hidden",
    width: "100%",
  },
  progressBarFill: {
    height: "100%",
    borderRadius: 2,
  },
  timeRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 4,
  },
  timeText: {
    fontSize: 14,
    fontWeight: "500",
  },
  epgDescription: {
    marginTop: 4,
    lineHeight: 18,
  },
  nextProgramRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 8,
    paddingTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  nextLabel: {
    fontSize: 14,
    fontWeight: "700",
    letterSpacing: 0.5,
    marginRight: 6,
  },
  nextTitle: {
    flex: 1,
    fontSize: 14,
    fontWeight: "500",
  },
  nextTimeText: {
    fontSize: 14,
    marginLeft: 6,
  },
});

export default EpgNowNextPanel;
