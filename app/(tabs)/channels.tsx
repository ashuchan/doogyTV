import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { AppState, StyleSheet, View, Text, FlatList, Pressable, ActivityIndicator, Dimensions, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Video, ResizeMode } from "expo-av";
import { useTheme } from "@/context/theme-context";
import { usePlaylistStore, getPlaylistIndex } from "@/store/playlist-store";
import { Channel } from "@/types/channel";
import { TVFocusable } from "@/components/TVFocusable";
import {
  isTVDevice,
  isLargeScreen,
  isGoogleTV,
  TV_COLORS,
  TV_OVERSCAN_X,
  TV_OVERSCAN_Y,
  TV_SAFE_MARGIN_X,
  TV_SAFE_MARGIN_Y,
  TV_SIDEBAR_COLLAPSED_WIDTH,
} from "@/utils/tv-utils";
import { Image } from "expo-image";
import { Tv2, MoreVertical } from "lucide-react-native";
import {
  ChannelCategoryRow,
  JioChannelRow,
  TivimateChannelRow,
  computeListScrollTarget,
  type FilterRowItem,
} from "@/components/ChannelsListRows";
import { tvMemory } from "@/modules/tv-memory";
import { epgService, isIptvEpgBuildEnabled } from "@/services/epg-service";
import { EpgNowNextPanel } from "@/components/EpgNowNextPanel";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { useIsFocused } from "@react-navigation/native";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useCustomGroupStore } from "@/store/custom-group-store";
import { useJioTVStore } from "@/store/jio-tv-store";
import {
  extractJioTVChannelId,
  getJioTVAdapter,
  getJioTVNativePlayerView,
  isJioTVChannelId,
} from "@/services/jiotv-adapter";
import { filterJioTVChannels } from "@/services/unified-channels";
import { ChannelContextMenuModal } from "@/components/ChannelContextMenuModal";
import { AddToGroupModal } from "@/components/AddToGroupModal";
import { JioTVLanguagePickerModal } from "@/components/JioTVLanguagePickerModal";
import { JioTVChannelJumpModal } from "@/components/JioTVChannelJumpModal";
import { formatChannelCategories } from "@/utils/category-utils";
import { catalogDb } from "@/services/catalog-db";

const CATEGORY_ITEM_HEIGHT = 38;
const CHANNEL_ITEM_HEIGHT = 50;
const JIO_CHANNEL_ITEM_HEIGHT = 54;
const CATEGORY_LIST_PADDING_TOP = 4;
const CHANNEL_LIST_PADDING_TOP = 6;
const RAPID_REPEAT_MS = 450;
const OVERSCAN_X = TV_OVERSCAN_X ?? 48;
const OVERSCAN_Y = TV_OVERSCAN_Y ?? 27;
const SIDEBAR_OFFSET = (TV_SIDEBAR_COLLAPSED_WIDTH ?? 96) + 6;
const EPG_DWELL_MS = 300;
const PREVIEW_DWELL_MS = 1200;
export const IPTV_PREVIEW_DWELL_MS = 1000;
export const CATEGORY_COMMIT_DEBOUNCE_MS = 450;
const JUMP_COMMIT_MS = 1500;

function formatProgramTime(epochMs: number): string {
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return "";
  const h = d.getHours();
  const m = d.getMinutes();
  const ampm = h >= 12 ? "PM" : "AM";
  const hr12 = h % 12 === 0 ? 12 : h % 12;
  return `${hr12}:${m < 10 ? "0" : ""}${m} ${ampm}`;
}

export default function ChannelsScreen() {
  const router = useRouter();
  const { theme, colors } = useTheme();
  const playlists = usePlaylistStore((s) => s.playlists);
  const loading = usePlaylistStore((s) => s.loading);
  const pagedChannels = usePlaylistStore((s) => s.pagedChannels);
  const pagedHasMore = usePlaylistStore((s) => s.pagedHasMore);
  const storeCategories = usePlaylistStore((s) => s.categories);
  const loadCategoryChannels = usePlaylistStore((s) => s.loadCategoryChannels);
  const loadMoreChannels = usePlaylistStore((s) => s.loadMoreChannels);
  const groups = useCustomGroupStore((s) => s.groups);
  const selectedGroupId = useCustomGroupStore((s) => s.selectedGroupId);
  const setSelectedGroupId = useCustomGroupStore((s) => s.setSelectedGroupId);
  const activeZone = useTVNavigationStore((s) => s.activeZone);
  const activeSource = useTVNavigationStore((s) => s.activeSource);
  const setActiveZone = useTVNavigationStore((s) => s.setActiveZone);
  const setSidebarIndex = useTVNavigationStore((s) => s.setSidebarIndex);
  const topScope = useTVNavigationStore(
    (s) => s.focusScopeStack[s.focusScopeStack.length - 1]
  );

  const jioCatalog = useJioTVStore((s) => s.catalog);
  const jioCategories = useJioTVStore((s) => s.categories);
  const jioLanguages = useJioTVStore((s) => s.languages);
  const jioSelectedLanguage = useJioTVStore((s) => s.selectedLanguage);
  const jioSelectedCategory = useJioTVStore((s) => s.selectedCategory);
  const jioSetSelectedLanguage = useJioTVStore((s) => s.setSelectedLanguage);
  const jioSetSelectedCategory = useJioTVStore((s) => s.setSelectedCategory);
  const jioClearFilters = useJioTVStore((s) => s.clearFilters);
  const jioEpgByChannel = useJioTVStore((s) => s.epgByChannel);
  const jioLoadEpg = useJioTVStore((s) => s.loadEpg);
  const jioPreviewEnabled = useJioTVStore((s) => s.previewEnabled);
  const jioIsLowRam = useJioTVStore((s) => s.isLowRamDevice);
  const jioAuthState = useJioTVStore((s) => s.authState);
  const jioSyncing = useJioTVStore((s) => s.syncing);
  const jioSyncCatalog = useJioTVStore((s) => s.syncCatalog);
  const jioLoadCatalogFromCache = useJioTVStore((s) => s.loadCatalogFromCache);

  const isJioTVMode = activeSource === "jiotv";
  const focusScopeStackLength = topScope === undefined ? 0 : 1;

  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const isScreenFocused = useIsFocused();

  // Modals
  const [selectedMenuChannel, setSelectedMenuChannel] = useState<Channel | null>(null);
  const [menuModalVisible, setMenuModalVisible] = useState(false);
  const [selectedGroupChannel, setSelectedGroupChannel] = useState<Channel | null>(null);
  const [groupModalVisible, setGroupModalVisible] = useState(false);
  const [languageModalVisible, setLanguageModalVisible] = useState(false);
  const [jumpModalVisible, setJumpModalVisible] = useState(false);
  const isAnyModalOpen =
    menuModalVisible ||
    groupModalVisible ||
    languageModalVisible ||
    jumpModalVisible ||
    focusScopeStackLength > 0;

  // JioTV state
  const [jioActiveCol, setJioActiveCol] = useState<0 | 1>(0);
  const [jioCol0Idx, setJioCol0Idx] = useState(1);
  const [jioCol1Idx, setJioCol1Idx] = useState(0);
  const [jioEmptyActionIdx, setJioEmptyActionIdx] = useState<0 | 1>(0);
  const [jioJumpDigits, setJioJumpDigits] = useState("");
  const [jioPreviewReady, setJioPreviewReady] = useState(false);
  const [appState, setAppState] = useState<string>(AppState.currentState || "active");
  const isForeground = appState !== "background" && appState !== "inactive";
  const jioEpgTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jioPreviewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jioPreviewChannelRef = useRef<string | null>(null);
  const jioNavigatingToPlayerRef = useRef(false);
  const openingGuideRef = useRef(false);
  const jioJumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jioCategoriesListRef = useRef<FlatList<JioFilterItem>>(null);
  const jioChannelsListRef = useRef<FlatList<Channel>>(null);

  // Tivimate focused channel for metadata (0ms) and dwell-gated live preview (1000ms)
  const [focusedChannel, setFocusedChannel] = useState<Channel | null>(null);
  const [previewReadyChannelId, setPreviewReadyChannelId] = useState<string | null>(null);
  const [previewDecryptedUrl, setPreviewDecryptedUrl] = useState<string | null>(null);
  const [previewSuspendedForMemory, setPreviewSuspendedForMemory] = useState(false);
  const [previewErrorChannelId, setPreviewErrorChannelId] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState(Dimensions.get("window"));
  const previewDwellTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewVideoRef = useRef<Video>(null);
  const hasActivePreviewRef = useRef(false);
  const lastPreviewChannelIdRef = useRef<string | undefined>(undefined);
  const categoryCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingCategoryIdxRef = useRef<number | null>(null);
  const categoriesViewportHeightRef = useRef(0);
  const categoriesScrollOffsetRef = useRef(0);
  const categoriesLastNavMsRef = useRef(0);
  const categoriesRapidRepeatRef = useRef(false);
  const channelsViewportHeightRef = useRef(0);
  const channelsScrollOffsetRef = useRef(0);
  const channelsLastNavMsRef = useRef(0);
  const channelsRapidRepeatRef = useRef(false);
  const jioCategoriesViewportHeightRef = useRef(0);
  const jioCategoriesScrollOffsetRef = useRef(0);
  const jioCategoriesLastNavMsRef = useRef(0);
  const jioCategoriesRapidRepeatRef = useRef(false);
  const jioChannelsViewportHeightRef = useRef(0);
  const jioChannelsScrollOffsetRef = useRef(0);
  const jioChannelsLastNavMsRef = useRef(0);
  const jioChannelsRapidRepeatRef = useRef(false);

  const [epgNowTitles, setEpgNowTitles] = useState<Record<string, string>>({});
  const epgNowTitlesRef = useRef<Record<string, string>>({});
  const epgBatchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleEpgTitleFetch = useCallback((channels: Channel[]) => {
    if (epgBatchTimerRef.current) clearTimeout(epgBatchTimerRef.current);
    epgBatchTimerRef.current = setTimeout(async () => {
      if (!channels || channels.length === 0) return;
      const missing = channels.filter((ch) => !epgNowTitlesRef.current[ch.id]);
      if (missing.length === 0) return;
      const batch = missing.slice(0, 20);
      try {
        const results = await Promise.all(
          batch.map(async (ch) => {
            try {
              const res = await epgService.getNowNext(ch);
              return { id: ch.id, title: res?.now?.title || "" };
            } catch {
              return { id: ch.id, title: "" };
            }
          })
        );
        let changed = false;
        const nextTitles = { ...epgNowTitlesRef.current };
        for (const r of results) {
          if (r.title && nextTitles[r.id] !== r.title) {
            nextTitles[r.id] = r.title;
            changed = true;
          }
        }
        if (changed) {
          epgNowTitlesRef.current = nextTitles;
          setEpgNowTitles(nextTitles);
        }
      } catch {
        // Safe fail-closed
      }
    }, 300);
  }, []);

  useEffect(() => {
    return () => {
      if (epgBatchTimerRef.current) clearTimeout(epgBatchTimerRef.current);
    };
  }, []);

  const handleEpgMappingSaved = useCallback(
    (ch: Channel) => {
      const nextTitles = { ...epgNowTitlesRef.current };
      delete nextTitles[ch.id];
      epgNowTitlesRef.current = nextTitles;
      setEpgNowTitles(nextTitles);
      scheduleEpgTitleFetch([ch]);
    },
    [scheduleEpgTitleFetch]
  );

  const flatListBudget = useMemo(() => tvMemory.getBudget().flatList, []);
  const isNativeLowRam = useMemo(
    () => tvMemory.getCapabilities().isLowRamDevice,
    []
  );
  // Override generic config/memory-budget.json windowSize=5 down to 3 on low-RAM TVs
  // to reduce mounted off-screen Views & Glide textures (measured 4.37% jank on AFTSS).
  const effectiveWindowSize = isNativeLowRam
    ? Math.min(3, flatListBudget.windowSize)
    : flatListBudget.windowSize;

  const isTV = isTVDevice() || isGoogleTV() || isLargeScreen();
  const isTivimateLayout = isTV;

  const safePlaylists = useMemo(() => (Array.isArray(playlists) ? playlists : []), [playlists]);
  const playlistIndex = useMemo(() => getPlaylistIndex(safePlaylists), [safePlaylists]);
  const allChannels = playlistIndex.allChannels;
  const categories = playlistIndex.categories;

  const activeCustomGroup = selectedGroupId
    ? groups.find((g) => g.id === selectedGroupId)
    : null;

  const [customGroupChannels, setCustomGroupChannels] = useState<Channel[]>([]);

  useEffect(() => {
    if (!activeCustomGroup || activeCustomGroup.channelIds.length === 0) {
      setCustomGroupChannels([]);
      return;
    }
    let cancelled = false;
    const inMem = activeCustomGroup.channelIds
      .map((id) => playlistIndex.channelById.get(id))
      .filter((ch): ch is Channel => Boolean(ch));
    if (inMem.length === activeCustomGroup.channelIds.length) {
      setCustomGroupChannels(inMem);
      return;
    }
    catalogDb
      .getChannelsByIds(activeCustomGroup.channelIds)
      .then((channels) => {
        if (!cancelled) {
          setCustomGroupChannels(channels);
        }
      })
      .catch(console.error);
    return () => {
      cancelled = true;
    };
  }, [activeCustomGroup, playlistIndex]);

  useEffect(() => {
    if (isJioTVMode || activeCustomGroup) return;
    loadCategoryChannels(selectedCategory).catch(console.error);
  }, [selectedCategory, activeCustomGroup, isJioTVMode, loadCategoryChannels]);

  const filteredChannels = useMemo(() => {
    if (safePlaylists.length === 0) {
      return [];
    }
    if (activeCustomGroup) {
      if (customGroupChannels.length > 0) return customGroupChannels;
      return activeCustomGroup.channelIds
        .map((id) => playlistIndex.channelById.get(id))
        .filter((ch): ch is Channel => Boolean(ch));
    }
    if (allChannels.length > 0) {
      if (selectedCategory) {
        return playlistIndex.channelsByCategory[selectedCategory] ?? [];
      }
      return allChannels;
    }
    // SQLite-backed viewport pagination (< 1 MB RAM)
    if (pagedChannels.length > 0) {
      return pagedChannels;
    }
    return [];
  }, [
    safePlaylists.length,
    allChannels,
    playlistIndex,
    activeCustomGroup,
    customGroupChannels,
    pagedChannels,
    selectedCategory,
  ]);

  type FilterItem = FilterRowItem;

  const allCategories = useMemo(() => {
    if (categories.length > 0) return categories;
    return storeCategories;
  }, [categories, storeCategories]);

  const allCategoriesList: FilterItem[] = useMemo(
    () => [
      { id: null, type: "all", label: "All Channels" },
      ...groups.map((g) => ({
        id: g.id,
        type: "group" as const,
        label: `${g.icon || "📁"} ${g.name} (${g.channelIds.length})`,
        count: g.channelIds.length,
      })),
      ...allCategories.map((c) => ({
        id: c,
        type: "category" as const,
        label: c,
      })),
    ],
    [groups, allCategories]
  );

  const [activeColumn, setActiveColumn] = useState<number>(0); // 0 = categories, 1 = channels
  const [focusedCategoryIdx, setFocusedCategoryIdx] = useState<number>(0);
  const [focusedChannelIdx, setFocusedChannelIdx] = useState<number>(0);

  const categoriesFlatListRef = useRef<FlatList<FilterItem>>(null);
  const channelsFlatListRef = useRef<FlatList<Channel>>(null);

  // Reconcile selected group/category and keep focusedCategoryIdx synced after external/playlist changes.
  // Never snap focusedCategoryIdx back while a debounced Column 0 scroll commit is pending.
  useEffect(() => {
    if (
      pendingCategoryIdxRef.current !== null &&
      pendingCategoryIdxRef.current >= allCategoriesList.length
    ) {
      if (categoryCommitTimerRef.current) {
        clearTimeout(categoryCommitTimerRef.current);
        categoryCommitTimerRef.current = null;
      }
      pendingCategoryIdxRef.current = null;
    }

    if (selectedGroupId) {
      const idx = allCategoriesList.findIndex(
        (item) => item.type === "group" && item.id === selectedGroupId
      );
      if (idx >= 0) {
        if (selectedCategory !== null) {
          setSelectedCategory(null);
        }
        if (pendingCategoryIdxRef.current === null) {
          setFocusedCategoryIdx((prev) => (prev === idx ? prev : idx));
          setFocusedChannelIdx(0);
        }
      } else {
        if (categoryCommitTimerRef.current) {
          clearTimeout(categoryCommitTimerRef.current);
          categoryCommitTimerRef.current = null;
        }
        pendingCategoryIdxRef.current = null;
        setSelectedGroupId(null);
        setFocusedCategoryIdx(0);
        setFocusedChannelIdx(0);
      }
    } else if (selectedCategory) {
      const idx = allCategoriesList.findIndex(
        (item) => item.type === "category" && item.id === selectedCategory
      );
      if (idx === -1) {
        if (categoryCommitTimerRef.current) {
          clearTimeout(categoryCommitTimerRef.current);
          categoryCommitTimerRef.current = null;
        }
        pendingCategoryIdxRef.current = null;
        setSelectedCategory(null);
        setFocusedCategoryIdx(0);
        setFocusedChannelIdx(0);
      } else if (pendingCategoryIdxRef.current === null) {
        setFocusedCategoryIdx((prev) => (prev === idx ? prev : idx));
      }
    } else if (pendingCategoryIdxRef.current === null) {
      setFocusedCategoryIdx((prev) => (prev === 0 ? prev : 0));
    }
  }, [allCategoriesList, selectedCategory, selectedGroupId, setSelectedGroupId]);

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
    return () => subscription?.remove?.();
  }, []);

  // Keep focusedChannel valid when filteredChannels changes (instant 0ms metadata).
  useEffect(() => {
    if (filteredChannels.length === 0) {
      setFocusedChannel(null);
      setFocusedChannelIdx(0);
    } else {
      setFocusedChannel((prev) => {
        if (!prev) {
          setFocusedChannelIdx(0);
          return filteredChannels[0];
        }
        const foundIdx = filteredChannels.findIndex((c) => c.id === prev.id);
        if (foundIdx !== -1) {
          setFocusedChannelIdx(foundIdx);
          return filteredChannels[foundIdx];
        }
        setFocusedChannelIdx(0);
        return filteredChannels[0];
      });
    }
  }, [filteredChannels]);

  const stopPreviewNow = useCallback(() => {
    if (previewDwellTimerRef.current) {
      clearTimeout(previewDwellTimerRef.current);
      previewDwellTimerRef.current = null;
    }
    if (hasActivePreviewRef.current) {
      hasActivePreviewRef.current = false;
      const video = previewVideoRef.current as any;
      if (video && typeof video.unloadAsync === "function") {
        video.unloadAsync().catch(() => {});
      }
    }
    setPreviewReadyChannelId((prev) => (prev === null ? prev : null));
    setPreviewDecryptedUrl((prev) => (prev === null ? prev : null));
  }, []);

  const handleOpenFullGuide = useCallback(() => {
    if (!isIptvEpgBuildEnabled() || openingGuideRef.current) return;
    openingGuideRef.current = true;
    if (epgBatchTimerRef.current) {
      clearTimeout(epgBatchTimerRef.current);
      epgBatchTimerRef.current = null;
    }
    if (categoryCommitTimerRef.current) {
      clearTimeout(categoryCommitTimerRef.current);
      categoryCommitTimerRef.current = null;
      pendingCategoryIdxRef.current = null;
    }
    if (jioEpgTimerRef.current) {
      clearTimeout(jioEpgTimerRef.current);
      jioEpgTimerRef.current = null;
    }
    if (jioPreviewTimerRef.current) {
      clearTimeout(jioPreviewTimerRef.current);
      jioPreviewTimerRef.current = null;
    }
    if (jioJumpTimerRef.current) {
      clearTimeout(jioJumpTimerRef.current);
      jioJumpTimerRef.current = null;
    }
    setJioJumpDigits("");
    stopPreviewNow();
    tvMemory.epgReleasePlaybackPreemption("channels-preview");
    if (jioPreviewChannelRef.current) {
      const prev = jioPreviewChannelRef.current;
      jioPreviewChannelRef.current = null;
      jioNavigatingToPlayerRef.current = false;
      getJioTVAdapter().stopPreview(prev).catch(() => {});
    }
    router.push("/guide");
  }, [router, stopPreviewNow]);

  // Suspend mini-player only under real memory pressure (RUNNING_CRITICAL=15, MODERATE=60, COMPLETE=80).
  // Ignore UI_HIDDEN (20) / BACKGROUND (40) so routine Home/resume never shows a false low-memory pause.
  useEffect(() => {
    const sub = tvMemory.addTrimListener((level) => {
      if (level === 15 || level >= 60) {
        stopPreviewNow();
        setPreviewSuspendedForMemory(true);
      }
    });
    return () => {
      sub?.remove?.();
    };
  }, [stopPreviewNow]);

  // Cancel any pending debounced category commit on unmount or when switching to JioTV mode
  useEffect(() => {
    if (isJioTVMode && categoryCommitTimerRef.current) {
      clearTimeout(categoryCommitTimerRef.current);
      categoryCommitTimerRef.current = null;
      pendingCategoryIdxRef.current = null;
    }
    return () => {
      if (categoryCommitTimerRef.current) {
        clearTimeout(categoryCommitTimerRef.current);
        categoryCommitTimerRef.current = null;
        pendingCategoryIdxRef.current = null;
      }
    };
  }, [isJioTVMode]);

  // Gate IPTV live preview buffering behind a 1000ms dwell timer so fast browsing never buffers.
  // Immediately unload any active preview as soon as focus changes, blurs, a modal opens, or low memory hits.
  useEffect(() => {
    stopPreviewNow();

    const targetId = focusedChannel?.id;
    if (lastPreviewChannelIdRef.current !== targetId) {
      lastPreviewChannelIdRef.current = targetId;
      setPreviewSuspendedForMemory((prev) => (prev ? false : prev));
      setPreviewErrorChannelId((prev) => (prev === null ? prev : null));
      if (previewSuspendedForMemory || previewErrorChannelId !== null) {
        return undefined;
      }
    }

    if (
      isJioTVMode ||
      !isTivimateLayout ||
      !targetId ||
      !isScreenFocused ||
      !isForeground ||
      isAnyModalOpen ||
      previewSuspendedForMemory ||
      previewErrorChannelId === targetId
    ) {
      return undefined;
    }

    let cancelled = false;
    previewDwellTimerRef.current = setTimeout(async () => {
      previewDwellTimerRef.current = null;
      let url = focusedChannel?.url || "";
      if (!url && targetId) {
        try {
          url = (await catalogDb.getDecryptedStreamUrl(targetId)) || "";
        } catch {
          url = "";
        }
      }
      if (!cancelled && url) {
        hasActivePreviewRef.current = true;
        setPreviewDecryptedUrl(url);
        setPreviewReadyChannelId(targetId);
      }
    }, IPTV_PREVIEW_DWELL_MS);

    return () => {
      cancelled = true;
      stopPreviewNow();
    };
  }, [
    isJioTVMode,
    isTivimateLayout,
    focusedChannel?.id,
    focusedChannel?.url,
    isScreenFocused,
    isForeground,
    isAnyModalOpen,
    previewSuspendedForMemory,
    previewErrorChannelId,
    stopPreviewNow,
  ]);

  // Preview playback preemption canceling active background sync
  useEffect(() => {
    if (previewReadyChannelId && isScreenFocused && isForeground) {
      tvMemory.epgAcquirePlaybackPreemption("channels-preview");
    } else {
      tvMemory.epgReleasePlaybackPreemption("channels-preview");
    }
    return () => {
      tvMemory.epgReleasePlaybackPreemption("channels-preview");
    };
  }, [previewReadyChannelId, isScreenFocused, isForeground]);

  const handleChannelPress = useCallback(
    (channelId: string) => {
      stopPreviewNow();
      if (isJioTVChannelId(channelId)) {
        jioNavigatingToPlayerRef.current = true;
      }
      router.push(`/player?id=${channelId}`);
    },
    [router, stopPreviewNow]
  );

  const handleChannelFocus = useCallback((channel: Channel) => {
    setFocusedChannel((prev) => (prev?.id === channel.id ? prev : channel));
  }, []);

  // Viewport-aware auto-scroll for channels list (skips scroll when visible; instant on rapid repeat)
  useEffect(() => {
    if (
      isTivimateLayout &&
      activeZone === "content" &&
      activeColumn === 1 &&
      channelsFlatListRef.current &&
      filteredChannels.length > 0
    ) {
      const idx = Math.min(focusedChannelIdx, filteredChannels.length - 1);
      const target = computeListScrollTarget({
        index: idx,
        itemHeight: CHANNEL_ITEM_HEIGHT,
        listPaddingTop: CHANNEL_LIST_PADDING_TOP,
        viewportHeight: channelsViewportHeightRef.current,
        currentOffset: channelsScrollOffsetRef.current,
        totalItems: filteredChannels.length,
        isRapidRepeat: channelsRapidRepeatRef.current,
      });
      if (target.shouldScroll) {
        channelsScrollOffsetRef.current = target.offset;
        channelsFlatListRef.current.scrollToOffset({
          offset: target.offset,
          animated: target.animated,
        });
      }
    }
  }, [focusedChannelIdx, activeColumn, activeZone, isTivimateLayout, filteredChannels.length]);

  // Viewport-aware auto-scroll for categories list (skips scroll when visible; instant on rapid repeat)
  useEffect(() => {
    if (
      isTivimateLayout &&
      activeZone === "content" &&
      activeColumn === 0 &&
      categoriesFlatListRef.current &&
      allCategoriesList.length > 0
    ) {
      const idx = Math.min(focusedCategoryIdx, allCategoriesList.length - 1);
      const target = computeListScrollTarget({
        index: idx,
        itemHeight: CATEGORY_ITEM_HEIGHT,
        listPaddingTop: CATEGORY_LIST_PADDING_TOP,
        viewportHeight: categoriesViewportHeightRef.current,
        currentOffset: categoriesScrollOffsetRef.current,
        totalItems: allCategoriesList.length,
        isRapidRepeat: categoriesRapidRepeatRef.current,
      });
      if (target.shouldScroll) {
        categoriesScrollOffsetRef.current = target.offset;
        categoriesFlatListRef.current.scrollToOffset({
          offset: target.offset,
          animated: target.animated,
        });
      }
    }
  }, [focusedCategoryIdx, activeColumn, activeZone, isTivimateLayout, allCategoriesList.length]);

  const commitFilterItem = useCallback(
    (item: FilterItem, index: number) => {
      if (categoryCommitTimerRef.current) {
        clearTimeout(categoryCommitTimerRef.current);
        categoryCommitTimerRef.current = null;
      }
      pendingCategoryIdxRef.current = null;
      setFocusedCategoryIdx(index);
      channelsScrollOffsetRef.current = 0;
      channelsFlatListRef.current?.scrollToOffset({ offset: 0, animated: false });
      if (item.type === "group") {
        setSelectedGroupId(item.id);
        setSelectedCategory(null);
        const group = groups.find((g) => g.id === item.id);
        const firstChannel = group
          ? group.channelIds
              .map((id) => playlistIndex.channelById.get(id))
              .find((c): c is Channel => Boolean(c)) ?? null
          : null;
        setFocusedChannel(firstChannel);
        setFocusedChannelIdx(0);
      } else if (item.type === "category") {
        setSelectedGroupId(null);
        setSelectedCategory(item.id);
        const newChannels = item.id
          ? playlistIndex.channelsByCategory[item.id] ?? []
          : allChannels;
        setFocusedChannel(newChannels[0] || null);
        setFocusedChannelIdx(0);
      } else {
        setSelectedGroupId(null);
        setSelectedCategory(null);
        setFocusedChannel(allChannels[0] || null);
        setFocusedChannelIdx(0);
      }
    },
    [allChannels, playlistIndex, groups, setSelectedGroupId]
  );

  const scheduleCategoryCommit = useCallback(
    (item: FilterItem, index: number) => {
      stopPreviewNow();
      if (categoryCommitTimerRef.current) {
        clearTimeout(categoryCommitTimerRef.current);
      }
      pendingCategoryIdxRef.current = index;
      categoryCommitTimerRef.current = setTimeout(() => {
        categoryCommitTimerRef.current = null;
        pendingCategoryIdxRef.current = null;
        commitFilterItem(item, index);
      }, CATEGORY_COMMIT_DEBOUNCE_MS);
    },
    [commitFilterItem, stopPreviewNow]
  );

  const getFilterItemHasChannels = useCallback(
    (item: FilterItem | undefined): boolean => {
      if (!item) return false;
      if (item.type === "group") {
        const group = groups.find((g) => g.id === item.id);
        if (!group) return false;
        if (allChannels.length > 0) {
          return group.channelIds.some((id) => playlistIndex.channelById.has(id));
        }
        return group.channelIds.length > 0;
      }
      if (allChannels.length === 0) {
        return filteredChannels.length > 0;
      }
      if (item.type === "category" && item.id) {
        return (playlistIndex.channelsByCategory[item.id]?.length ?? 0) > 0;
      }
      return allChannels.length > 0;
    },
    [groups, allChannels.length, playlistIndex, filteredChannels.length]
  );

  const flushPendingCategoryCommit = useCallback((): boolean => {
    const item = allCategoriesList[focusedCategoryIdx];
    if (categoryCommitTimerRef.current) {
      clearTimeout(categoryCommitTimerRef.current);
      categoryCommitTimerRef.current = null;
      pendingCategoryIdxRef.current = null;
      if (item) {
        commitFilterItem(item, focusedCategoryIdx);
        return getFilterItemHasChannels(item);
      }
      return false;
    }
    return getFilterItemHasChannels(item);
  }, [allCategoriesList, focusedCategoryIdx, commitFilterItem, getFilterItemHasChannels]);

  const handleSelectFilterItem = commitFilterItem;

  const handleUp = () => {
    const now = Date.now();
    if (activeColumn === 0) {
      categoriesRapidRepeatRef.current = now - categoriesLastNavMsRef.current < RAPID_REPEAT_MS;
      categoriesLastNavMsRef.current = now;
      if (focusedCategoryIdx > 0) {
        const nextIdx = focusedCategoryIdx - 1;
        setFocusedCategoryIdx(nextIdx);
        scheduleCategoryCommit(allCategoriesList[nextIdx], nextIdx);
      }
    } else {
      channelsRapidRepeatRef.current = now - channelsLastNavMsRef.current < RAPID_REPEAT_MS;
      channelsLastNavMsRef.current = now;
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
    const now = Date.now();
    if (activeColumn === 0) {
      categoriesRapidRepeatRef.current = now - categoriesLastNavMsRef.current < RAPID_REPEAT_MS;
      categoriesLastNavMsRef.current = now;
      if (focusedCategoryIdx < allCategoriesList.length - 1) {
        const nextIdx = focusedCategoryIdx + 1;
        setFocusedCategoryIdx(nextIdx);
        scheduleCategoryCommit(allCategoriesList[nextIdx], nextIdx);
      }
    } else {
      channelsRapidRepeatRef.current = now - channelsLastNavMsRef.current < RAPID_REPEAT_MS;
      channelsLastNavMsRef.current = now;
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
      flushPendingCategoryCommit();
      setActiveZone("sidebar");
      setSidebarIndex(1); // Channels tab index
    }
  };

  const handleRight = () => {
    if (activeColumn === 0) {
      const hasChannels = flushPendingCategoryCommit();
      if (hasChannels) {
        setActiveColumn(1);
      }
    }
  };

  const handleSelect = () => {
    if (activeColumn === 0) {
      const item = allCategoriesList[focusedCategoryIdx];
      if (item) {
        commitFilterItem(item, focusedCategoryIdx);
        if (getFilterItemHasChannels(item)) {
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
    onGuide: handleOpenFullGuide,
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
      !isJioTVMode &&
      isTivimateLayout &&
      isScreenFocused &&
      activeZone === "content" &&
      topScope === undefined &&
      !isAnyModalOpen,
  });

  // ---- JioTV Mode derived state, effects, and remote control ----
  interface JioFilterItem {
    id: string | null;
    type: "language" | "all" | "group" | "category";
    label: string;
  }

  const jioCol0Items: JioFilterItem[] = useMemo(
    () => [
      {
        id: "__lang__",
        type: "language",
        label: `Language: ${jioSelectedLanguage ?? "All"} ▾`,
      },
      { id: null, type: "all", label: "All Channels" },
      ...groups.map((g) => ({
        id: g.id,
        type: "group" as const,
        label: `${g.icon || "📁"} ${g.name}`,
      })),
      ...jioCategories.map((c) => ({
        id: c,
        type: "category" as const,
        label: c,
      })),
    ],
    [jioSelectedLanguage, groups, jioCategories]
  );

  const jioFilteredChannels = useMemo(
    () =>
      filterJioTVChannels(
        jioCatalog,
        jioSelectedCategory,
        jioSelectedLanguage,
        activeCustomGroup?.channelIds ?? null
      ),
    [jioCatalog, jioSelectedCategory, jioSelectedLanguage, activeCustomGroup]
  );

  const focusedJioChannel = jioFilteredChannels[jioCol1Idx] ?? jioFilteredChannels[0] ?? null;
  const focusedJioRawId = focusedJioChannel ? extractJioTVChannelId(focusedJioChannel.id) : null;
  const focusedJioEpg = focusedJioRawId ? jioEpgByChannel[focusedJioRawId] : undefined;

  const jioJumpMatchedChannel = useMemo(() => {
    const num = Number(jioJumpDigits);
    if (!jioJumpDigits || !Number.isFinite(num) || num <= 0) return null;
    return jioCatalog.find((c) => c.channelNumber === num) ?? jioCatalog[num - 1] ?? null;
  }, [jioJumpDigits, jioCatalog]);

  // Lazy load cached catalog when switching to JioTV while signed in
  useEffect(() => {
    if (isJioTVMode && jioAuthState === "LOGGED_IN" && jioCatalog.length === 0 && !jioSyncing) {
      jioLoadCatalogFromCache();
    }
  }, [isJioTVMode, jioAuthState, jioCatalog.length, jioSyncing, jioLoadCatalogFromCache]);

  // Clamp JioTV focus indices when lists shrink
  useEffect(() => {
    if (jioCol1Idx >= jioFilteredChannels.length) {
      setJioCol1Idx(Math.max(0, jioFilteredChannels.length - 1));
    }
  }, [jioFilteredChannels.length, jioCol1Idx]);

  useEffect(() => {
    if (jioCol0Idx >= jioCol0Items.length) {
      setJioCol0Idx(Math.max(0, jioCol0Items.length - 1));
    }
  }, [jioCol0Items.length, jioCol0Idx]);

  // Viewport prefetching on focus change
  useEffect(() => {
    if (!isTivimateLayout || filteredChannels.length === 0) return;
    const start = Math.max(0, focusedChannelIdx - 5);
    const end = Math.min(filteredChannels.length, focusedChannelIdx + 12);
    scheduleEpgTitleFetch(filteredChannels.slice(start, end));
  }, [isTivimateLayout, focusedChannelIdx, filteredChannels, scheduleEpgTitleFetch]);

  useEffect(() => {
    if (!isJioTVMode || jioFilteredChannels.length === 0) return;
    const start = Math.max(0, jioCol1Idx - 5);
    const end = Math.min(jioFilteredChannels.length, jioCol1Idx + 12);
    scheduleEpgTitleFetch(jioFilteredChannels.slice(start, end));
  }, [isJioTVMode, jioCol1Idx, jioFilteredChannels, scheduleEpgTitleFetch]);

  // 300ms dwell-debounced EPG fetch (canceled on blur/unmount/change)
  useEffect(() => {
    if (jioEpgTimerRef.current) {
      clearTimeout(jioEpgTimerRef.current);
      jioEpgTimerRef.current = null;
    }
    if (!isJioTVMode || !isScreenFocused || !focusedJioRawId || isAnyModalOpen) {
      return undefined;
    }
    jioEpgTimerRef.current = setTimeout(() => {
      jioLoadEpg(focusedJioRawId);
    }, EPG_DWELL_MS);
    return () => {
      if (jioEpgTimerRef.current) {
        clearTimeout(jioEpgTimerRef.current);
        jioEpgTimerRef.current = null;
      }
    };
  }, [isJioTVMode, isScreenFocused, focusedJioRawId, isAnyModalOpen, jioLoadEpg]);

  // Optional live preview (strictly disabled on low-RAM devices, 1200ms dwell)
  useEffect(() => {
    if (jioPreviewTimerRef.current) {
      clearTimeout(jioPreviewTimerRef.current);
      jioPreviewTimerRef.current = null;
    }
    setJioPreviewReady(false);
    if (
      !isJioTVMode ||
      !jioPreviewEnabled ||
      jioIsLowRam ||
      Platform.OS === "web" ||
      !isScreenFocused ||
      isAnyModalOpen ||
      !isForeground ||
      !focusedJioRawId
    ) {
      return undefined;
    }
    jioPreviewTimerRef.current = setTimeout(() => {
      setJioPreviewReady(true);
    }, PREVIEW_DWELL_MS);
    return () => {
      if (jioPreviewTimerRef.current) {
        clearTimeout(jioPreviewTimerRef.current);
        jioPreviewTimerRef.current = null;
      }
    };
  }, [isJioTVMode, jioPreviewEnabled, jioIsLowRam, isScreenFocused, isAnyModalOpen, isForeground, focusedJioRawId]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      setAppState(nextState);
    });
    return () => sub?.remove?.();
  }, []);

  useEffect(() => {
    if (isScreenFocused) {
      jioNavigatingToPlayerRef.current = false;
      openingGuideRef.current = false;
    }
  }, [isScreenFocused]);

  // Tune/stop native JioTV preview stream strictly after dwell on non-low-RAM Android devices.
  // Hand-off to /player?id=jiotv:... skips teardown so preview cannot cancel /player's tuneChannel().
  useEffect(() => {
    const adapter = getJioTVAdapter();
    let startedChannel: string | null = null;
    if (
      jioPreviewReady &&
      focusedJioRawId &&
      Platform.OS !== "web" &&
      isJioTVMode &&
      isScreenFocused &&
      isForeground &&
      !isAnyModalOpen
    ) {
      adapter.setMuted(true);
      adapter.tunePreview(focusedJioRawId).catch(() => {});
      startedChannel = focusedJioRawId;
      jioPreviewChannelRef.current = focusedJioRawId;
    }
    return () => {
      if (startedChannel && jioPreviewChannelRef.current === startedChannel) {
        jioPreviewChannelRef.current = null;
        if (!jioNavigatingToPlayerRef.current) {
          adapter.stopPreview(startedChannel).catch(() => {});
        }
      }
    };
  }, [jioPreviewReady, focusedJioRawId, isJioTVMode, isScreenFocused, isForeground, isAnyModalOpen]);

  const jioNavActive =
    isJioTVMode &&
    isTivimateLayout &&
    isScreenFocused &&
    activeZone === "content" &&
    topScope === undefined &&
    !isAnyModalOpen;

  // Claim hardware 0-9 digit keys for channel-number jump OSD
  useEffect(() => {
    if (!jioNavActive) return undefined;
    const adapter = getJioTVAdapter();
    adapter.acquireClaimDigits("channels-jump");
    return () => {
      adapter.releaseClaimDigits("channels-jump");
    };
  }, [jioNavActive]);

  // Clean up pending digit-jump OSD/auto-tune whenever JioTV nav loses focus
  useEffect(() => {
    if (!jioNavActive) {
      if (jioJumpTimerRef.current) {
        clearTimeout(jioJumpTimerRef.current);
        jioJumpTimerRef.current = null;
      }
      setJioJumpDigits("");
    }
  }, [jioNavActive]);

  // Viewport-aware auto-scroll for JioTV Column 0 categories list
  useEffect(() => {
    if (
      isJioTVMode &&
      isTivimateLayout &&
      activeZone === "content" &&
      jioActiveCol === 0 &&
      jioCategoriesListRef.current &&
      jioCol0Items.length > 0
    ) {
      const idx = Math.min(jioCol0Idx, jioCol0Items.length - 1);
      const target = computeListScrollTarget({
        index: idx,
        itemHeight: CATEGORY_ITEM_HEIGHT,
        listPaddingTop: CATEGORY_LIST_PADDING_TOP + 4,
        viewportHeight: jioCategoriesViewportHeightRef.current,
        currentOffset: jioCategoriesScrollOffsetRef.current,
        totalItems: jioCol0Items.length,
        isRapidRepeat: jioCategoriesRapidRepeatRef.current,
      });
      if (target.shouldScroll) {
        jioCategoriesScrollOffsetRef.current = target.offset;
        jioCategoriesListRef.current.scrollToOffset({
          offset: target.offset,
          animated: target.animated,
        });
      }
    }
  }, [jioCol0Idx, jioActiveCol, activeZone, isJioTVMode, isTivimateLayout, jioCol0Items.length]);

  // Viewport-aware auto-scroll for JioTV Column 1 channels list
  useEffect(() => {
    if (
      isJioTVMode &&
      isTivimateLayout &&
      activeZone === "content" &&
      jioActiveCol === 1 &&
      jioChannelsListRef.current &&
      jioFilteredChannels.length > 0
    ) {
      const idx = Math.min(jioCol1Idx, jioFilteredChannels.length - 1);
      const target = computeListScrollTarget({
        index: idx,
        itemHeight: JIO_CHANNEL_ITEM_HEIGHT,
        listPaddingTop: CHANNEL_LIST_PADDING_TOP,
        viewportHeight: jioChannelsViewportHeightRef.current,
        currentOffset: jioChannelsScrollOffsetRef.current,
        totalItems: jioFilteredChannels.length,
        isRapidRepeat: jioChannelsRapidRepeatRef.current,
      });
      if (target.shouldScroll) {
        jioChannelsScrollOffsetRef.current = target.offset;
        jioChannelsListRef.current.scrollToOffset({
          offset: target.offset,
          animated: target.animated,
        });
      }
    }
  }, [jioCol1Idx, jioActiveCol, activeZone, isJioTVMode, isTivimateLayout, jioFilteredChannels.length]);

  // Clean up jump timer on unmount or modal open
  useEffect(() => {
    return () => {
      if (jioJumpTimerRef.current) {
        clearTimeout(jioJumpTimerRef.current);
        jioJumpTimerRef.current = null;
      }
    };
  }, []);

  const clearJumpOsd = useCallback(() => {
    if (jioJumpTimerRef.current) {
      clearTimeout(jioJumpTimerRef.current);
      jioJumpTimerRef.current = null;
    }
    setJioJumpDigits("");
  }, []);

  const commitJumpDigits = useCallback(
    (digits: string) => {
      const num = Number(digits);
      clearJumpOsd();
      if (!digits || !Number.isFinite(num) || num <= 0) return;
      const target = jioCatalog.find((c) => c.channelNumber === num) ?? jioCatalog[num - 1];
      if (target) {
        handleChannelPress(target.id);
      }
    },
    [clearJumpOsd, jioCatalog, handleChannelPress]
  );

  const handleJioFilterSelect = useCallback(
    (item: JioFilterItem) => {
      if (item.type === "language") {
        setLanguageModalVisible(true);
      } else if (item.type === "group") {
        setSelectedGroupId(item.id);
        jioSetSelectedCategory(null);
        setJioCol1Idx(0);
      } else if (item.type === "category") {
        setSelectedGroupId(null);
        jioSetSelectedCategory(item.id);
        setJioCol1Idx(0);
      } else {
        setSelectedGroupId(null);
        jioSetSelectedCategory(null);
        setJioCol1Idx(0);
      }
    },
    [setSelectedGroupId, jioSetSelectedCategory]
  );

  const isJioEmptyFiltered = jioCatalog.length > 0 && jioFilteredChannels.length === 0;

  const handleJioCategoryPress = useCallback(
    (item: FilterRowItem, index: number) => {
      setJioCol0Idx(index);
      handleJioFilterSelect(item as JioFilterItem);
    },
    [handleJioFilterSelect]
  );

  const handleJioChannelFocus = useCallback((index: number) => {
    setJioActiveCol(1);
    setJioCol1Idx(index);
  }, []);

  const renderJioCategoryItem = useCallback(
    ({ item, index }: { item: JioFilterItem; index: number }) => {
      const isSelected =
        item.type === "group"
          ? selectedGroupId === item.id
          : item.type === "category"
          ? jioSelectedCategory === item.id
          : item.type === "all"
          ? jioSelectedCategory === null && selectedGroupId === null
          : false;
      const isSpatialFocused =
        activeZone === "content" &&
        jioActiveCol === 0 &&
        jioCol0Idx === index &&
        topScope === undefined;
      return (
        <ChannelCategoryRow
          testID={item.type === "language" ? "jiotv-language-pill" : undefined}
          item={item}
          index={index}
          label={item.label}
          isSelected={isSelected}
          isSpatialFocused={isSpatialFocused}
          isLanguagePill={item.type === "language"}
          primaryColor={colors.primary}
          textColor={colors.text}
          height={CATEGORY_ITEM_HEIGHT - 4}
          onSelectItem={handleJioCategoryPress}
        />
      );
    },
    [
      selectedGroupId,
      jioSelectedCategory,
      activeZone,
      jioActiveCol,
      jioCol0Idx,
      topScope,
      colors.primary,
      colors.text,
      handleJioCategoryPress,
    ]
  );

  const renderJioChannelItem = useCallback(
    ({ item, index }: { item: Channel; index: number }) => {
      const isFocused = focusedJioChannel?.id === item.id;
      const isSpatialFocused =
        activeZone === "content" &&
        jioActiveCol === 1 &&
        jioCol1Idx === index &&
        topScope === undefined;
      return (
        <JioChannelRow
          item={item}
          index={index}
          height={JIO_CHANNEL_ITEM_HEIGHT - 4}
          isFocused={isFocused}
          isSpatialFocused={isSpatialFocused}
          primaryColor={colors.primary}
          textColor={colors.text}
          textSecondaryColor={colors.textSecondary}
          epgNowTitle={epgNowTitles[item.id]}
          onFocusChannel={handleJioChannelFocus}
          onPressChannel={handleChannelPress}
        />
      );
    },
    [
      focusedJioChannel?.id,
      activeZone,
      jioActiveCol,
      jioCol1Idx,
      topScope,
      colors.primary,
      colors.text,
      colors.textSecondary,
      epgNowTitles,
      handleJioChannelFocus,
      handleChannelPress,
    ]
  );

  useTVRemoteControl({
    active: jioNavActive,
    onGuide: handleOpenFullGuide,
    onUp: () => {
      const now = Date.now();
      if (isJioEmptyFiltered) {
        setJioActiveCol(0);
      } else if (jioActiveCol === 0) {
        jioCategoriesRapidRepeatRef.current = now - jioCategoriesLastNavMsRef.current < RAPID_REPEAT_MS;
        jioCategoriesLastNavMsRef.current = now;
        setJioCol0Idx((i) => Math.max(0, i - 1));
      } else {
        jioChannelsRapidRepeatRef.current = now - jioChannelsLastNavMsRef.current < RAPID_REPEAT_MS;
        jioChannelsLastNavMsRef.current = now;
        setJioCol1Idx((i) => Math.max(0, i - 1));
      }
    },
    onDown: () => {
      const now = Date.now();
      if (isJioEmptyFiltered) {
        return;
      } else if (jioActiveCol === 0) {
        jioCategoriesRapidRepeatRef.current = now - jioCategoriesLastNavMsRef.current < RAPID_REPEAT_MS;
        jioCategoriesLastNavMsRef.current = now;
        setJioCol0Idx((i) => Math.min(jioCol0Items.length - 1, i + 1));
      } else {
        jioChannelsRapidRepeatRef.current = now - jioChannelsLastNavMsRef.current < RAPID_REPEAT_MS;
        jioChannelsLastNavMsRef.current = now;
        setJioCol1Idx((i) => Math.min(jioFilteredChannels.length - 1, i + 1));
      }
    },
    onLeft: () => {
      if (jioActiveCol === 1) {
        if (isJioEmptyFiltered && jioEmptyActionIdx === 1) {
          setJioEmptyActionIdx(0);
        } else {
          setJioActiveCol(0);
        }
      } else {
        setActiveZone("sidebar");
        setSidebarIndex(1);
      }
    },
    onRight: () => {
      if (jioActiveCol === 0) {
        if (
          jioFilteredChannels.length > 0 ||
          isJioEmptyFiltered ||
          (jioCatalog.length === 0 && jioAuthState === "LOGGED_IN")
        ) {
          setJioActiveCol(1);
          setJioEmptyActionIdx(0);
        }
      } else if (isJioEmptyFiltered && jioEmptyActionIdx === 0) {
        setJioEmptyActionIdx(1);
      }
    },
    onSelect: () => {
      if (jioJumpDigits.length > 0) {
        commitJumpDigits(jioJumpDigits);
        return;
      }
      if (jioCatalog.length === 0 && jioAuthState === "LOGGED_IN" && jioActiveCol === 1) {
        if (!jioSyncing) jioSyncCatalog();
        return;
      }
      if (isJioEmptyFiltered && jioActiveCol === 1) {
        if (jioEmptyActionIdx === 0) {
          jioSetSelectedLanguage(null);
        } else {
          setSelectedGroupId(null);
          jioClearFilters();
        }
        setJioActiveCol(0);
        return;
      }
      if (jioActiveCol === 0) {
        const item = jioCol0Items[jioCol0Idx];
        if (item) {
          handleJioFilterSelect(item);
          if (item.type !== "language" && jioFilteredChannels.length > 0) {
            setJioActiveCol(1);
          }
        }
      } else if (focusedJioChannel) {
        handleChannelPress(focusedJioChannel.id);
      }
    },
    onMenu: () => {
      clearJumpOsd();
      setJumpModalVisible(true);
    },
    onDigit: (digit) => {
      setJioJumpDigits((prev) => {
        const next = prev.length >= 4 ? prev : `${prev}${digit}`;
        if (jioJumpTimerRef.current) clearTimeout(jioJumpTimerRef.current);
        jioJumpTimerRef.current = setTimeout(() => {
          commitJumpDigits(next);
        }, JUMP_COMMIT_MS);
        return next;
      });
    },
    onBackspace: () => {
      setJioJumpDigits((prev) => {
        const next = prev.slice(0, -1);
        if (jioJumpTimerRef.current) {
          clearTimeout(jioJumpTimerRef.current);
          jioJumpTimerRef.current = null;
        }
        if (next.length > 0) {
          jioJumpTimerRef.current = setTimeout(() => {
            commitJumpDigits(next);
          }, JUMP_COMMIT_MS);
        }
        return next;
      });
    },
    onBack: () => {
      if (jioJumpDigits.length > 0) {
        clearJumpOsd();
      } else if (jioActiveCol === 1) {
        setJioActiveCol(0);
      } else {
        router.replace("/(tabs)");
      }
    },
  });

  const handleTivimateChannelFocus = useCallback(
    (item: Channel, index: number) => {
      setActiveColumn(1);
      setFocusedChannelIdx(index);
      handleChannelFocus(item);
    },
    [handleChannelFocus]
  );

  const handleOpenChannelMenu = useCallback((item: Channel) => {
    setSelectedMenuChannel(item);
    setMenuModalVisible(true);
  }, []);

  const renderCategoryItem = useCallback(
    ({ item, index }: { item: FilterItem; index: number }) => {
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
        <ChannelCategoryRow
          item={item}
          index={index}
          label={item.label}
          isSelected={isSelected}
          isSpatialFocused={isSpatialFocused}
          primaryColor={colors.primary}
          textColor={colors.text}
          height={CATEGORY_ITEM_HEIGHT - 4}
          onSelectItem={handleSelectFilterItem}
        />
      );
    },
    [
      selectedGroupId,
      selectedCategory,
      isTivimateLayout,
      activeZone,
      activeColumn,
      focusedCategoryIdx,
      focusScopeStackLength,
      colors.primary,
      colors.text,
      handleSelectFilterItem,
    ]
  );

  const renderTivimateChannelItem = useCallback(
    ({ item, index }: { item: Channel; index: number }) => {
      const isFocused = focusedChannel?.id === item.id;
      const isSpatialFocused =
        isTivimateLayout &&
        activeZone === "content" &&
        activeColumn === 1 &&
        focusedChannelIdx === index &&
        focusScopeStackLength === 0;

      return (
        <TivimateChannelRow
          item={item}
          index={index}
          height={CHANNEL_ITEM_HEIGHT - 4}
          isFocused={isFocused}
          isSpatialFocused={isSpatialFocused}
          primaryColor={colors.primary}
          textColor={colors.text}
          textSecondaryColor={colors.textSecondary}
          showWebOptions={Platform.OS === "web"}
          epgNowTitle={epgNowTitles[item.id]}
          onFocusChannel={handleTivimateChannelFocus}
          onPressChannel={handleChannelPress}
          onOpenMenu={handleOpenChannelMenu}
        />
      );
    },
    [
      focusedChannel?.id,
      isTivimateLayout,
      activeZone,
      activeColumn,
      focusedChannelIdx,
      focusScopeStackLength,
      colors.primary,
      colors.text,
      colors.textSecondary,
      epgNowTitles,
      handleTivimateChannelFocus,
      handleChannelPress,
      handleOpenChannelMenu,
    ]
  );

  const previewWebVideoRef = useRef<HTMLVideoElement>(null);
  const previewHlsRef = useRef<any>(null);
  const canPlayPreview =
    isScreenFocused &&
    isForeground &&
    !isAnyModalOpen &&
    !previewSuspendedForMemory &&
    previewErrorChannelId !== focusedChannel?.id;
  const shouldBufferPreview =
    canPlayPreview && Boolean(focusedChannel) && previewReadyChannelId === focusedChannel?.id;

  // Web preview playback (strictly dwell-gated; pauses MP4 & destroys HLS immediately on move/blur)
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const video = previewWebVideoRef.current;
    const targetUrl = previewDecryptedUrl || focusedChannel?.url || "";
    if (!targetUrl || !shouldBufferPreview) {
      if (video && typeof video.pause === "function") {
        video.pause();
      }
      if (video && typeof video.removeAttribute === "function") {
        video.removeAttribute("src");
        video.load?.();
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
      targetUrl.toLowerCase().includes(".m3u8") ||
      targetUrl.toLowerCase().includes("hls");

    if (!isM3U8) {
      video.src = targetUrl;
      video.play().catch(() => {});
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = targetUrl;
      video.play().catch(() => {});
    } else {
      try {
        const HlsModule = require("hls.js");
        const Hls = HlsModule.default || HlsModule;
        if (Hls && Hls.isSupported()) {
          if (previewHlsRef.current) {
            previewHlsRef.current.destroy();
          }
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: true,
            backBufferLength: 10,
            maxBufferLength: 10,
          });
          previewHlsRef.current = hls;
          hls.loadSource(targetUrl);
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
      if (video && typeof video.removeAttribute === "function") {
        video.removeAttribute("src");
        video.load?.();
      }
      if (previewHlsRef.current) {
        previewHlsRef.current.destroy();
        previewHlsRef.current = null;
      }
    };
  }, [focusedChannel?.url, previewDecryptedUrl, shouldBufferPreview]);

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
              color: isSelected ? colors.textInverted || "#101116" : colors.text,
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
            allowDownscaling={true}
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
          accessibilityRole="button"
          accessibilityLabel={`Options for ${item.name}`}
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
    [isTV, colors.border, colors.text, colors.textSecondary, handleChannelPress]
  );

  // Avoid unused warning for responsive resize state
  void dimensions;

  const categoriesExtraData = useMemo(
    () => `${focusedCategoryIdx}:${selectedCategory ?? ""}:${selectedGroupId ?? ""}:${activeColumn}:${activeZone}`,
    [focusedCategoryIdx, selectedCategory, selectedGroupId, activeColumn, activeZone]
  );

  const channelsExtraData = useMemo(
    () => `${focusedChannelIdx}:${focusedChannel?.id ?? ""}:${activeColumn}:${activeZone}`,
    [focusedChannelIdx, focusedChannel?.id, activeColumn, activeZone]
  );

  if (!isJioTVMode && loading && !allChannels.length) {
    return (
      <SafeAreaView style={[styles.loadingContainer, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.loadingText, { color: colors.text }]}>Loading Playlist Channels...</Text>
      </SafeAreaView>
    );
  }

  // LOW-RAM STATIC-FIRST JIOTV BROWSER (TV)
  if (isJioTVMode && isTivimateLayout) {
    const nowProgram = focusedJioEpg?.programs?.[0] ?? null;
    const nextProgram = focusedJioEpg?.programs?.[1] ?? null;
    const nowProgress =
      nowProgram && nowProgram.endEpochMs > nowProgram.startEpochMs
        ? Math.min(
            1,
            Math.max(
              0,
              (Date.now() - nowProgram.startEpochMs) /
                (nowProgram.endEpochMs - nowProgram.startEpochMs)
            )
          )
        : 0;
    const JioPreviewView =
      jioPreviewReady && focusedJioRawId ? getJioTVNativePlayerView() : null;

    return (
      <SafeAreaView
        style={[styles.container, { backgroundColor: colors.background }]}
        edges={["left", "right", "bottom"]}
      >
        <View style={styles.tivimateWrapper}>
          {/* Column 0: Language Pill + Categories & Custom Groups (176dp content width) */}
          <View
            style={[
              styles.jioCategoriesBar,
              {
                borderRightColor: colors.border,
                paddingLeft: SIDEBAR_OFFSET,
                paddingVertical: OVERSCAN_Y,
              },
            ]}
          >
            <View style={styles.sidebarHeader}>
              <Text style={[styles.sidebarTitle, { color: colors.primary }]}>JioTV</Text>
            </View>
            <FlatList
              ref={jioCategoriesListRef}
              data={jioCol0Items}
              keyExtractor={(item, index) => `${item.type}-${item.id ?? "all"}-${index}`}
              showsVerticalScrollIndicator={false}
              initialNumToRender={flatListBudget.initialNumToRender}
              maxToRenderPerBatch={flatListBudget.maxToRenderPerBatch}
              windowSize={effectiveWindowSize}
              updateCellsBatchingPeriod={flatListBudget.updateCellsBatchingPeriod}
              removeClippedSubviews={flatListBudget.removeClippedSubviews}
              onLayout={(e) => {
                jioCategoriesViewportHeightRef.current = e.nativeEvent.layout.height;
              }}
              onScroll={(e) => {
                jioCategoriesScrollOffsetRef.current = e.nativeEvent.contentOffset.y;
              }}
              scrollEventThrottle={32}
              getItemLayout={(_data, index) => ({
                length: index === 0 ? CATEGORY_ITEM_HEIGHT + 4 : CATEGORY_ITEM_HEIGHT,
                offset: index === 0 ? 0 : index * CATEGORY_ITEM_HEIGHT + 4,
                index,
              })}
              renderItem={renderJioCategoryItem}
              contentContainerStyle={styles.listPadding}
            />
          </View>

          {/* Column 1: Static Now/Next EPG Hero Card + Virtualized Channel List */}
          <View
            style={[
              styles.contentRightColumn,
              {
                paddingRight: OVERSCAN_X,
                paddingTop: OVERSCAN_Y,
                paddingBottom: OVERSCAN_Y,
              },
            ]}
          >
            <View style={styles.previewTopHalf}>
              {focusedJioChannel ? (
                <View style={[styles.jioHeroCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                  {JioPreviewView && focusedJioRawId ? (
                    <View style={styles.previewVideoBox}>
                      <JioPreviewView
                        channelId={focusedJioRawId}
                        isMuted={true}
                        isActive={isScreenFocused && !isAnyModalOpen}
                        resizeMode="contain"
                      />
                    </View>
                  ) : focusedJioChannel.logo ? (
                    <Image
                      source={{ uri: focusedJioChannel.logo }}
                      style={styles.jioHeroLogo}
                      contentFit="contain"
                      transition={0}
                      cachePolicy="memory-disk"
                      recyclingKey={focusedJioChannel.id}
                      allowDownscaling={true}
                    />
                  ) : (
                    <View style={styles.jioHeroLogoPlaceholder}>
                      <Tv2 size={32} color={colors.textSecondary} />
                    </View>
                  )}
                  <View style={styles.previewDetails}>
                    <View style={styles.jioHeroTitleRow}>
                      <Text style={[styles.detailsName, { color: colors.text }]} numberOfLines={1}>
                        {focusedJioChannel.channelNumber ? `${focusedJioChannel.channelNumber}. ` : ""}
                        {focusedJioChannel.name}
                      </Text>
                      {focusedJioChannel.isHD && (
                        <View style={styles.jioHdBadge}>
                          <Text style={styles.jioHdText}>HD</Text>
                        </View>
                      )}
                    </View>
                    <Text style={[styles.detailsCategory, { color: colors.primary }]} numberOfLines={1}>
                      {[focusedJioChannel.category, focusedJioChannel.language].filter(Boolean).join(" • ")}
                    </Text>
                    <Text style={[styles.epgTitle, { color: colors.text }]} numberOfLines={1}>
                      {nowProgram
                        ? `NOW: ${nowProgram.title}`
                        : "Live Broadcast"}
                    </Text>
                    {nowProgram ? (
                      <>
                        <View
                          style={[
                            styles.jioProgressTrack,
                            {
                              backgroundColor:
                                theme === "light"
                                  ? "rgba(18, 19, 28, 0.14)"
                                  : "rgba(255, 255, 255, 0.22)",
                            },
                          ]}
                        >
                          <View
                            style={[
                              styles.jioProgressFill,
                              { width: `${Math.round(nowProgress * 100)}%`, backgroundColor: colors.primary },
                            ]}
                          />
                        </View>
                        <Text style={[styles.epgDescription, { color: colors.textSecondary }]} numberOfLines={1}>
                          {formatProgramTime(nowProgram.startEpochMs)} – {formatProgramTime(nowProgram.endEpochMs)}
                          {nextProgram ? `  •  NEXT: ${nextProgram.title}` : ""}
                        </Text>
                      </>
                    ) : (
                      <Text style={[styles.epgDescription, { color: colors.textSecondary }]} numberOfLines={2}>
                        Press OK to watch • Menu to jump by # • Press 0–9 anytime
                      </Text>
                    )}
                  </View>
                </View>
              ) : (
                <View style={styles.noFocusedChannel}>
                  <Tv2 size={44} color={colors.textSecondary} />
                  <Text style={{ color: colors.text, fontSize: 16, marginTop: 8 }}>
                    {jioCatalog.length === 0
                      ? jioAuthState === "LOGGED_IN"
                        ? "No JioTV channels cached yet"
                        : "Sign in to JioTV via Settings to browse channels"
                      : "No channels match current filters"}
                  </Text>
                </View>
              )}
            </View>

            <View style={[styles.listBottomHalf, { borderTopColor: colors.border }]}>
              {jioCatalog.length === 0 && jioAuthState === "LOGGED_IN" ? (
                <View style={styles.jioEmptyState}>
                  <TVFocusable
                    isSpatialFocused={jioNavActive && jioActiveCol === 1}
                    style={[styles.jioActionBtn, { backgroundColor: colors.primary }]}
                    onPress={() => !jioSyncing && jioSyncCatalog()}
                  >
                    <Text style={[styles.jioActionBtnText, { color: colors.textInverted || "#101116" }]}>
                      {jioSyncing ? "Syncing JioTV Channels..." : "Sync JioTV Channels"}
                    </Text>
                  </TVFocusable>
                </View>
              ) : isJioEmptyFiltered ? (
                <View style={styles.jioEmptyState}>
                  <Text style={[styles.jioEmptyText, { color: colors.text }]}>
                    No channels match this category and language.
                  </Text>
                  <View style={styles.jioEmptyActions}>
                    <TVFocusable
                      testID="clear-language-btn"
                      isSpatialFocused={jioNavActive && jioActiveCol === 1 && jioEmptyActionIdx === 0}
                      style={[styles.jioActionBtn, { backgroundColor: colors.primary }]}
                      onPress={() => jioSetSelectedLanguage(null)}
                    >
                      <Text style={[styles.jioActionBtnText, { color: colors.textInverted || "#101116" }]}>
                        Clear Language
                      </Text>
                    </TVFocusable>
                    <TVFocusable
                      testID="clear-all-filters-btn"
                      isSpatialFocused={jioNavActive && jioActiveCol === 1 && jioEmptyActionIdx === 1}
                      style={[styles.jioActionBtn, { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }]}
                      onPress={() => {
                        setSelectedGroupId(null);
                        jioClearFilters();
                      }}
                    >
                      <Text style={[styles.jioActionBtnText, { color: colors.text }]}>
                        Clear All Filters
                      </Text>
                    </TVFocusable>
                  </View>
                </View>
              ) : (
                <FlatList
                  ref={jioChannelsListRef}
                  data={jioFilteredChannels}
                  keyExtractor={(item) => item.id}
                  showsVerticalScrollIndicator={true}
                  initialNumToRender={flatListBudget.initialNumToRender}
                  maxToRenderPerBatch={flatListBudget.maxToRenderPerBatch}
                  windowSize={effectiveWindowSize}
                  updateCellsBatchingPeriod={flatListBudget.updateCellsBatchingPeriod}
                  removeClippedSubviews={flatListBudget.removeClippedSubviews}
                  onLayout={(e) => {
                    jioChannelsViewportHeightRef.current = e.nativeEvent.layout.height;
                  }}
                  onScroll={(e) => {
                    jioChannelsScrollOffsetRef.current = e.nativeEvent.contentOffset.y;
                  }}
                  scrollEventThrottle={32}
                  getItemLayout={(_data, index) => ({
                    length: JIO_CHANNEL_ITEM_HEIGHT,
                    offset: JIO_CHANNEL_ITEM_HEIGHT * index,
                    index,
                  })}
                  contentContainerStyle={styles.channelListPadding}
                  renderItem={renderJioChannelItem}
                />
              )}
            </View>
          </View>
        </View>

        {/* Top-right hardware 0-9 channel jump OSD */}
        {jioJumpDigits.length > 0 && (
          <View
            testID="channel-jump-osd"
            style={[styles.jioJumpOsd, { top: OVERSCAN_Y, right: OVERSCAN_X, borderColor: TV_COLORS?.focusRing ?? "#F2B94B" }]}
          >
            <Text style={[styles.jioJumpDigits, { color: TV_COLORS?.focusRing ?? "#F2B94B" }]}>
              {jioJumpDigits}
            </Text>
            <Text style={styles.jioJumpMatch} numberOfLines={1}>
              {jioJumpMatchedChannel ? jioJumpMatchedChannel.name : "No match"}
            </Text>
          </View>
        )}

        <JioTVLanguagePickerModal
          visible={languageModalVisible}
          languages={jioLanguages}
          selectedLanguage={jioSelectedLanguage}
          onSelect={(lang) => {
            jioSetSelectedLanguage(lang);
            setJioCol1Idx(0);
          }}
          onClose={() => setLanguageModalVisible(false)}
        />

        <JioTVChannelJumpModal
          visible={jumpModalVisible}
          channels={jioCatalog}
          onJump={(ch) => handleChannelPress(ch.id)}
          onClose={() => setJumpModalVisible(false)}
        />
      </SafeAreaView>
    );
  }

  // TIVIMATE SPLIT LAYOUT FOR TV/LANDSCAPE (Proportional for Fire TV 960x540 dp)
  if (isTivimateLayout) {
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
              extraData={categoriesExtraData}
              keyExtractor={(item, index) => item.id || `all-${index}`}
              renderItem={renderCategoryItem}
              showsVerticalScrollIndicator={false}
              removeClippedSubviews={flatListBudget.removeClippedSubviews}
              initialNumToRender={flatListBudget.initialNumToRender}
              maxToRenderPerBatch={flatListBudget.maxToRenderPerBatch}
              windowSize={effectiveWindowSize}
              updateCellsBatchingPeriod={flatListBudget.updateCellsBatchingPeriod}
              onLayout={(e) => {
                categoriesViewportHeightRef.current = e.nativeEvent.layout.height;
              }}
              onScroll={(e) => {
                categoriesScrollOffsetRef.current = e.nativeEvent.contentOffset.y;
              }}
              scrollEventThrottle={32}
              getItemLayout={(_data, index) => ({
                length: CATEGORY_ITEM_HEIGHT,
                offset: CATEGORY_ITEM_HEIGHT * index,
                index,
              })}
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
                    ) : shouldBufferPreview ? (
                      <Video
                        ref={previewVideoRef}
                        source={{ uri: previewDecryptedUrl || focusedChannel.url || "" }}
                        style={styles.previewVideo}
                        resizeMode={ResizeMode.CONTAIN}
                        shouldPlay
                        isMuted={false}
                        volume={1.0}
                        onError={() => {
                          const activeId = focusedChannel.id;
                          hasActivePreviewRef.current = false;
                          setPreviewErrorChannelId(activeId);
                          setPreviewReadyChannelId(null);
                          setPreviewDecryptedUrl(null);
                        }}
                      />
                    ) : (
                      <View
                        testID="preview-waiting-placeholder"
                        style={[styles.previewPausedPlaceholder, { backgroundColor: colors.card }]}
                      >
                        {focusedChannel.logo ? (
                          <Image
                            source={{ uri: focusedChannel.logo }}
                            style={styles.previewPlaceholderLogo}
                            contentFit="contain"
                            transition={0}
                            cachePolicy="memory-disk"
                            allowDownscaling={true}
                            recyclingKey={focusedChannel.id}
                          />
                        ) : (
                          <Tv2 size={32} color={colors.textSecondary} />
                        )}
                        <Text
                          style={[styles.previewWaitingText, { color: colors.textSecondary }]}
                          numberOfLines={1}
                        >
                          {previewErrorChannelId === focusedChannel.id
                            ? "Preview unavailable • Press OK to watch"
                            : previewSuspendedForMemory
                            ? "Preview paused (low memory) • Press OK"
                            : "Preview starts in a moment..."}
                        </Text>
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
                          allowDownscaling={true}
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
                    <EpgNowNextPanel channel={focusedChannel} isTV={isTV} />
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
                extraData={channelsExtraData}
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
                removeClippedSubviews={flatListBudget.removeClippedSubviews}
                initialNumToRender={flatListBudget.initialNumToRender}
                maxToRenderPerBatch={flatListBudget.maxToRenderPerBatch}
                windowSize={effectiveWindowSize}
                updateCellsBatchingPeriod={flatListBudget.updateCellsBatchingPeriod}
                onLayout={(e) => {
                  channelsViewportHeightRef.current = e.nativeEvent.layout.height;
                }}
                onScroll={(e) => {
                  channelsScrollOffsetRef.current = e.nativeEvent.contentOffset.y;
                }}
                scrollEventThrottle={32}
                getItemLayout={(_data, index) => ({
                  length: CHANNEL_ITEM_HEIGHT,
                  offset: CHANNEL_ITEM_HEIGHT * index,
                  index,
                })}
                onEndReached={() => {
                  if (!activeCustomGroup && pagedHasMore) {
                    loadMoreChannels().catch(console.error);
                  }
                }}
                onEndReachedThreshold={0.5}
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
          onEpgMappingSaved={handleEpgMappingSaved}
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
        onEndReached={() => {
          if (!activeCustomGroup && pagedHasMore) {
            loadMoreChannels().catch(console.error);
          }
        }}
        onEndReachedThreshold={0.5}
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
        onEpgMappingSaved={handleEpgMappingSaved}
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
    padding: 10,
    gap: 6,
    backgroundColor: "#1A1C24",
  },
  previewPlaceholderLogo: {
    width: 68,
    height: 48,
  },
  previewWaitingText: {
    fontSize: 14,
    fontWeight: "500",
    textAlign: "center",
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
  mobileOptionsBtn: {
    padding: 8,
  },
  jioCategoriesBar: {
    width: SIDEBAR_OFFSET + 176,
    height: "100%",
    borderRightWidth: 1,
  },
  jioHeroCard: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  jioHeroLogo: {
    width: 96,
    height: 72,
    borderRadius: 8,
    backgroundColor: "rgba(0,0,0,0.2)",
  },
  jioHeroLogoPlaceholder: {
    width: 96,
    height: 72,
    borderRadius: 8,
    backgroundColor: "rgba(255,255,255,0.06)",
    justifyContent: "center",
    alignItems: "center",
  },
  jioHeroTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  jioHdBadge: {
    backgroundColor: "#F2B94B",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  jioHdText: {
    color: "#101116",
    fontSize: 14,
    fontWeight: "700",
  },
  jioProgressTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: "rgba(255,255,255,0.12)",
    marginVertical: 4,
    overflow: "hidden",
  },
  jioProgressFill: {
    height: "100%",
    borderRadius: 2,
  },
  jioEmptyState: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
    gap: 14,
  },
  jioEmptyText: {
    fontSize: 16,
    fontWeight: "600",
    textAlign: "center",
  },
  jioEmptyActions: {
    flexDirection: "row",
    gap: 12,
  },
  jioActionBtn: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 10,
  },
  jioActionBtnText: {
    fontSize: 15,
    fontWeight: "700",
  },
  jioJumpOsd: {
    position: "absolute",
    backgroundColor: "rgba(16, 17, 22, 0.94)",
    borderWidth: 2,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    minWidth: 150,
    alignItems: "flex-end",
    zIndex: 100,
  },
  jioJumpDigits: {
    fontSize: 28,
    fontWeight: "800",
    letterSpacing: 2,
  },
  jioJumpMatch: {
    color: "#F3EFEA",
    fontSize: 14,
    fontWeight: "600",
    marginTop: 2,
    maxWidth: 200,
  },
});
