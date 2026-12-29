import React, { useRef, useEffect, useCallback } from "react";
import { StyleSheet, View, Text, FlatList, Dimensions, Platform } from "react-native";
import { useTheme } from "@/context/theme-context";
import { ChannelCard, TV_CARD_WIDTH, TV_CARD_GAP } from "./ChannelCard";
import { Channel } from "@/types/channel";
import { isTVDevice, isLargeScreen, getFontSize, isGoogleTV } from "@/utils/tv-utils";

type CategoryListProps = {
  category: string;
  channels: Channel[];
  onChannelPress: (channelId: string) => void;
  onOptionsPress?: (channel: Channel) => void;
  categoryIndex?: number;
  focusedCol?: number;
  isItemFocused?: (rowIndex: number, colIndex: number) => boolean;
};

function CategoryListInner({
  category,
  channels,
  onChannelPress,
  onOptionsPress,
  categoryIndex = 0,
  focusedCol,
  isItemFocused,
}: CategoryListProps) {
  const { colors } = useTheme();
  const flatListRef = useRef<FlatList<Channel>>(null);
  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const { width, height } = Dimensions.get("window");
  const isLandscape = width > height;

  const itemGap = isTV && isLandscape ? TV_CARD_GAP : 12;
  const itemWidth = isTV && isLandscape ? TV_CARD_WIDTH : isTV || isLarge ? 200 : 140;
  const itemStep = itemWidth + itemGap;

  useEffect(() => {
    if (typeof focusedCol === "number" && focusedCol >= 0 && channels.length > 0 && flatListRef.current) {
      const clampedIndex = Math.min(focusedCol, channels.length - 1);
      try {
        flatListRef.current.scrollToIndex({
          index: clampedIndex,
          viewPosition: 0.25,
          animated: true,
        });
      } catch {
        flatListRef.current.scrollToOffset({
          offset: Math.max(0, clampedIndex * itemStep - 40),
          animated: true,
        });
      }
    }
  }, [focusedCol, channels.length, itemStep]);

  const renderItem = useCallback(
    ({ item, index }: { item: Channel; index: number }) => {
      const itemFocused =
        typeof focusedCol === "number"
          ? focusedCol === index
          : isItemFocused?.(categoryIndex, index);
      return (
        <View style={{ marginRight: index < channels.length - 1 ? itemGap : 0 }}>
          <ChannelCard
            channel={item}
            onPress={onChannelPress}
            onOptionsPress={onOptionsPress}
            index={index}
            rowIndex={categoryIndex}
            isSpatialFocused={itemFocused}
          />
        </View>
      );
    },
    [focusedCol, isItemFocused, categoryIndex, channels.length, itemGap, onChannelPress, onOptionsPress]
  );

  if (channels.length === 0) {
    return null;
  }

  return (
    <View
      style={[
        styles.container,
        isTV && isLandscape && { marginBottom: 10 },
      ]}
    >
      <Text
        style={[
          styles.title,
          {
            color: colors.text,
            fontSize: isTV || isLarge ? getFontSize(18) : 18,
            marginBottom: isTV || isLarge ? 4 : 8,
          },
        ]}
      >
        {category}
      </Text>
      <FlatList
        ref={flatListRef}
        horizontal
        data={channels}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        showsHorizontalScrollIndicator={false}
        initialNumToRender={5}
        maxToRenderPerBatch={5}
        windowSize={3}
        removeClippedSubviews={Platform.OS === "android"}
        getItemLayout={(_data, index) => ({
          length: itemStep,
          offset: itemStep * index,
          index,
        })}
        onScrollToIndexFailed={({ index }) => {
          flatListRef.current?.scrollToOffset({
            offset: Math.max(0, index * itemStep - 40),
            animated: true,
          });
        }}
        contentContainerStyle={styles.listContent}
      />
    </View>
  );
}

export const CategoryList = React.memo(CategoryListInner);

const styles = StyleSheet.create({
  container: {
    marginBottom: 16,
  },
  title: {
    fontSize: 18,
    fontWeight: "bold",
    marginBottom: 6,
    paddingHorizontal: 8,
  },
  listContent: {
    paddingVertical: 6,
    paddingHorizontal: 8,
  },
});
