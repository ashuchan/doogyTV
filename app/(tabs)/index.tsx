import React, { useEffect, useCallback, useState, useRef, useMemo } from "react";
import {
  StyleSheet,
  View,
  Text,
  FlatList,
  Pressable,
  RefreshControl,
  Dimensions,
  Platform,
} from "react-native";
import { useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { useTheme } from "@/context/theme-context";
import {
  usePlaylistStore,
  DEFAULT_DEMO_PLAYLIST,
  getPlaylistIndex,
} from "@/store/playlist-store";
import { useRecentlyWatchedStore } from "@/store/recently-watched-store";
import { useCustomGroupStore, getGroupCountMap } from "@/store/custom-group-store";
import { useFavoritesStore, getFavoriteSet } from "@/store/favorites-store";
import { useJioTVStore } from "@/store/jio-tv-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useEpgStore } from "@/store/epg-store";
import { resolveUnifiedChannelsByIds } from "@/services/unified-channels";
import { catalogDb } from "@/services/catalog-db";
import { formatEpgTime, isIptvEpgBuildEnabled } from "@/services/epg-service";
import { CategoryList } from "@/components/CategoryList";
import { ChannelCard, TV_CARD_WIDTH, TV_CARD_GAP } from "@/components/ChannelCard";
import { HomeHeroBanner } from "@/components/HomeHeroBanner";
import { PlaylistStatus } from "@/components/PlaylistStatus";
import { Footer } from "@/components/Footer";
import {
  isTVDevice,
  isLargeScreen,
  getFontSize,
  getSpacing,
  isGoogleTV,
  TV_SAFE_MARGIN_X,
  TV_SAFE_MARGIN_Y,
  TV_SIDEBAR_COLLAPSED_WIDTH,
} from "@/utils/tv-utils";
import { TVFocusable } from "@/components/TVFocusable";
import { CuteEmptyState } from "@/components/CuteEmptyState";
import { CuteLoadingIndicator } from "@/components/CuteLoadingIndicator";
import { ChannelContextMenuModal } from "@/components/ChannelContextMenuModal";
import { AddToGroupModal } from "@/components/AddToGroupModal";
import { AddPlaylistModal } from "@/components/AddPlaylistModal";
import { useSpatialNavigation, SpatialGridRow } from "@/hooks/useSpatialNavigation";
import { Channel } from "@/types/channel";
import { parseChannelCategories } from "@/utils/category-utils";

const GROUP_CARD_WIDTH = 152;
const GROUP_CARD_GAP = 12;
const MAX_GENRE_PILLS = 8;

type HomeShelf =
  | { key: string; type: "continue"; rowIdx: number; channels: Channel[] }
  | { key: string; type: "groups"; rowIdx: number }
  | { key: string; type: "featured"; rowIdx: number; channels: Channel[] }
  | { key: string; type: "genres"; rowIdx: number; genres: string[] }
  | { key: string; type: "category"; rowIdx: number; category: string; channels: Channel[] };

function getPrimaryGenre(category?: string): string {
  return parseChannelCategories(category)[0] ?? "";
}

export function curateFeaturedChannels(allChannels: Channel[], limit: number): Channel[] {
  if (allChannels.length <= limit) return allChannels;
  const withLogo = allChannels.filter((c) => Boolean(c.logo));
  const pool = withLogo.length >= limit ? withLogo : allChannels;
  const picked: Channel[] = [];
  const pickedIds = new Set<string>();
  const seenGenres = new Set<string>();

  // Pass 1: maximize genre diversity
  for (const ch of pool) {
    if (picked.length >= limit) break;
    const genre = getPrimaryGenre(ch.category) || ch.category;
    if (genre && !seenGenres.has(genre)) {
      seenGenres.add(genre);
      picked.push(ch);
      pickedIds.add(ch.id);
    }
  }
  // Pass 2: fill remaining slots
  for (const ch of pool) {
    if (picked.length >= limit) break;
    if (!pickedIds.has(ch.id)) {
      picked.push(ch);
      pickedIds.add(ch.id);
    }
  }
  return picked;
}

export default function HomeScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const playlists = usePlaylistStore((s) => s.playlists);
  const fetchPlaylists = usePlaylistStore((s) => s.fetchPlaylists);
  const loading = usePlaylistStore((s) => s.loading);
  const isBackgroundSyncing = usePlaylistStore((s) => s.isBackgroundSyncing);
  const error = usePlaylistStore((s) => s.error);
  const diskCacheHydrated = usePlaylistStore((s) => s.diskCacheHydrated);
  const storeCategories = usePlaylistStore((s) => s.categories);
  const recentlyWatched = useRecentlyWatchedStore((s) => s.recentlyWatched);
  const recentItems = useRecentlyWatchedStore((s) => s.recentItems);
  const favorites = useFavoritesStore((s) => s.favorites);
  const toggleFavorite = useFavoritesStore((s) => s.toggleFavorite);
  const jioChannelById = useJioTVStore((s) => s.channelById);
  const groups = useCustomGroupStore((s) => s.groups);
  const setSelectedGroupId = useCustomGroupStore((s) => s.setSelectedGroupId);
  const activeZone = useTVNavigationStore((s) => s.activeZone);
  const setActiveZone = useTVNavigationStore((s) => s.setActiveZone);
  const setSidebarIndex = useTVNavigationStore((s) => s.setSidebarIndex);
  const initialHomeFocus = useMemo(() => useTVNavigationStore.getState().screenFocusMemory.home, []);
  const setScreenFocus = useTVNavigationStore((s) => s.setScreenFocus);
  const spotlightDwellTimerRef = useRef<NodeJS.Timeout | null>(null);

  const [dbFeaturedChannels, setDbFeaturedChannels] = useState<Channel[]>([]);
  const [dbCategoryChannels, setDbCategoryChannels] = useState<Record<string, Channel[]>>({});

  const [dimensions, setDimensions] = useState(Dimensions.get("window"));
  const [selectedGenre, setSelectedGenre] = useState<string>("All");
  const [spotlightChannel, setSpotlightChannel] = useState<Channel | null>(null);
  const [hasHydrated, setHasHydrated] = useState(
    () => usePlaylistStore.persist?.hasHydrated?.() ?? true
  );
  const isScreenFocused = useIsFocused();
  const mainListRef = useRef<FlatList<HomeShelf>>(null);
  const autoFetchedKeyRef = useRef<string | null>(null);
  const didAutoResetRef = useRef(false);
  const continueListRef = useRef<FlatList<Channel>>(null);
  const groupsListRef = useRef<FlatList<any>>(null);
  const featuredListRef = useRef<FlatList<Channel>>(null);
  const genresListRef = useRef<FlatList<string>>(null);

  // Modal States
  const [selectedMenuChannel, setSelectedMenuChannel] = useState<Channel | null>(null);
  const [menuModalVisible, setMenuModalVisible] = useState(false);
  const [selectedGroupChannel, setSelectedGroupChannel] = useState<Channel | null>(null);
  const [groupModalVisible, setGroupModalVisible] = useState(false);
  const [addPlaylistModalVisible, setAddPlaylistModalVisible] = useState(false);
  const focusScopeStackLength = useTVNavigationStore((s) => s.focusScopeStack.length);
  const isAnyModalOpen =
    menuModalVisible || groupModalVisible || addPlaylistModalVisible || focusScopeStackLength > 0;

  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const isLandscape = dimensions.width > dimensions.height;

  const itemGap = isTV && isLandscape ? TV_CARD_GAP : 12;
  const itemWidth = isTV && isLandscape ? TV_CARD_WIDTH : isTV || isLarge ? 200 : 140;
  const itemStep = itemWidth + itemGap;
  const groupStep = GROUP_CARD_WIDTH + GROUP_CARD_GAP;

  const safePlaylists = useMemo(() => (Array.isArray(playlists) ? playlists : []), [playlists]);
  const safeRecentlyWatched = useMemo(
    () => (Array.isArray(recentlyWatched) ? recentlyWatched : []),
    [recentlyWatched]
  );

  const playlistIndex = useMemo(() => getPlaylistIndex(safePlaylists), [safePlaylists]);
  const allChannels = playlistIndex.allChannels;
  const channelById = playlistIndex.channelById;
  const maxRowItems = isTV || isLarge ? 15 : 10;

  const featuredChannels = useMemo(
    () => curateFeaturedChannels(allChannels, maxRowItems),
    [allChannels, maxRowItems]
  );

  const genrePills = useMemo(() => {
    const counts = new Map<string, number>();
    for (const cat of playlistIndex.categories) {
      const genre = getPrimaryGenre(cat);
      if (!genre) continue;
      counts.set(genre, (counts.get(genre) ?? 0) + (playlistIndex.channelsByCategory[cat]?.length ?? 0));
    }
    const sorted = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_GENRE_PILLS - 1)
      .map(([g]) => g);
    return sorted.length > 1 ? ["All", ...sorted] : [];
  }, [playlistIndex]);

  useEffect(() => {
    if (selectedGenre !== "All" && !genrePills.includes(selectedGenre)) {
      setSelectedGenre("All");
    }
  }, [selectedGenre, genrePills]);

  const categories = useMemo(() => {
    const limit = isTV || isLarge ? 8 : 5;
    const sourceCats = playlistIndex.categories.length > 0 ? playlistIndex.categories : storeCategories;
    if (selectedGenre === "All") {
      return sourceCats.slice(0, limit);
    }
    return sourceCats
      .filter((cat) => parseChannelCategories(cat).includes(selectedGenre))
      .slice(0, limit);
  }, [playlistIndex.categories, storeCategories, selectedGenre, isTV, isLarge]);

  useEffect(() => {
    if (!diskCacheHydrated) return;
    let cancelled = false;

    if (allChannels.length === 0) {
      catalogDb.getCachedChannelsPaged({ limit: maxRowItems }).then((res) => {
        if (!cancelled && res.channels.length > 0) {
          setDbFeaturedChannels(res.channels);
        }
      }).catch(console.error);

      const targetCats = (storeCategories.length > 0 ? storeCategories : categories).slice(0, 8);
      for (const cat of targetCats) {
        catalogDb.getCachedChannelsPaged({ category: cat, limit: maxRowItems }).then((res) => {
          if (!cancelled && res.channels.length > 0) {
            setDbCategoryChannels((prev) => ({ ...prev, [cat]: res.channels }));
          }
        }).catch(console.error);
      }
    }

    return () => {
      cancelled = true;
    };
  }, [diskCacheHydrated, allChannels.length, storeCategories, categories, maxRowItems]);

  const categoryChannelsMap = useMemo(() => {
    const map: Record<string, Channel[]> = Object.create(null);
    for (const category of categories) {
      const list = playlistIndex.channelsByCategory[category] ?? dbCategoryChannels[category] ?? [];
      map[category] = list.slice(0, maxRowItems);
    }
    return map;
  }, [playlistIndex.channelsByCategory, dbCategoryChannels, categories, maxRowItems]);

  const continueWatchingChannels = useMemo(() => {
    const resolved = resolveUnifiedChannelsByIds(safeRecentlyWatched, channelById, jioChannelById);
    if (resolved.length > 0) return resolved;
    return safeRecentlyWatched
      .map((id) => {
        const rec = recentItems.find((r) => r.channelId === id);
        if (rec) {
          return {
            id: rec.channelId,
            name: rec.name || rec.channelId,
            url: "",
            logo: rec.logoUrl ?? undefined,
            category: rec.categories?.[0] ?? rec.groupTitle ?? "Recently Watched",
            group: rec.groupTitle || undefined,
            source: rec.source,
            isLive: true,
          } as Channel;
        }
        return null;
      })
      .filter(Boolean) as Channel[];
  }, [safeRecentlyWatched, channelById, jioChannelById, recentItems]);

  const showContinueWatching = continueWatchingChannels.length > 0;
  const showCustomGroups = groups.length > 0;
  const hasChannels = allChannels.length > 0 || dbFeaturedChannels.length > 0;
  const favoriteSet = useMemo(() => getFavoriteSet(favorites), [favorites]);
  const groupCountMap = useMemo(() => getGroupCountMap(groups), [groups]);

  const activeHeroChannel = useMemo(() => {
    if (!hasChannels && !showContinueWatching) return null;
    if (spotlightChannel) {
      const live =
        channelById.get(spotlightChannel.id) ??
        jioChannelById[spotlightChannel.id] ??
        continueWatchingChannels.find((c) => c.id === spotlightChannel.id);
      if (live) {
        return live;
      }
    }
    return continueWatchingChannels[0] ?? featuredChannels[0] ?? allChannels[0] ?? null;
  }, [
    hasChannels,
    showContinueWatching,
    spotlightChannel,
    channelById,
    jioChannelById,
    continueWatchingChannels,
    featuredChannels,
    allChannels,
  ]);

  const handleChannelPress = useCallback(
    (channelId: string) => {
      const target = continueWatchingChannels.find((c) => c.id === channelId);
      if (target?.isOrphanedJioTV) {
        router.push("/settings");
        return;
      }
      router.push(`/player?id=${channelId}`);
    },
    [router, continueWatchingChannels]
  );

  const handleOpenChannelOptions = useCallback((channel: Channel) => {
    setSelectedMenuChannel(channel);
    setMenuModalVisible(true);
  }, []);

  const handleOpenGroupModal = useCallback((channel: Channel) => {
    setSelectedGroupChannel(channel);
    setGroupModalVisible(true);
  }, []);

  const handleCustomGroupPress = useCallback(
    (groupId: string) => {
      setSelectedGroupId(groupId);
      router.push("/channels");
    },
    [router, setSelectedGroupId]
  );

  const onRefresh = useCallback(async () => {
    await fetchPlaylists();
  }, [fetchPlaylists]);

  const scrollHorizontalList = useCallback(
    (ref: React.RefObject<FlatList<any> | null>, index: number, step: number) => {
      if (!ref.current || index < 0) return;
      try {
        ref.current.scrollToIndex({ index, viewPosition: 0.25, animated: true });
      } catch {
        ref.current.scrollToOffset({ offset: Math.max(0, index * step - 40), animated: true });
      }
    },
    []
  );

  const heroRowIdx = 0;

  const shelves: HomeShelf[] = useMemo(() => {
    const list: HomeShelf[] = [];
    let row = 1;
    if (showContinueWatching) {
      list.push({
        key: "continue-watching",
        type: "continue",
        rowIdx: row++,
        channels: continueWatchingChannels,
      });
    }
    if (showCustomGroups) {
      list.push({ key: "custom-groups", type: "groups", rowIdx: row++ });
    }
    if (!hasChannels) {
      return list;
    }
    if (featuredChannels.length > 0) {
      list.push({
        key: "featured",
        type: "featured",
        rowIdx: row++,
        channels: featuredChannels,
      });
    }
    if (genrePills.length > 1) {
      list.push({
        key: "genres",
        type: "genres",
        rowIdx: row++,
        genres: genrePills,
      });
    }
    categories.forEach((category) => {
      const catChannels = categoryChannelsMap[category] || [];
      if (catChannels.length > 0) {
        list.push({
          key: `cat-${category}`,
          type: "category",
          rowIdx: row++,
          category,
          channels: catChannels,
        });
      }
    });
    return list;
  }, [
    hasChannels,
    showContinueWatching,
    continueWatchingChannels,
    showCustomGroups,
    featuredChannels,
    genrePills,
    categories,
    categoryChannelsMap,
  ]);

  const emptyActionRowIdx = !hasChannels && shelves.length === 0 && !loading ? 1 : -1;

  const spatialRows: SpatialGridRow[] = useMemo(() => {
    const heroOnSelects = activeHeroChannel
      ? [
          () => handleChannelPress(activeHeroChannel.id),
          () => toggleFavorite(activeHeroChannel.id),
          () => handleOpenGroupModal(activeHeroChannel),
          () => setAddPlaylistModalVisible(true),
        ]
      : [() => setAddPlaylistModalVisible(true)];

    const rows: SpatialGridRow[] = [
      {
        row: heroRowIdx,
        itemCount: heroOnSelects.length,
        onSelects: heroOnSelects,
      },
    ];

    if (!hasChannels && shelves.length === 0) {
      if (!loading && error) {
        rows.push({
          row: emptyActionRowIdx,
          itemCount: 1,
          onSelects: [onRefresh],
        });
      } else if (!loading) {
        rows.push({
          row: emptyActionRowIdx,
          itemCount: 1,
          onSelects: [() => setAddPlaylistModalVisible(true)],
        });
      }
      return rows;
    }

    for (const shelf of shelves) {
      switch (shelf.type) {
        case "continue":
          rows.push({
            row: shelf.rowIdx,
            itemCount: shelf.channels.length,
            onSelects: shelf.channels.map((c) => () => handleChannelPress(c.id)),
            onMenus: shelf.channels.map((c) => () => handleOpenChannelOptions(c)),
            onFocusCol: (col) => scrollHorizontalList(continueListRef, col, itemStep),
          });
          break;
        case "groups":
          rows.push({
            row: shelf.rowIdx,
            itemCount: groups.length,
            onSelects: groups.map((g) => () => handleCustomGroupPress(g.id)),
            onFocusCol: (col) => scrollHorizontalList(groupsListRef, col, groupStep),
          });
          break;
        case "featured":
          rows.push({
            row: shelf.rowIdx,
            itemCount: shelf.channels.length,
            onSelects: shelf.channels.map((c) => () => handleChannelPress(c.id)),
            onMenus: shelf.channels.map((c) => () => handleOpenChannelOptions(c)),
            onFocusCol: (col) => scrollHorizontalList(featuredListRef, col, itemStep),
          });
          break;
        case "genres":
          rows.push({
            row: shelf.rowIdx,
            itemCount: shelf.genres.length,
            onSelects: shelf.genres.map((g) => () => setSelectedGenre(g)),
            onFocusCol: (col) => scrollHorizontalList(genresListRef, col, 108),
          });
          break;
        case "category":
          rows.push({
            row: shelf.rowIdx,
            itemCount: shelf.channels.length,
            onSelects: shelf.channels.map((c) => () => handleChannelPress(c.id)),
            onMenus: shelf.channels.map((c) => () => handleOpenChannelOptions(c)),
          });
          break;
      }
    }

    return rows;
  }, [
    activeHeroChannel,
    heroRowIdx,
    hasChannels,
    loading,
    error,
    emptyActionRowIdx,
    onRefresh,
    shelves,
    groups,
    toggleFavorite,
    handleChannelPress,
    handleOpenChannelOptions,
    handleOpenGroupModal,
    handleCustomGroupPress,
    scrollHorizontalList,
    itemStep,
    groupStep,
  ]);

  const shelvesCountRef = useRef(0);
  shelvesCountRef.current = shelves.length;

  const handleScrollToRow = useCallback((rowIdx: number) => {
    if (!mainListRef.current) return;
    if (rowIdx <= 0) {
      mainListRef.current.scrollToOffset({ offset: 0, animated: true });
      return;
    }
    const targetIdx = rowIdx - 1;
    if (targetIdx < 0 || targetIdx >= shelvesCountRef.current) return;
    try {
      mainListRef.current.scrollToIndex({
        index: targetIdx,
        viewPosition: 0.25,
        animated: true,
      });
    } catch {
      mainListRef.current.scrollToOffset({
        offset: Math.max(0, targetIdx * 185),
        animated: true,
      });
    }
  }, []);

  const initialRow =
    initialHomeFocus !== undefined
      ? initialHomeFocus.row
      : shelves.length > 0
      ? 1
      : 0;
  const initialCol = initialHomeFocus?.col ?? 0;

  const openingGuideRef = useRef(false);

  useEffect(() => {
    if (isScreenFocused) {
      openingGuideRef.current = false;
    }
  }, [isScreenFocused]);

  useEffect(() => {
    return () => {
      if (spotlightDwellTimerRef.current) {
        clearTimeout(spotlightDwellTimerRef.current);
      }
    };
  }, []);

  const handleOpenFullGuide = useCallback(() => {
    if (!isIptvEpgBuildEnabled() || openingGuideRef.current) return;
    openingGuideRef.current = true;
    if (spotlightDwellTimerRef.current) {
      clearTimeout(spotlightDwellTimerRef.current);
      spotlightDwellTimerRef.current = null;
    }
    router.push("/guide");
  }, [router]);

  const { focusedRow, focusedCol } = useSpatialNavigation({
    enabled: isScreenFocused && !isAnyModalOpen,
    rows: spatialRows,
    initialRow,
    initialCol,
    onGuide: handleOpenFullGuide,
    onFocusChange: (row, col) => {
      setScreenFocus("home", row, col);
      if (spotlightDwellTimerRef.current) {
        clearTimeout(spotlightDwellTimerRef.current);
      }
      spotlightDwellTimerRef.current = setTimeout(() => {
        const shelf = shelves.find((s) => s.rowIdx === row);
        if (
          shelf &&
          (shelf.type === "continue" || shelf.type === "featured" || shelf.type === "category")
        ) {
          const nextCh = shelf.channels[col];
          if (nextCh) setSpotlightChannel(nextCh);
        }
      }, 250);
    },
    onScrollToRow: handleScrollToRow,
    onNavigateToSidebar: () => {
      setActiveZone("sidebar");
      setSidebarIndex(0);
    },
  });

  // Listen for dimension changes
  useEffect(() => {
    const subscription = Dimensions.addEventListener("change", ({ window }) => {
      setDimensions(window);
    });
    return () => subscription.remove();
  }, []);

  // Wait for AsyncStorage rehydration before auto-fetching so cold boot cannot overwrite custom playlists
  useEffect(() => {
    const persistApi = usePlaylistStore.persist;
    if (!persistApi?.onFinishHydration) {
      setHasHydrated(true);
      return undefined;
    }
    if (persistApi.hasHydrated?.()) {
      setHasHydrated(true);
    }
    const unsub = persistApi.onFinishHydration(() => {
      setHasHydrated(true);
    });
    return () => {
      unsub?.();
    };
  }, []);

  // Auto-fetch playlists once per URL set on cold boot when playlists or channels are missing
  const playlistUrlsKey = JSON.stringify(safePlaylists.map((p) => p.url));
  useEffect(() => {
    if (!hasHydrated || loading || error) return;
    if (safePlaylists.length === 0) {
      if (!didAutoResetRef.current) {
        didAutoResetRef.current = true;
        autoFetchedKeyRef.current = JSON.stringify([DEFAULT_DEMO_PLAYLIST.url]);
        usePlaylistStore.getState().resetToDefaultPlaylist();
        fetchPlaylists();
      }
    } else if (allChannels.length === 0 && dbFeaturedChannels.length === 0) {
      if (autoFetchedKeyRef.current !== playlistUrlsKey) {
        autoFetchedKeyRef.current = playlistUrlsKey;
        fetchPlaylists();
      }
    } else if (
      safePlaylists.length === 1 &&
      safePlaylists[0].url === DEFAULT_DEMO_PLAYLIST.url &&
      safePlaylists[0].channels.length > 0 &&
      safePlaylists[0].channels.length <= 9
    ) {
      if (autoFetchedKeyRef.current !== playlistUrlsKey) {
        autoFetchedKeyRef.current = playlistUrlsKey;
        fetchPlaylists();
      }
    }
  }, [hasHydrated, safePlaylists.length, playlistUrlsKey, allChannels.length, dbFeaturedChannels.length, loading, error, fetchPlaylists]);

  const isRowActive = useCallback(
    (rowIdx: number) =>
      isScreenFocused && !isAnyModalOpen && activeZone === "content" && focusedRow === rowIdx,
    [isScreenFocused, isAnyModalOpen, activeZone, focusedRow]
  );

  const renderGroupItem = useCallback(
    ({
      item: group,
      index,
      rowIdx,
    }: {
      item: (typeof groups)[number];
      index: number;
      rowIdx: number;
    }) => (
      <View style={{ marginRight: index < groups.length - 1 ? GROUP_CARD_GAP : 0 }}>
        {isTV ? (
          <TVFocusable
            isSpatialFocused={isRowActive(rowIdx) && focusedCol === index}
            style={[
              styles.groupCard,
              {
                backgroundColor: colors.card,
                borderColor: "rgba(242, 185, 75, 0.22)",
              },
            ]}
            focusedStyle={{ borderColor: colors.primary }}
            onPress={() => handleCustomGroupPress(group.id)}
          >
            <Text style={styles.groupCardEmoji}>{group.icon || "🐾"}</Text>
            <Text
              style={[styles.groupCardName, { color: colors.text, fontSize: getFontSize(15) }]}
              numberOfLines={1}
            >
              {group.name}
            </Text>
            <Text style={[styles.groupCardCount, { color: colors.primary }]}>
              {group.channelIds.length} channels
            </Text>
          </TVFocusable>
        ) : (
          <Pressable
            style={({ pressed }) => [
              styles.groupCard,
              {
                backgroundColor: pressed
                  ? "rgba(242, 185, 75, 0.14)"
                  : colors.card,
                borderColor: "rgba(242, 185, 75, 0.22)",
              },
            ]}
            onPress={() => handleCustomGroupPress(group.id)}
          >
            <Text style={styles.groupCardEmoji}>{group.icon || "🐾"}</Text>
            <Text
              style={[styles.groupCardName, { color: colors.text, fontSize: isLarge ? 16 : 14 }]}
              numberOfLines={1}
            >
              {group.name}
            </Text>
            <Text style={[styles.groupCardCount, { color: colors.primary }]}>
              {group.channelIds.length} channels
            </Text>
          </Pressable>
        )}
      </View>
    ),
    [groups.length, isTV, isLarge, isRowActive, focusedCol, colors.card, colors.primary, colors.text, handleCustomGroupPress]
  );

  const continueRowIdx = useMemo(
    () => shelves.find((s) => s.type === "continue")?.rowIdx ?? -1,
    [shelves]
  );
  const groupsRowIdx = useMemo(
    () => shelves.find((s) => s.type === "groups")?.rowIdx ?? -1,
    [shelves]
  );
  const featuredRowIdx = useMemo(
    () => shelves.find((s) => s.type === "featured")?.rowIdx ?? -1,
    [shelves]
  );
  const genresRowIdx = useMemo(
    () => shelves.find((s) => s.type === "genres")?.rowIdx ?? -1,
    [shelves]
  );

  const renderContinueCard = useCallback(
    ({ item, index }: { item: Channel; index: number }) => (
      <View style={{ marginRight: index < continueWatchingChannels.length - 1 ? itemGap : 0 }}>
        <ChannelCard
          channel={item}
          onPress={handleChannelPress}
          onOptionsPress={handleOpenChannelOptions}
          index={index}
          rowIndex={continueRowIdx}
          isSpatialFocused={isRowActive(continueRowIdx) && focusedCol === index}
        />
      </View>
    ),
    [continueWatchingChannels.length, itemGap, handleChannelPress, handleOpenChannelOptions, continueRowIdx, isRowActive, focusedCol]
  );

  const renderGroupShelfItem = useCallback(
    ({ item, index }: { item: (typeof groups)[number]; index: number }) =>
      renderGroupItem({ item, index, rowIdx: groupsRowIdx }),
    [renderGroupItem, groupsRowIdx]
  );

  const renderFeaturedCard = useCallback(
    ({ item, index }: { item: Channel; index: number }) => (
      <View style={{ marginRight: index < featuredChannels.length - 1 ? itemGap : 0 }}>
        <ChannelCard
          channel={item}
          onPress={handleChannelPress}
          onOptionsPress={handleOpenChannelOptions}
          index={index}
          rowIndex={featuredRowIdx}
          isSpatialFocused={isRowActive(featuredRowIdx) && focusedCol === index}
        />
      </View>
    ),
    [featuredChannels.length, itemGap, handleChannelPress, handleOpenChannelOptions, featuredRowIdx, isRowActive, focusedCol]
  );

  const renderGenrePillItem = useCallback(
    ({ item: genre, index }: { item: string; index: number }) => {
      const selected = selectedGenre === genre;
      const pillFocused = isRowActive(genresRowIdx) && focusedCol === index;
      const bgColor = selected ? colors.primary : colors.surface || colors.card;
      const textColor = selected ? colors.textInverted || "#101116" : colors.text;

      if (isTV) {
        return (
          <TVFocusable
            testID={`genre-pill-${genre}`}
            isSpatialFocused={pillFocused}
            style={[
              styles.genrePill,
              {
                backgroundColor: bgColor,
                borderColor: selected ? colors.primary : colors.border,
              },
            ]}
            focusedStyle={{ borderColor: selected ? colors.text : colors.primary }}
            onPress={() => setSelectedGenre(genre)}
          >
            <Text
              style={[
                styles.genrePillText,
                { color: textColor, fontWeight: selected ? "800" : "600" },
              ]}
            >
              {genre}
            </Text>
          </TVFocusable>
        );
      }

      return (
        <Pressable
          testID={`genre-pill-${genre}`}
          style={[
            styles.genrePill,
            {
              backgroundColor: bgColor,
              borderColor: selected ? colors.primary : colors.border,
            },
          ]}
          onPress={() => setSelectedGenre(genre)}
        >
          <Text
            style={[
              styles.genrePillText,
              { color: textColor, fontWeight: selected ? "800" : "600" },
            ]}
          >
            {genre}
          </Text>
        </Pressable>
      );
    },
    [selectedGenre, genresRowIdx, isRowActive, focusedCol, colors, isTV]
  );

  const renderShelf = useCallback(
    ({ item: shelf }: { item: HomeShelf }) => {
      switch (shelf.type) {
        case "continue":
          return (
            <View style={[styles.section, (isTV || isLarge) && { marginBottom: 10 }]}>
              <Text style={[styles.sectionTitle, { color: colors.text }]}>
                Continue Watching
              </Text>
              <FlatList
                ref={continueListRef}
                horizontal
                data={shelf.channels}
                keyExtractor={(item) => item.id}
                renderItem={renderContinueCard}
                showsHorizontalScrollIndicator={false}
                initialNumToRender={5}
                maxToRenderPerBatch={5}
                windowSize={5}
                removeClippedSubviews={false}
                getItemLayout={(_d, index) => ({ length: itemStep, offset: itemStep * index, index })}
                onScrollToIndexFailed={({ index }) => {
                  continueListRef.current?.scrollToOffset({
                    offset: Math.max(0, index * itemStep - 40),
                    animated: true,
                  });
                }}
                contentContainerStyle={styles.horizontalListContent}
              />
            </View>
          );

        case "groups":
          return (
            <View style={[styles.section, (isTV || isLarge) && { marginBottom: 10 }]}>
              <View style={styles.sectionHeaderRow}>
                <Text style={[styles.sectionTitle, { color: colors.text }]}>
                  My Custom Groups
                </Text>
                <Text style={[styles.sectionSubtitle, { color: colors.textSecondary }]}>
                  {groups.length} {groups.length === 1 ? "group" : "groups"}
                </Text>
              </View>
              <FlatList
                ref={groupsListRef}
                horizontal
                data={groups}
                keyExtractor={(g) => g.id}
                showsHorizontalScrollIndicator={false}
                initialNumToRender={5}
                windowSize={5}
                removeClippedSubviews={false}
                getItemLayout={(_d, index) => ({ length: groupStep, offset: groupStep * index, index })}
                onScrollToIndexFailed={({ index }) => {
                  groupsListRef.current?.scrollToOffset({
                    offset: Math.max(0, index * groupStep - 40),
                    animated: true,
                  });
                }}
                contentContainerStyle={styles.horizontalListContent}
                renderItem={renderGroupShelfItem}
              />
            </View>
          );

        case "featured":
          return (
            <View style={[styles.section, (isTV || isLarge) && { marginBottom: 10 }]}>
              <Text style={[styles.sectionTitle, { color: colors.text }]}>
                Featured Channels
              </Text>
              <FlatList
                ref={featuredListRef}
                horizontal
                data={shelf.channels}
                keyExtractor={(item) => item.id}
                renderItem={renderFeaturedCard}
                showsHorizontalScrollIndicator={false}
                initialNumToRender={5}
                maxToRenderPerBatch={5}
                windowSize={5}
                removeClippedSubviews={false}
                getItemLayout={(_d, index) => ({ length: itemStep, offset: itemStep * index, index })}
                onScrollToIndexFailed={({ index }) => {
                  featuredListRef.current?.scrollToOffset({
                    offset: Math.max(0, index * itemStep - 40),
                    animated: true,
                  });
                }}
                contentContainerStyle={styles.horizontalListContent}
              />
            </View>
          );

        case "genres":
          return (
            <View style={[styles.section, styles.genreSection]}>
              <FlatList
                ref={genresListRef}
                horizontal
                data={shelf.genres}
                keyExtractor={(g) => g}
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.genreListContent}
                onScrollToIndexFailed={({ index }) => {
                  genresListRef.current?.scrollToOffset({
                    offset: Math.max(0, index * 108 - 40),
                    animated: true,
                  });
                }}
                renderItem={renderGenrePillItem}
              />
            </View>
          );

        case "category":
          return (
            <CategoryList
              category={shelf.category}
              channels={shelf.channels}
              onChannelPress={handleChannelPress}
              onOptionsPress={handleOpenChannelOptions}
              categoryIndex={shelf.rowIdx}
              focusedCol={isRowActive(shelf.rowIdx) ? focusedCol : undefined}
            />
          );
      }
    },
    [
      isTV,
      isLarge,
      colors,
      groups,
      itemStep,
      groupStep,
      isRowActive,
      focusedCol,
      handleChannelPress,
      handleOpenChannelOptions,
      renderContinueCard,
      renderGroupShelfItem,
      renderFeaturedCard,
      renderGenrePillItem,
    ]
  );

  const handleHeroWatch = useCallback(() => {
    if (activeHeroChannel) handleChannelPress(activeHeroChannel.id);
  }, [activeHeroChannel, handleChannelPress]);
  const handleHeroToggleFav = useCallback(() => {
    if (activeHeroChannel) toggleFavorite(activeHeroChannel.id);
  }, [activeHeroChannel, toggleFavorite]);
  const handleHeroOpenGroups = useCallback(() => {
    if (activeHeroChannel) handleOpenGroupModal(activeHeroChannel);
  }, [activeHeroChannel, handleOpenGroupModal]);
  const handleOpenAddPlaylist = useCallback(() => {
    setAddPlaylistModalVisible(true);
  }, []);

  const heroChannelId = activeHeroChannel?.id;
  const heroEpgNow = useEpgStore((s) =>
    heroChannelId ? (s.nowNextByChannel[heroChannelId]?.now ?? null) : null
  );
  const [heroEpgClockTick, setHeroEpgClockTick] = useState(0);

  useEffect(() => {
    if (!heroEpgNow || !Number.isFinite(heroEpgNow.endEpochMs)) return undefined;
    const nowMs = Date.now();
    if (heroEpgNow.endEpochMs <= nowMs) return undefined;
    const rawDelay = heroEpgNow.endEpochMs - nowMs + 1000;
    const clampedDelay = Math.max(1000, Math.min(rawDelay, 24 * 3600 * 1000));
    const timer = setTimeout(() => {
      setHeroEpgClockTick((t) => t + 1);
    }, clampedDelay);
    return () => {
      clearTimeout(timer);
    };
  }, [heroEpgNow, heroEpgClockTick]);

  const { heroEpgNowTitle, heroEpgNowWindow } = useMemo(() => {
    void heroEpgClockTick;
    if (!heroEpgNow) {
      return { heroEpgNowTitle: null, heroEpgNowWindow: null };
    }
    const nowMs = Date.now();
    if (heroEpgNow.startEpochMs > nowMs || heroEpgNow.endEpochMs <= nowMs) {
      return { heroEpgNowTitle: null, heroEpgNowWindow: null };
    }
    const startLabel = formatEpgTime(heroEpgNow.startEpochMs);
    const endLabel = formatEpgTime(heroEpgNow.endEpochMs);
    return {
      heroEpgNowTitle: heroEpgNow.title,
      heroEpgNowWindow: startLabel && endLabel ? `${startLabel} – ${endLabel}` : null,
    };
  }, [heroEpgNow, heroEpgClockTick]);

  const heroIsFavorite = activeHeroChannel ? favoriteSet.has(activeHeroChannel.id) : false;
  const heroGroupCount = activeHeroChannel ? groupCountMap[activeHeroChannel.id] ?? 0 : 0;
  const heroFocusedCol = isRowActive(heroRowIdx) ? focusedCol : undefined;

  const listHeader = useMemo(
    () => (
      <View>
        <HomeHeroBanner
          channel={activeHeroChannel}
          isFavorite={heroIsFavorite}
          groupCount={heroGroupCount}
          isBackgroundSyncing={isBackgroundSyncing}
          isTV={isTV}
          isLarge={isLarge}
          focusedActionCol={heroFocusedCol}
          epgNowTitle={heroEpgNowTitle}
          epgNowWindow={heroEpgNowWindow}
          onWatch={handleHeroWatch}
          onToggleFavorite={handleHeroToggleFav}
          onOpenGroups={handleHeroOpenGroups}
          onAddPlaylist={handleOpenAddPlaylist}
        />
        {!isTV && <PlaylistStatus />}
        {loading && !hasChannels && (
          <View style={styles.loadingContainer}>
            <CuteLoadingIndicator message="Loading channels..." />
          </View>
        )}
        {error && !hasChannels && !loading && (
          <CuteEmptyState
            icon="😿"
            title="Cat got the signal?"
            description={error || "Failed to load playlist channels."}
            actionLabel="Retry"
            onAction={onRefresh}
            isActionFocused={isRowActive(emptyActionRowIdx)}
          />
        )}
      </View>
    ),
    [
      activeHeroChannel,
      heroIsFavorite,
      heroGroupCount,
      isBackgroundSyncing,
      isTV,
      isLarge,
      heroFocusedCol,
      heroEpgNowTitle,
      heroEpgNowWindow,
      handleHeroWatch,
      handleHeroToggleFav,
      handleHeroOpenGroups,
      handleOpenAddPlaylist,
      loading,
      hasChannels,
      error,
      onRefresh,
      isRowActive,
      emptyActionRowIdx,
    ]
  );

  const listEmpty =
    !hasChannels && !loading && !error ? (
      <CuteEmptyState
        icon="🐶"
        title="Paws and relax!"
        description="Add an M3U playlist to start watching your favorite live channels."
        actionLabel="Add Custom Playlist"
        onAction={() => setAddPlaylistModalVisible(true)}
        isActionFocused={isRowActive(emptyActionRowIdx)}
      />
    ) : null;

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <FlatList
        ref={mainListRef}
        data={shelves}
        keyExtractor={(s) => s.key}
        renderItem={renderShelf}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={listEmpty}
        ListFooterComponent={hasChannels ? <Footer /> : null}
        initialNumToRender={3}
        maxToRenderPerBatch={2}
        windowSize={5}
        removeClippedSubviews={false}
        onScrollToIndexFailed={({ index }) => {
          mainListRef.current?.scrollToOffset({
            offset: Math.max(0, index * 185),
            animated: true,
          });
        }}
        contentContainerStyle={[
          styles.content,
          isTV && {
            paddingLeft: TV_SIDEBAR_COLLAPSED_WIDTH + 12,
            paddingRight: TV_SAFE_MARGIN_X,
            paddingTop: TV_SAFE_MARGIN_Y,
            paddingBottom: 40,
          },
          !isTV && isLarge && { paddingHorizontal: getSpacing(24) },
        ]}
        refreshControl={
          !isTV ? <RefreshControl refreshing={loading} onRefresh={onRefresh} /> : undefined
        }
      />

      {/* Context Menu Modal */}
      <ChannelContextMenuModal
        visible={menuModalVisible}
        channel={selectedMenuChannel}
        onClose={() => setMenuModalVisible(false)}
        onPlay={(ch) => handleChannelPress(ch.id)}
        onOpenGroupModal={handleOpenGroupModal}
      />

      {/* Add To Custom Group Modal */}
      <AddToGroupModal
        visible={groupModalVisible}
        channel={selectedGroupChannel}
        onClose={() => setGroupModalVisible(false)}
      />

      {/* Add Custom Playlist Modal */}
      <AddPlaylistModal
        visible={addPlaylistModalVisible}
        onClose={() => setAddPlaylistModalVisible(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    padding: 16,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
    minHeight: 300,
  },
  section: {
    marginBottom: 14,
    alignSelf: "stretch",
  },
  genreSection: {
    marginBottom: 12,
  },
  genreListContent: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    gap: 8,
  },
  genrePill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 20,
    borderWidth: 1,
  },
  genrePillText: {
    fontSize: 14,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 10,
    marginBottom: 4,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: "bold",
    marginBottom: 4,
    paddingHorizontal: 8,
  },
  sectionSubtitle: {
    fontSize: 14,
    fontWeight: "500",
  },
  horizontalListContent: {
    paddingVertical: 6,
    paddingHorizontal: 8,
  },
  groupCard: {
    width: GROUP_CARD_WIDTH,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1.5,
    justifyContent: "center",
  },
  groupCardEmoji: {
    fontSize: 20,
    marginBottom: 4,
  },
  groupCardName: {
    fontWeight: "700",
    marginBottom: 4,
  },
  groupCardCount: {
    fontSize: 14,
    fontWeight: "600",
  },
});
