import React, { useEffect, useCallback, useState, useRef, useMemo } from "react";
import { StyleSheet, View, Text, ScrollView, FlatList, Pressable, RefreshControl, Dimensions } from "react-native";
import { useRouter } from "expo-router";
import { useTheme } from "@/context/theme-context";
import { usePlaylistStore, DEFAULT_DEMO_PLAYLIST } from "@/store/playlist-store";
import { useRecentlyWatchedStore } from "@/store/recently-watched-store";
import { useCustomGroupStore } from "@/store/custom-group-store";
import { useJioTVStore } from "@/store/jio-tv-store";
import { resolveUnifiedChannelsByIds } from "@/services/unified-channels";
import { CategoryList } from "@/components/CategoryList";
import { ChannelCard, TV_CARD_WIDTH, TV_CARD_GAP } from "@/components/ChannelCard";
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
import { useIsFocused } from "@react-navigation/native";
import { useSpatialNavigation, SpatialGridRow } from "@/hooks/useSpatialNavigation";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { Channel } from "@/types/channel";
import { parseChannelCategories } from "@/utils/category-utils";
import { ListPlus } from "lucide-react-native";

const GROUP_CARD_WIDTH = 152;
const GROUP_CARD_GAP = 12;

export default function HomeScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const playlists = usePlaylistStore((s) => s.playlists);
  const fetchPlaylists = usePlaylistStore((s) => s.fetchPlaylists);
  const loading = usePlaylistStore((s) => s.loading);
  const error = usePlaylistStore((s) => s.error);
  const recentlyWatched = useRecentlyWatchedStore((s) => s.recentlyWatched);
  const jioChannelById = useJioTVStore((s) => s.channelById);
  const groups = useCustomGroupStore((s) => s.groups);
  const setSelectedGroupId = useCustomGroupStore((s) => s.setSelectedGroupId);
  const activeZone = useTVNavigationStore((s) => s.activeZone);
  const setActiveZone = useTVNavigationStore((s) => s.setActiveZone);
  const setSidebarIndex = useTVNavigationStore((s) => s.setSidebarIndex);
  const savedHomeFocus = useTVNavigationStore((s) => s.screenFocusMemory.home);
  const setScreenFocus = useTVNavigationStore((s) => s.setScreenFocus);

  const [dimensions, setDimensions] = useState(Dimensions.get("window"));
  const [hasHydrated, setHasHydrated] = useState(
    () => usePlaylistStore.persist?.hasHydrated?.() ?? true
  );
  const isScreenFocused = useIsFocused();
  const mainScrollViewRef = useRef<ScrollView | null>(null);
  const autoFetchedKeyRef = useRef<string | null>(null);
  const didAutoResetRef = useRef(false);
  const rowOffsetsRef = useRef<Record<number, number>>({});
  const continueListRef = useRef<FlatList<Channel>>(null);
  const groupsListRef = useRef<FlatList<any>>(null);
  const featuredListRef = useRef<FlatList<Channel>>(null);

  // Modal States
  const [selectedMenuChannel, setSelectedMenuChannel] = useState<Channel | null>(null);
  const [menuModalVisible, setMenuModalVisible] = useState(false);
  const [selectedGroupChannel, setSelectedGroupChannel] = useState<Channel | null>(null);
  const [groupModalVisible, setGroupModalVisible] = useState(false);
  const [addPlaylistModalVisible, setAddPlaylistModalVisible] = useState(false);
  const isAnyModalOpen = menuModalVisible || groupModalVisible || addPlaylistModalVisible;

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

  const allChannels = useMemo(
    () => safePlaylists.flatMap((playlist) => (Array.isArray(playlist?.channels) ? playlist.channels : [])),
    [safePlaylists]
  );

  const channelById = useMemo(() => {
    const map = new Map<string, Channel>();
    for (const ch of allChannels) {
      map.set(ch.id, ch);
    }
    return map;
  }, [allChannels]);

  const maxRowItems = isTV || isLarge ? 15 : 10;

  const featuredChannels = useMemo(() => allChannels.slice(0, maxRowItems), [allChannels, maxRowItems]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const ch of allChannels) {
      for (const cat of parseChannelCategories(ch?.category)) {
        set.add(cat);
      }
    }
    return Array.from(set).slice(0, isTV || isLarge ? 8 : 5);
  }, [allChannels, isTV, isLarge]);

  const categoryChannelsMap = useMemo(() => {
    const map: Record<string, Channel[]> = {};
    for (const category of categories) {
      map[category] = [];
    }
    for (const ch of allChannels) {
      for (const cat of parseChannelCategories(ch?.category)) {
        const catList = map[cat];
        if (catList && catList.length < maxRowItems) {
          catList.push(ch);
        }
      }
    }
    return map;
  }, [allChannels, categories, maxRowItems]);

  const continueWatchingChannels = useMemo(
    () => resolveUnifiedChannelsByIds(safeRecentlyWatched, channelById, jioChannelById),
    [safeRecentlyWatched, channelById, jioChannelById]
  );

  const showContinueWatching = continueWatchingChannels.length > 0;
  const showCustomGroups = groups.length > 0;
  const hasChannels = allChannels.length > 0;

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

  // Row index calculations (kept strictly in sync with spatialRows)
  const headerRowIdx = 0;
  const {
    continueWatchingRowIdx,
    customGroupsRowIdx,
    featuredRowIdx,
    firstCategoryRowIdx,
    emptyActionRowIdx,
  } = useMemo(() => {
    let cur = 1; // Row 0 is always the header "Add Playlist" button
    if (!hasChannels) {
      return {
        continueWatchingRowIdx: -1,
        customGroupsRowIdx: -1,
        featuredRowIdx: -1,
        firstCategoryRowIdx: -1,
        emptyActionRowIdx: loading ? -1 : cur,
      };
    }
    const cw = showContinueWatching ? cur++ : -1;
    const cg = showCustomGroups ? cur++ : -1;
    const feat = featuredChannels.length > 0 ? cur++ : -1;
    return {
      continueWatchingRowIdx: cw,
      customGroupsRowIdx: cg,
      featuredRowIdx: feat,
      firstCategoryRowIdx: cur,
      emptyActionRowIdx: -1,
    };
  }, [hasChannels, loading, showContinueWatching, showCustomGroups, featuredChannels.length]);

  const spatialRows: SpatialGridRow[] = useMemo(() => {
    const rows: SpatialGridRow[] = [
      {
        row: headerRowIdx,
        itemCount: 1,
        onSelects: [() => setAddPlaylistModalVisible(true)],
      },
    ];

    if (!hasChannels) {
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

    if (showContinueWatching) {
      rows.push({
        row: continueWatchingRowIdx,
        itemCount: continueWatchingChannels.length,
        onSelects: continueWatchingChannels.map((c) => () => handleChannelPress(c.id)),
        onMenus: continueWatchingChannels.map((c) => () => handleOpenChannelOptions(c)),
        onFocusCol: (col) => scrollHorizontalList(continueListRef, col, itemStep),
      });
    }

    if (showCustomGroups) {
      rows.push({
        row: customGroupsRowIdx,
        itemCount: groups.length,
        onSelects: groups.map((g) => () => handleCustomGroupPress(g.id)),
        onFocusCol: (col) => scrollHorizontalList(groupsListRef, col, groupStep),
      });
    }

    if (featuredChannels.length > 0) {
      rows.push({
        row: featuredRowIdx,
        itemCount: featuredChannels.length,
        onSelects: featuredChannels.map((c) => () => handleChannelPress(c.id)),
        onMenus: featuredChannels.map((c) => () => handleOpenChannelOptions(c)),
        onFocusCol: (col) => scrollHorizontalList(featuredListRef, col, itemStep),
      });
    }

    categories.forEach((category, idx) => {
      const catChannels = categoryChannelsMap[category] || [];
      if (catChannels.length > 0) {
        rows.push({
          row: firstCategoryRowIdx + idx,
          itemCount: catChannels.length,
          onSelects: catChannels.map((c) => () => handleChannelPress(c.id)),
          onMenus: catChannels.map((c) => () => handleOpenChannelOptions(c)),
        });
      }
    });

    return rows;
  }, [
    headerRowIdx,
    hasChannels,
    loading,
    error,
    emptyActionRowIdx,
    onRefresh,
    showContinueWatching,
    continueWatchingRowIdx,
    continueWatchingChannels,
    showCustomGroups,
    customGroupsRowIdx,
    groups,
    featuredChannels,
    featuredRowIdx,
    categories,
    categoryChannelsMap,
    firstCategoryRowIdx,
    handleChannelPress,
    handleOpenChannelOptions,
    handleCustomGroupPress,
    scrollHorizontalList,
    itemStep,
    groupStep,
  ]);

  // Restore prior Home focus coordinates when returning from Player/tabs
  const initialRow =
    savedHomeFocus !== undefined
      ? savedHomeFocus.row
      : hasChannels && featuredChannels.length > 0
      ? showContinueWatching
        ? 1
        : showCustomGroups
        ? 1
        : featuredRowIdx
      : 0;
  const initialCol = savedHomeFocus?.col ?? 0;

  const { focusedRow, focusedCol } = useSpatialNavigation({
    enabled: isScreenFocused && !isAnyModalOpen,
    rows: spatialRows,
    initialRow,
    initialCol,
    onFocusChange: (row, col) => setScreenFocus("home", row, col),
    scrollViewRef: mainScrollViewRef,
    rowOffsetsRef,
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

  // Auto-fetch playlists once per URL set on cold boot when channels are missing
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
    } else if (allChannels.length === 0) {
      if (autoFetchedKeyRef.current !== playlistUrlsKey) {
        autoFetchedKeyRef.current = playlistUrlsKey;
        fetchPlaylists();
      }
    } else if (
      safePlaylists.length === 1 &&
      safePlaylists[0].url === DEFAULT_DEMO_PLAYLIST.url &&
      safePlaylists[0].channels.length <= 9
    ) {
      if (autoFetchedKeyRef.current !== playlistUrlsKey) {
        autoFetchedKeyRef.current = playlistUrlsKey;
        fetchPlaylists();
      }
    }
  }, [hasHydrated, safePlaylists.length, playlistUrlsKey, allChannels.length, loading, error, fetchPlaylists]);

  const recordRowOffset = (rowIdx: number) => (e: any) => {
    rowOffsetsRef.current[rowIdx] = e.nativeEvent.layout.y;
  };

  const isRowActive = (rowIdx: number) =>
    isScreenFocused && !isAnyModalOpen && activeZone === "content" && focusedRow === rowIdx;

  const renderContinueItem = useCallback(
    ({ item, index }: { item: Channel; index: number }) => (
      <View style={{ marginRight: index < continueWatchingChannels.length - 1 ? itemGap : 0 }}>
        <ChannelCard
          channel={item}
          onPress={handleChannelPress}
          onOptionsPress={handleOpenChannelOptions}
          index={index}
          rowIndex={continueWatchingRowIdx}
          isSpatialFocused={
            isScreenFocused &&
            !isAnyModalOpen &&
            activeZone === "content" &&
            focusedRow === continueWatchingRowIdx &&
            focusedCol === index
          }
        />
      </View>
    ),
    [
      continueWatchingChannels.length,
      itemGap,
      handleChannelPress,
      handleOpenChannelOptions,
      continueWatchingRowIdx,
      isScreenFocused,
      isAnyModalOpen,
      activeZone,
      focusedRow,
      focusedCol,
    ]
  );

  const renderFeaturedItem = useCallback(
    ({ item, index }: { item: Channel; index: number }) => (
      <View style={{ marginRight: index < featuredChannels.length - 1 ? itemGap : 0 }}>
        <ChannelCard
          channel={item}
          onPress={handleChannelPress}
          onOptionsPress={handleOpenChannelOptions}
          index={index}
          rowIndex={featuredRowIdx}
          isSpatialFocused={
            isScreenFocused &&
            !isAnyModalOpen &&
            activeZone === "content" &&
            focusedRow === featuredRowIdx &&
            focusedCol === index
          }
        />
      </View>
    ),
    [
      featuredChannels.length,
      itemGap,
      handleChannelPress,
      handleOpenChannelOptions,
      featuredRowIdx,
      isScreenFocused,
      isAnyModalOpen,
      activeZone,
      focusedRow,
      focusedCol,
    ]
  );

  const renderGroupItem = useCallback(
    ({ item: group, index }: { item: (typeof groups)[number]; index: number }) => (
      <View style={{ marginRight: index < groups.length - 1 ? GROUP_CARD_GAP : 0 }}>
        {isTV ? (
          <TVFocusable
            isSpatialFocused={
              isScreenFocused &&
              !isAnyModalOpen &&
              activeZone === "content" &&
              focusedRow === customGroupsRowIdx &&
              focusedCol === index
            }
            style={[
              styles.groupCard,
              {
                backgroundColor: colors.surface || colors.card,
                borderColor: "rgba(255, 179, 56, 0.2)",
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
                  ? "rgba(255, 179, 56, 0.12)"
                  : colors.surface || colors.card,
                borderColor: "rgba(255, 179, 56, 0.2)",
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
    [
      groups.length,
      isTV,
      isLarge,
      isScreenFocused,
      isAnyModalOpen,
      activeZone,
      focusedRow,
      focusedCol,
      customGroupsRowIdx,
      colors.surface,
      colors.card,
      colors.primary,
      colors.text,
      handleCustomGroupPress,
    ]
  );

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <ScrollView
        ref={mainScrollViewRef}
        style={styles.scrollView}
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
      >
        {/* Header Action Bar */}
        <View
          style={[
            styles.topHeader,
            isTV && { marginBottom: 8, paddingTop: 0, paddingHorizontal: 8 },
          ]}
          onLayout={recordRowOffset(headerRowIdx)}
        >
          <View style={[styles.headerLeft, isTV && styles.headerLeftTV]}>
            <View
              style={[
                styles.brandBadge,
                { backgroundColor: "rgba(255, 179, 56, 0.15)" },
                isTV && { marginBottom: 0, flexShrink: 0 },
              ]}
            >
              <Text style={[styles.brandBadgeText, { color: colors.primary }]}>🐾 DOGGYTV</Text>
            </View>
            <Text
              style={[
                styles.mainHeading,
                { color: colors.text, fontSize: isTV ? getFontSize(22) : isLarge ? getFontSize(26) : 22 },
                isTV && { flexShrink: 1 },
              ]}
              numberOfLines={1}
            >
              Cozy Live Channels
            </Text>
            {isTV && hasChannels && (
              <Text style={[styles.remoteHintInline, { color: colors.textSecondary }]} numberOfLines={1}>
                OK Play • Menu Options • ◀ Sidebar
              </Text>
            )}
          </View>

          {isTV ? (
            <TVFocusable
              isSpatialFocused={isRowActive(headerRowIdx) && focusedCol === 0}
              style={[
                styles.addPlaylistBtn,
                { backgroundColor: colors.primary, paddingHorizontal: 12, paddingVertical: 7, flexShrink: 0 },
              ]}
              focusedStyle={{ borderColor: colors.text }}
              onPress={() => setAddPlaylistModalVisible(true)}
            >
              <ListPlus size={16} color={colors.textInverted || "#12131C"} />
              <Text
                style={[
                  styles.addPlaylistBtnText,
                  { color: colors.textInverted || "#12131C", fontSize: getFontSize(14) },
                ]}
              >
                Add Playlist
              </Text>
            </TVFocusable>
          ) : (
            <Pressable
              style={[styles.addPlaylistBtn, { backgroundColor: colors.primary }]}
              onPress={() => setAddPlaylistModalVisible(true)}
            >
              <ListPlus size={16} color={colors.textInverted || "#12131C"} />
              <Text
                style={[
                  styles.addPlaylistBtnText,
                  { color: colors.textInverted || "#12131C", fontSize: isLarge ? 14 : 13 },
                ]}
              >
                Add Playlist
              </Text>
            </Pressable>
          )}
        </View>

        {!isTV && <PlaylistStatus />}

        {loading && !hasChannels ? (
          <View style={styles.loadingContainer}>
            <CuteLoadingIndicator message="Loading channels..." />
          </View>
        ) : error && !hasChannels ? (
          <CuteEmptyState
            icon="😿"
            title="Cat got the signal?"
            description={error || "Failed to load playlist channels."}
            actionLabel="Retry"
            onAction={onRefresh}
            isActionFocused={isRowActive(emptyActionRowIdx)}
          />
        ) : !hasChannels ? (
          <CuteEmptyState
            icon="🐶"
            title="Paws and relax!"
            description="Add an M3U playlist to start watching your favorite live channels."
            actionLabel="Add Custom Playlist"
            onAction={() => setAddPlaylistModalVisible(true)}
            isActionFocused={isRowActive(emptyActionRowIdx)}
          />
        ) : (
          <>
            {/* Continue Watching Section */}
            {showContinueWatching && (
              <View
                style={[styles.section, (isTV || isLarge) && { marginBottom: 10 }]}
                onLayout={recordRowOffset(continueWatchingRowIdx)}
              >
                <Text
                  style={[
                    styles.sectionTitle,
                    {
                      color: colors.text,
                      fontSize: 18,
                    },
                  ]}
                >
                  Continue Watching
                </Text>
                <FlatList
                  ref={continueListRef}
                  horizontal
                  data={continueWatchingChannels}
                  keyExtractor={(item) => item.id}
                  renderItem={renderContinueItem}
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
            )}

            {/* My Custom Groups Carousel */}
            {showCustomGroups && (
              <View
                style={[styles.section, (isTV || isLarge) && { marginBottom: 10 }]}
                onLayout={recordRowOffset(customGroupsRowIdx)}
              >
                <View style={styles.sectionHeaderRow}>
                  <Text
                    style={[
                      styles.sectionTitle,
                      {
                        color: colors.text,
                        fontSize: 18,
                      },
                    ]}
                  >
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
                  removeClippedSubviews={false}
                  getItemLayout={(_d, index) => ({ length: groupStep, offset: groupStep * index, index })}
                  onScrollToIndexFailed={({ index }) => {
                    groupsListRef.current?.scrollToOffset({
                      offset: Math.max(0, index * groupStep - 40),
                      animated: true,
                    });
                  }}
                  contentContainerStyle={styles.horizontalListContent}
                  renderItem={renderGroupItem}
                />
              </View>
            )}

            {/* Featured Channels Section */}
            {featuredChannels.length > 0 && (
              <View
                style={[styles.section, (isTV || isLarge) && { marginBottom: 10 }]}
                onLayout={recordRowOffset(featuredRowIdx)}
              >
                <Text
                  style={[
                    styles.sectionTitle,
                    {
                      color: colors.text,
                      fontSize: 18,
                    },
                  ]}
                >
                  Featured Channels
                </Text>
                <FlatList
                  ref={featuredListRef}
                  horizontal
                  data={featuredChannels}
                  keyExtractor={(item) => item.id}
                  renderItem={renderFeaturedItem}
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
            )}

            {/* Category Rows */}
            {categories.map((category, index) => {
              const rowIdx = index + firstCategoryRowIdx;
              return (
                <View key={category} onLayout={recordRowOffset(rowIdx)}>
                  <CategoryList
                    category={category}
                    channels={categoryChannelsMap[category] || []}
                    onChannelPress={handleChannelPress}
                    onOptionsPress={handleOpenChannelOptions}
                    categoryIndex={rowIdx}
                    focusedCol={isRowActive(rowIdx) ? focusedCol : undefined}
                  />
                </View>
              );
            })}

            <Footer />
          </>
        )}
      </ScrollView>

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
  scrollView: {
    flex: 1,
  },
  content: {
    padding: 16,
  },
  topHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 16,
    paddingTop: 6,
    paddingHorizontal: 10,
  },
  headerLeft: {
    flexDirection: "column",
    alignItems: "flex-start",
  },
  headerLeftTV: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flexShrink: 1,
    overflow: "hidden",
    marginRight: 12,
  },
  remoteHintInline: {
    fontSize: 14,
    fontWeight: "500",
    marginLeft: 6,
    flexShrink: 1,
  },
  brandBadge: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 8,
    marginBottom: 4,
  },
  brandBadgeText: {
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  mainHeading: {
    fontWeight: "800",
    letterSpacing: -0.5,
  },
  addPlaylistBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 12,
  },
  addPlaylistBtnText: {
    fontWeight: "700",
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
