import React, { useEffect, useState } from "react";
import { StyleSheet, View, Text, Pressable } from "react-native";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { Play, Heart, FolderPlus, ListPlus, Tv2 } from "lucide-react-native";
import { useTheme } from "@/context/theme-context";
import { Channel } from "@/types/channel";
import { TVFocusable } from "@/components/TVFocusable";
import { getFontSize } from "@/utils/tv-utils";
import { formatChannelCategories } from "@/utils/category-utils";

export interface HomeHeroBannerProps {
  channel: Channel | null;
  isFavorite: boolean;
  groupCount: number;
  isBackgroundSyncing?: boolean;
  isTV: boolean;
  isLarge: boolean;
  focusedActionCol?: number;
  epgNowTitle?: string | null;
  epgNowWindow?: string | null;
  onWatch: () => void;
  onToggleFavorite: () => void;
  onOpenGroups: () => void;
  onAddPlaylist: () => void;
}

function HomeHeroBannerInner({
  channel,
  isFavorite,
  groupCount,
  isBackgroundSyncing = false,
  isTV,
  isLarge,
  focusedActionCol,
  epgNowTitle,
  epgNowWindow,
  onWatch,
  onToggleFavorite,
  onOpenGroups,
  onAddPlaylist,
}: HomeHeroBannerProps) {
  const { colors } = useTheme();
  const [logoFailed, setLogoFailed] = useState(false);

  useEffect(() => {
    setLogoFailed(false);
  }, [channel?.logo]);

  const inverted = colors.textInverted || "#101116";
  const surfaceColor = colors.surface || colors.card || "#1A1C24";
  const bgEndColor = colors.backgroundEnd || colors.background || "#101116";
  const logoPlateColor = colors.logoPlate || "#1E212C";
  const elevatedColor = colors.surfaceElevated || "#2C3040";
  const isHeroRowFocused = typeof focusedActionCol === "number";

  if (!channel) {
    return (
      <View
        testID="home-header-empty"
        style={[
          styles.emptyHeader,
          isTV && styles.emptyHeaderTV,
        ]}
      >
        <View style={[styles.brandRow, isTV && styles.brandRowTV]}>
          <View style={[styles.brandBadge, { backgroundColor: "rgba(242, 185, 75, 0.14)" }]}>
            <Text style={[styles.brandBadgeText, { color: colors.primary }]}>🐾 DOGGYTV</Text>
          </View>
          <Text
            style={[
              styles.emptyHeading,
              {
                color: colors.text,
                fontSize: isTV ? getFontSize(22) : isLarge ? getFontSize(26) : 22,
              },
            ]}
            numberOfLines={1}
          >
            Cozy Live Channels
          </Text>
        </View>
        {isTV ? (
          <TVFocusable
            isSpatialFocused={isHeroRowFocused && focusedActionCol === 0}
            style={[styles.primaryBtn, { backgroundColor: colors.primary }]}
            focusedStyle={{ borderColor: colors.text }}
            onPress={onAddPlaylist}
          >
            <ListPlus size={16} color={inverted} />
            <Text style={[styles.btnText, { color: inverted, fontSize: getFontSize(14) }]}>
              Add Playlist
            </Text>
          </TVFocusable>
        ) : (
          <Pressable
            style={[styles.primaryBtn, { backgroundColor: colors.primary }]}
            onPress={onAddPlaylist}
          >
            <ListPlus size={16} color={inverted} />
            <Text style={[styles.btnText, { color: inverted, fontSize: isLarge ? 14 : 13 }]}>
              Add Playlist
            </Text>
          </Pressable>
        )}
      </View>
    );
  }

  const renderAction = (
    col: number,
    label: string,
    icon: React.ReactNode,
    onPress: () => void,
    variant: "primary" | "secondary" = "secondary",
    testID?: string
  ) => {
    const isFocused = isHeroRowFocused && focusedActionCol === col;
    const bgStyle =
      variant === "primary"
        ? { backgroundColor: colors.primary }
        : {
            backgroundColor: elevatedColor,
            borderWidth: 1,
            borderColor: colors.border,
          };
    const textColor = variant === "primary" ? inverted : colors.text;

    if (isTV) {
      return (
        <TVFocusable
          key={testID ?? col}
          testID={testID}
          isSpatialFocused={isFocused}
          style={[styles.heroBtn, bgStyle]}
          focusedStyle={{
            borderColor: variant === "primary" ? colors.text : colors.primary,
          }}
          onPress={onPress}
        >
          {icon}
          <Text style={[styles.btnText, { color: textColor, fontSize: getFontSize(14) }]}>
            {label}
          </Text>
        </TVFocusable>
      );
    }

    return (
      <Pressable
        key={testID ?? col}
        testID={testID}
        style={[styles.heroBtn, bgStyle]}
        onPress={onPress}
      >
        {icon}
        <Text style={[styles.btnText, { color: textColor, fontSize: isLarge ? 14 : 13 }]}>
          {label}
        </Text>
      </Pressable>
    );
  };

  return (
    <LinearGradient
      colors={[surfaceColor, bgEndColor]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[
        styles.heroCard,
        isTV ? styles.heroCardTV : styles.heroCardMobile,
        { borderColor: colors.border },
      ]}
    >
      <View
        style={[
          styles.heroLogoBox,
          isTV && styles.heroLogoBoxTV,
          { backgroundColor: logoPlateColor, borderColor: colors.border },
        ]}
      >
        {channel.logo && !logoFailed ? (
          <Image
            source={{ uri: channel.logo }}
            style={styles.heroLogo}
            contentFit="contain"
            transition={0}
            cachePolicy="memory-disk"
            allowDownscaling={true}
            recyclingKey={channel.id}
            onError={() => setLogoFailed(true)}
          />
        ) : (
          <View style={styles.heroLogoFallback}>
            <Tv2 size={isTV ? 30 : 26} color={colors.primary} />
            <Text style={[styles.heroLogoInitials, { color: colors.text }]}>
              {channel.name.substring(0, 3).toUpperCase()}
            </Text>
          </View>
        )}
      </View>

      <View style={styles.heroBody}>
        <View style={styles.badgeRow}>
          <View style={[styles.brandPill, { backgroundColor: "rgba(242, 185, 75, 0.14)" }]}>
            <Text style={[styles.brandPillText, { color: colors.primary }]}>🐾 DOGGYTV</Text>
          </View>
          {channel.isLive !== false && (
            <View style={[styles.livePill, { backgroundColor: colors.accent || "#E85D75" }]}>
              <Text style={[styles.livePillText, { color: inverted }]}>● LIVE</Text>
            </View>
          )}
          <View style={[styles.metaPill, { backgroundColor: elevatedColor }]}>
            <Text style={[styles.metaPillText, { color: colors.text }]} numberOfLines={1}>
              {formatChannelCategories(channel.category, "Live TV")}
            </Text>
          </View>
          {channel.source === "jiotv" && (
            <View style={[styles.metaPill, { backgroundColor: "rgba(106, 166, 232, 0.2)" }]}>
              <Text style={[styles.metaPillText, { color: colors.info || "#6AA6E8" }]}>
                JioTV
              </Text>
            </View>
          )}
          {isBackgroundSyncing && (
            <View
              testID="home-bg-sync-badge"
              style={[styles.metaPill, { backgroundColor: "rgba(242, 185, 75, 0.16)" }]}
            >
              <Text style={[styles.metaPillText, { color: colors.primary }]}>
                Syncing more...
              </Text>
            </View>
          )}
        </View>

        <Text
          testID="home-hero-title"
          style={[
            styles.heroTitle,
            {
              color: colors.text,
              fontSize: isTV ? getFontSize(22) : isLarge ? getFontSize(24) : 20,
            },
          ]}
          numberOfLines={1}
        >
          {channel.name}
        </Text>

        <Text
          testID={epgNowTitle ? "home-hero-epg-now" : undefined}
          style={[styles.heroSubtitle, { color: colors.textSecondary }]}
          numberOfLines={1}
        >
          {epgNowTitle
            ? `NOW: ${epgNowTitle}${epgNowWindow ? ` • ${epgNowWindow}` : ""}`
            : isTV
              ? isHeroRowFocused
                ? "OK Select • ◀ Sidebar • ▼ Browse Channels"
                : "OK Watch • Menu Options • ◀ Sidebar"
              : "Live broadcast ready to stream"}
        </Text>

        <View style={styles.actionsRow}>
          {renderAction(
            0,
            "Watch Now",
            <Play size={15} color={inverted} fill={inverted} />,
            onWatch,
            "primary",
            "hero-watch-btn"
          )}
          {renderAction(
            1,
            isFavorite ? "Favorited" : "Favorite",
            <Heart
              size={15}
              color={isFavorite ? colors.accent || "#E85D75" : colors.text}
              fill={isFavorite ? colors.accent || "#E85D75" : "none"}
            />,
            onToggleFavorite,
            "secondary",
            "hero-favorite-btn"
          )}
          {renderAction(
            2,
            groupCount > 0 ? `Groups (${groupCount})` : "Groups",
            <FolderPlus size={15} color={groupCount > 0 ? colors.primary : colors.text} />,
            onOpenGroups,
            "secondary",
            "hero-groups-btn"
          )}
          {renderAction(
            3,
            "Add Playlist",
            <ListPlus size={15} color={colors.text} />,
            onAddPlaylist,
            "secondary",
            "hero-add-playlist-btn"
          )}
        </View>
      </View>
    </LinearGradient>
  );
}

export const HomeHeroBanner = React.memo(HomeHeroBannerInner);

const styles = StyleSheet.create({
  emptyHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 14,
    paddingHorizontal: 8,
  },
  emptyHeaderTV: {
    marginBottom: 10,
  },
  brandRow: {
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 4,
    flexShrink: 1,
  },
  brandRowTV: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  brandBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  brandBadgeText: {
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.7,
  },
  emptyHeading: {
    fontWeight: "800",
    letterSpacing: -0.4,
  },
  heroCard: {
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: 8,
    marginBottom: 12,
    overflow: "hidden",
  },
  heroCardTV: {
    padding: 14,
    minHeight: 138,
    gap: 16,
  },
  heroCardMobile: {
    padding: 12,
    gap: 12,
  },
  heroLogoBox: {
    width: 112,
    height: 76,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
    overflow: "hidden",
    padding: 8,
    flexShrink: 0,
  },
  heroLogoBoxTV: {
    width: 148,
    height: 98,
  },
  heroLogo: {
    width: "100%",
    height: "100%",
  },
  heroLogoFallback: {
    justifyContent: "center",
    alignItems: "center",
    gap: 4,
  },
  heroLogoInitials: {
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.6,
  },
  heroBody: {
    flex: 1,
    justifyContent: "center",
    gap: 5,
  },
  badgeRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  brandPill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  brandPillText: {
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.6,
  },
  livePill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  livePillText: {
    fontSize: 14,
    fontWeight: "800",
  },
  metaPill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    maxWidth: 180,
  },
  metaPillText: {
    fontSize: 14,
    fontWeight: "600",
  },
  heroTitle: {
    fontWeight: "800",
    letterSpacing: -0.3,
  },
  heroSubtitle: {
    fontSize: 14,
    fontWeight: "500",
  },
  actionsRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 4,
  },
  heroBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 10,
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 10,
  },
  btnText: {
    fontWeight: "700",
  },
});
