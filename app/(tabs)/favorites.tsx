import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { StyleSheet, Text, FlatList, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { useTheme } from "@/context/theme-context";
import { usePlaylistStore, getPlaylistIndex } from "@/store/playlist-store";
import { useFavoritesStore } from "@/store/favorites-store";
import { useJioTVStore } from "@/store/jio-tv-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { resolveUnifiedChannelsByIds } from "@/services/unified-channels";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { ChannelListItem } from "@/components/ChannelListItem";
import { Footer } from "@/components/Footer";
import { isTVDevice, isGoogleTV, isLargeScreen, getSpacing } from "@/utils/tv-utils";
import { ResponsiveLayout } from "@/components/ResponsiveLayout";
import { CuteEmptyState } from "@/components/CuteEmptyState";
import { ChannelContextMenuModal } from "@/components/ChannelContextMenuModal";
import { AddToGroupModal } from "@/components/AddToGroupModal";
import { Channel } from "@/types/channel";
import { catalogDb } from "@/services/catalog-db";

export default function FavoritesScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const playlists = usePlaylistStore((s) => s.playlists);
  const favorites = useFavoritesStore((s) => s.favorites);
  const jioChannelById = useJioTVStore((s) => s.channelById);
  const activeZone = useTVNavigationStore((s) => s.activeZone);
  const setActiveZone = useTVNavigationStore((s) => s.setActiveZone);
  const setSidebarIndex = useTVNavigationStore((s) => s.setSidebarIndex);
  const focusScopeStackLength = useTVNavigationStore((s) => s.focusScopeStack.length);
  const isScreenFocused = useIsFocused();

  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const numColumns = isTV ? 3 : isLarge ? 2 : 1;

  const flatListRef = useRef<FlatList<any>>(null);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const [selectedMenuChannel, setSelectedMenuChannel] = useState<Channel | null>(null);
  const [menuModalVisible, setMenuModalVisible] = useState(false);
  const [selectedGroupChannel, setSelectedGroupChannel] = useState<Channel | null>(null);
  const [groupModalVisible, setGroupModalVisible] = useState(false);
  const isAnyModalOpen = menuModalVisible || groupModalVisible;

  const [dbFavoriteChannels, setDbFavoriteChannels] = useState<Channel[]>([]);

  useEffect(() => {
    useFavoritesStore.getState().syncFromDb().catch(console.error);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const iptvIds = favorites.filter((id) => !id.startsWith("jiotv:"));
    if (iptvIds.length === 0) {
      setDbFavoriteChannels([]);
      return;
    }
    catalogDb
      .getChannelsByIds(iptvIds)
      .then((channels) => {
        if (!cancelled) {
          setDbFavoriteChannels(channels);
        }
      })
      .catch(console.error);
    return () => {
      cancelled = true;
    };
  }, [favorites]);

  const safePlaylists = useMemo(() => (Array.isArray(playlists) ? playlists : []), [playlists]);
  const m3uById = useMemo(() => getPlaylistIndex(safePlaylists).channelById, [safePlaylists]);

  const combinedM3uById = useMemo(() => {
    const map = new Map(m3uById);
    for (const ch of dbFavoriteChannels) {
      if (!map.has(ch.id)) {
        map.set(ch.id, ch);
      }
    }
    return map;
  }, [m3uById, dbFavoriteChannels]);

  const favoriteChannels = useMemo(
    () => resolveUnifiedChannelsByIds(favorites, combinedM3uById, jioChannelById),
    [favorites, combinedM3uById, jioChannelById]
  );

  useEffect(() => {
    if (favoriteChannels.length === 0) {
      setFocusedIndex(0);
    } else if (focusedIndex >= favoriteChannels.length) {
      setFocusedIndex(favoriteChannels.length - 1);
    }
  }, [favoriteChannels.length, focusedIndex]);

  const handleChannelPress = useCallback(
    (channelId: string) => {
      const target = favoriteChannels.find((c) => c.id === channelId);
      if (target?.isOrphanedJioTV) {
        router.push("/settings");
        return;
      }
      router.push(`/player?id=${channelId}`);
    },
    [router, favoriteChannels]
  );

  const isNavActive =
    isTV &&
    isScreenFocused &&
    activeZone === "content" &&
    focusScopeStackLength === 0 &&
    !isAnyModalOpen;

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
    onMenu: () => {
      const target = favoriteChannels[focusedIndex];
      if (target) {
        setSelectedMenuChannel(target);
        setMenuModalVisible(true);
      }
    },
  });

  const renderFavoriteItem = useCallback(
    ({ item, index }: { item: Channel; index: number }) => (
      <ChannelListItem
        channel={item}
        onPress={handleChannelPress}
        isFavorite={true}
        index={index}
        isSpatialFocused={isNavActive && focusedIndex === index}
      />
    ),
    [handleChannelPress, isNavActive, focusedIndex]
  );

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={["bottom"]}>
      <ResponsiveLayout>
        {isTV && favoriteChannels.length > 0 && (
          <Text style={[styles.remoteHint, { color: colors.textSecondary }]}>
            OK Play  •  Menu Options  •  ◀ Sidebar
          </Text>
        )}
        <FlatList
          ref={flatListRef}
          data={favoriteChannels}
          keyExtractor={(item) => item.id}
          renderItem={renderFavoriteItem}
          contentContainerStyle={[
            styles.listContent,
            (isTV || isLarge) && { padding: isTV ? 10 : getSpacing(16) },
          ]}
          numColumns={numColumns}
          key={isTV ? "tv-grid" : isLarge ? "grid" : "list"}
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          windowSize={5}
          removeClippedSubviews={false}
          onScrollToIndexFailed={() => {}}
          ListEmptyComponent={
            <CuteEmptyState
              icon="💖"
              title="No favorites saved yet!"
              description={
                isTV
                  ? "Press Menu on any channel card or select the heart in the player to save favorites."
                  : "Tap the heart icon on any channel card or in the player to quickly access your favorite streams."
              }
              actionLabel="Browse Channels"
              onAction={() => router.push("/channels")}
              isActionFocused={isNavActive}
            />
          }
          ListFooterComponent={<Footer />}
        />
      </ResponsiveLayout>

      <ChannelContextMenuModal
        visible={menuModalVisible}
        channel={selectedMenuChannel}
        onClose={() => setMenuModalVisible(false)}
        onPlay={(ch) => handleChannelPress(ch.id)}
        onOpenGroupModal={(ch) => {
          setSelectedGroupChannel(ch);
          setGroupModalVisible(true);
        }}
      />

      <AddToGroupModal
        visible={groupModalVisible}
        channel={selectedGroupChannel}
        onClose={() => setGroupModalVisible(false)}
      />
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
  remoteHint: {
    fontSize: 14,
    fontWeight: "600",
    paddingHorizontal: 16,
    marginBottom: 8,
  },
});
