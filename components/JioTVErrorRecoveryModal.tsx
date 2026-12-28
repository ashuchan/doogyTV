import React, { useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { TVFocusable } from "@/components/TVFocusable";
import { TVModalContainer } from "@/components/TVModalContainer";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { TV_COLORS, TV_OVERSCAN_X, TV_OVERSCAN_Y, TV_TYPOGRAPHY } from "@/utils/tv-utils";
import type { JioErrorCode } from "../modules/jiotv-player/src/types";

export const PLAYER_ERROR_SCOPE_ID = "player-error";

export type RecoveryActionKey =
  | "retry"
  | "try-480p"
  | "next-channel"
  | "open-guide"
  | "sign-in"
  | "switch-iptv"
  | "open-settings"
  | "back";

interface RecoveryAction {
  key: RecoveryActionKey;
  label: string;
}

export interface JioTVErrorRecoveryModalProps {
  visible: boolean;
  errorCode: JioErrorCode | null;
  onAction: (action: RecoveryActionKey) => void;
  onDismiss: () => void;
}

function getRecoveryConfig(errorCode: JioErrorCode | null): {
  title: string;
  message: string;
  actions: RecoveryAction[];
} {
  switch (errorCode) {
    case "JIO_PLAN_3012":
      return {
        title: "Channel Not in Your Plan",
        message: "This channel is not included in your JioTV subscription.",
        actions: [
          { key: "next-channel", label: "Next Channel" },
          { key: "open-guide", label: "Open Guide" },
          { key: "back", label: "Back" },
        ],
      };
    case "JIO_REAUTH_REQUIRED":
      return {
        title: "Session Expired",
        message: "Your JioTV session expired. Sign in again to keep watching.",
        actions: [
          { key: "sign-in", label: "Sign In Again" },
          { key: "switch-iptv", label: "Switch to IPTV" },
        ],
      };
    case "JIO_GEO_BLOCKED":
      return {
        title: "Unavailable Outside India",
        message: "JioTV streams are only available when connected from an Indian network.",
        actions: [
          { key: "switch-iptv", label: "Switch to IPTV" },
          { key: "retry", label: "Retry" },
        ],
      };
    case "JIO_DRM_UNSUPPORTED":
    case "JIO_DRM_LICENSE_DENIED":
      return {
        title: "Protected Stream Unavailable",
        message: "This device could not acquire a playback license for this channel.",
        actions: [
          { key: "next-channel", label: "Next Channel" },
          { key: "open-guide", label: "Open Guide" },
        ],
      };
    case "JIO_QUARANTINED":
      return {
        title: "JioTV Mode Paused",
        message: "JioTV Mode was paused after repeated errors. Reset it in Settings.",
        actions: [
          { key: "open-settings", label: "Open Settings" },
          { key: "switch-iptv", label: "Switch to IPTV" },
        ],
      };
    default:
      return {
        title: "Playback Interrupted",
        message:
          errorCode === "JIO_CIRCUIT_OPEN"
            ? "Playback is temporarily paused after repeated errors."
            : errorCode === "JIO_RATE_LIMITED_429"
            ? "JioTV is busy right now. Wait a moment and retry."
            : "Unable to play this JioTV channel right now.",
        actions: [
          { key: "retry", label: "Retry" },
          { key: "try-480p", label: "Try 480p" },
          { key: "next-channel", label: "Next Channel" },
        ],
      };
  }
}

export function JioTVErrorRecoveryModal({
  visible,
  errorCode,
  onAction,
  onDismiss,
}: JioTVErrorRecoveryModalProps) {
  const pushFocusScope = useTVNavigationStore((s) => s.pushFocusScope);
  const popFocusScope = useTVNavigationStore((s) => s.popFocusScope);
  const topScope = useTVNavigationStore(
    (s) => s.focusScopeStack[s.focusScopeStack.length - 1]
  );

  const config = useMemo(() => getRecoveryConfig(errorCode), [errorCode]);
  const [focusIdx, setFocusIdx] = useState(0);

  useEffect(() => {
    if (!visible) return undefined;
    pushFocusScope(PLAYER_ERROR_SCOPE_ID);
    setFocusIdx(0);
    return () => {
      popFocusScope(PLAYER_ERROR_SCOPE_ID);
    };
  }, [visible, errorCode, pushFocusScope, popFocusScope]);

  useTVRemoteControl({
    active: visible && topScope === PLAYER_ERROR_SCOPE_ID,
    onLeft: () => setFocusIdx((i) => Math.max(0, i - 1)),
    onUp: () => setFocusIdx((i) => Math.max(0, i - 1)),
    onRight: () => setFocusIdx((i) => Math.min(config.actions.length - 1, i + 1)),
    onDown: () => setFocusIdx((i) => Math.min(config.actions.length - 1, i + 1)),
    onSelect: () => {
      const action = config.actions[focusIdx];
      if (action) onAction(action.key);
    },
    onBack: onDismiss,
  });

  if (!visible) return null;

  return (
    <TVModalContainer visible={visible}>
      <View style={styles.backdrop}>
        <View accessibilityViewIsModal={true} style={styles.dialog} testID="jiotv-error-modal">
          <Text style={styles.title}>{config.title}</Text>
          <Text style={styles.message}>{config.message}</Text>
          <View style={styles.actions}>
            {config.actions.map((action, idx) => {
              const isPrimary = idx === 0;
              const isFocused = focusIdx === idx;
              return (
                <TVFocusable
                  key={action.key}
                  testID={`error-action-${action.key}`}
                  accessibilityLabel={action.label}
                  isDefault={isPrimary}
                  isSpatialFocused={isFocused}
                  style={[
                    styles.button,
                    isPrimary ? styles.primaryButton : styles.secondaryButton,
                  ]}
                  focusedStyle={{
                    borderColor: isPrimary ? TV_COLORS.text : TV_COLORS.focusRing,
                  }}
                  onPress={() => onAction(action.key)}
                >
                  <Text
                    style={
                      isPrimary ? styles.primaryButtonText : styles.secondaryButtonText
                    }
                  >
                    {action.label}
                  </Text>
                </TVFocusable>
              );
            })}
          </View>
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
    maxWidth: 520,
    backgroundColor: TV_COLORS.panel,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: "rgba(232, 110, 110, 0.4)",
    padding: 24,
    gap: 14,
  },
  title: {
    color: TV_COLORS.text,
    fontSize: TV_TYPOGRAPHY.sectionTitle,
    fontWeight: "700",
  },
  message: {
    color: TV_COLORS.textSecondary,
    fontSize: TV_TYPOGRAPHY.epg,
    lineHeight: 22,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 6,
  },
  button: {
    minHeight: 44,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2.5,
    borderColor: "transparent",
  },
  primaryButton: {
    backgroundColor: TV_COLORS.focusRing,
  },
  primaryButtonText: {
    color: TV_COLORS.canvas,
    fontSize: TV_TYPOGRAPHY.epg,
    fontWeight: "700",
  },
  secondaryButton: {
    backgroundColor: TV_COLORS.chip,
  },
  secondaryButtonText: {
    color: TV_COLORS.text,
    fontSize: TV_TYPOGRAPHY.epg,
    fontWeight: "600",
  },
});
