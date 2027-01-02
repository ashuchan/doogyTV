import React, { useEffect, useState } from "react";
import { StyleSheet, View, Text, Pressable } from "react-native";
import { useTheme } from "@/context/theme-context";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { TVFocusable } from "@/components/TVFocusable";
import { TVModalContainer } from "@/components/TVModalContainer";
import { isTVDevice, isGoogleTV, isLargeScreen, getFontSize } from "@/utils/tv-utils";

const MODAL_SCOPE_ID = "tv-confirm-modal";

export function pickContrastText(hexBg: string, darkFallback: string = "#12131C"): string {
  const clean = hexBg.replace("#", "");
  if (clean.length !== 6) return darkFallback;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const contrastWhite = (1.0 + 0.05) / (lum + 0.05);
  const contrastDark = (lum + 0.05) / (0.0067 + 0.05); // #12131C relative luminance ~0.0067
  return contrastWhite >= contrastDark ? "#FFFFFF" : darkFallback;
}

export interface TVConfirmModalProps {
  visible: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "danger" | "primary";
  onConfirm: () => void;
  onCancel: () => void;
}

export function TVConfirmModal({
  visible,
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  variant = "danger",
  onConfirm,
  onCancel,
}: TVConfirmModalProps) {
  const { colors } = useTheme();
  const pushFocusScope = useTVNavigationStore((s) => s.pushFocusScope);
  const popFocusScope = useTVNavigationStore((s) => s.popFocusScope);
  const topScope = useTVNavigationStore(
    (s) => s.focusScopeStack[s.focusScopeStack.length - 1]
  );

  // Default focus to Cancel (0) so accidental single OK presses never confirm destructive actions.
  const [focusIdx, setFocusIdx] = useState(0);

  useEffect(() => {
    if (visible) {
      setFocusIdx(0);
      pushFocusScope(MODAL_SCOPE_ID);
      return () => {
        popFocusScope(MODAL_SCOPE_ID);
      };
    }
    return undefined;
  }, [visible, pushFocusScope, popFocusScope]);

  useTVRemoteControl({
    active: visible && topScope === MODAL_SCOPE_ID,
    onLeft: () => setFocusIdx(0),
    onUp: () => setFocusIdx(0),
    onRight: () => setFocusIdx(1),
    onDown: () => setFocusIdx(1),
    onSelect: () => {
      if (focusIdx === 0) onCancel();
      else onConfirm();
    },
    onBack: onCancel,
  });

  if (!visible) return null;

  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const confirmBg =
    variant === "danger" ? colors.error || "#E86E6E" : colors.primary;
  const confirmTextColor =
    variant === "danger"
      ? pickContrastText(confirmBg, colors.textInverted || "#12131C")
      : colors.textInverted || "#12131C";

  return (
    <TVModalContainer visible={visible}>
      <View style={styles.overlay}>
        <Pressable
          accessible={false}
          style={StyleSheet.absoluteFill}
          onPress={onCancel}
        />
        <View
          accessibilityViewIsModal={true}
          style={[
            styles.dialog,
            {
              backgroundColor: colors.background || "#12131C",
              borderColor: colors.border,
            },
          ]}
        >
          <Text
            style={[
              styles.title,
              {
                color: colors.text,
                fontSize: isTV || isLarge ? getFontSize(20) : 18,
              },
            ]}
          >
            {title}
          </Text>
          <Text
            style={[
              styles.message,
              {
                color: colors.textSecondary,
                fontSize: isTV || isLarge ? getFontSize(15) : 14,
              },
            ]}
          >
            {message}
          </Text>
          <View style={styles.actions}>
            {isTV ? (
              <>
                <TVFocusable
                  testID="confirm-modal-cancel"
                  accessibilityLabel={cancelLabel}
                  isDefault={true}
                  isSpatialFocused={focusIdx === 0}
                  style={[
                    styles.button,
                    { backgroundColor: colors.surface || colors.card },
                  ]}
                  focusedStyle={{ borderColor: colors.primary }}
                  onPress={onCancel}
                >
                  <Text
                    style={[
                      styles.buttonText,
                      { color: colors.text, fontSize: getFontSize(15) },
                    ]}
                  >
                    {cancelLabel}
                  </Text>
                </TVFocusable>
                <TVFocusable
                  testID="confirm-modal-confirm"
                  accessibilityLabel={confirmLabel}
                  isSpatialFocused={focusIdx === 1}
                  style={[styles.button, { backgroundColor: confirmBg }]}
                  focusedStyle={{ borderColor: colors.text }}
                  onPress={onConfirm}
                >
                  <Text
                    style={[
                      styles.buttonText,
                      { color: confirmTextColor, fontSize: getFontSize(15) },
                    ]}
                  >
                    {confirmLabel}
                  </Text>
                </TVFocusable>
              </>
            ) : (
              <>
                <Pressable
                  testID="confirm-modal-cancel"
                  accessibilityRole="button"
                  accessibilityLabel={cancelLabel}
                  style={[
                    styles.button,
                    { backgroundColor: colors.surface || colors.card },
                  ]}
                  onPress={onCancel}
                >
                  <Text
                    style={[
                      styles.buttonText,
                      { color: colors.text, fontSize: isLarge ? 16 : 14 },
                    ]}
                  >
                    {cancelLabel}
                  </Text>
                </Pressable>
                <Pressable
                  testID="confirm-modal-confirm"
                  accessibilityRole="button"
                  accessibilityLabel={confirmLabel}
                  style={[styles.button, { backgroundColor: confirmBg }]}
                  onPress={onConfirm}
                >
                  <Text
                    style={[
                      styles.buttonText,
                      { color: confirmTextColor, fontSize: isLarge ? 16 : 14 },
                    ]}
                  >
                    {confirmLabel}
                  </Text>
                </Pressable>
              </>
            )}
          </View>
        </View>
      </View>
    </TVModalContainer>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(18, 19, 28, 0.85)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  dialog: {
    width: "100%",
    maxWidth: 460,
    borderRadius: 20,
    borderWidth: 1.5,
    padding: 24,
  },
  title: {
    fontWeight: "700",
    marginBottom: 10,
  },
  message: {
    lineHeight: 22,
    marginBottom: 22,
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 12,
  },
  button: {
    minWidth: 110,
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonText: {
    fontWeight: "700",
  },
});
