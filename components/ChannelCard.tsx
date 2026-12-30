import React, { useCallback, useEffect, useState } from "react";
import { StyleSheet, View, Text, Pressable, Dimensions } from "react-native";
import { Image } from "expo-image";
import { useTheme } from "@/context/theme-context";
import { Channel } from "@/types/channel";
import { useFavoritesStore, getFavoriteSet } from "@/store/favorites-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { Heart, MoreVertical, Folder } from "lucide-react-native";
import { isTVDevice, isLargeScreen, getFontSize, isGoogleTV } from "@/utils/tv-utils";
import { formatChannelCategories } from "@/utils/category-utils";
import { TVFocusable } from "@/components/TVFocusable";
import { useCustomGroupStore, getGroupCountMap } from "@/store/custom-group-store";

export const TV_CARD_WIDTH = 172;
export const TV_CARD_GAP = 12;

type ChannelCardProps = {
  channel: Channel;
  onPress: (channelId: string) => void;
  onOptionsPress?: (channel: Channel) => void;
  index?: number;
  rowIndex?: number;
  isDefault?: boolean;
  isSpatialFocused?: boolean;
};

const ChannelCardInner = React.forwardRef<any, ChannelCardProps>(
  (
    {
      channel,
      onPress,
      onOptionsPress,
      isDefault = false,
      isSpatialFocused,
    }: ChannelCardProps,
    ref
  ) => {
    const { colors } = useTheme();
    const isFavorite = useFavoritesStore((s) =>
      Array.isArray(s?.favorites) ? getFavoriteSet(s.favorites).has(channel.id) : false
    );
    const assignedGroupCount = useCustomGroupStore((s) =>
      Array.isArray(s?.groups) ? getGroupCountMap(s.groups)[channel.id] ?? 0 : 0
    );
    const setLastFocusedCardKey = useTVNavigationStore((s) => s.setLastFocusedCardKey);
    const [logoFailed, setLogoFailed] = useState(false);

    useEffect(() => {
      setLogoFailed(false);
    }, [channel.logo]);

    const isTV = isTVDevice() || isGoogleTV();
    const isLarge = isLargeScreen();
    const { width, height } = Dimensions.get("window");
    const isLandscape = width > height;

    let cardWidth = isTV || isLarge ? 200 : 140;
    if (isTV && isLandscape) {
      cardWidth = TV_CARD_WIDTH;
    }

    const handlePress = useCallback(() => {
      onPress(channel.id);
    }, [onPress, channel.id]);

    const handleCardFocus = () => {
      if (isTV) {
        setLastFocusedCardKey(channel.id);
      }
    };

    const handleOptions = (e?: any) => {
      if (e && e.stopPropagation) {
        e.stopPropagation();
      }
      if (onOptionsPress) {
        onOptionsPress(channel);
      }
    };

    const logoPlateColor = colors.logoPlate || "#1E212C";
    const imageCachePolicy = isTV ? "disk" : "memory-disk";
    const showLiveDot = channel.isLive !== false;

    if (isTV) {
      return (
        <TVFocusable
          ref={ref}
          isDefault={isDefault}
          isSpatialFocused={isSpatialFocused}
          onFocus={handleCardFocus}
          style={[
            styles.tvContainer,
            {
              backgroundColor: colors.card,
              width: cardWidth,
            },
          ]}
          focusedStyle={{ borderColor: colors.primary }}
          onPress={handlePress}
        >
          <View
            style={[
              styles.imageContainer,
              { height: Math.round(cardWidth * 0.5625), backgroundColor: logoPlateColor },
            ]}
          >
            {channel.logo && !logoFailed ? (
              <Image
                source={{ uri: channel.logo }}
                style={styles.logo}
                contentFit="contain"
                transition={0}
                cachePolicy={imageCachePolicy}
                allowDownscaling={true}
                recyclingKey={channel.id}
                onError={() => setLogoFailed(true)}
              />
            ) : (
              <View
                style={[
                  styles.placeholderLogo,
                  { backgroundColor: "rgba(242, 185, 75, 0.12)" },
                ]}
              >
                <Text style={styles.placeholderIcon}>🐾</Text>
                <Text
                  style={[
                    styles.placeholderText,
                    { color: colors.text, fontSize: getFontSize(14) },
                  ]}
                >
                  {channel.name.substring(0, 3).toUpperCase()}
                </Text>
              </View>
            )}
            {showLiveDot && (
              <View
                style={[
                  styles.liveDotBadge,
                  { backgroundColor: "rgba(16, 17, 22, 0.88)" },
                ]}
              >
                <View
                  style={[
                    styles.liveDot,
                    { backgroundColor: colors.accent || "#E85D75" },
                  ]}
                />
              </View>
            )}
            {assignedGroupCount > 0 && (
              <View
                style={[
                  styles.groupBadge,
                  { backgroundColor: "rgba(16, 17, 22, 0.92)" },
                ]}
              >
                <Folder size={11} color={colors.primary || "#F2B94B"} />
                <Text style={[styles.groupBadgeText, { color: colors.primary || "#F2B94B" }]}>
                  {assignedGroupCount}
                </Text>
              </View>
            )}
            {isFavorite && (
              <View
                style={[
                  styles.favoriteIcon,
                  { backgroundColor: colors.accent || "#E85D75" },
                ]}
              >
                <Heart
                  size={13}
                  color={colors.textInverted || "#101116"}
                  fill={colors.textInverted || "#101116"}
                />
              </View>
            )}
            {onOptionsPress && (
              <View style={styles.optionsButton}>
                <MoreVertical size={15} color="#F2EFE9" strokeWidth={2.2} />
              </View>
            )}
          </View>
          <Text
            style={[
              styles.name,
              {
                color: colors.text,
                fontSize: getFontSize(14),
              },
            ]}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            {channel.name}
          </Text>
          <Text
            style={[
              styles.category,
              {
                color: colors.textSecondary,
                fontSize: getFontSize(12),
              },
            ]}
            numberOfLines={1}
          >
            {formatChannelCategories(channel.category)}
          </Text>
        </TVFocusable>
      );
    }

    // Mobile or narrow web version
    return (
      <Pressable
        ref={ref}
        style={[
          styles.container,
          {
            backgroundColor: colors.card,
            width: isLarge ? 180 : 140,
          },
        ]}
        onPress={handlePress}
        onLongPress={onOptionsPress ? () => onOptionsPress(channel) : undefined}
      >
        <View
          style={[
            styles.imageContainer,
            { height: (isLarge ? 180 : 140) * 0.5625, backgroundColor: logoPlateColor },
          ]}
        >
          {channel.logo && !logoFailed ? (
            <Image
              source={{ uri: channel.logo }}
              style={styles.logo}
              contentFit="contain"
              transition={0}
              cachePolicy={imageCachePolicy}
              allowDownscaling={true}
              recyclingKey={channel.id}
              onError={() => setLogoFailed(true)}
            />
          ) : (
            <View
              style={[
                styles.placeholderLogo,
                { backgroundColor: "rgba(242, 185, 75, 0.12)" },
              ]}
            >
              <Text style={styles.placeholderIcon}>🐾</Text>
              <Text
                style={[
                  styles.placeholderText,
                  {
                    color: colors.text,
                    fontSize: isLarge ? 20 : 16,
                  },
                ]}
              >
                {channel.name.substring(0, 3).toUpperCase()}
              </Text>
            </View>
          )}
          {showLiveDot && (
            <View
              style={[
                styles.liveDotBadge,
                { backgroundColor: "rgba(16, 17, 22, 0.88)" },
              ]}
            >
              <View
                style={[
                  styles.liveDot,
                  { backgroundColor: colors.accent || "#E85D75" },
                ]}
              />
            </View>
          )}
          {assignedGroupCount > 0 && (
            <View
              style={[
                styles.groupBadge,
                { backgroundColor: "rgba(16, 17, 22, 0.92)" },
              ]}
            >
              <Folder size={11} color={colors.primary || "#F2B94B"} />
              <Text style={[styles.groupBadgeText, { color: colors.primary || "#F2B94B" }]}>
                {assignedGroupCount}
              </Text>
            </View>
          )}
          {isFavorite && (
            <View
              style={[
                styles.favoriteIcon,
                { backgroundColor: colors.accent || "#E85D75" },
              ]}
            >
              <Heart
                size={isLarge ? 14 : 12}
                color={colors.textInverted || "#101116"}
                fill={colors.textInverted || "#101116"}
              />
            </View>
          )}
          {onOptionsPress && (
            <Pressable
              style={styles.optionsButton}
              onPress={handleOptions}
              hitSlop={8}
            >
              <MoreVertical size={16} color="#F2EFE9" strokeWidth={2.2} />
            </Pressable>
          )}
        </View>
        <Text
          style={[
            styles.name,
            {
              color: colors.text,
              fontSize: isLarge ? 16 : 14,
            },
          ]}
          numberOfLines={2}
          ellipsizeMode="tail"
        >
          {channel.name}
        </Text>
        <Text
          style={[
            styles.category,
            {
              color: colors.textSecondary,
              fontSize: isLarge ? 14 : 12,
            },
          ]}
          numberOfLines={1}
        >
          {formatChannelCategories(channel.category)}
        </Text>
      </Pressable>
    );
  }
);

ChannelCardInner.displayName = "ChannelCard";

export const ChannelCard = React.memo(ChannelCardInner);

const styles = StyleSheet.create({
  container: {
    borderRadius: 14,
    overflow: "hidden",
  },
  tvContainer: {
    borderRadius: 14,
    overflow: "visible",
    padding: 0,
  },
  imageContainer: {
    justifyContent: "center",
    alignItems: "center",
    position: "relative",
    borderTopLeftRadius: 12,
    borderTopRightRadius: 12,
    overflow: "hidden",
  },
  logo: {
    width: "100%",
    height: "100%",
    backgroundColor: "rgba(0,0,0,0.1)",
  },
  placeholderLogo: {
    width: "100%",
    height: "100%",
    justifyContent: "center",
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
  },
  placeholderIcon: {
    fontSize: 18,
  },
  placeholderText: {
    fontSize: 16,
    fontWeight: "bold",
    letterSpacing: 0.5,
  },
  favoriteIcon: {
    position: "absolute",
    top: 6,
    right: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    justifyContent: "center",
    alignItems: "center",
    zIndex: 2,
  },
  liveDotBadge: {
    position: "absolute",
    bottom: 6,
    right: 6,
    width: 14,
    height: 14,
    borderRadius: 7,
    justifyContent: "center",
    alignItems: "center",
    zIndex: 2,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  optionsButton: {
    position: "absolute",
    top: 6,
    left: 6,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: "rgba(18, 19, 28, 0.9)",
    borderWidth: 1,
    borderColor: "rgba(230, 226, 220, 0.4)",
    justifyContent: "center",
    alignItems: "center",
    zIndex: 2,
  },
  groupBadge: {
    position: "absolute",
    bottom: 6,
    left: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    zIndex: 2,
  },
  groupBadgeText: {
    fontSize: 14,
    fontWeight: "700",
  },
  name: {
    fontSize: 14,
    fontWeight: "600",
    marginTop: 6,
    paddingHorizontal: 8,
  },
  category: {
    fontSize: 14,
    marginTop: 1,
    marginBottom: 7,
    paddingHorizontal: 8,
  },
});
