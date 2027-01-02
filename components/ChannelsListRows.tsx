import React, { memo, useCallback, useMemo } from "react";
import { GestureResponderEvent, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { MoreVertical, Play, Tv2 } from "lucide-react-native";
import type { Channel } from "@/types/channel";
import { formatChannelCategories } from "@/utils/category-utils";

export interface FilterRowItem {
  id: string | null;
  type: "all" | "group" | "category" | "language";
  label: string;
  icon?: string;
  count?: number;
}

export interface ListScrollTargetParams {
  index: number;
  itemHeight: number;
  listPaddingTop: number;
  viewportHeight: number;
  currentOffset: number;
  totalItems: number;
  isRapidRepeat: boolean;
  lookaheadRows?: number;
}

export interface ListScrollTarget {
  shouldScroll: boolean;
  offset: number;
  animated: boolean;
}

export function computeListScrollTarget({
  index,
  itemHeight,
  listPaddingTop,
  viewportHeight,
  currentOffset,
  totalItems,
  isRapidRepeat,
  lookaheadRows = 1,
}: ListScrollTargetParams): ListScrollTarget {
  const safeIndex = Math.max(0, index);
  const itemTop = listPaddingTop + safeIndex * itemHeight;
  const itemBottom = itemTop + itemHeight;

  if (viewportHeight <= 0) {
    if (safeIndex === 0 && currentOffset === 0) {
      return { shouldScroll: false, offset: 0, animated: false };
    }
    return {
      shouldScroll: true,
      offset: Math.max(0, itemTop - itemHeight * 2),
      animated: !isRapidRepeat,
    };
  }

  const margin = Math.min(
    lookaheadRows * itemHeight,
    Math.max(0, (viewportHeight - itemHeight) / 2)
  );
  const visibleTop = currentOffset + margin;
  const visibleBottom = currentOffset + viewportHeight - margin;
  const maxOffset = Math.max(
    0,
    listPaddingTop * 2 + totalItems * itemHeight - viewportHeight
  );

  if (itemTop >= visibleTop && itemBottom <= visibleBottom) {
    return { shouldScroll: false, offset: currentOffset, animated: false };
  }

  let nextOffset: number;
  if (itemBottom > visibleBottom) {
    nextOffset = Math.min(
      maxOffset,
      Math.max(0, itemBottom + margin - viewportHeight)
    );
  } else {
    nextOffset = Math.max(0, itemTop - margin);
  }

  const shouldScroll = Math.abs(nextOffset - currentOffset) >= 1;
  return {
    shouldScroll,
    offset: nextOffset,
    animated: shouldScroll ? !isRapidRepeat : false,
  };
}

export interface ChannelCategoryRowProps {
  item: FilterRowItem;
  index: number;
  label: string;
  isSelected: boolean;
  isSpatialFocused: boolean;
  primaryColor: string;
  textColor: string;
  height: number;
  onSelectItem: (item: FilterRowItem, index: number) => void;
  testID?: string;
  isLanguagePill?: boolean;
}

export const ChannelCategoryRow = memo(
  function ChannelCategoryRow({
    item,
    index,
    label,
    isSelected,
    isSpatialFocused,
    primaryColor,
    textColor,
    height,
    onSelectItem,
    testID,
    isLanguagePill = false,
  }: ChannelCategoryRowProps) {
    const handlePress = useCallback(() => {
      onSelectItem(item, index);
    }, [item, index, onSelectItem]);

    return (
      <Pressable
        testID={testID}
        focusable
        accessible
        accessibilityRole="button"
        accessibilityState={{ selected: isSpatialFocused }}
        onPress={handlePress}
        style={[
          styles.categoryItem,
          { height },
          isLanguagePill && styles.langPill,
          isSelected && styles.selectedCategoryBg,
          isSpatialFocused && { borderColor: primaryColor },
        ]}
      >
        <Text
          style={[
            styles.categoryItemText,
            {
              color: isLanguagePill || isSelected ? primaryColor : textColor,
              fontWeight: isLanguagePill || isSelected ? "700" : "500",
            },
          ]}
          numberOfLines={1}
        >
          {label}
        </Text>
      </Pressable>
    );
  },
  (prev, next) =>
    prev.label === next.label &&
    prev.index === next.index &&
    prev.isSelected === next.isSelected &&
    prev.isSpatialFocused === next.isSpatialFocused &&
    prev.primaryColor === next.primaryColor &&
    prev.textColor === next.textColor &&
    prev.height === next.height &&
    prev.testID === next.testID &&
    prev.isLanguagePill === next.isLanguagePill &&
    prev.item.id === next.item.id &&
    prev.item.type === next.item.type &&
    prev.onSelectItem === next.onSelectItem
);

export interface TivimateChannelRowProps {
  item: Channel;
  index: number;
  height: number;
  isFocused: boolean;
  isSpatialFocused: boolean;
  primaryColor: string;
  textColor: string;
  textSecondaryColor: string;
  showWebOptions: boolean;
  epgNowTitle?: string;
  onFocusChannel: (item: Channel, index: number) => void;
  onPressChannel: (id: string) => void;
  onOpenMenu?: (item: Channel) => void;
}

export const TivimateChannelRow = memo(
  function TivimateChannelRow({
    item,
    index,
    height,
    isFocused,
    isSpatialFocused,
    primaryColor,
    textColor,
    textSecondaryColor,
    showWebOptions,
    epgNowTitle,
    onFocusChannel,
    onPressChannel,
    onOpenMenu,
  }: TivimateChannelRowProps) {
    const imageSource = useMemo(
      () => (item.logo ? { uri: item.logo } : undefined),
      [item.logo]
    );
    const categoryLabel = useMemo(
      () => formatChannelCategories(item.category, "Live Broadcast"),
      [item.category]
    );

    const handleFocus = useCallback(() => {
      onFocusChannel(item, index);
    }, [item, index, onFocusChannel]);

    const handlePress = useCallback(() => {
      onPressChannel(item.id);
    }, [item.id, onPressChannel]);

    const handleMenuPress = useCallback(
      (e: GestureResponderEvent) => {
        e?.stopPropagation?.();
        onOpenMenu?.(item);
      },
      [item, onOpenMenu]
    );

    return (
      <Pressable
        focusable
        accessible
        accessibilityRole="button"
        accessibilityState={{ selected: isSpatialFocused }}
        onFocus={handleFocus}
        onPress={handlePress}
        style={[
          styles.tivimateChannelItem,
          { height },
          isFocused && styles.focusedChannelBg,
          isSpatialFocused && { borderColor: primaryColor },
        ]}
      >
        <View style={styles.channelRow}>
          {imageSource ? (
            <Image
              source={imageSource}
              style={styles.channelLogo}
              contentFit="contain"
              transition={0}
              cachePolicy="memory-disk"
              allowDownscaling={true}
              recyclingKey={item.id}
            />
          ) : (
            <View style={styles.channelLogoPlaceholder}>
              <Tv2 size={18} color={textColor} />
            </View>
          )}
          <View style={styles.channelInfoText}>
            <Text style={[styles.channelName, { color: textColor }]} numberOfLines={1}>
              {item.name}
            </Text>
            <Text
              style={[styles.epgShortText, { color: textSecondaryColor }]}
              numberOfLines={1}
            >
              {epgNowTitle || categoryLabel}
            </Text>
          </View>
          {showWebOptions && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Options for ${item.name}`}
              style={styles.channelItemOptions}
              onPress={handleMenuPress}
              hitSlop={8}
            >
              <MoreVertical size={18} color={textSecondaryColor} />
            </Pressable>
          )}
          {isFocused ? (
            <Play
              size={16}
              color={primaryColor}
              style={styles.playIcon}
            />
          ) : null}
        </View>
      </Pressable>
    );
  },
  (prev, next) =>
    prev.item.id === next.item.id &&
    prev.item.name === next.item.name &&
    prev.item.logo === next.item.logo &&
    prev.item.category === next.item.category &&
    prev.index === next.index &&
    prev.height === next.height &&
    prev.isFocused === next.isFocused &&
    prev.isSpatialFocused === next.isSpatialFocused &&
    prev.primaryColor === next.primaryColor &&
    prev.textColor === next.textColor &&
    prev.textSecondaryColor === next.textSecondaryColor &&
    prev.showWebOptions === next.showWebOptions &&
    prev.epgNowTitle === next.epgNowTitle &&
    prev.onFocusChannel === next.onFocusChannel &&
    prev.onPressChannel === next.onPressChannel &&
    prev.onOpenMenu === next.onOpenMenu
);

export interface JioChannelRowProps {
  item: Channel;
  index: number;
  height: number;
  isFocused: boolean;
  isSpatialFocused: boolean;
  primaryColor: string;
  textColor: string;
  textSecondaryColor: string;
  epgNowTitle?: string;
  onFocusChannel: (index: number) => void;
  onPressChannel: (id: string) => void;
}

export const JioChannelRow = memo(
  function JioChannelRow({
    item,
    index,
    height,
    isFocused,
    isSpatialFocused,
    primaryColor,
    textColor,
    textSecondaryColor,
    epgNowTitle,
    onFocusChannel,
    onPressChannel,
  }: JioChannelRowProps) {
    const imageSource = useMemo(
      () => (item.logo ? { uri: item.logo } : undefined),
      [item.logo]
    );
    const metaLabel = useMemo(
      () => [item.category, item.language].filter(Boolean).join(" • ") || "Live TV",
      [item.category, item.language]
    );
    const combinedLabel = useMemo(
      () =>
        [
          item.channelNumber ? `Channel ${item.channelNumber}` : "",
          item.name,
          item.category ?? "",
          item.language ?? "",
        ]
          .filter(Boolean)
          .join(", "),
      [item.channelNumber, item.name, item.category, item.language]
    );

    const handleFocus = useCallback(() => {
      onFocusChannel(index);
    }, [index, onFocusChannel]);

    const handlePress = useCallback(() => {
      onPressChannel(item.id);
    }, [item.id, onPressChannel]);

    return (
      <Pressable
        focusable
        accessible
        accessibilityRole="button"
        accessibilityLabel={combinedLabel}
        accessibilityState={{ selected: isSpatialFocused }}
        onFocus={handleFocus}
        onPress={handlePress}
        style={[
          styles.jioChannelItem,
          { height },
          isFocused && styles.focusedJioChannelBg,
          isSpatialFocused && { borderColor: primaryColor },
        ]}
      >
        <View style={styles.channelRow}>
          <Text style={[styles.jioChannelNum, { color: textSecondaryColor }]}>
            {item.channelNumber ?? index + 1}
          </Text>
          {imageSource ? (
            <Image
              source={imageSource}
              style={styles.jioChannelLogo}
              contentFit="contain"
              transition={0}
              cachePolicy="memory-disk"
              recyclingKey={item.id}
              allowDownscaling={true}
            />
          ) : (
            <View style={styles.jioChannelLogoPlaceholder}>
              <Tv2 size={18} color={textSecondaryColor} />
            </View>
          )}
          <View style={styles.channelInfoText}>
            <Text style={[styles.channelName, { color: textColor }]} numberOfLines={1}>
              {item.name}
            </Text>
            <Text
              style={[styles.epgShortText, { color: textSecondaryColor }]}
              numberOfLines={1}
            >
              {epgNowTitle || metaLabel}
            </Text>
          </View>
          {isFocused ? (
            <Play
              size={16}
              color={primaryColor}
              style={styles.playIcon}
            />
          ) : null}
        </View>
      </Pressable>
    );
  },
  (prev, next) =>
    prev.item.id === next.item.id &&
    prev.item.name === next.item.name &&
    prev.item.logo === next.item.logo &&
    prev.item.category === next.item.category &&
    prev.item.language === next.item.language &&
    prev.item.channelNumber === next.item.channelNumber &&
    prev.index === next.index &&
    prev.height === next.height &&
    prev.isFocused === next.isFocused &&
    prev.isSpatialFocused === next.isSpatialFocused &&
    prev.primaryColor === next.primaryColor &&
    prev.textColor === next.textColor &&
    prev.textSecondaryColor === next.textSecondaryColor &&
    prev.epgNowTitle === next.epgNowTitle &&
    prev.onFocusChannel === next.onFocusChannel &&
    prev.onPressChannel === next.onPressChannel
);

const webNoOutline =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0 } as any)
    : undefined;

const styles = StyleSheet.create({
  categoryItem: {
    justifyContent: "center",
    paddingHorizontal: 10,
    marginVertical: 2,
    borderRadius: 10,
    borderWidth: 2.5,
    borderColor: "transparent",
    ...webNoOutline,
  },
  langPill: {
    borderColor: "rgba(242, 185, 75, 0.35)",
    backgroundColor: "rgba(242, 185, 75, 0.08)",
    marginBottom: 6,
  },
  selectedCategoryBg: {
    backgroundColor: "rgba(242, 185, 75, 0.16)",
  },
  categoryItemText: {
    fontSize: 14,
    fontWeight: "500",
  },
  tivimateChannelItem: {
    paddingHorizontal: 10,
    marginVertical: 2,
    justifyContent: "center",
    borderRadius: 10,
    borderWidth: 2.5,
    borderColor: "transparent",
    ...webNoOutline,
  },
  focusedChannelBg: {
    backgroundColor: "rgba(242, 185, 75, 0.1)",
  },
  focusedJioChannelBg: {
    backgroundColor: "rgba(242, 185, 75, 0.12)",
  },
  channelRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  channelLogo: {
    width: 36,
    height: 28,
    marginRight: 10,
    borderRadius: 4,
    backgroundColor: "rgba(0,0,0,0.2)",
  },
  channelLogoPlaceholder: {
    width: 36,
    height: 28,
    marginRight: 10,
    borderRadius: 4,
    backgroundColor: "rgba(255,255,255,0.05)",
    justifyContent: "center",
    alignItems: "center",
  },
  channelInfoText: {
    flex: 1,
  },
  channelName: {
    fontSize: 14,
    fontWeight: "bold",
  },
  epgShortText: {
    fontSize: 14,
    marginTop: 1,
  },
  channelItemOptions: {
    padding: 8,
    marginRight: 4,
  },
  playIcon: {
    marginLeft: 8,
  },
  jioChannelItem: {
    paddingHorizontal: 4,
    paddingVertical: 3,
    marginVertical: 2,
    justifyContent: "center",
    borderRadius: 10,
    borderWidth: 2.5,
    borderColor: "transparent",
    ...webNoOutline,
  },
  jioChannelNum: {
    width: 38,
    fontSize: 14,
    fontWeight: "600",
    textAlign: "right",
    marginRight: 8,
  },
  jioChannelLogo: {
    width: 40,
    height: 30,
    marginRight: 10,
    borderRadius: 4,
    backgroundColor: "rgba(0,0,0,0.2)",
  },
  jioChannelLogoPlaceholder: {
    width: 40,
    height: 30,
    marginRight: 10,
    borderRadius: 4,
    backgroundColor: "rgba(255,255,255,0.05)",
    justifyContent: "center",
    alignItems: "center",
  },
});
