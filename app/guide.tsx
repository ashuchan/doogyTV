import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import {
  GUIDE_COMPACT_ROW_HEIGHT,
  GUIDE_RAIL_WIDTH,
  GUIDE_ROW_HEIGHT,
  GUIDE_SLOT_MS,
  GUIDE_WINDOW_MS,
  GUIDE_WINDOW_SLOTS,
  GuideTimelineRow,
  buildWindowSegments,
  type GuideSegment,
} from "@/components/GuideTimelineRow";
import { TVModalContainer } from "@/components/TVModalContainer";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { tvMemory } from "@/modules/tv-memory";
import type { EpgProgramItem, PressureTier } from "@/modules/tv-memory/src/types";
import { catalogDb } from "@/services/catalog-db";
import {
  computeNowNext,
  epgService,
  formatEpgTime,
  isIptvEpgBuildEnabled,
} from "@/services/epg-service";
import { getJioTVAdapter } from "@/services/jiotv-adapter";
import {
  filterJioTVChannels,
  mergeSearchResults,
  resolveUnifiedChannelsByIds,
} from "@/services/unified-channels";
import { useFavoritesStore } from "@/store/favorites-store";
import { useJioTVStore } from "@/store/jio-tv-store";
import { getPlaylistIndex, usePlaylistStore } from "@/store/playlist-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import type { Channel } from "@/types/channel";
import { parseChannelCategories } from "@/utils/category-utils";
import { TV_COLORS, TV_OVERSCAN_X, TV_OVERSCAN_Y } from "@/utils/tv-utils";

type EpgMode = "off" | "manual" | "auto";

export const GUIDE_PAGE_LIMIT = 60;
export const GUIDE_MAX_ROWS = 120;
const HALF_PAGE_LIMIT = 30;
const SHIFT_STEP_HOURS = 2;
const RW_FF_THROTTLE_MS = 200;
const CATEGORY_SCOPE_ID = "guide-category-picker";
const EMPTY_PROGRAMS: readonly EpgProgramItem[] = [];
const EMPTY_SEGMENTS: readonly GuideSegment[] = [];

type GuideFilter =
  | { kind: "all" | "favorites" | "iptv" | "jiotv" }
  | { kind: "category"; category: string };

type Row0ButtonId = "prev2h" | "now" | "next2h";
type Row1ButtonId = "all" | "favorites" | "iptv" | "jiotv" | "category" | "epg-settings";

interface GuideCursor {
  iptvCursor: string | null;
  iptvHasMore: boolean;
  iptvMemoryOffset: number;
  usingMemoryIptv: boolean;
  jioOffset: number;
  jioHasMore: boolean;
  favOffset: number;
  favHasMore: boolean;
}

interface PrevWindowDescriptor {
  startCursor: GuideCursor;
  chunkCount: 1 | 2;
}

type GuideListItem =
  | { kind: "pager"; id: string; direction: "prev" | "next"; label: string }
  | { kind: "channel"; id: string; channel: Channel };

const webNoOutline: any =
  Platform.OS === "web" ? { outlineStyle: "none", outlineWidth: 0 } : undefined;

function snapToHalfHour(epochMs: number): number {
  return Math.floor(epochMs / GUIDE_SLOT_MS) * GUIDE_SLOT_MS;
}

function makeInitialCursor(filter: GuideFilter, jioTotal: number, favTotal: number): GuideCursor {
  return {
    iptvCursor: null,
    iptvHasMore: filter.kind !== "jiotv" && filter.kind !== "favorites",
    iptvMemoryOffset: 0,
    usingMemoryIptv: false,
    jioOffset: 0,
    jioHasMore:
      (filter.kind === "all" || filter.kind === "category" || filter.kind === "jiotv") &&
      jioTotal > 0,
    favOffset: 0,
    favHasMore: filter.kind === "favorites" && favTotal > 0,
  };
}

function cloneCursor(c: GuideCursor): GuideCursor {
  return { ...c };
}

function hasMoreForFilter(filter: GuideFilter, cursor: GuideCursor): boolean {
  if (filter.kind === "favorites") return cursor.favHasMore;
  if (filter.kind === "iptv") return cursor.iptvHasMore;
  if (filter.kind === "jiotv") return cursor.jioHasMore;
  return cursor.iptvHasMore || cursor.jioHasMore;
}

function formatShortDate(epochMs: number): string {
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return "";
  try {
    return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  } catch {
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }
}

export function dedupeCategoriesCaseInsensitive(lists: readonly (readonly string[])[]): string[] {
  const byLower = new Map<string, string>();
  for (const list of lists) {
    for (const raw of list) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      const existing = byLower.get(lower);
      if (!existing) {
        byLower.set(lower, trimmed);
      } else if (existing === existing.toLowerCase() && trimmed !== trimmed.toLowerCase()) {
        // Prefer display casing over lowercase categories_norm entries.
        byLower.set(lower, trimmed);
      }
    }
  }
  return Array.from(byLower.values()).sort((a, b) => a.localeCompare(b));
}

function GuideDisabledFallback({ onBack }: { onBack: () => void }) {
  useTVRemoteControl({
    active: true,
    onBack,
    onSelect: onBack,
  });

  return (
    <View style={styles.disabledContainer} testID="guide-disabled-fallback">
      <View style={styles.disabledCard}>
        <Text style={styles.disabledTitle}>TV Guide Unavailable</Text>
        <Text style={styles.disabledSubtitle}>
          The full TV Guide is disabled in this build. Channels and inline Now/Next schedules remain available.
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go back"
          onPress={onBack}
          style={[styles.disabledButton, webNoOutline]}
        >
          <Text style={styles.disabledButtonText}>Go Back</Text>
        </Pressable>
      </View>
    </View>
  );
}

export default function GuideScreen() {
  const router = useRouter();
  const isScreenFocused = useIsFocused();
  const buildEnabled = isIptvEpgBuildEnabled();

  const handleBackNavigation = useCallback(() => {
    if (typeof router.canGoBack === "function" ? router.canGoBack() : false) {
      router.back();
    } else {
      router.replace("/(tabs)/channels");
    }
  }, [router]);

  if (!buildEnabled) {
    return <GuideDisabledFallback onBack={handleBackNavigation} />;
  }

  return <GuideScreenInner isScreenFocused={isScreenFocused} onExit={handleBackNavigation} />;
}

function GuideScreenInner({
  isScreenFocused,
  onExit,
}: {
  isScreenFocused: boolean;
  onExit: () => void;
}) {
  const router = useRouter();
  const playlists = usePlaylistStore((s) => s.playlists);
  const favorites = useFavoritesStore((s) => s.favorites);
  const jioCatalog = useJioTVStore((s) => s.catalog);
  const jioChannelById = useJioTVStore((s) => s.channelById);
  const jioCategories = useJioTVStore((s) => s.categories);
  const jioAuthState = useJioTVStore((s) => s.authState);
  const jioSyncing = useJioTVStore((s) => s.syncing);
  const jioLoadCatalogFromCache = useJioTVStore((s) => s.loadCatalogFromCache);
  const pushFocusScope = useTVNavigationStore((s) => s.pushFocusScope);
  const popFocusScope = useTVNavigationStore((s) => s.popFocusScope);
  const setScreenFocus = useTVNavigationStore((s) => s.setScreenFocus);
  const topScope = useTVNavigationStore(
    (s) => s.focusScopeStack[s.focusScopeStack.length - 1]
  );

  const safePlaylists = useMemo(() => (Array.isArray(playlists) ? playlists : []), [playlists]);
  const playlistIndex = useMemo(() => getPlaylistIndex(safePlaylists), [safePlaylists]);
  const isLowRam = useMemo(() => {
    try {
      return Boolean(tvMemory.getCapabilities().isLowRamDevice);
    } catch {
      return false;
    }
  }, []);

  const minOffsetHours = -2;
  const maxOffsetHours = isLowRam ? 20 : 44;

  const [pressureTier, setPressureTier] = useState<PressureTier>("normal");
  const [epgMode, setEpgMode] = useState<EpgMode>("manual");
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [offsetHours, setOffsetHours] = useState<number>(0);
  const [filter, setFilter] = useState<GuideFilter>({ kind: "all" });
  const [dbCategories, setDbCategories] = useState<string[]>([]);
  const [categoryModalVisible, setCategoryModalVisible] = useState(false);
  const [categoryFocusIdx, setCategoryFocusIdx] = useState(0);

  const [rows, setRows] = useState<Channel[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingRows, setLoadingRows] = useState(true);
  const [windowByChannel, setWindowByChannel] = useState<Record<string, EpgProgramItem[]>>({});
  const [loadedWindowKey, setLoadedWindowKey] = useState<string>("");
  const [prevStack, setPrevStack] = useState<PrevWindowDescriptor[]>([]);

  const [zone, setZone] = useState<"toolbar" | "grid">("toolbar");
  const [toolbarRow, setToolbarRow] = useState<0 | 1>(1);
  const [toolbarCol, setToolbarCol] = useState(0);
  const [focusedRowIdx, setFocusedRowIdx] = useState(0);
  const [focusedSegIdx, setFocusedSegIdx] = useState(0);

  const listRef = useRef<FlatList<GuideListItem>>(null);
  const categoryListRef = useRef<FlatList<string>>(null);
  const rowsGenRef = useRef(0);
  const programsGenRef = useRef(0);
  const rowsLoadInFlightRef = useRef(false);
  const needsProgramReloadRef = useRef(false);
  const windowStartCursorRef = useRef<GuideCursor>(makeInitialCursor({ kind: "all" }, 0, 0));
  const nextCursorRef = useRef<GuideCursor>(makeInitialCursor({ kind: "all" }, 0, 0));
  const chunkCountRef = useRef<1 | 2>(1);
  const rowsRef = useRef<Channel[]>([]);
  const pendingFocusSegEdgeRef = useRef<"first" | "last" | null>(null);
  const lastShiftMsRef = useRef(0);
  const pressureTierRef = useRef<PressureTier>("normal");
  const epgModeRef = useRef<EpgMode>("manual");
  const activeWindowRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const isMountedRef = useRef(true);
  const rolloverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  rowsRef.current = rows;
  pressureTierRef.current = pressureTier;
  epgModeRef.current = epgMode;

  const isCompactMode = pressureTier !== "normal";
  const rowHeight = isCompactMode ? GUIDE_COMPACT_ROW_HEIGHT : GUIDE_ROW_HEIGHT;
  const baseWindowStartMs = snapToHalfHour(nowMs);
  const windowStartMs = baseWindowStartMs + offsetHours * 3_600_000;
  const windowEndMs = windowStartMs + GUIDE_WINDOW_MS;
  const currentWindowKey = `${windowStartMs}:${windowEndMs}`;
  const referenceMs = offsetHours === 0 ? nowMs : windowStartMs;
  activeWindowRef.current = { start: windowStartMs, end: windowEndMs };

  const loadProgramsForRows = useCallback(
    async (targetRows: Channel[], winStart: number, winEnd: number) => {
      const pGen = ++programsGenRef.current;
      const winKey = `${winStart}:${winEnd}`;
      if (targetRows.length === 0) {
        if (pGen === programsGenRef.current && isMountedRef.current) {
          needsProgramReloadRef.current = false;
          setWindowByChannel({});
          setLoadedWindowKey(winKey);
        }
        return;
      }
      const data = await epgService.getGuideWindow(targetRows, winStart, winEnd).catch(() => ({}));
      if (pGen !== programsGenRef.current || !isMountedRef.current) return;
      const activeIds = new Set(targetRows.map((ch) => ch.id));
      const pruned: Record<string, EpgProgramItem[]> = {};
      for (const [chId, progs] of Object.entries(data)) {
        if (activeIds.has(chId)) {
          pruned[chId] = progs;
        }
      }
      needsProgramReloadRef.current = false;
      setWindowByChannel(pruned);
      setLoadedWindowKey(winKey);
    },
    []
  );

  const row0Buttons: Row0ButtonId[] = useMemo(
    () => (offsetHours !== 0 ? ["prev2h", "now", "next2h"] : ["prev2h", "next2h"]),
    [offsetHours]
  );

  const row1Buttons: Row1ButtonId[] = useMemo(
    () =>
      epgMode === "off"
        ? ["all", "favorites", "iptv", "jiotv", "category", "epg-settings"]
        : ["all", "favorites", "iptv", "jiotv", "category"],
    [epgMode]
  );

  const activeRowButtonsLength = toolbarRow === 0 ? row0Buttons.length : row1Buttons.length;

  // Unconditionally clamp toolbarCol whenever the active row shrinks (Rew/FF -> 0, returning from EPG Settings)
  useEffect(() => {
    setToolbarCol((prev) => {
      const maxIdx = Math.max(0, activeRowButtonsLength - 1);
      return prev > maxIdx ? maxIdx : prev;
    });
  }, [activeRowButtonsLength]);

  const allCategories = useMemo(
    () => dedupeCategoriesCaseInsensitive([dbCategories, playlistIndex.categories, jioCategories]),
    [dbCategories, playlistIndex.categories, jioCategories]
  );

  const segmentsByChannel = useMemo(() => {
    const map: Record<string, GuideSegment[]> = {};
    for (const ch of rows) {
      map[ch.id] = buildWindowSegments(windowByChannel[ch.id], windowStartMs, windowEndMs);
    }
    return map;
  }, [rows, windowByChannel, windowStartMs, windowEndMs]);

  const listItems: GuideListItem[] = useMemo(() => {
    const items: GuideListItem[] = [];
    if (prevStack.length > 0) {
      items.push({
        kind: "pager",
        id: "__pager_prev__",
        direction: "prev",
        label: "Previous channels",
      });
    }
    for (const ch of rows) {
      items.push({ kind: "channel", id: ch.id, channel: ch });
    }
    if (hasMore) {
      items.push({
        kind: "pager",
        id: "__pager_next__",
        direction: "next",
        label: rows.length >= GUIDE_MAX_ROWS ? "Next 60 channels" : "Load more channels",
      });
    }
    return items;
  }, [prevStack.length, rows, hasMore]);

  // StrictMode-safe mount tracking and unmount cleanup
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      epgService.cancelAndDrainRefreshQueue?.(false);
      if (rolloverTimerRef.current) {
        clearTimeout(rolloverTimerRef.current);
        rolloverTimerRef.current = null;
      }
    };
  }, []);

  // Push/pop category modal focus scope (TVModalContainer avoids native <Modal>)
  useEffect(() => {
    if (!categoryModalVisible) return undefined;
    pushFocusScope(CATEGORY_SCOPE_ID);
    return () => {
      popFocusScope(CATEGORY_SCOPE_ID);
    };
  }, [categoryModalVisible, pushFocusScope, popFocusScope]);

  // Lazy-load JioTV catalog when entering /guide directly from Home
  useEffect(() => {
    if (jioAuthState === "LOGGED_IN" && jioCatalog.length === 0 && !jioSyncing) {
      jioLoadCatalogFromCache().catch(() => {});
    }
  }, [jioAuthState, jioCatalog.length, jioSyncing, jioLoadCatalogFromCache]);

  // Load SQLite categories for the Category picker union
  useEffect(() => {
    let active = true;
    catalogDb
      .getCategories()
      .then((cats) => {
        if (active && Array.isArray(cats)) {
          setDbCategories(cats);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Refresh pressure tier, epgMode, and snapped nowMs on focus; drain dwell queue on blur
  useEffect(() => {
    if (!isScreenFocused) {
      epgService.cancelAndDrainRefreshQueue?.(false);
      return;
    }
    let active = true;
    const currentNow = Date.now();
    setNowMs((prev) => (snapToHalfHour(prev) !== snapToHalfHour(currentNow) ? currentNow : prev));

    // Poll getPressureTier on focus/mount because Governor OBSERVE/OFF modes suppress trim callbacks.
    tvMemory
      .getPressureTier()
      .then((tier) => {
        if (active && (tier === "normal" || tier === "tight" || tier === "critical")) {
          setPressureTier(tier);
          if (
            tier === "normal" &&
            needsProgramReloadRef.current &&
            rowsRef.current.length > 0 &&
            !rowsLoadInFlightRef.current
          ) {
            needsProgramReloadRef.current = false;
            void loadProgramsForRows(
              rowsRef.current,
              activeWindowRef.current.start,
              activeWindowRef.current.end
            );
          }
        }
      })
      .catch(() => {});

    tvMemory
      .epgGetMode()
      .then((mode) => {
        if (active && (mode === "off" || mode === "manual" || mode === "auto")) {
          setEpgMode(mode);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [isScreenFocused, loadProgramsForRows]);

  // Subscribe to OS trim events ({5, 10, 15, 60, 80}; ignore UI_HIDDEN 20 / BACKGROUND 40)
  useEffect(() => {
    const sub = tvMemory.addTrimListener((level) => {
      if (level !== 5 && level !== 10 && level !== 15 && level !== 60 && level !== 80) {
        return;
      }
      const isSevere = level === 15 || level >= 60;
      epgService.cancelAndDrainRefreshQueue?.(isSevere);
      if (isSevere) {
        needsProgramReloadRef.current = true;
        setWindowByChannel({});
        setPressureTier("critical");
      } else {
        setPressureTier("tight");
      }
      tvMemory
        .getPressureTier()
        .then((tier) => {
          if (isMountedRef.current && (tier === "normal" || tier === "tight" || tier === "critical")) {
            setPressureTier(tier);
          }
        })
        .catch(() => {});
    });
    return () => {
      sub?.remove?.();
    };
  }, []);

  // 0 Hz boundary rollover timer aligned to next 30m mark + 1000ms
  useEffect(() => {
    if (!isScreenFocused) return undefined;
    const nextBoundary = snapToHalfHour(nowMs) + GUIDE_SLOT_MS + 1000;
    const delayMs = Math.max(1000, Math.min(GUIDE_SLOT_MS + 2000, nextBoundary - Date.now()));
    const timer = setTimeout(() => {
      if (isMountedRef.current) {
        setNowMs(Date.now());
      }
    }, delayMs);
    rolloverTimerRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (rolloverTimerRef.current === timer) {
        rolloverTimerRef.current = null;
      }
    };
  }, [isScreenFocused, nowMs]);

  // Persist focus position in navigation store
  useEffect(() => {
    setScreenFocus("guide", focusedRowIdx, focusedSegIdx);
  }, [focusedRowIdx, focusedSegIdx, setScreenFocus]);

  const fetchIptvSlice = useCallback(
    async (
      cursor: GuideCursor,
      category: string | null,
      limit: number
    ): Promise<{ channels: Channel[]; nextCursor: string | null; hasMore: boolean; nextMemoryOffset: number; usedMemory: boolean }> => {
      if (limit <= 0 || !cursor.iptvHasMore) {
        return {
          channels: [],
          nextCursor: cursor.iptvCursor,
          hasMore: cursor.iptvHasMore,
          nextMemoryOffset: cursor.iptvMemoryOffset,
          usedMemory: cursor.usingMemoryIptv,
        };
      }

      if (!cursor.usingMemoryIptv) {
        const page = await catalogDb.getCachedChannelsPaged({
          category: category ?? undefined,
          cursor: cursor.iptvCursor ?? undefined,
          limit,
        });
        if (page.channels.length > 0 || cursor.iptvCursor !== null || playlistIndex.allChannels.length === 0) {
          return {
            channels: page.channels,
            nextCursor: page.nextCursor,
            hasMore: page.hasMore,
            nextMemoryOffset: 0,
            usedMemory: false,
          };
        }
      }

      // Web / local:// / demo fallback when SQLite catalog is empty on initial cursor
      const catNorm = category ? category.trim().toLowerCase() : null;
      const source = catNorm
        ? playlistIndex.allChannels.filter((ch) =>
            parseChannelCategories(ch.category).some((c) => c.toLowerCase() === catNorm)
          )
        : playlistIndex.allChannels;
      const start = cursor.iptvMemoryOffset;
      const slice = source.slice(start, start + limit);
      const nextOffset = start + slice.length;
      return {
        channels: slice,
        nextCursor: null,
        hasMore: nextOffset < source.length,
        nextMemoryOffset: nextOffset,
        usedMemory: true,
      };
    },
    [playlistIndex.allChannels]
  );

  const fetchChunk = useCallback(
    async (
      activeFilter: GuideFilter,
      inCursor: GuideCursor
    ): Promise<{ channels: Channel[]; nextCursor: GuideCursor }> => {
      const next = cloneCursor(inCursor);

      if (activeFilter.kind === "favorites") {
        const sliceIds = favorites.slice(next.favOffset, next.favOffset + GUIDE_PAGE_LIMIT);
        next.favOffset += sliceIds.length;
        next.favHasMore = next.favOffset < favorites.length;
        const m3uMap = new Map<string, Channel>(playlistIndex.channelById);
        const missingIptvIds = sliceIds.filter(
          (id) => !id.startsWith("jiotv:") && !m3uMap.has(id)
        );
        if (missingIptvIds.length > 0) {
          const fetched = await catalogDb.getChannelsByIds(missingIptvIds).catch(() => []);
          for (const ch of fetched) {
            m3uMap.set(ch.id, ch);
          }
        }
        const resolved = resolveUnifiedChannelsByIds(sliceIds, m3uMap, jioChannelById);
        return { channels: resolved, nextCursor: next };
      }

      if (activeFilter.kind === "iptv") {
        const iptvRes = await fetchIptvSlice(next, null, GUIDE_PAGE_LIMIT);
        next.iptvCursor = iptvRes.nextCursor;
        next.iptvHasMore = iptvRes.hasMore;
        next.iptvMemoryOffset = iptvRes.nextMemoryOffset;
        next.usingMemoryIptv = iptvRes.usedMemory;
        return { channels: iptvRes.channels, nextCursor: next };
      }

      const category = activeFilter.kind === "category" ? activeFilter.category : null;
      const filteredJio =
        category !== null ? filterJioTVChannels(jioCatalog, category, null) : jioCatalog;

      if (activeFilter.kind === "jiotv") {
        const slice = filteredJio.slice(next.jioOffset, next.jioOffset + GUIDE_PAGE_LIMIT);
        next.jioOffset += slice.length;
        next.jioHasMore = next.jioOffset < filteredJio.length;
        return { channels: slice, nextCursor: next };
      }

      // Shared dual-cursor chunking for BOTH `all` and `category` with mid-chunk refill up to 60.
      const iptvQuota = next.jioHasMore ? HALF_PAGE_LIMIT : GUIDE_PAGE_LIMIT;
      const jioQuota = next.iptvHasMore ? HALF_PAGE_LIMIT : GUIDE_PAGE_LIMIT;

      const iptvFirst = next.iptvHasMore
        ? await fetchIptvSlice(next, category, iptvQuota)
        : {
            channels: [] as Channel[],
            nextCursor: next.iptvCursor,
            hasMore: false,
            nextMemoryOffset: next.iptvMemoryOffset,
            usedMemory: next.usingMemoryIptv,
          };
      next.iptvCursor = iptvFirst.nextCursor;
      next.iptvHasMore = iptvFirst.hasMore;
      next.iptvMemoryOffset = iptvFirst.nextMemoryOffset;
      next.usingMemoryIptv = iptvFirst.usedMemory;

      const jioSlice: Channel[] = [];
      if (next.jioHasMore) {
        const initialJio = filteredJio.slice(next.jioOffset, next.jioOffset + jioQuota);
        jioSlice.push(...initialJio);
        next.jioOffset += initialJio.length;
        next.jioHasMore = next.jioOffset < filteredJio.length;
      }

      let iptvChannels = iptvFirst.channels;
      const combinedCount = iptvChannels.length + jioSlice.length;
      if (combinedCount < GUIDE_PAGE_LIMIT) {
        const remaining = GUIDE_PAGE_LIMIT - combinedCount;
        if (next.jioHasMore) {
          const extraJio = filteredJio.slice(next.jioOffset, next.jioOffset + remaining);
          jioSlice.push(...extraJio);
          next.jioOffset += extraJio.length;
          next.jioHasMore = next.jioOffset < filteredJio.length;
        } else if (next.iptvHasMore) {
          const extraIptv = await fetchIptvSlice(next, category, remaining);
          iptvChannels = [...iptvChannels, ...extraIptv.channels];
          next.iptvCursor = extraIptv.nextCursor;
          next.iptvHasMore = extraIptv.hasMore;
          next.iptvMemoryOffset = extraIptv.nextMemoryOffset;
          next.usingMemoryIptv = extraIptv.usedMemory;
        }
      }

      const merged = mergeSearchResults(iptvChannels, jioSlice, GUIDE_PAGE_LIMIT);
      return { channels: merged, nextCursor: next };
    },
    [favorites, fetchIptvSlice, jioCatalog, jioChannelById, playlistIndex.channelById]
  );

  const loadWindow = useCallback(
    async (
      activeFilter: GuideFilter,
      startCursor: GuideCursor,
      chunkCount: 1 | 2,
      nextPrevStack: PrevWindowDescriptor[]
    ) => {
      const rGen = ++rowsGenRef.current;
      rowsLoadInFlightRef.current = true;
      setLoadingRows(true);
      try {
        let cursor = cloneCursor(startCursor);
        const collected: Channel[] = [];
        for (let i = 0; i < chunkCount; i++) {
          const { channels, nextCursor } = await fetchChunk(activeFilter, cursor);
          if (rGen !== rowsGenRef.current || !isMountedRef.current) return;
          cursor = nextCursor;
          for (const ch of channels) {
            if (collected.length < GUIDE_MAX_ROWS && !collected.some((c) => c.id === ch.id)) {
              collected.push(ch);
            }
          }
          if (!hasMoreForFilter(activeFilter, cursor)) break;
        }
        windowStartCursorRef.current = cloneCursor(startCursor);
        nextCursorRef.current = cursor;
        chunkCountRef.current = chunkCount;
        rowsRef.current = collected;
        setPrevStack(nextPrevStack);
        setRows(collected);
        setHasMore(hasMoreForFilter(activeFilter, cursor));
        setFocusedRowIdx(nextPrevStack.length > 0 ? 1 : 0);
        setFocusedSegIdx(0);
        rowsLoadInFlightRef.current = false;
        setLoadingRows(false);
        const { start: curStart, end: curEnd } = activeWindowRef.current;
        await loadProgramsForRows(collected, curStart, curEnd);
      } catch {
        if (rGen === rowsGenRef.current && isMountedRef.current) {
          rowsLoadInFlightRef.current = false;
          setLoadingRows(false);
        }
      }
    },
    [fetchChunk, loadProgramsForRows]
  );

  const favoritesFilterKey = useMemo(
    () => (filter.kind === "favorites" ? favorites.join(",") : ""),
    [filter.kind, favorites]
  );

  // Initial load and filter changes
  useEffect(() => {
    const startCursor = makeInitialCursor(filter, jioCatalog.length, favorites.length);
    pendingFocusSegEdgeRef.current = null;
    void loadWindow(filter, startCursor, 1, []);
    // Window shifts are handled by the dedicated effect below to preserve loaded rows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, jioCatalog.length, favoritesFilterKey, playlistIndex.allChannels.length]);

  // Refetch EPG window when offset or snapped half-hour changes (keeps loaded rows intact)
  const prevWinRef = useRef<{ start: number; end: number }>({ start: windowStartMs, end: windowEndMs });
  useEffect(() => {
    if (prevWinRef.current.start === windowStartMs && prevWinRef.current.end === windowEndMs) {
      return;
    }
    prevWinRef.current = { start: windowStartMs, end: windowEndMs };
    if (rowsLoadInFlightRef.current || rowsRef.current.length === 0) return;
    void loadProgramsForRows(rowsRef.current, windowStartMs, windowEndMs);
  }, [windowStartMs, windowEndMs, loadProgramsForRows]);

  const handleLoadMoreOrNext = useCallback(async () => {
    if (loadingRows || !hasMore) return;
    if (rows.length >= GUIDE_MAX_ROWS) {
      const outgoing: PrevWindowDescriptor = {
        startCursor: cloneCursor(windowStartCursorRef.current),
        chunkCount: chunkCountRef.current,
      };
      pendingFocusSegEdgeRef.current = null;
      await loadWindow(
        filter,
        cloneCursor(nextCursorRef.current),
        1,
        [...prevStack, outgoing]
      );
      if (isMountedRef.current) {
        try {
          listRef.current?.scrollToOffset?.({ offset: 0, animated: false });
        } catch {
          // Ignore list scroll error during transition
        }
      }
      return;
    }

    const rGen = ++rowsGenRef.current;
    rowsLoadInFlightRef.current = true;
    setLoadingRows(true);
    try {
      const { channels, nextCursor } = await fetchChunk(filter, nextCursorRef.current);
      if (rGen !== rowsGenRef.current || !isMountedRef.current) return;
      const merged = [...rows];
      for (const ch of channels) {
        if (merged.length < GUIDE_MAX_ROWS && !merged.some((c) => c.id === ch.id)) {
          merged.push(ch);
        }
      }
      nextCursorRef.current = nextCursor;
      chunkCountRef.current = 2;
      rowsRef.current = merged;
      setRows(merged);
      setHasMore(hasMoreForFilter(filter, nextCursor));
      rowsLoadInFlightRef.current = false;
      setLoadingRows(false);
      await loadProgramsForRows(merged, activeWindowRef.current.start, activeWindowRef.current.end);
    } catch {
      if (rGen === rowsGenRef.current && isMountedRef.current) {
        rowsLoadInFlightRef.current = false;
        setLoadingRows(false);
      }
    }
  }, [loadingRows, hasMore, rows, filter, prevStack, fetchChunk, loadWindow, loadProgramsForRows]);

  const handleLoadPrevious = useCallback(async () => {
    if (loadingRows || prevStack.length === 0) return;
    const prevDesc = prevStack[prevStack.length - 1];
    pendingFocusSegEdgeRef.current = null;
    await loadWindow(
      filter,
      cloneCursor(prevDesc.startCursor),
      prevDesc.chunkCount,
      prevStack.slice(0, -1)
    );
    if (isMountedRef.current) {
      try {
        listRef.current?.scrollToOffset?.({ offset: 0, animated: false });
      } catch {
        // Ignore list scroll error during transition
      }
    }
  }, [loadingRows, prevStack, filter, loadWindow]);

  const shiftWindow = useCallback(
    (deltaHours: number, edgeHint: "first" | "last" | null = null, throttle = false) => {
      if (throttle) {
        const now = Date.now();
        if (now - lastShiftMsRef.current < RW_FF_THROTTLE_MS) {
          return;
        }
        lastShiftMsRef.current = now;
      }
      setOffsetHours((prev) => {
        const next = Math.max(minOffsetHours, Math.min(maxOffsetHours, prev + deltaHours));
        if (next !== prev) {
          pendingFocusSegEdgeRef.current = edgeHint;
        }
        return next;
      });
    },
    [minOffsetHours, maxOffsetHours]
  );

  // Apply pending segment-edge focus once target window commits, or clamp focusedSegIdx on shrink
  useEffect(() => {
    if (zone !== "grid") return;
    const item = listItems[focusedRowIdx];
    if (!item || item.kind !== "channel") {
      pendingFocusSegEdgeRef.current = null;
      return;
    }
    const segs = segmentsByChannel[item.channel.id] ?? EMPTY_SEGMENTS;
    const edge = pendingFocusSegEdgeRef.current;
    if (edge) {
      if (loadedWindowKey !== currentWindowKey) {
        return;
      }
      pendingFocusSegEdgeRef.current = null;
      if (segs.length > 0) {
        setFocusedSegIdx(edge === "last" ? segs.length - 1 : 0);
      }
      return;
    }
    if (segs.length > 0) {
      setFocusedSegIdx((prev) => (prev >= segs.length ? segs.length - 1 : prev));
    }
  }, [segmentsByChannel, listItems, focusedRowIdx, zone, loadedWindowKey, currentWindowKey]);

  // Focused JioTV row 300ms dwell refresh (cache-only when degraded / preempted / off / logged out)
  const focusedItem = zone === "grid" ? listItems[focusedRowIdx] : undefined;
  const focusedChannel = focusedItem?.kind === "channel" ? focusedItem.channel : undefined;
  const focusedChannelId = focusedChannel?.id ?? null;
  const focusedChannelRef = useRef<Channel | undefined>(undefined);
  focusedChannelRef.current = focusedChannel;

  useEffect(() => {
    const ch = focusedChannelRef.current;
    if (!isScreenFocused || !ch) {
      return undefined;
    }
    if (!ch.id.startsWith("jiotv:") && ch.source !== "jiotv") {
      return undefined;
    }
    const activeRowsGen = rowsGenRef.current;
    const winStart = windowStartMs;
    const winEnd = windowEndMs;
    const cancel = epgService.requestFocusedJioRefresh?.(
      ch.id,
      winStart,
      winEnd,
      (programs) => {
        if (!isMountedRef.current || activeRowsGen !== rowsGenRef.current) return;
        if (activeWindowRef.current.start !== winStart || activeWindowRef.current.end !== winEnd) {
          return;
        }
        if (winStart < Date.now()) {
          // Pass 5 [m2]: refreshEpg returns end > now only; re-query batch cache for [-2h, now].
          epgService
            .getGuideWindow([ch], winStart, winEnd)
            .then((refetched) => {
              if (
                !isMountedRef.current ||
                activeRowsGen !== rowsGenRef.current ||
                activeWindowRef.current.start !== winStart
              ) {
                return;
              }
              const updated = refetched[ch.id] ?? programs;
              setWindowByChannel((prev) => ({ ...prev, [ch.id]: updated }));
            })
            .catch(() => {});
          return;
        }
        setWindowByChannel((prev) => ({ ...prev, [ch.id]: programs }));
      },
      () => {
        if (epgService.isPlaybackPreempted()) return false;
        if (pressureTierRef.current !== "normal") return false;
        if (epgModeRef.current === "off") return false;
        const jioState = useJioTVStore.getState();
        if (jioState.authState !== "LOGGED_IN" || jioState.quarantined) return false;
        try {
          return Boolean(getJioTVAdapter().getDeviceCapabilities().isOnline);
        } catch {
          return false;
        }
      }
    );
    return () => {
      cancel?.();
    };
  }, [isScreenFocused, focusedChannelId, windowStartMs, windowEndMs]);

  const tuneChannel = useCallback(
    (ch: Channel) => {
      if (ch.isOrphanedJioTV) {
        router.push("/settings");
      } else {
        router.push(`/player?id=${ch.id}`);
      }
    },
    [router]
  );

  const activateRow0Button = useCallback(
    (btn: Row0ButtonId) => {
      if (btn === "prev2h") {
        shiftWindow(-SHIFT_STEP_HOURS, null);
        setToolbarCol(0);
      } else if (btn === "now") {
        setOffsetHours(0);
        setToolbarCol(0);
      } else {
        // Explicit Row 0 focus stability when [Now] appears (0 -> 2) or disappears (-2 -> 0)
        if (offsetHours === 0) {
          setToolbarCol(2);
        } else if (offsetHours + SHIFT_STEP_HOURS === 0) {
          setToolbarCol(1);
        }
        shiftWindow(SHIFT_STEP_HOURS, null);
      }
    },
    [offsetHours, shiftWindow]
  );

  const activateRow1Button = useCallback(
    (btn: Row1ButtonId) => {
      if (btn === "category") {
        setCategoryFocusIdx(0);
        setCategoryModalVisible(true);
      } else if (btn === "epg-settings") {
        router.push("/settings/epg-sources");
      } else {
        pendingFocusSegEdgeRef.current = null;
        setFilter({ kind: btn });
      }
    },
    [router]
  );

  const scrollGridTo = useCallback((idx: number) => {
    try {
      listRef.current?.scrollToIndex({ index: idx, animated: false, viewPosition: 0.5 });
    } catch {
      // Ignore out-of-range scroll during rapid layout changes
    }
  }, []);

  // Main /guide remote handler
  useTVRemoteControl({
    active: isScreenFocused && topScope === undefined && !categoryModalVisible,
    onBack: onExit,
    onRewind: () => shiftWindow(-SHIFT_STEP_HOURS, null, true),
    onFastForward: () => shiftWindow(SHIFT_STEP_HOURS, null, true),
    onUp: () => {
      if (zone === "toolbar") {
        if (toolbarRow === 1) {
          setToolbarRow(0);
          setToolbarCol((prev) => Math.min(prev, row0Buttons.length - 1));
        }
      } else if (focusedRowIdx === 0) {
        pendingFocusSegEdgeRef.current = null;
        setZone("toolbar");
        setToolbarRow(1);
        setToolbarCol((prev) => Math.min(prev, row1Buttons.length - 1));
      } else {
        pendingFocusSegEdgeRef.current = null;
        const nextIdx = focusedRowIdx - 1;
        setFocusedRowIdx(nextIdx);
        setFocusedSegIdx(0);
        scrollGridTo(nextIdx);
      }
    },
    onDown: () => {
      if (zone === "toolbar") {
        if (toolbarRow === 0) {
          setToolbarRow(1);
          setToolbarCol((prev) => Math.min(prev, row1Buttons.length - 1));
        } else if (listItems.length > 0) {
          setZone("grid");
          const targetIdx = Math.min(focusedRowIdx, listItems.length - 1);
          setFocusedRowIdx(targetIdx);
          scrollGridTo(targetIdx);
        }
      } else if (focusedRowIdx < listItems.length - 1) {
        pendingFocusSegEdgeRef.current = null;
        const nextIdx = focusedRowIdx + 1;
        setFocusedRowIdx(nextIdx);
        setFocusedSegIdx(0);
        scrollGridTo(nextIdx);
      }
    },
    onLeft: () => {
      if (zone === "toolbar") {
        setToolbarCol((prev) => Math.max(0, prev - 1));
        return;
      }
      if (isCompactMode) return;
      const item = listItems[focusedRowIdx];
      if (!item || item.kind !== "channel") return;
      if (focusedSegIdx > 0) {
        setFocusedSegIdx(focusedSegIdx - 1);
      } else if (offsetHours > minOffsetHours) {
        shiftWindow(-SHIFT_STEP_HOURS, "last");
      }
    },
    onRight: () => {
      if (zone === "toolbar") {
        const len = toolbarRow === 0 ? row0Buttons.length : row1Buttons.length;
        setToolbarCol((prev) => Math.min(len - 1, prev + 1));
        return;
      }
      if (isCompactMode) return;
      const item = listItems[focusedRowIdx];
      if (!item || item.kind !== "channel") return;
      const segs = segmentsByChannel[item.channel.id] ?? EMPTY_SEGMENTS;
      if (focusedSegIdx < segs.length - 1) {
        setFocusedSegIdx(focusedSegIdx + 1);
      } else if (offsetHours < maxOffsetHours) {
        shiftWindow(SHIFT_STEP_HOURS, "first");
      }
    },
    onSelect: () => {
      if (zone === "toolbar") {
        if (toolbarRow === 0) {
          const btn = row0Buttons[toolbarCol];
          if (btn) activateRow0Button(btn);
        } else {
          const btn = row1Buttons[toolbarCol];
          if (btn) activateRow1Button(btn);
        }
        return;
      }
      const item = listItems[focusedRowIdx];
      if (!item) return;
      if (item.kind === "pager") {
        if (item.direction === "prev") {
          void handleLoadPrevious();
        } else {
          void handleLoadMoreOrNext();
        }
      } else {
        tuneChannel(item.channel);
      }
    },
  });

  // Category modal remote handler
  const categoryOptions = useMemo(() => ["All Categories", ...allCategories], [allCategories]);
  useTVRemoteControl({
    active: isScreenFocused && categoryModalVisible && topScope === CATEGORY_SCOPE_ID,
    onBack: () => setCategoryModalVisible(false),
    onUp: () => {
      setCategoryFocusIdx((prev) => {
        const next = Math.max(0, prev - 1);
        try {
          categoryListRef.current?.scrollToIndex({ index: next, animated: false });
        } catch {
          // Ignore
        }
        return next;
      });
    },
    onDown: () => {
      setCategoryFocusIdx((prev) => {
        const next = Math.min(categoryOptions.length - 1, prev + 1);
        try {
          categoryListRef.current?.scrollToIndex({ index: next, animated: false });
        } catch {
          // Ignore
        }
        return next;
      });
    },
    onSelect: () => {
      const selected = categoryOptions[categoryFocusIdx];
      setCategoryModalVisible(false);
      pendingFocusSegEdgeRef.current = null;
      if (!selected || selected === "All Categories") {
        setFilter({ kind: "all" });
      } else {
        setFilter({ kind: "category", category: selected });
      }
    },
  });

  const handlePressChannel = useCallback(
    (ch: Channel, rowIdx: number) => {
      setZone("grid");
      setFocusedRowIdx(rowIdx);
      tuneChannel(ch);
    },
    [tuneChannel]
  );

  const handlePressSegment = useCallback(
    (ch: Channel, rowIdx: number, segIdx: number) => {
      setZone("grid");
      setFocusedRowIdx(rowIdx);
      setFocusedSegIdx(segIdx);
      tuneChannel(ch);
    },
    [tuneChannel]
  );

  const keyExtractor = useCallback((item: GuideListItem) => item.id, []);

  const renderItem = useCallback(
    ({ item, index }: { item: GuideListItem; index: number }) => {
      const isFocused = zone === "grid" && focusedRowIdx === index;
      if (item.kind === "pager") {
        return (
          <Pressable
            testID={`guide-pager-${item.direction}`}
            accessibilityRole="button"
            accessibilityLabel={item.label}
            accessibilityState={{ selected: isFocused }}
            onPress={() => {
              if (item.direction === "prev") {
                void handleLoadPrevious();
              } else {
                void handleLoadMoreOrNext();
              }
            }}
            style={[
              styles.pagerRow,
              { height: rowHeight },
              isFocused && styles.pagerRowFocused,
              webNoOutline,
            ]}
          >
            <Text style={[styles.pagerText, isFocused && styles.pagerTextFocused]}>
              {item.label}
            </Text>
          </Pressable>
        );
      }

      const ch = item.channel;
      return (
        <GuideTimelineRow
          channel={ch}
          rowIndex={index}
          segments={segmentsByChannel[ch.id] ?? EMPTY_SEGMENTS}
          programs={windowByChannel[ch.id] ?? EMPTY_PROGRAMS}
          windowStartMs={windowStartMs}
          windowEndMs={windowEndMs}
          referenceMs={referenceMs}
          nowMs={nowMs}
          isRowFocused={isFocused}
          focusedSegIdx={focusedSegIdx}
          compactMode={isCompactMode}
          onPressChannel={handlePressChannel}
          onPressSegment={handlePressSegment}
        />
      );
    },
    [
      zone,
      focusedRowIdx,
      focusedSegIdx,
      rowHeight,
      segmentsByChannel,
      windowByChannel,
      windowStartMs,
      windowEndMs,
      referenceMs,
      nowMs,
      isCompactMode,
      handlePressChannel,
      handlePressSegment,
      handleLoadPrevious,
      handleLoadMoreOrNext,
    ]
  );

  const getItemLayout = useCallback(
    (_data: ArrayLike<GuideListItem> | null | undefined, index: number) => ({
      length: rowHeight,
      offset: rowHeight * index,
      index,
    }),
    [rowHeight]
  );

  const renderCategoryItem = useCallback(
    ({ item, index }: { item: string; index: number }) => {
      const isFocused = categoryFocusIdx === index;
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={item}
          accessibilityState={{ selected: isFocused }}
          onPress={() => {
            setCategoryModalVisible(false);
            pendingFocusSegEdgeRef.current = null;
            if (item === "All Categories") {
              setFilter({ kind: "all" });
            } else {
              setFilter({ kind: "category", category: item });
            }
          }}
          style={[styles.categoryItem, isFocused && styles.categoryItemFocused, webNoOutline]}
        >
          <Text style={styles.categoryItemText} numberOfLines={1}>
            {item}
          </Text>
        </Pressable>
      );
    },
    [categoryFocusIdx]
  );

  const categoryKeyExtractor = useCallback((item: string) => item, []);

  // Focused summary bar content
  let summaryLine1 = "TV Guide";
  let summaryLine2 = "Use Left/Right to select, Down for guide, Rew/FF to shift ±2h";
  if (zone === "grid" && focusedItem?.kind === "channel") {
    const ch = focusedItem.channel;
    if (isCompactMode) {
      const { now } = computeNowNext(windowByChannel[ch.id] ?? EMPTY_PROGRAMS, referenceMs);
      summaryLine1 = `${ch.name}  •  ${now?.title || "Live Program Broadcast"}`;
      summaryLine2 = now
        ? `${formatEpgTime(now.startEpochMs)} – ${formatEpgTime(now.endEpochMs)}  •  ${now.category || now.description || "Compact mode"}`
        : "Compact mode active due to memory pressure.";
    } else {
      const seg = (segmentsByChannel[ch.id] ?? EMPTY_SEGMENTS)[focusedSegIdx];
      if (seg && seg.kind === "program" && seg.program) {
        const isLive = seg.startEpochMs <= nowMs && nowMs < seg.endEpochMs;
        summaryLine1 = `${ch.name}  •  ${seg.title}${isLive ? "  •  LIVE" : ""}`;
        summaryLine2 = `${formatEpgTime(seg.program.startEpochMs)} – ${formatEpgTime(seg.program.endEpochMs)}${seg.program.category || seg.program.description ? `  •  ${seg.program.category || seg.program.description}` : ""}`;
      } else {
        summaryLine1 = `${ch.name}  •  No schedule`;
        summaryLine2 =
          epgMode === "off"
            ? "IPTV EPG sync is off • Enable in EPG Settings"
            : "Press OK to tune channel";
      }
    }
  } else if (epgMode === "off") {
    summaryLine1 = "IPTV EPG sync is off";
    summaryLine2 = "Select EPG Settings above to configure XMLTV guides.";
  }

  const timeTicks = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i < GUIDE_WINDOW_SLOTS; i++) {
      out.push(windowStartMs + i * GUIDE_SLOT_MS);
    }
    return out;
  }, [windowStartMs]);

  const nowMarkerFraction =
    nowMs >= windowStartMs && nowMs < windowEndMs
      ? (nowMs - windowStartMs) / GUIDE_WINDOW_MS
      : null;

  const activeCategoryLabel =
    filter.kind === "category" ? `${filter.category} ▾` : "Category ▾";

  const filterLabel = (btn: Row1ButtonId): string => {
    switch (btn) {
      case "all":
        return "All";
      case "favorites":
        return "Favorites";
      case "iptv":
        return "IPTV";
      case "jiotv":
        return "JioTV";
      case "category":
        return activeCategoryLabel;
      case "epg-settings":
        return "EPG Settings";
    }
  };

  const row0Label = (btn: Row0ButtonId): string => {
    if (btn === "prev2h") return "-2h";
    if (btn === "now") return "Now";
    return "+2h";
  };

  return (
    <View style={styles.container} testID="guide-screen">
      {/* Row 0 (36dp): Title + Date + optional Compact badge + window shift controls */}
      <View style={styles.toolbarRow}>
        <View style={styles.titleCluster}>
          <Text style={styles.screenTitle}>TV Guide</Text>
          <Text style={styles.dateLabel}>{formatShortDate(windowStartMs)}</Text>
          {isCompactMode && (
            <View style={styles.compactBadge} testID="guide-compact-badge">
              <Text style={styles.compactBadgeText}>Compact</Text>
            </View>
          )}
        </View>
        <View style={styles.chipRow}>
          {row0Buttons.map((btn, colIdx) => {
            const focused = zone === "toolbar" && toolbarRow === 0 && toolbarCol === colIdx;
            return (
              <Pressable
                key={btn}
                testID={`guide-shift-${btn}`}
                accessibilityRole="button"
                accessibilityLabel={btn === "prev2h" ? "Shift minus 2 hours" : btn === "now" ? "Jump to now" : "Shift plus 2 hours"}
                accessibilityState={{ selected: focused }}
                onPress={() => {
                  setZone("toolbar");
                  setToolbarRow(0);
                  setToolbarCol(colIdx);
                  activateRow0Button(btn);
                }}
                style={[styles.toolbarChip, focused && styles.toolbarChipFocused, webNoOutline]}
              >
                <Text style={[styles.toolbarChipText, focused && styles.toolbarChipTextFocused]}>
                  {row0Label(btn)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Row 1 (36dp): Unified filter strip + conditional EPG Settings chip */}
      <View style={styles.toolbarRow}>
        <View style={styles.chipRow}>
          {row1Buttons.map((btn, colIdx) => {
            const focused = zone === "toolbar" && toolbarRow === 1 && toolbarCol === colIdx;
            const active =
              btn === "category"
                ? filter.kind === "category"
                : btn !== "epg-settings" && filter.kind === btn;
            return (
              <Pressable
                key={btn}
                testID={`guide-filter-${btn}`}
                accessibilityRole="button"
                accessibilityLabel={filterLabel(btn)}
                accessibilityState={{ selected: focused || active }}
                onPress={() => {
                  setZone("toolbar");
                  setToolbarRow(1);
                  setToolbarCol(colIdx);
                  activateRow1Button(btn);
                }}
                style={[
                  styles.toolbarChip,
                  btn === "category" && styles.categoryChip,
                  active && styles.toolbarChipActive,
                  focused && styles.toolbarChipFocused,
                  webNoOutline,
                ]}
              >
                <Text
                  style={[
                    styles.toolbarChipText,
                    active && styles.toolbarChipTextActive,
                    focused && styles.toolbarChipTextFocused,
                  ]}
                  numberOfLines={1}
                >
                  {filterLabel(btn)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Time-axis header (26dp, hidden in compact degraded mode) */}
      {!isCompactMode && (
        <View style={styles.axisRow} testID="guide-time-axis">
          <View style={styles.axisRail}>
            <Text style={styles.axisRailText} numberOfLines={1}>
              {offsetHours === 0 ? "Now" : offsetHours > 0 ? `+${offsetHours}h` : `${offsetHours}h`}
            </Text>
          </View>
          <View style={styles.axisTrack}>
            {timeTicks.map((tickMs) => (
              <View key={tickMs} style={styles.axisTick}>
                <Text style={styles.axisTickText} numberOfLines={1}>
                  {formatEpgTime(tickMs)}
                </Text>
              </View>
            ))}
            {nowMarkerFraction !== null && (
              <View
                testID="guide-now-hairline"
                style={[styles.nowHairline, { left: `${nowMarkerFraction * 100}%` }]}
              />
            )}
          </View>
        </View>
      )}

      {/* Single vertical FlatList (zero nested horizontal ScrollViews) */}
      <View style={styles.listWrap}>
        {listItems.length === 0 ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyTitle}>
              {loadingRows ? "Loading TV Guide..." : "No channels found for this filter."}
            </Text>
          </View>
        ) : (
          <FlatList
            ref={listRef}
            key={isCompactMode ? "compact" : "grid"}
            data={listItems}
            extraData={
              isCompactMode
                ? `${zone}:${focusedRowIdx}`
                : `${zone}:${focusedRowIdx}:${focusedSegIdx}:${nowMs}`
            }
            keyExtractor={keyExtractor}
            renderItem={renderItem}
            getItemLayout={getItemLayout}
            windowSize={isLowRam || isCompactMode ? 3 : 5}
            maxToRenderPerBatch={4}
            initialNumToRender={isLowRam ? 6 : 8}
            removeClippedSubviews={false}
            showsVerticalScrollIndicator={false}
          />
        )}
      </View>

      {/* Bottom program summary strip (52dp, zero focus hop) */}
      <View style={styles.summaryBar} testID="guide-summary-bar">
        <Text style={styles.summaryLine1} numberOfLines={1}>
          {summaryLine1}
        </Text>
        <Text style={styles.summaryLine2} numberOfLines={1}>
          {summaryLine2}
        </Text>
      </View>

      {/* In-window category picker modal (never native <Modal>) */}
      <TVModalContainer visible={categoryModalVisible}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard} testID="guide-category-modal">
            <Text style={styles.modalTitle}>Select Category</Text>
            <FlatList
              ref={categoryListRef}
              data={categoryOptions}
              keyExtractor={categoryKeyExtractor}
              renderItem={renderCategoryItem}
              removeClippedSubviews={false}
              showsVerticalScrollIndicator={false}
              style={styles.modalList}
            />
          </View>
        </View>
      </TVModalContainer>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: TV_COLORS.canvas,
    paddingHorizontal: TV_OVERSCAN_X,
    paddingVertical: TV_OVERSCAN_Y,
    gap: 4,
  },
  toolbarRow: {
    height: 36,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  titleCluster: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  screenTitle: {
    color: TV_COLORS.text,
    fontSize: 18,
    fontWeight: "700",
  },
  dateLabel: {
    color: TV_COLORS.textSecondary,
    fontSize: 14,
  },
  compactBadge: {
    backgroundColor: TV_COLORS.focusRing,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  compactBadgeText: {
    color: TV_COLORS.canvas,
    fontSize: 14,
    fontWeight: "700",
  },
  chipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  toolbarChip: {
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: TV_COLORS.chip,
    borderWidth: 2.5,
    borderColor: "rgba(243, 239, 234, 0.14)",
    justifyContent: "center",
    alignItems: "center",
  },
  categoryChip: {
    maxWidth: 160,
  },
  toolbarChipActive: {
    backgroundColor: "rgba(242, 185, 75, 0.16)",
    borderColor: "rgba(242, 185, 75, 0.55)",
  },
  toolbarChipFocused: {
    borderColor: TV_COLORS.focusRing,
    backgroundColor: "rgba(242, 185, 75, 0.24)",
  },
  toolbarChipText: {
    color: TV_COLORS.text,
    fontSize: 14,
    fontWeight: "600",
  },
  toolbarChipTextActive: {
    color: TV_COLORS.focusRing,
  },
  toolbarChipTextFocused: {
    color: TV_COLORS.text,
  },
  axisRow: {
    height: 26,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: TV_COLORS.panel,
    borderRadius: 6,
    overflow: "hidden",
  },
  axisRail: {
    width: GUIDE_RAIL_WIDTH,
    paddingHorizontal: 10,
    borderRightWidth: 1,
    borderRightColor: "rgba(243, 239, 234, 0.11)",
  },
  axisRailText: {
    color: TV_COLORS.textSecondary,
    fontSize: 14,
    fontWeight: "600",
  },
  axisTrack: {
    flex: 1,
    flexDirection: "row",
    position: "relative",
    alignItems: "center",
  },
  axisTick: {
    flex: 1,
    paddingLeft: 6,
    borderLeftWidth: 1,
    borderLeftColor: "rgba(243, 239, 234, 0.08)",
  },
  axisTickText: {
    color: TV_COLORS.textSecondary,
    fontSize: 14,
  },
  nowHairline: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: TV_COLORS.focusRing,
  },
  listWrap: {
    flex: 1,
    overflow: "hidden",
  },
  pagerRow: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: TV_COLORS.panel,
    borderWidth: 2.5,
    borderColor: "rgba(243, 239, 234, 0.11)",
    borderRadius: 6,
  },
  pagerRowFocused: {
    borderColor: TV_COLORS.focusRing,
    backgroundColor: "rgba(242, 185, 75, 0.18)",
  },
  pagerText: {
    color: TV_COLORS.textSecondary,
    fontSize: 14,
    fontWeight: "600",
  },
  pagerTextFocused: {
    color: TV_COLORS.text,
  },
  emptyState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyTitle: {
    color: TV_COLORS.textSecondary,
    fontSize: 16,
  },
  summaryBar: {
    height: 52,
    backgroundColor: TV_COLORS.panel,
    borderRadius: 8,
    paddingHorizontal: 14,
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "rgba(243, 239, 234, 0.11)",
  },
  summaryLine1: {
    color: TV_COLORS.text,
    fontSize: 15,
    fontWeight: "700",
  },
  summaryLine2: {
    color: TV_COLORS.textSecondary,
    fontSize: 14,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(16, 17, 22, 0.85)",
    alignItems: "center",
    justifyContent: "center",
    padding: 40,
  },
  modalCard: {
    width: 360,
    maxHeight: 380,
    backgroundColor: TV_COLORS.panel,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: "rgba(243, 239, 234, 0.16)",
    padding: 16,
  },
  modalTitle: {
    color: TV_COLORS.text,
    fontSize: 18,
    fontWeight: "700",
    marginBottom: 12,
  },
  modalList: {
    maxHeight: 300,
  },
  categoryItem: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: "transparent",
    marginBottom: 4,
  },
  categoryItemFocused: {
    borderColor: TV_COLORS.focusRing,
    backgroundColor: "rgba(242, 185, 75, 0.18)",
  },
  categoryItemText: {
    color: TV_COLORS.text,
    fontSize: 15,
    fontWeight: "500",
  },
  disabledContainer: {
    flex: 1,
    backgroundColor: TV_COLORS.canvas,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: TV_OVERSCAN_X,
    paddingVertical: TV_OVERSCAN_Y,
  },
  disabledCard: {
    maxWidth: 480,
    backgroundColor: TV_COLORS.panel,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: "rgba(243, 239, 234, 0.16)",
    padding: 24,
    alignItems: "center",
    gap: 12,
  },
  disabledTitle: {
    color: TV_COLORS.text,
    fontSize: 20,
    fontWeight: "700",
  },
  disabledSubtitle: {
    color: TV_COLORS.textSecondary,
    fontSize: 15,
    textAlign: "center",
  },
  disabledButton: {
    marginTop: 8,
    backgroundColor: TV_COLORS.focusRing,
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 20,
  },
  disabledButtonText: {
    color: TV_COLORS.canvas,
    fontSize: 15,
    fontWeight: "700",
  },
});
