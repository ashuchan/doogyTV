import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { TVFocusable } from "@/components/TVFocusable";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { getJioTVAdapter } from "@/services/jiotv-adapter";
import { TV_COLORS, TV_TYPOGRAPHY } from "@/utils/tv-utils";

type DialpadKey =
  | { kind: "digit"; value: number; label: string; a11y: string }
  | { kind: "backspace"; label: string; a11y: string }
  | { kind: "clear"; label: string; a11y: string };

const DIALPAD_ROWS: DialpadKey[][] = [
  [
    { kind: "digit", value: 1, label: "1", a11y: "Digit 1" },
    { kind: "digit", value: 2, label: "2", a11y: "Digit 2" },
    { kind: "digit", value: 3, label: "3", a11y: "Digit 3" },
  ],
  [
    { kind: "digit", value: 4, label: "4", a11y: "Digit 4" },
    { kind: "digit", value: 5, label: "5", a11y: "Digit 5" },
    { kind: "digit", value: 6, label: "6", a11y: "Digit 6" },
  ],
  [
    { kind: "digit", value: 7, label: "7", a11y: "Digit 7" },
    { kind: "digit", value: 8, label: "8", a11y: "Digit 8" },
    { kind: "digit", value: 9, label: "9", a11y: "Digit 9" },
  ],
  [
    { kind: "backspace", label: "⌫", a11y: "Delete last digit" },
    { kind: "digit", value: 0, label: "0", a11y: "Digit 0" },
    { kind: "clear", label: "CLR", a11y: "Clear all digits" },
  ],
];

export interface TVNumericDialpadProps {
  active: boolean;
  ownerId: string;
  onDigit: (digit: number) => void;
  onBackspace: () => void;
  onClear: () => void;
  onExitLeft?: () => void;
  onExitUp?: () => void;
  onExitDown?: () => void;
  onBack?: () => void;
  resetFocusKey?: number;
}

export function TVNumericDialpad({
  active,
  ownerId,
  onDigit,
  onBackspace,
  onClear,
  onExitLeft,
  onExitUp,
  onExitDown,
  onBack,
  resetFocusKey = 0,
}: TVNumericDialpadProps) {
  // Initial focus on center "5" (row 1, col 1) for <= 2 hops to any key.
  const [row, setRow] = useState(1);
  const [col, setCol] = useState(1);
  const posRef = useRef({ row: 1, col: 1 });

  useEffect(() => {
    posRef.current = { row: 1, col: 1 };
    setRow(1);
    setCol(1);
  }, [resetFocusKey]);

  useEffect(() => {
    if (!active) return undefined;
    const adapter = getJioTVAdapter();
    adapter.acquireClaimDigits(ownerId);
    return () => {
      adapter.releaseClaimDigits(ownerId);
    };
  }, [active, ownerId]);

  const activateKey = (key: DialpadKey) => {
    if (key.kind === "digit") onDigit(key.value);
    else if (key.kind === "backspace") onBackspace();
    else onClear();
  };

  useTVRemoteControl({
    active,
    onUp: () => {
      if (posRef.current.row > 0) {
        posRef.current.row -= 1;
        setRow(posRef.current.row);
      } else {
        onExitUp?.();
      }
    },
    onDown: () => {
      if (posRef.current.row < DIALPAD_ROWS.length - 1) {
        posRef.current.row += 1;
        setRow(posRef.current.row);
      } else {
        onExitDown?.();
      }
    },
    onLeft: () => {
      if (posRef.current.col > 0) {
        posRef.current.col -= 1;
        setCol(posRef.current.col);
      } else {
        onExitLeft?.();
      }
    },
    onRight: () => {
      if (posRef.current.col < 2) {
        posRef.current.col += 1;
        setCol(posRef.current.col);
      }
    },
    onSelect: () => {
      activateKey(DIALPAD_ROWS[posRef.current.row][posRef.current.col]);
    },
    onDigit: (d) => onDigit(d),
    onBackspace,
    onBack,
  });

  return (
    <View style={styles.grid} testID={`dialpad-${ownerId}`}>
      {DIALPAD_ROWS.map((keys, rIdx) => (
        <View key={rIdx} style={styles.row}>
          {keys.map((key, cIdx) => {
            const focused = active && row === rIdx && col === cIdx;
            const testId =
              key.kind === "digit"
                ? `dialpad-key-${key.value}`
                : `dialpad-key-${key.kind}`;
            return (
              <TVFocusable
                key={testId}
                testID={testId}
                accessibilityLabel={key.a11y}
                isSpatialFocused={focused}
                isDefault={rIdx === 1 && cIdx === 1}
                style={[styles.key, focused && styles.keyFocused]}
                focusedStyle={{ borderColor: TV_COLORS.focusRing }}
                onPress={() => {
                  setRow(rIdx);
                  setCol(cIdx);
                  activateKey(key);
                }}
              >
                <Text
                  style={[
                    key.kind === "digit" ? styles.digitText : styles.actionText,
                    focused && { color: TV_COLORS.focusRing },
                  ]}
                >
                  {key.label}
                </Text>
              </TVFocusable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: {
    gap: 8,
    padding: 4,
  },
  row: {
    flexDirection: "row",
    gap: 8,
  },
  key: {
    width: 68,
    height: 48,
    borderRadius: 10,
    backgroundColor: TV_COLORS.chip,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2.5,
    borderColor: "transparent",
  },
  keyFocused: {
    backgroundColor: "rgba(224, 161, 56, 0.16)",
  },
  digitText: {
    color: TV_COLORS.text,
    fontSize: TV_TYPOGRAPHY.dialpadDigit,
    fontWeight: "700",
  },
  actionText: {
    color: TV_COLORS.textSecondary,
    fontSize: TV_TYPOGRAPHY.epg,
    fontWeight: "700",
  },
});
