import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { StyleSheet, View, Text, FlatList } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { useTheme } from "@/context/theme-context";
import { usePlaylistStore } from "@/store/playlist-store";
import { useFavoritesStore } from "@/store/favorites-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { ChannelListItem } from "@/components/ChannelListItem";
import { Footer } from "@/components/Footer";
import { isTVDevice, isGoogleTV, isLargeScreen, getSpacing } from "@/utils/tv-utils";
import { ResponsiveLayout } from "@/components/ResponsiveLayout";
import { CuteEmptyState } from "@/components/CuteEmptyState";

export default function FavoritesScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const playlists = usePlaylistStore((s) => s.playlists);
  const favorites = useFavoritesStore((s) => s.favorites);
  const activeZone = useTVNavigationStore((s) => s.activeZone);
  const setActiveZone = useTVNavigationStore((s) => s.setActiveZone);
  const setSidebarIndex = useTVNavigationStore((s) => s.setSidebarIndex);
  const focusScopeStackLength = useTVNavigationStore((s) => s.focusScopeStack.length);
  const isScreenFocused = useIsFocused();

  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const numColumns = isLarge ? 2 : 1;

  const flatListRef = useRef<FlatList<any>>(null);
  const [focusedIndex, setFocusedIndex] = useState(0);

  const safePlaylists = useMemo(() => (Array.isArray(playlists) ? playlists : []), [playlists]);
  const favoriteChannels = useMemo(() => {
    const all = safePlaylists.flatMap((playlist) =>
      Array.isArray(playlist?.channels) ? playlist.channels : []
    );
    return all.filter((channel) => favorites.includes(channel.id));
  }, [safePlaylists, favorites]);

  useEffect(() => {
    if (favoriteChannels.length === 0) {
      setFocusedIndex(0);
    } else if (focusedIndex >= favoriteChannels.length) {
      setFocusedIndex(favoriteChannels.length - 1);
    }
  }, [favoriteChannels.length, focusedIndex]);

  const handleChannelPress = useCallback(
    (channelId: string) => {
      router.push(`/player?id=${channelId}`);
    },
    [router]
  );

  const isNavActive =
    isTV && isScreenFocused && activeZone === "content" && focusScopeStackLength === 0;

  const scrollToRow = (nextIdx: number) => {
    if (!flatListRef.current || favoriteChannels.length === 0) return;
    try {
      const rowIdx = Math.floor(nextIdx / numColumns);
      flatListRef.current.scrollToIndex({
        index: rowIdx,
        animated: true,
        viewPosition: 0.5,
      });
    } catch {
      // Ignore scroll error
    }
  };

  useTVRemoteControl({
    active: isNavActive,
    onUp: () => {
      if (favoriteChannels.length === 0) return;
      const next = focusedIndex - numColumns;
      if (next >= 0) {
        setFocusedIndex(next);
        scrollToRow(next);
      }
    },
    onDown: () => {
      if (favoriteChannels.length === 0) return;
      const next = focusedIndex + numColumns;
      if (next < favoriteChannels.length) {
        setFocusedIndex(next);
        scrollToRow(next);
      } else if (Math.floor(focusedIndex / numColumns) < Math.floor((favoriteChannels.length - 1) / numColumns)) {
        const last = favoriteChannels.length - 1;
        setFocusedIndex(last);
        scrollToRow(last);
      }
    },
    onLeft: () => {
      if (favoriteChannels.length === 0 || focusedIndex % numColumns === 0) {
        setActiveZone("sidebar");
        setSidebarIndex(3); // Favorites tab index
      } else {
        setFocusedIndex(focusedIndex - 1);
      }
    },
    onRight: () => {
      if (
        favoriteChannels.length > 0 &&
        focusedIndex % numColumns < numColumns - 1 &&
        focusedIndex + 1 < favoriteChannels.length
      ) {
        setFocusedIndex(focusedIndex + 1);
      }
    },
    onSelect: () => {
      if (favoriteChannels.length === 0) {
        router.push("/channels");
      } else if (favoriteChannels[focusedIndex]) {
        handleChannelPress(favoriteChannels[focusedIndex].id);
      }
    },
  });

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={["bottom"]}>
      <ResponsiveLayout>
        <FlatList
          ref={flatListRef}
          data={favoriteChannels}
          keyExtractor={(item) => item.id}
          renderItem={({ item, index }) => (
            <ChannelListItem
              channel={item}
              onPress={() => handleChannelPress(item.id)}
              isFavorite={true}
              index={index}
              isSpatialFocused={isNavActive && focusedIndex === index}
            />
          )}
          contentContainerStyle={[
            styles.listContent,
            (isTV || isLarge) && { padding: getSpacing(16) },
          ]}
          numColumns={numColumns}
          key={isLarge ? "grid" : "list"}
          onScrollToIndexFailed={() => {}}
          ListEmptyComponent={
            <CuteEmptyState
              icon="💖"
              title="No favorites saved yet!"
              description="Tap the heart icon on any channel card or in the player to quickly access your favorite streams."
              actionLabel="Browse Channels"
              onAction={() => router.push("/channels")}
              isActionFocused={isNavActive}
            />
          }
          ListFooterComponent={<Footer />}
        />
      </ResponsiveLayout>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  listContent: {
    padding: 16,
    flexGrow: 1,
  },
});
