import React, { useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { TVFocusable } from "@/components/TVFocusable";
import { TVModalContainer } from "@/components/TVModalContainer";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { TV_COLORS, TV_OVERSCAN_X, TV_OVERSCAN_Y, TV_TYPOGRAPHY } from "@/utils/tv-utils";

export const JIOTV_LANGUAGE_PICKER_SCOPE_ID = "jiotv-language-picker";
const COLS = 3;

export interface JioTVLanguagePickerModalProps {
  visible: boolean;
  languages: string[];
  selectedLanguage: string | null;
  onSelect: (language: string | null) => void;
  onClose: () => void;
}

export function JioTVLanguagePickerModal({
  visible,
  languages,
  selectedLanguage,
  onSelect,
  onClose,
}: JioTVLanguagePickerModalProps) {
  const pushFocusScope = useTVNavigationStore((s) => s.pushFocusScope);
  const popFocusScope = useTVNavigationStore((s) => s.popFocusScope);
  const topScope = useTVNavigationStore(
    (s) => s.focusScopeStack[s.focusScopeStack.length - 1]
  );

  const items = useMemo(
    () => [{ value: null, label: "All Languages" }, ...languages.map((l) => ({ value: l, label: l }))],
    [languages]
  );

  const [focusIdx, setFocusIdx] = useState(0);

  useEffect(() => {
    if (!visible) return undefined;
    pushFocusScope(JIOTV_LANGUAGE_PICKER_SCOPE_ID);
    const initial = items.findIndex((i) => i.value === selectedLanguage);
    setFocusIdx(initial >= 0 ? initial : 0);
    return () => {
      popFocusScope(JIOTV_LANGUAGE_PICKER_SCOPE_ID);
    };
  }, [visible, selectedLanguage, items, pushFocusScope, popFocusScope]);

  useTVRemoteControl({
    active: visible && topScope === JIOTV_LANGUAGE_PICKER_SCOPE_ID,
    onUp: () => setFocusIdx((i) => (i - COLS >= 0 ? i - COLS : i)),
    onDown: () => setFocusIdx((i) => (i + COLS < items.length ? i + COLS : items.length - 1)),
    onLeft: () => setFocusIdx((i) => (i % COLS > 0 ? i - 1 : i)),
    onRight: () => setFocusIdx((i) => (i % COLS < COLS - 1 && i + 1 < items.length ? i + 1 : i)),
    onSelect: () => {
      const target = items[focusIdx];
      if (target) {
        onSelect(target.value);
        onClose();
      }
    },
    onBack: onClose,
  });

  if (!visible) return null;

  return (
    <TVModalContainer visible={visible}>
      <View style={styles.backdrop}>
        <View accessibilityViewIsModal={true} style={styles.dialog} testID="jiotv-language-picker">
          <Text style={styles.title}>Filter by Language</Text>
          <View style={styles.grid}>
            {items.map((item, idx) => {
              const isFocused = focusIdx === idx;
              const isSelected = item.value === selectedLanguage;
              return (
                <TVFocusable
                  key={item.label}
                  testID={`lang-option-${item.value ?? "all"}`}
                  accessibilityLabel={`${item.label}${isSelected ? ", selected" : ""}`}
                  isSpatialFocused={isFocused}
                  style={[
                    styles.pill,
                    isSelected && { backgroundColor: "rgba(106, 166, 232, 0.22)" },
                  ]}
                  focusedStyle={{ borderColor: TV_COLORS.focusRing }}
                  onPress={() => {
                    onSelect(item.value);
                    onClose();
                  }}
                >
                  <Text
                    style={[
                      styles.pillText,
                      isSelected && { color: TV_COLORS.jioBadge },
                      isFocused && { color: TV_COLORS.focusRing },
                    ]}
                    numberOfLines={1}
                  >
                    {item.label}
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
    backgroundColor: "rgba(18, 19, 28, 0.92)",
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: TV_OVERSCAN_X,
    paddingVertical: TV_OVERSCAN_Y,
  },
  dialog: {
    width: "100%",
    maxWidth: 640,
    backgroundColor: TV_COLORS.panel,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: "rgba(230, 226, 220, 0.14)",
    padding: 20,
    gap: 14,
  },
  title: {
    color: TV_COLORS.text,
    fontSize: TV_TYPOGRAPHY.sectionTitle,
    fontWeight: "700",
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  pill: {
    width: "31%",
    minHeight: 44,
    borderRadius: 10,
    backgroundColor: TV_COLORS.chip,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 10,
    borderWidth: 2.5,
    borderColor: "transparent",
  },
  pillText: {
    color: TV_COLORS.text,
    fontSize: TV_TYPOGRAPHY.epg,
    fontWeight: "600",
  },
  legend: {
    color: TV_COLORS.textSecondary,
    fontSize: TV_TYPOGRAPHY.minFloor,
  },
});
