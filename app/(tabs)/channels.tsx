import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { StyleSheet, View, Text, FlatList, Pressable, ActivityIndicator, Dimensions, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Video, ResizeMode } from "expo-av";
import { useTheme } from "@/context/theme-context";
import { usePlaylistStore } from "@/store/playlist-store";
import { Channel } from "@/types/channel";
import { TVFocusable } from "@/components/TVFocusable";
import {
  isTVDevice,
  isLargeScreen,
  isGoogleTV,
  TV_SAFE_MARGIN_X,
  TV_SAFE_MARGIN_Y,
  TV_SIDEBAR_COLLAPSED_WIDTH,
} from "@/utils/tv-utils";
import { Image } from "expo-image";
import { Play, Tv2, MoreVertical } from "lucide-react-native";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { useIsFocused } from "@react-navigation/native";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useCustomGroupStore } from "@/store/custom-group-store";
import { ChannelContextMenuModal } from "@/components/ChannelContextMenuModal";
import { AddToGroupModal } from "@/components/AddToGroupModal";
import { parseChannelCategories, formatChannelCategories } from "@/utils/category-utils";

const CATEGORY_ITEM_HEIGHT = 38;
const CHANNEL_ITEM_HEIGHT = 50;

export default function ChannelsScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const playlists = usePlaylistStore((s) => s.playlists);
  const loading = usePlaylistStore((s) => s.loading);
  const groups = useCustomGroupStore((s) => s.groups);
  const selectedGroupId = useCustomGroupStore((s) => s.selectedGroupId);
  const setSelectedGroupId = useCustomGroupStore((s) => s.setSelectedGroupId);
  const activeZone = useTVNavigationStore((s) => s.activeZone);
  const setActiveZone = useTVNavigationStore((s) => s.setActiveZone);
  const setSidebarIndex = useTVNavigationStore((s) => s.setSidebarIndex);
  const focusScopeStackLength = useTVNavigationStore((s) => s.focusScopeStack.length);

  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const isScreenFocused = useIsFocused();

  // Modals
  const [selectedMenuChannel, setSelectedMenuChannel] = useState<Channel | null>(null);
  const [menuModalVisible, setMenuModalVisible] = useState(false);
  const [selectedGroupChannel, setSelectedGroupChannel] = useState<Channel | null>(null);
  const [groupModalVisible, setGroupModalVisible] = useState(false);
  const isAnyModalOpen = menuModalVisible || groupModalVisible;

  // Tivimate focused channel for preview
  const [focusedChannel, setFocusedChannel] = useState<Channel | null>(null);
  const [dimensions, setDimensions] = useState(Dimensions.get("window"));
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingCategoryPreviewRef = useRef(false);
  const previewVideoRef = useRef<Video>(null);

  const isTV = isTVDevice() || isGoogleTV() || isLargeScreen();
  const isTivimateLayout = isTV;

  const safePlaylists = useMemo(() => (Array.isArray(playlists) ? playlists : []), [playlists]);
  const allChannels = useMemo(
    () =>
      safePlaylists.flatMap((playlist) =>
        Array.isArray(playlist?.channels) ? playlist.channels : []
      ),
    [safePlaylists]
  );

  const { categories, channelsByCategory } = useMemo(() => {
    const map = new Map<string, Channel[]>();
    for (const channel of allChannels) {
      const parsed = parseChannelCategories(channel?.category);
      for (const cat of parsed) {
        const list = map.get(cat);
        if (list) {
          list.push(channel);
        } else {
          map.set(cat, [channel]);
        }
      }
    }
    return {
      categories: Array.from(map.keys()).sort(),
      channelsByCategory: map,
    };
  }, [allChannels]);

  const activeCustomGroup = selectedGroupId
    ? groups.find((g) => g.id === selectedGroupId)
    : null;

  const filteredChannels = useMemo(() => {
    if (activeCustomGroup) {
      return allChannels.filter((channel) => activeCustomGroup.channelIds.includes(channel.id));
    }
    if (selectedCategory) {
      return channelsByCategory.get(selectedCategory) ?? [];
    }
    return allChannels;
  }, [allChannels, activeCustomGroup, selectedCategory, channelsByCategory]);

  interface FilterItem {
    id: string | null;
    type: "all" | "group" | "category";
    label: string;
    icon?: string;
    count?: number;
  }

  const allCategoriesList: FilterItem[] = useMemo(
    () => [
      { id: null, type: "all", label: "All Channels" },
      ...groups.map((g) => ({
        id: g.id,
        type: "group" as const,
        label: `${g.icon || "📁"} ${g.name} (${g.channelIds.length})`,
        count: g.channelIds.length,
      })),
      ...categories.map((c) => ({
        id: c,
        type: "category" as const,
        label: c,
      })),
    ],
    [groups, categories]
  );

  const [activeColumn, setActiveColumn] = useState<number>(0); // 0 = categories, 1 = channels
  const [focusedCategoryIdx, setFocusedCategoryIdx] = useState<number>(0);
  const [focusedChannelIdx, setFocusedChannelIdx] = useState<number>(0);

  const categoriesFlatListRef = useRef<FlatList<FilterItem>>(null);
  const channelsFlatListRef = useRef<FlatList<Channel>>(null);

  // Reconcile selected group/category and keep focusedCategoryIdx synced after playlist/group changes
  useEffect(() => {
    if (selectedGroupId) {
      const idx = allCategoriesList.findIndex(
        (item) => item.type === "group" && item.id === selectedGroupId
      );
      if (idx >= 0) {
        if (selectedCategory !== null) {
          setSelectedCategory(null);
        }
        if (focusedCategoryIdx !== idx) {
          setFocusedCategoryIdx(idx);
          setFocusedChannelIdx(0);
        }
      } else {
        setSelectedGroupId(null);
        setFocusedCategoryIdx(0);
        setFocusedChannelIdx(0);
      }
    } else if (selectedCategory) {
      const idx = allCategoriesList.findIndex(
        (item) => item.type === "category" && item.id === selectedCategory
      );
      if (idx === -1) {
        setSelectedCategory(null);
        setFocusedCategoryIdx(0);
        setFocusedChannelIdx(0);
      } else if (focusedCategoryIdx !== idx) {
        setFocusedCategoryIdx(idx);
      }
    } else if (focusedCategoryIdx !== 0) {
      setFocusedCategoryIdx(0);
    }
  }, [allCategoriesList, selectedCategory, selectedGroupId, focusedCategoryIdx, setSelectedGroupId]);

  // Never strand Column 1 focus inside an empty channel list
  useEffect(() => {
    if (activeColumn === 1 && filteredChannels.length === 0) {
      setActiveColumn(0);
    }
  }, [activeColumn, filteredChannels.length]);

  // Listen for dimension changes
  useEffect(() => {
    const subscription = Dimensions.addEventListener("change", ({ window }) => {
      setDimensions(window);
    });
    return () => subscription.remove();
  }, []);

  // Keep focusedChannel valid when filteredChannels changes, without bypassing
  // a pending debounced Column 0 category switch.
  useEffect(() => {
    if (filteredChannels.length === 0) {
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
        debounceTimer.current = null;
      }
      pendingCategoryPreviewRef.current = false;
      setFocusedChannel(null);
      setFocusedChannelIdx(0);
    } else if (
      !pendingCategoryPreviewRef.current &&
      (!focusedChannel || !filteredChannels.some((c) => c.id === focusedChannel.id))
    ) {
      setFocusedChannel(filteredChannels[0]);
      setFocusedChannelIdx(0);
    }
  }, [filteredChannels, focusedChannel]);

  // Clean up debounce timer on unmount
  useEffect(() => {
    return () => {
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
      }
    };
  }, []);

  const handleChannelPress = useCallback(
    (channelId: string) => {
      router.push(`/player?id=${channelId}`);
    },
    [router]
  );

  const debouncedSetFocusedChannel = useCallback((channel: Channel | null) => {
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current);
    }
    if (!channel) {
      pendingCategoryPreviewRef.current = false;
      setFocusedChannel(null);
      return;
    }
    debounceTimer.current = setTimeout(() => {
      pendingCategoryPreviewRef.current = false;
      setFocusedChannel(channel);
    }, 600);
  }, []);

  const handleChannelFocus = (channel: Channel) => {
    debouncedSetFocusedChannel(channel);
  };

  // Auto-scroll channels list when focusedChannelIdx changes
  useEffect(() => {
    if (
      isTivimateLayout &&
      activeZone === "content" &&
      activeColumn === 1 &&
      channelsFlatListRef.current &&
      filteredChannels.length > 0
    ) {
      const idx = Math.min(focusedChannelIdx, filteredChannels.length - 1);
      try {
        channelsFlatListRef.current.scrollToIndex({
          index: idx,
          animated: true,
          viewPosition: 0.5,
        });
      } catch {
        channelsFlatListRef.current.scrollToOffset({
          offset: Math.max(0, idx * CHANNEL_ITEM_HEIGHT - 80),
          animated: true,
        });
      }
    }
  }, [focusedChannelIdx, activeColumn, activeZone, isTivimateLayout, filteredChannels.length]);

  // Auto-scroll categories list when focusedCategoryIdx changes
  useEffect(() => {
    if (
      isTivimateLayout &&
      activeZone === "content" &&
      activeColumn === 0 &&
      categoriesFlatListRef.current &&
      allCategoriesList.length > 0
    ) {
      const idx = Math.min(focusedCategoryIdx, allCategoriesList.length - 1);
      try {
        categoriesFlatListRef.current.scrollToIndex({
          index: idx,
          animated: true,
          viewPosition: 0.5,
        });
      } catch {
        categoriesFlatListRef.current.scrollToOffset({
          offset: Math.max(0, idx * CATEGORY_ITEM_HEIGHT - 80),
          animated: true,
        });
      }
    }
  }, [focusedCategoryIdx, activeColumn, activeZone, isTivimateLayout, allCategoriesList.length]);

  const handleSelectFilterItem = useCallback(
    (item: FilterItem, index: number, immediatePreview: boolean = true) => {
      setFocusedCategoryIdx(index);
      const updatePreview = (ch: Channel | null) => {
        if (immediatePreview) {
          if (debounceTimer.current) clearTimeout(debounceTimer.current);
          pendingCategoryPreviewRef.current = false;
          setFocusedChannel(ch);
        } else {
          pendingCategoryPreviewRef.current = Boolean(ch);
          debouncedSetFocusedChannel(ch);
        }
      };
      if (item.type === "group") {
        setSelectedGroupId(item.id);
        setSelectedCategory(null);
        const group = groups.find((g) => g.id === item.id);
        const newChannels = group ? allChannels.filter((c) => group.channelIds.includes(c.id)) : [];
        updatePreview(newChannels[0] || null);
        setFocusedChannelIdx(0);
      } else if (item.type === "category") {
        setSelectedGroupId(null);
        setSelectedCategory(item.id);
        const newChannels = item.id ? channelsByCategory.get(item.id) ?? [] : allChannels;
        updatePreview(newChannels[0] || null);
        setFocusedChannelIdx(0);
      } else {
        setSelectedGroupId(null);
        setSelectedCategory(null);
        updatePreview(allChannels[0] || null);
        setFocusedChannelIdx(0);
      }
    },
    [allChannels, channelsByCategory, groups, debouncedSetFocusedChannel, setSelectedGroupId]
  );

  const handleUp = () => {
    if (activeColumn === 0) {
      if (focusedCategoryIdx > 0) {
        const nextIdx = focusedCategoryIdx - 1;
        setFocusedCategoryIdx(nextIdx);
        handleSelectFilterItem(allCategoriesList[nextIdx], nextIdx, false);
      }
    } else {
      if (focusedChannelIdx > 0) {
        const nextIdx = focusedChannelIdx - 1;
        setFocusedChannelIdx(nextIdx);
        if (filteredChannels[nextIdx]) {
          handleChannelFocus(filteredChannels[nextIdx]);
        }
      }
    }
  };

  const handleDown = () => {
    if (activeColumn === 0) {
      if (focusedCategoryIdx < allCategoriesList.length - 1) {
        const nextIdx = focusedCategoryIdx + 1;
        setFocusedCategoryIdx(nextIdx);
        handleSelectFilterItem(allCategoriesList[nextIdx], nextIdx, false);
      }
    } else {
      if (focusedChannelIdx < filteredChannels.length - 1) {
        const nextIdx = focusedChannelIdx + 1;
        setFocusedChannelIdx(nextIdx);
        if (filteredChannels[nextIdx]) {
          handleChannelFocus(filteredChannels[nextIdx]);
        }
      }
    }
  };

  const handleLeft = () => {
    if (activeColumn === 1) {
      setActiveColumn(0);
    } else if (activeColumn === 0) {
      setActiveZone("sidebar");
      setSidebarIndex(1); // Channels tab index
    }
  };

  const handleRight = () => {
    if (activeColumn === 0 && filteredChannels.length > 0) {
      setActiveColumn(1);
    }
  };

  const handleSelect = () => {
    if (activeColumn === 0) {
      const item = allCategoriesList[focusedCategoryIdx];
      if (item) {
        handleSelectFilterItem(item, focusedCategoryIdx);
        if (filteredChannels.length > 0) {
          setActiveColumn(1);
        }
      }
    } else {
      const channel = filteredChannels[focusedChannelIdx];
      if (channel) {
        handleChannelPress(channel.id);
      }
    }
  };

  useTVRemoteControl({
    onUp: handleUp,
    onDown: handleDown,
    onLeft: handleLeft,
    onRight: handleRight,
    onSelect: handleSelect,
    onMenu: () => {
      const channel = filteredChannels[focusedChannelIdx] || focusedChannel;
      if (channel) {
        setSelectedMenuChannel(channel);
        setMenuModalVisible(true);
      }
    },
    onBack: () => {
      if (activeColumn === 1) {
        setActiveColumn(0);
      } else {
        router.replace("/(tabs)");
      }
    },
    active:
      isTivimateLayout &&
      isScreenFocused &&
      activeZone === "content" &&
      focusScopeStackLength === 0 &&
      !isAnyModalOpen,
  });

  const renderCategoryItem = ({ item, index }: { item: FilterItem; index: number }) => {
    const isSelected =
      item.type === "group"
        ? selectedGroupId === item.id
        : item.type === "category"
        ? selectedCategory === item.id
        : selectedCategory === null && selectedGroupId === null;

    const isSpatialFocused =
      isTivimateLayout &&
      activeZone === "content" &&
      activeColumn === 0 &&
      focusedCategoryIdx === index &&
      focusScopeStackLength === 0;

    return (
      <TVFocusable
        isSpatialFocused={isSpatialFocused}
        style={[
          styles.categoryItem,
          isSelected && { backgroundColor: "rgba(255, 179, 56, 0.18)" },
        ]}
        focusedStyle={{ borderColor: colors.primary }}
        onPress={() => handleSelectFilterItem(item, index)}
      >
        <Text
          style={[
            styles.categoryItemText,
            {
              color: isSelected ? colors.primary : colors.text,
              fontWeight: isSelected ? "700" : "500",
            },
          ]}
          numberOfLines={1}
        >
          {item.label}
        </Text>
      </TVFocusable>
    );
  };

  const renderTivimateChannelItem = ({ item, index }: { item: Channel; index: number }) => {
    const isFocused = focusedChannel?.id === item.id;
    const isSpatialFocused =
      isTivimateLayout &&
      activeZone === "content" &&
      activeColumn === 1 &&
      focusedChannelIdx === index &&
      focusScopeStackLength === 0;

    return (
      <TVFocusable
        isSpatialFocused={isSpatialFocused}
        style={[
          styles.tivimateChannelItem,
          { height: CHANNEL_ITEM_HEIGHT - 4 },
          isFocused && { backgroundColor: "rgba(255, 179, 56, 0.1)" },
        ]}
        focusedStyle={{ borderColor: colors.primary }}
        onFocus={() => {
          setActiveColumn(1);
          setFocusedChannelIdx(index);
          handleChannelFocus(item);
        }}
        onPress={() => handleChannelPress(item.id)}
      >
        <View style={styles.channelRow}>
          {item.logo ? (
            <Image
              source={{ uri: item.logo }}
              style={styles.channelLogo}
              contentFit="contain"
              transition={0}
              cachePolicy="memory-disk"
              recyclingKey={item.id}
            />
          ) : (
            <View style={styles.channelLogoPlaceholder}>
              <Tv2 size={18} color={colors.text} />
            </View>
          )}
          <View style={styles.channelInfoText}>
            <Text style={[styles.channelName, { color: colors.text }]} numberOfLines={1}>
              {item.name}
            </Text>
            <Text style={styles.epgShortText} numberOfLines={1}>
              {formatChannelCategories(item.category, "Live Broadcast")}
            </Text>
          </View>
          {Platform.OS === "web" && (
            <Pressable
              style={styles.channelItemOptions}
              onPress={(e) => {
                e.stopPropagation();
                setSelectedMenuChannel(item);
                setMenuModalVisible(true);
              }}
              hitSlop={8}
            >
              <MoreVertical size={18} color={colors.textSecondary} />
            </Pressable>
          )}
          <Play
            size={16}
            color={isFocused ? colors.primary : "transparent"}
            style={styles.playIcon}
          />
        </View>
      </TVFocusable>
    );
  };

  const previewWebVideoRef = useRef<HTMLVideoElement>(null);
  const previewHlsRef = useRef<any>(null);

  // Web preview playback (pauses direct MP4 & destroys HLS when unfocused or modal open)
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const video = previewWebVideoRef.current;
    if (!focusedChannel?.url || !isScreenFocused || isAnyModalOpen) {
      if (video && typeof video.pause === "function") {
        video.pause();
      }
      if (previewHlsRef.current) {
        previewHlsRef.current.destroy();
        previewHlsRef.current = null;
      }
      return;
    }
    if (!video) return;

    video.muted = true;
    const isM3U8 =
      focusedChannel.url.toLowerCase().includes(".m3u8") ||
      focusedChannel.url.toLowerCase().includes("hls");

    if (!isM3U8) {
      video.src = focusedChannel.url;
      video.play().catch(() => {});
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = focusedChannel.url;
      video.play().catch(() => {});
    } else {
      try {
        const HlsModule = require("hls.js");
        const Hls = HlsModule.default || HlsModule;
        if (Hls && Hls.isSupported()) {
          if (previewHlsRef.current) {
            previewHlsRef.current.destroy();
          }
          const hls = new Hls({ enableWorker: true, lowLatencyMode: true });
          previewHlsRef.current = hls;
          hls.loadSource(focusedChannel.url);
          hls.attachMedia(video);
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            video.play().catch(() => {});
          });
        }
      } catch {
        // Fallback
      }
    }

    return () => {
      if (video && typeof video.pause === "function") {
        video.pause();
      }
      if (previewHlsRef.current) {
        previewHlsRef.current.destroy();
        previewHlsRef.current = null;
      }
    };
  }, [focusedChannel?.url, isScreenFocused, isAnyModalOpen]);

  const renderMobileCategoryItem = useCallback(
    ({ item, index }: { item: FilterItem; index: number }) => {
      const isSelected =
        item.type === "group"
          ? selectedGroupId === item.id
          : item.type === "category"
          ? selectedCategory === item.id
          : selectedCategory === null && selectedGroupId === null;
      return (
        <Pressable
          style={[
            styles.mobileCategoryTab,
            isSelected && { backgroundColor: colors.primary },
          ]}
          onPress={() => handleSelectFilterItem(item, index)}
        >
          <Text
            style={{
              color: isSelected ? colors.textInverted || "#12131C" : colors.text,
              fontWeight: isSelected ? "bold" : "normal",
            }}
          >
            {item.label}
          </Text>
        </Pressable>
      );
    },
    [
      selectedGroupId,
      selectedCategory,
      colors.primary,
      colors.textInverted,
      colors.text,
      handleSelectFilterItem,
    ]
  );

  const renderMobileChannelItem = useCallback(
    ({ item }: { item: Channel }) => (
      <Pressable
        style={[styles.mobileChannelCard, { borderBottomColor: colors.border }]}
        onPress={() => handleChannelPress(item.id)}
        onLongPress={() => {
          setSelectedMenuChannel(item);
          setMenuModalVisible(true);
        }}
      >
        {item.logo ? (
          <Image
            source={{ uri: item.logo }}
            style={styles.mobileLogo}
            contentFit="contain"
            transition={0}
            cachePolicy="memory-disk"
            recyclingKey={item.id}
          />
        ) : (
          <View style={styles.mobileLogoPlaceholder}>
            <Tv2 size={24} color={colors.text} />
          </View>
        )}
        <View style={styles.mobileTextCol}>
          <Text style={{ color: colors.text, fontWeight: "bold" }}>{item.name}</Text>
          <Text style={{ color: colors.textSecondary, fontSize: 14 }}>
            {formatChannelCategories(item.category, "General")}
          </Text>
        </View>
        <Pressable
          style={styles.mobileOptionsBtn}
          onPress={() => {
            setSelectedMenuChannel(item);
            setMenuModalVisible(true);
          }}
          hitSlop={8}
        >
          <MoreVertical size={20} color={colors.textSecondary} />
        </Pressable>
      </Pressable>
    ),
    [colors.border, colors.text, colors.textSecondary, handleChannelPress]
  );

  // Avoid unused warning for responsive resize state
  void dimensions;

  if (loading && !allChannels.length) {
    return (
      <SafeAreaView style={[styles.loadingContainer, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.loadingText, { color: colors.text }]}>Loading Playlist Channels...</Text>
      </SafeAreaView>
    );
  }

  // TIVIMATE SPLIT LAYOUT FOR TV/LANDSCAPE (Proportional for Fire TV 960x540 dp)
  if (isTivimateLayout) {
    const canPlayPreview = isScreenFocused && !isAnyModalOpen;
    return (
      <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={["left", "right", "bottom"]}>
        <View style={styles.tivimateWrapper}>
          {/* Left Column: Categories List */}
          <View style={[styles.categoriesLeftBar, { borderRightColor: colors.border }]}>
            <View style={styles.sidebarHeader}>
              <Text style={[styles.sidebarTitle, { color: colors.info }]}>Categories</Text>
            </View>
            <FlatList
              ref={categoriesFlatListRef}
              data={allCategoriesList}
              extraData={{ focusedCategoryIdx, selectedCategory, selectedGroupId, activeColumn, activeZone }}
              keyExtractor={(item, index) => item.id || `all-${index}`}
              renderItem={renderCategoryItem}
              showsVerticalScrollIndicator={false}
              removeClippedSubviews={false}
              initialNumToRender={12}
              maxToRenderPerBatch={12}
              windowSize={7}
              getItemLayout={(_data, index) => ({
                length: CATEGORY_ITEM_HEIGHT,
                offset: CATEGORY_ITEM_HEIGHT * index,
                index,
              })}
              onScrollToIndexFailed={({ index }) => {
                categoriesFlatListRef.current?.scrollToOffset({
                  offset: Math.max(0, index * CATEGORY_ITEM_HEIGHT - 80),
                  animated: true,
                });
              }}
              contentContainerStyle={styles.listPadding}
            />
          </View>

          {/* Right Column: Split Proportionally (Top 36% Preview/EPG, Bottom 64% Channel List) */}
          <View style={styles.contentRightColumn}>
            <View style={styles.previewTopHalf}>
              {focusedChannel ? (
                <View style={styles.previewContainer}>
                  <View style={styles.previewVideoBox}>
                    {Platform.OS === "web" ? (
                      <video
                        ref={previewWebVideoRef}
                        style={{
                          width: "100%",
                          height: "100%",
                          backgroundColor: "#000",
                          objectFit: "contain",
                        }}
                        playsInline
                        muted
                        autoPlay
                      />
                    ) : canPlayPreview ? (
                      <Video
                        ref={previewVideoRef}
                        source={{ uri: focusedChannel.url }}
                        style={styles.previewVideo}
                        resizeMode={ResizeMode.CONTAIN}
                        shouldPlay
                        isMuted
                      />
                    ) : (
                      <View style={styles.previewPausedPlaceholder}>
                        <Tv2 size={32} color={colors.textSecondary} />
                      </View>
                    )}
                  </View>
                  <View style={styles.previewDetails}>
                    <View style={styles.detailsHeader}>
                      {focusedChannel.logo && (
                        <Image
                          source={{ uri: focusedChannel.logo }}
                          style={styles.detailsLogo}
                          contentFit="contain"
                          transition={0}
                          cachePolicy="memory-disk"
                          recyclingKey={focusedChannel.id}
                        />
                      )}
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.detailsName, { color: colors.text }]} numberOfLines={1}>
                          {focusedChannel.name}
                        </Text>
                        <Text style={[styles.detailsCategory, { color: colors.info }]}>
                          {formatChannelCategories(focusedChannel.category, "General")}
                        </Text>
                      </View>
                    </View>
                    <Text style={[styles.epgTitle, { color: colors.text }]} numberOfLines={1}>
                      Live Program Broadcast
                    </Text>
                    <Text style={styles.epgDescription} numberOfLines={3}>
                      Press OK to play fullscreen, Left/Right to switch columns, Menu for options.
                    </Text>
                  </View>
                </View>
              ) : (
                <View style={styles.noFocusedChannel}>
                  <Tv2 size={44} color={colors.text} />
                  <Text style={{ color: colors.text, marginTop: 10 }}>No channel focused</Text>
                </View>
              )}
            </View>

            <View style={[styles.listBottomHalf, { borderTopColor: colors.border }]}>
              <FlatList
                ref={channelsFlatListRef}
                data={filteredChannels}
                extraData={{ focusedChannelIdx, focusedChannelId: focusedChannel?.id, activeColumn, activeZone }}
                keyExtractor={(item) => item.id}
                renderItem={renderTivimateChannelItem}
                ListEmptyComponent={
                  <View style={styles.emptyListContainer}>
                    <Text style={[styles.emptyListText, { color: colors.textSecondary }]}>
                      {activeCustomGroup
                        ? "No channels from your active playlists match this group."
                        : "No channels available in this category."}
                    </Text>
                  </View>
                }
                showsVerticalScrollIndicator={true}
                removeClippedSubviews={false}
                initialNumToRender={10}
                maxToRenderPerBatch={10}
                windowSize={7}
                getItemLayout={(_data, index) => ({
                  length: CHANNEL_ITEM_HEIGHT,
                  offset: CHANNEL_ITEM_HEIGHT * index,
                  index,
                })}
                onScrollToIndexFailed={({ index }) => {
                  channelsFlatListRef.current?.scrollToOffset({
                    offset: Math.max(0, index * CHANNEL_ITEM_HEIGHT - 80),
                    animated: true,
                  });
                }}
                contentContainerStyle={styles.channelListPadding}
              />
            </View>
          </View>
        </View>

        <ChannelContextMenuModal
          visible={menuModalVisible}
          channel={selectedMenuChannel}
          currentGroupId={selectedGroupId}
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

  // STANDARD MOBILE PORTRAIT LAYOUT
  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={["top"]}>
      <View style={[styles.mobileCategoryBar, { borderBottomColor: colors.border }]}>
        <FlatList
          horizontal
          showsHorizontalScrollIndicator={false}
          data={allCategoriesList}
          keyExtractor={(item, index) => item.id || `all-${index}`}
          renderItem={renderMobileCategoryItem}
        />
      </View>

      <FlatList
        data={filteredChannels}
        keyExtractor={(item) => item.id}
        renderItem={renderMobileChannelItem}
        ListEmptyComponent={
          <View style={styles.emptyListContainer}>
            <Text style={[styles.emptyListText, { color: colors.textSecondary }]}>
              {activeCustomGroup
                ? "No channels from your active playlists match this group."
                : "No channels available in this category."}
            </Text>
          </View>
        }
      />

      <ChannelContextMenuModal
        visible={menuModalVisible}
        channel={selectedMenuChannel}
        currentGroupId={selectedGroupId}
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
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  loadingText: {
    marginTop: 16,
    fontSize: 16,
  },
  tivimateWrapper: {
    flex: 1,
    flexDirection: "row",
  },
  categoriesLeftBar: {
    width: 232,
    height: "100%",
    borderRightWidth: 1,
    paddingVertical: TV_SAFE_MARGIN_Y,
    paddingLeft: TV_SIDEBAR_COLLAPSED_WIDTH + 6,
  },
  sidebarHeader: {
    paddingHorizontal: 10,
    marginBottom: 6,
  },
  sidebarTitle: {
    fontSize: 16,
    fontWeight: "bold",
  },
  listPadding: {
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  channelListPadding: {
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  categoryItem: {
    height: CATEGORY_ITEM_HEIGHT - 4,
    justifyContent: "center",
    paddingHorizontal: 10,
    marginVertical: 2,
    borderRadius: 8,
  },
  categoryItemText: {
    fontSize: 14,
    fontWeight: "500",
  },
  contentRightColumn: {
    flex: 1,
    height: "100%",
    paddingRight: TV_SAFE_MARGIN_X,
    paddingTop: TV_SAFE_MARGIN_Y,
    paddingBottom: TV_SAFE_MARGIN_Y,
  },
  previewTopHalf: {
    flex: 0.36,
    paddingVertical: 6,
    paddingLeft: 12,
  },
  previewContainer: {
    flex: 1,
    flexDirection: "row",
    gap: 14,
  },
  previewVideoBox: {
    height: "100%",
    aspectRatio: 16 / 9,
    backgroundColor: "#000",
    borderRadius: 10,
    overflow: "hidden",
  },
  previewVideo: {
    width: "100%",
    height: "100%",
  },
  previewPausedPlaceholder: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#12131C",
  },
  previewDetails: {
    flex: 1,
    justifyContent: "center",
  },
  detailsHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 6,
  },
  detailsLogo: {
    width: 46,
    height: 34,
    borderRadius: 6,
    backgroundColor: "rgba(0,0,0,0.1)",
  },
  detailsName: {
    fontSize: 16,
    fontWeight: "bold",
  },
  detailsCategory: {
    fontSize: 14,
    fontWeight: "600",
  },
  epgTitle: {
    fontSize: 14,
    fontWeight: "600",
    marginVertical: 2,
  },
  epgDescription: {
    fontSize: 14,
    color: "#9D9791",
    lineHeight: 18,
  },
  noFocusedChannel: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  emptyListContainer: {
    paddingVertical: 32,
    paddingHorizontal: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyListText: {
    fontSize: 14,
    textAlign: "center",
  },
  listBottomHalf: {
    flex: 0.64,
    borderTopWidth: 1,
  },
  tivimateChannelItem: {
    paddingHorizontal: 10,
    marginVertical: 2,
    justifyContent: "center",
    borderRadius: 8,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255, 255, 255, 0.03)",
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
    color: "#9D9791",
    marginTop: 1,
  },
  playIcon: {
    marginLeft: 8,
  },
  mobileCategoryBar: {
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(0,0,0,0.05)",
  },
  mobileCategoryTab: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    marginHorizontal: 4,
    borderRadius: 20,
    backgroundColor: "rgba(0,0,0,0.03)",
  },
  mobileChannelCard: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    borderBottomWidth: 1,
  },
  mobileLogo: {
    width: 50,
    height: 38,
    marginRight: 12,
  },
  mobileLogoPlaceholder: {
    width: 50,
    height: 38,
    marginRight: 12,
    backgroundColor: "rgba(0,0,0,0.05)",
    justifyContent: "center",
    alignItems: "center",
  },
  mobileTextCol: {
    flex: 1,
  },
  channelItemOptions: {
    padding: 8,
    marginRight: 4,
  },
  mobileOptionsBtn: {
    padding: 8,
  },
});
