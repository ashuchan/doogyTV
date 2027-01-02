import React, { useEffect, useState, useMemo, useRef } from "react";
import { StyleSheet, View, Text, Pressable } from "react-native";
import { useTheme } from "@/context/theme-context";
import { Channel } from "@/types/channel";
import { useFavoritesStore } from "@/store/favorites-store";
import { useCustomGroupStore } from "@/store/custom-group-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { TVFocusable } from "@/components/TVFocusable";
import { TVModalContainer } from "@/components/TVModalContainer";
import { isTVDevice, isLargeScreen, getFontSize, isGoogleTV } from "@/utils/tv-utils";
import { formatChannelCategories } from "@/utils/category-utils";
import { Heart, FolderPlus, Trash2, Play, X, SlidersHorizontal } from "lucide-react-native";
import { EpgMappingModal } from "@/components/EpgMappingModal";
import { isIptvEpgBuildEnabled } from "@/services/epg-service";
import { isJioTVChannelId } from "@/services/jiotv-adapter";

const MODAL_SCOPE_ID = "channel-context-menu";

interface ChannelContextMenuModalProps {
  visible: boolean;
  channel: Channel | null;
  currentGroupId?: string | null;
  onClose: () => void;
  onPlay?: (channel: Channel) => void;
  onOpenGroupModal?: (channel: Channel) => void;
  onEpgMappingSaved?: (channel: Channel) => void;
}

export function ChannelContextMenuModal({
  visible,
  channel,
  currentGroupId,
  onClose,
  onPlay,
  onOpenGroupModal,
  onEpgMappingSaved,
}: ChannelContextMenuModalProps) {
  const { colors } = useTheme();
  const favorites = useFavoritesStore((s) => s.favorites);
  const toggleFavorite = useFavoritesStore((s) => s.toggleFavorite);
  const removeChannelFromGroup = useCustomGroupStore((s) => s.removeChannelFromGroup);
  const getGroupsForChannel = useCustomGroupStore((s) => s.getGroupsForChannel);
  const pushFocusScope = useTVNavigationStore((s) => s.pushFocusScope);
  const popFocusScope = useTVNavigationStore((s) => s.popFocusScope);
  const topScope = useTVNavigationStore(
    (s) => s.focusScopeStack[s.focusScopeStack.length - 1]
  );

  const [focusedIdx, setFocusedIdx] = useState(0);
  const [epgMappingChannel, setEpgMappingChannel] = useState<Channel | null>(null);
  // Single handoff timer ensures rapid switching between groups and EPG mapping never opens both.
  // Note: preserves existing 100ms tab-blur parity with onOpenGroupModal.
  const handoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (handoffTimerRef.current) {
        clearTimeout(handoffTimerRef.current);
        handoffTimerRef.current = null;
      }
    };
  }, []);

  const isOpen = visible && Boolean(channel);

  useEffect(() => {
    if (isOpen) {
      if (handoffTimerRef.current) {
        clearTimeout(handoffTimerRef.current);
        handoffTimerRef.current = null;
      }
      setEpgMappingChannel(null);
      setFocusedIdx(0);
      pushFocusScope(MODAL_SCOPE_ID);
      return () => {
        popFocusScope(MODAL_SCOPE_ID);
      };
    }
    return undefined;
  }, [isOpen, channel?.id, pushFocusScope, popFocusScope]);

  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const isFavorite = channel ? favorites.includes(channel.id) : false;
  const assignedGroups = channel ? getGroupsForChannel(channel.id) : [];

  const menuActions = useMemo(() => {
    if (!channel) return [];
    const actions: Array<{
      id: string;
      icon: React.ReactNode;
      label: string;
      variant?: "danger" | "primary" | "default";
      onPress: () => void;
    }> = [
      {
        id: "play",
        icon: <Play size={20} color={colors.primary} />,
        label: "Watch Live Stream",
        variant: "primary",
        onPress: () => {
          onClose();
          onPlay?.(channel);
        },
      },
      {
        id: "favorite",
        icon: (
          <Heart
            size={20}
            color={isFavorite ? colors.accent || "#E85D75" : colors.textSecondary}
            fill={isFavorite ? colors.accent || "#E85D75" : "transparent"}
          />
        ),
        label: isFavorite ? "Remove from Favorites" : "Add to Favorites",
        onPress: () => {
          toggleFavorite(channel.id);
          onClose();
        },
      },
      {
        id: "groups",
        icon: <FolderPlus size={20} color={colors.primary} />,
        label:
          assignedGroups.length > 0
            ? `Manage Custom Groups (${assignedGroups.length})`
            : "Add to Custom Group",
        onPress: () => {
          onClose();
          if (onOpenGroupModal) {
            if (handoffTimerRef.current) {
              clearTimeout(handoffTimerRef.current);
            }
            handoffTimerRef.current = setTimeout(() => {
              handoffTimerRef.current = null;
              onOpenGroupModal(channel);
            }, 100);
          }
        },
      },
    ];

    if (currentGroupId) {
      actions.push({
        id: "remove-group",
        icon: <Trash2 size={20} color={colors.error || "#F07178"} />,
        label: "Remove from This Group",
        variant: "danger",
        onPress: () => {
          removeChannelFromGroup(currentGroupId, channel.id);
          onClose();
        },
      });
    }

    const canEditEpg =
      isIptvEpgBuildEnabled() &&
      channel.source !== "jiotv" &&
      !isJioTVChannelId(channel.id);

    if (canEditEpg) {
      actions.push({
        id: "epg-mapping",
        icon: <SlidersHorizontal size={20} color={colors.primary} />,
        label: "Fix TV Guide Match / Time Offset",
        onPress: () => {
          onClose();
          if (handoffTimerRef.current) {
            clearTimeout(handoffTimerRef.current);
          }
          handoffTimerRef.current = setTimeout(() => {
            handoffTimerRef.current = null;
            setEpgMappingChannel(channel);
          }, 100);
        },
      });
    }

    actions.push({
      id: "cancel",
      icon: <X size={20} color={colors.textSecondary} />,
      label: "Cancel",
      onPress: onClose,
    });

    return actions;
  }, [
    channel,
    colors,
    isFavorite,
    assignedGroups.length,
    currentGroupId,
    onClose,
    onPlay,
    onOpenGroupModal,
    toggleFavorite,
    removeChannelFromGroup,
  ]);

  useTVRemoteControl({
    active: isOpen && topScope === MODAL_SCOPE_ID,
    onUp: () => setFocusedIdx((i) => Math.max(0, i - 1)),
    onDown: () => setFocusedIdx((i) => Math.min(menuActions.length - 1, i + 1)),
    onSelect: () => {
      menuActions[focusedIdx]?.onPress();
    },
    onBack: onClose,
  });

  if (!isOpen || !channel) {
    if (!epgMappingChannel) return null;
    return (
      <EpgMappingModal
        visible={true}
        channel={epgMappingChannel}
        onClose={() => setEpgMappingChannel(null)}
        onSaved={onEpgMappingSaved}
      />
    );
  }

  return (
    <>
      <TVModalContainer visible={visible}>
        <View style={styles.overlay}>
          <Pressable
            accessible={false}
            style={StyleSheet.absoluteFill}
            onPress={onClose}
          />
        <View
          accessibilityViewIsModal={true}
          style={[
            styles.dialog,
            { backgroundColor: colors.background || "#101116", borderColor: colors.border },
          ]}
        >
          <View style={styles.header}>
            <View style={[styles.badge, { backgroundColor: "rgba(242, 185, 75, 0.15)" }]}>
              <Text style={[styles.badgeText, { color: colors.primary }]}>🐾 CHANNEL OPTIONS</Text>
            </View>
            <Text
              style={[
                styles.channelTitle,
                { color: colors.text, fontSize: isTV || isLarge ? getFontSize(18) : 17 },
              ]}
              numberOfLines={1}
            >
              {channel.name}
            </Text>
            <Text style={[styles.channelCategory, { color: colors.textSecondary }]}>
              Category: {formatChannelCategories(channel.category, "General")}
              {assignedGroups.length > 0
                ? ` • Groups: ${assignedGroups.map((g) => g.name).join(", ")}`
                : ""}
            </Text>
          </View>

          <View style={styles.menuList}>
            {menuActions.map((action, index) => {
              const textColor =
                action.variant === "danger" ? colors.error || "#F07178" : colors.text;

              if (isTV) {
                return (
                  <TVFocusable
                    key={action.id}
                    isDefault={index === 0}
                    isSpatialFocused={focusedIdx === index}
                    style={[styles.menuItem, { backgroundColor: colors.surface || colors.card }]}
                    focusedStyle={{ borderColor: colors.primary }}
                    onPress={action.onPress}
                  >
                    <View style={styles.menuItemContent}>
                      {action.icon}
                      <Text
                        style={[
                          styles.menuItemText,
                          { color: textColor, fontSize: getFontSize(15) },
                        ]}
                      >
                        {action.label}
                      </Text>
                    </View>
                  </TVFocusable>
                );
              }

              return (
                <Pressable
                  key={action.id}
                  style={({ pressed }) => [
                    styles.menuItem,
                    {
                      backgroundColor: pressed
                        ? "rgba(242, 185, 75, 0.12)"
                        : colors.surface || colors.card,
                    },
                  ]}
                  onPress={action.onPress}
                >
                  <View style={styles.menuItemContent}>
                    {action.icon}
                    <Text
                      style={[
                        styles.menuItemText,
                        { color: textColor, fontSize: isLarge ? 16 : 14 },
                      ]}
                    >
                      {action.label}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
          </View>
        </View>
      </TVModalContainer>
      {epgMappingChannel && (
        <EpgMappingModal
          visible={true}
          channel={epgMappingChannel}
          onClose={() => setEpgMappingChannel(null)}
          onSaved={onEpgMappingSaved}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(16, 17, 22, 0.85)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  dialog: {
    width: "100%",
    maxWidth: 440,
    borderRadius: 16,
    borderWidth: 1.5,
    padding: 18,
    overflow: "hidden",
  },
  header: {
    marginBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255, 255, 255, 0.08)",
    paddingBottom: 10,
  },
  badge: {
    alignSelf: "flex-start",
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 8,
    marginBottom: 6,
  },
  badgeText: {
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  channelTitle: {
    fontWeight: "700",
    marginBottom: 4,
  },
  channelCategory: {
    fontSize: 14,
  },
  menuList: {
    gap: 8,
  },
  menuItem: {
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  menuItemContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  menuItemText: {
    fontWeight: "600",
  },
});
