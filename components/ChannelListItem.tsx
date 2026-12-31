import React, { useCallback } from "react";
import { StyleSheet, View, Text, Pressable, Platform } from "react-native";
import { Image } from "expo-image";
import { useTheme } from "@/context/theme-context";
import { Channel } from "@/types/channel";
import { Heart, Play } from "lucide-react-native";
import { isTVDevice, isGoogleTV, isLargeScreen, getFontSize } from "@/utils/tv-utils";
import { formatChannelCategories } from "@/utils/category-utils";
import { TVFocusable } from "@/components/TVFocusable";

type ChannelListItemProps = {
  channel: Channel;
  onPress: (channelId: string) => void;
  isFavorite?: boolean;
  index?: number;
  isSpatialFocused?: boolean;
};

function ChannelListItemInner({ channel, onPress, isFavorite, index = 0, isSpatialFocused }: ChannelListItemProps) {
  const { colors } = useTheme();
  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const handlePress = useCallback(() => {
    onPress(channel.id);
  }, [onPress, channel.id]);

  // Use TVFocusable for TV devices, regular Pressable for mobile
  if (isTV) {
    return (
      <TVFocusable
        isSpatialFocused={isSpatialFocused}
        style={[
          styles.container, 
          { 
            backgroundColor: colors.card,
            padding: 10,
            marginBottom: 8,
            marginHorizontal: 5,
            flex: 1,
          }
        ]}
        focusedStyle={{ borderColor: colors.primary }}
        onPress={handlePress}
        {...(Platform.OS === "android" && index === 0 ? { nextFocusUp: null } : {})}
      >
        <View style={[styles.logoContainer, { width: 38, height: 38, marginRight: 10 }]}>
          {channel.logo ? (
            <Image
              source={{ uri: channel.logo }}
              style={styles.logo}
              contentFit="contain"
              transition={0}
              cachePolicy="memory-disk"
              allowDownscaling={true}
              recyclingKey={channel.id}
            />
          ) : (
            <View style={[styles.placeholderLogo, { backgroundColor: colors.border }]}>
              <Text style={[styles.placeholderText, { color: colors.text, fontSize: getFontSize(14) }]}>
                {channel.name.substring(0, 2).toUpperCase()}
              </Text>
            </View>
          )}
        </View>
        
        <View style={styles.infoContainer}>
          <Text 
            style={[
              styles.name, 
              { 
                color: colors.text,
                fontSize: getFontSize(14),
                marginBottom: 2,
              }
            ]} 
            numberOfLines={1}
          >
            {channel.name}
          </Text>
          <Text 
            style={[
              styles.category, 
              { 
                color: channel.isOrphanedJioTV ? colors.accent || colors.primary : colors.textSecondary,
                fontSize: getFontSize(14),
              }
            ]}
            numberOfLines={channel.isOrphanedJioTV ? 2 : 1}
          >
            {channel.isOrphanedJioTV
              ? "JioTV unavailable — Sign in via Settings or press Menu to remove"
              : formatChannelCategories(channel.category)}
          </Text>
        </View>
        
        <View style={styles.actions}>
          {isFavorite && (
            <Heart size={16} color={colors.accent || colors.primary} fill={colors.accent || colors.primary} style={[styles.favoriteIcon, { marginRight: 8 }]} />
          )}
          <View style={[styles.playButton, { backgroundColor: colors.primary, width: 30, height: 30, borderRadius: 15 }]}>
            <Play size={14} color={colors.textInverted || "#101116"} fill={colors.textInverted || "#101116"} />
          </View>
        </View>
      </TVFocusable>
    );
  }

  // Mobile or browser version
  return (
    <Pressable
      style={[
        styles.container, 
        { 
          backgroundColor: colors.card,
          padding: isLarge ? 16 : 12
        }
      ]}
      onPress={handlePress}
    >
      <View style={[
        styles.logoContainer, 
        { 
          width: isLarge ? 60 : 50, 
          height: isLarge ? 60 : 50 
        }
      ]}>
        {channel.logo ? (
          <Image
            source={{ uri: channel.logo }}
            style={styles.logo}
            contentFit="contain"
            transition={0}
            cachePolicy="memory-disk"
            allowDownscaling={true}
            recyclingKey={channel.id}
          />
        ) : (
          <View style={[styles.placeholderLogo, { backgroundColor: colors.border }]}>
            <Text style={[
              styles.placeholderText, 
              { 
                color: colors.text,
                fontSize: isLarge ? 22 : 18
              }
            ]}>
              {channel.name.substring(0, 2).toUpperCase()}
            </Text>
          </View>
        )}
      </View>
      
      <View style={styles.infoContainer}>
        <Text style={[
          styles.name, 
          { 
            color: colors.text,
            fontSize: isLarge ? 18 : 16
          }
        ]} numberOfLines={1}>
          {channel.name}
        </Text>
        <Text style={[
          styles.category, 
          { 
            color: channel.isOrphanedJioTV ? colors.accent || colors.primary : colors.textSecondary,
            fontSize: isLarge ? 16 : 14
          }
        ]}>
          {channel.isOrphanedJioTV
            ? "JioTV unavailable — Sign in via Settings"
            : formatChannelCategories(channel.category)}
        </Text>
      </View>
      
      <View style={styles.actions}>
        {isFavorite && (
          <Heart 
            size={isLarge ? 20 : 16} 
            color={colors.primary} 
            fill={colors.primary} 
            style={styles.favoriteIcon} 
          />
        )}
        <View style={[
          styles.playButton, 
          { 
            backgroundColor: colors.primary,
            width: isLarge ? 40 : 32,
            height: isLarge ? 40 : 32
          }
        ]}>
          <Play 
            size={isLarge ? 20 : 16} 
            color={colors.textInverted || "#101116"}
            fill={colors.textInverted || "#101116"}
          />
        </View>
      </View>
    </Pressable>
  );
}

export const ChannelListItem = React.memo(ChannelListItemInner);

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    borderRadius: 12,
    marginBottom: 8,
  },
  logoContainer: {
    width: 50,
    height: 50,
    borderRadius: 8,
    overflow: "hidden",
    marginRight: 12,
  },
  logo: {
    width: "100%",
    height: "100%",
    backgroundColor: "rgba(0,0,0,0.05)",
  },
  placeholderLogo: {
    width: "100%",
    height: "100%",
    justifyContent: "center",
    alignItems: "center",
  },
  placeholderText: {
    fontSize: 18,
    fontWeight: "bold",
  },
  infoContainer: {
    flex: 1,
  },
  name: {
    fontSize: 16,
    fontWeight: "600",
    marginBottom: 4,
  },
  category: {
    fontSize: 14,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
  },
  favoriteIcon: {
    marginRight: 12,
  },
  playButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    justifyContent: "center",
    alignItems: "center",
  },
});