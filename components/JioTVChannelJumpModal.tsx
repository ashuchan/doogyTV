import React, { useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { TVFocusable } from "@/components/TVFocusable";
import { TVModalContainer } from "@/components/TVModalContainer";
import { TVNumericDialpad } from "@/components/TVNumericDialpad";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import type { Channel } from "@/types/channel";
import { TV_COLORS, TV_OVERSCAN_X, TV_OVERSCAN_Y, TV_TYPOGRAPHY } from "@/utils/tv-utils";

export const JIOTV_CHANNEL_JUMP_SCOPE_ID = "channel-jump";

export interface JioTVChannelJumpModalProps {
  visible: boolean;
  channels: Channel[];
  onJump: (channel: Channel) => void;
  onClose: () => void;
}

export function JioTVChannelJumpModal({
  visible,
  channels,
  onJump,
  onClose,
}: JioTVChannelJumpModalProps) {
  const pushFocusScope = useTVNavigationStore((s) => s.pushFocusScope);
  const popFocusScope = useTVNavigationStore((s) => s.popFocusScope);
  const topScope = useTVNavigationStore(
    (s) => s.focusScopeStack[s.focusScopeStack.length - 1]
  );

  const [digits, setDigits] = useState("");
  const [focusArea, setFocusArea] = useState<"dialpad" | "jump">("dialpad");
  const [resetKey, setResetKey] = useState(0);

  useEffect(() => {
    if (!visible) return undefined;
    pushFocusScope(JIOTV_CHANNEL_JUMP_SCOPE_ID);
    setDigits("");
    setFocusArea("dialpad");
    setResetKey((k) => k + 1);
    return () => {
      popFocusScope(JIOTV_CHANNEL_JUMP_SCOPE_ID);
    };
  }, [visible, pushFocusScope, popFocusScope]);

  const matchedChannel = useMemo(() => {
    const num = Number(digits);
    if (!digits || !Number.isFinite(num) || num <= 0) return null;
    return channels.find((c) => c.channelNumber === num) ?? channels[num - 1] ?? null;
  }, [digits, channels]);

  const commitJump = () => {
    if (matchedChannel) {
      onJump(matchedChannel);
      onClose();
    }
  };

  const isTop = visible && topScope === JIOTV_CHANNEL_JUMP_SCOPE_ID;

  useTVRemoteControl({
    active: isTop && focusArea === "jump",
    onRight: () => setFocusArea("dialpad"),
    onUp: () => setFocusArea("dialpad"),
    onSelect: commitJump,
    onBack: onClose,
  });

  if (!visible) return null;

  return (
    <TVModalContainer visible={visible}>
      <View style={styles.backdrop}>
        <View accessibilityViewIsModal={true} style={styles.dialog} testID="jiotv-channel-jump">
          <View style={styles.leftCol}>
            <Text style={styles.title}>Jump to Channel #</Text>
            <View style={styles.numberBox}>
              <Text style={styles.numberText} testID="jump-number-display">
                {digits || "---"}
              </Text>
            </View>
            <Text style={styles.matchText} numberOfLines={2} testID="jump-match-preview">
              {matchedChannel
                ? `${matchedChannel.channelNumber ?? Number(digits)} • ${matchedChannel.name}`
                : digits
                ? "No matching channel number"
                : "Enter a 1 to 4 digit channel number"}
            </Text>
            <TVFocusable
              testID="jump-commit-btn"
              isSpatialFocused={isTop && focusArea === "jump"}
              style={[
                styles.jumpButton,
                !matchedChannel && { opacity: 0.5 },
              ]}
              focusedStyle={{ borderColor: TV_COLORS.text }}
              onPress={commitJump}
            >
              <Text style={styles.jumpButtonText}>Go to Channel</Text>
            </TVFocusable>
            <Text style={styles.legend}>Press OK to jump • Press Back to cancel</Text>
          </View>

          <TVNumericDialpad
            active={isTop && focusArea === "dialpad"}
            ownerId={JIOTV_CHANNEL_JUMP_SCOPE_ID}
            resetFocusKey={resetKey}
            onDigit={(d) => setDigits((prev) => (prev.length >= 4 ? prev : `${prev}${d}`))}
            onBackspace={() => setDigits((prev) => prev.slice(0, -1))}
            onClear={() => setDigits("")}
            onExitLeft={() => setFocusArea("jump")}
            onBack={onClose}
          />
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
    flexDirection: "row",
    gap: 24,
    width: "100%",
    maxWidth: 640,
    backgroundColor: TV_COLORS.panel,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: "rgba(230, 226, 220, 0.14)",
    padding: 20,
    alignItems: "center",
  },
  leftCol: {
    flex: 1,
    gap: 12,
  },
  title: {
    color: TV_COLORS.text,
    fontSize: TV_TYPOGRAPHY.sectionTitle,
    fontWeight: "700",
  },
  numberBox: {
    backgroundColor: TV_COLORS.chip,
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: "center",
  },
  numberText: {
    color: TV_COLORS.focusRing,
    fontSize: TV_TYPOGRAPHY.header,
    fontWeight: "700",
    letterSpacing: 4,
  },
  matchText: {
    color: TV_COLORS.text,
    fontSize: TV_TYPOGRAPHY.epg,
    minHeight: 40,
  },
  jumpButton: {
    minHeight: 44,
    borderRadius: 10,
    backgroundColor: TV_COLORS.focusRing,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2.5,
    borderColor: "transparent",
  },
  jumpButtonText: {
    color: TV_COLORS.canvas,
    fontSize: TV_TYPOGRAPHY.epg,
    fontWeight: "700",
  },
  legend: {
    color: TV_COLORS.textSecondary,
    fontSize: TV_TYPOGRAPHY.minFloor,
  },
});
