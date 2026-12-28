import React, { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { TVFocusable } from "@/components/TVFocusable";
import { TVModalContainer } from "@/components/TVModalContainer";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { TV_COLORS, TV_OVERSCAN_X, TV_OVERSCAN_Y, TV_TYPOGRAPHY } from "@/utils/tv-utils";

export interface TrackOption {
  id: string;
  label: string;
  value: string | number | null;
}

export interface JioTVTrackDrawerProps {
  visible: boolean;
  mode: "audio" | "quality";
  options: TrackOption[];
  selectedId: string;
  onSelect: (option: TrackOption) => void;
  onClose: () => void;
}

export function JioTVTrackDrawer({
  visible,
  mode,
  options,
  selectedId,
  onSelect,
  onClose,
}: JioTVTrackDrawerProps) {
  const scopeId = mode === "audio" ? "player-audio-picker" : "player-quality-picker";
  const pushFocusScope = useTVNavigationStore((s) => s.pushFocusScope);
  const popFocusScope = useTVNavigationStore((s) => s.popFocusScope);
  const topScope = useTVNavigationStore(
    (s) => s.focusScopeStack[s.focusScopeStack.length - 1]
  );

  const safeOptions: TrackOption[] =
    options.length > 0
      ? options
      : [{ id: "auto", label: "Auto (Recommended)", value: mode === "audio" ? null : 0 }];

  const [focusIdx, setFocusIdx] = useState(0);

  useEffect(() => {
    if (!visible) return undefined;
    pushFocusScope(scopeId);
    const idx = safeOptions.findIndex((o) => o.id === selectedId);
    setFocusIdx(idx >= 0 ? idx : 0);
    return () => {
      popFocusScope(scopeId);
    };
  }, [visible, scopeId, selectedId, safeOptions.length, pushFocusScope, popFocusScope]);

  useTVRemoteControl({
    active: visible && topScope === scopeId,
    onUp: () => setFocusIdx((i) => Math.max(0, i - 1)),
    onDown: () => setFocusIdx((i) => Math.min(safeOptions.length - 1, i + 1)),
    onLeft: onClose,
    onBack: onClose,
    onSelect: () => {
      const opt = safeOptions[focusIdx];
      if (opt) {
        onSelect(opt);
        onClose();
      }
    },
  });

  if (!visible) return null;

  const isSingleTrack = safeOptions.length <= 1;

  return (
    <TVModalContainer visible={visible}>
      <View style={styles.backdrop}>
        <View accessibilityViewIsModal={true} style={styles.drawer} testID={`track-drawer-${mode}`}>
          <Text style={styles.title}>
            {mode === "audio" ? "Audio Language" : "Video Quality"}
          </Text>
          {isSingleTrack && (
            <Text style={styles.hint} testID="track-single-hint">
              {mode === "audio"
                ? "Only 1 audio track available"
                : "Auto quality only for this stream"}
            </Text>
          )}
          <View style={styles.list}>
            {safeOptions.map((opt, idx) => {
              const isFocused = focusIdx === idx;
              const isSelected = opt.id === selectedId;
              return (
                <TVFocusable
                  key={opt.id}
                  testID={`track-option-${opt.id}`}
                  accessibilityLabel={`${opt.label}${isSelected ? ", active" : ""}`}
                  isSpatialFocused={isFocused}
                  style={[
                    styles.item,
                    isSelected && { backgroundColor: "rgba(106, 166, 232, 0.2)" },
                  ]}
                  focusedStyle={{ borderColor: TV_COLORS.focusRing }}
                  onPress={() => {
                    onSelect(opt);
                    onClose();
                  }}
                >
                  <Text
                    style={[
                      styles.itemText,
                      isSelected && { color: TV_COLORS.jioBadge },
                      isFocused && { color: TV_COLORS.focusRing },
                    ]}
                    numberOfLines={1}
                  >
                    {opt.label}
                  </Text>
                </TVFocusable>
              );
            })}
          </View>
          <Text style={styles.legend}>Press OK to apply • Press Back to close</Text>
        </View>
      </View>
    </TVModalContainer>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(18, 19, 28, 0.5)",
    alignItems: "flex-end",
    justifyContent: "center",
  },
  drawer: {
    width: 300,
    height: "100%",
    backgroundColor: "rgba(18, 19, 28, 0.96)",
    borderLeftWidth: 1,
    borderLeftColor: "rgba(230, 226, 220, 0.14)",
    paddingRight: TV_OVERSCAN_X,
    paddingLeft: 18,
    paddingVertical: TV_OVERSCAN_Y,
    gap: 12,
  },
  title: {
    color: TV_COLORS.text,
    fontSize: TV_TYPOGRAPHY.sectionTitle,
    fontWeight: "700",
  },
  hint: {
    color: TV_COLORS.textSecondary,
    fontSize: TV_TYPOGRAPHY.minFloor,
  },
  list: {
    flex: 1,
    gap: 8,
  },
  item: {
    minHeight: 44,
    borderRadius: 10,
    backgroundColor: TV_COLORS.chip,
    paddingHorizontal: 14,
    justifyContent: "center",
    borderWidth: 2.5,
    borderColor: "transparent",
  },
  itemText: {
    color: TV_COLORS.text,
    fontSize: TV_TYPOGRAPHY.epg,
    fontWeight: "600",
  },
  legend: {
    color: TV_COLORS.textSecondary,
    fontSize: TV_TYPOGRAPHY.minFloor,
  },
});
