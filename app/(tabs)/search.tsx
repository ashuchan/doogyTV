import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { StyleSheet, View, Text, TextInput, FlatList, ActivityIndicator, Pressable, Keyboard, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { useTheme } from "@/context/theme-context";
import { usePlaylistStore, getPlaylistIndex } from "@/store/playlist-store";
import { useJioTVStore } from "@/store/jio-tv-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { getJioTVAdapter, toJioTVSentinelUrl } from "@/services/jiotv-adapter";
import { mergeSearchResults } from "@/services/unified-channels";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { ChannelListItem } from "@/components/ChannelListItem";
import { Search, X } from "lucide-react-native";
import { Channel } from "@/types/channel";
import { Footer } from "@/components/Footer";
import { isTVDevice, isGoogleTV, isLargeScreen, getFontSize, getSpacing } from "@/utils/tv-utils";
import { TVFocusable } from "@/components/TVFocusable";
import { ResponsiveLayout } from "@/components/ResponsiveLayout";
import { CuteEmptyState } from "@/components/CuteEmptyState";
import { ChannelContextMenuModal } from "@/components/ChannelContextMenuModal";
import { AddToGroupModal } from "@/components/AddToGroupModal";
import { catalogDb } from "@/services/catalog-db";
import {
  MAX_EPG_PROGRAM_SEARCH_LIMIT,
  MIN_EPG_PROGRAM_SEARCH_LEN,
  epgService,
  formatEpgTime,
  isIptvEpgBuildEnabled,
} from "@/services/epg-service";
import type { EpgProgramSearchItem } from "@/modules/tv-memory/src/types";
import { pickContrastText } from "@/components/TVConfirmModal";

export const MAX_SEARCH_RESULTS = 200;
export const PROGRAM_SEARCH_DEBOUNCE_MS = 350;
const PROGRAM_ROW_HEIGHT = 68;

interface ProgramSearchRow {
  program: EpgProgramSearchItem;
  channel: Channel;
  isOnAir: boolean;
}

type SearchFocusSlot =
  | "input"
  | "clear"
  | "empty-clear"
  | { kind: "program"; index: number }
  | number;

export default function SearchScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const playlists = usePlaylistStore((s) => s.playlists);
  const jioEnabled = useJioTVStore((s) => s.enabled);
  const jioAuthState = useJioTVStore((s) => s.authState);
  const jioChannelById = useJioTVStore((s) => s.channelById);
  const activeZone = useTVNavigationStore((s) => s.activeZone);
  const setActiveZone = useTVNavigationStore((s) => s.setActiveZone);
  const setSidebarIndex = useTVNavigationStore((s) => s.setSidebarIndex);
  const focusScopeStackLength = useTVNavigationStore((s) => s.focusScopeStack.length);
  const isScreenFocused = useIsFocused();

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<Channel[]>([]);
  const [programResults, setProgramResults] = useState<ProgramSearchRow[]>([]);
  const [programRefreshNonce, setProgramRefreshNonce] = useState(0);
  const [totalMatches, setTotalMatches] = useState(0);
  const [isSearching, setIsSearching] = useState(false);
  const [focusSlot, setFocusSlot] = useState<SearchFocusSlot>("input");
  const [selectedMenuChannel, setSelectedMenuChannel] = useState<Channel | null>(null);
  const [menuModalVisible, setMenuModalVisible] = useState(false);
  const [selectedGroupChannel, setSelectedGroupChannel] = useState<Channel | null>(null);
  const [groupModalVisible, setGroupModalVisible] = useState(false);
  const isAnyModalOpen = menuModalVisible || groupModalVisible;

  const inputRef = useRef<TextInput>(null);
  const flatListRef = useRef<FlatList<Channel>>(null);
  const jioSearchReqIdRef = useRef(0);
  const epgSearchReqIdRef = useRef(0);
  const epgSearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestM3uMatchesRef = useRef<Channel[]>([]);
  const latestJioMatchesRef = useRef<Channel[]>([]);
  const latestM3uTotalRef = useRef(0);

  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const numColumns = isTV ? 3 : isLarge ? 2 : 1;

  const safePlaylists = useMemo(() => (Array.isArray(playlists) ? playlists : []), [playlists]);
  const playlistIndex = useMemo(() => getPlaylistIndex(safePlaylists), [safePlaylists]);
  const allChannels = playlistIndex.allChannels;

  // Debounced search function (M3U 250ms + optional JioTV native 150ms, capped for low-RAM TV)
  const performSearch = useCallback(
    (query: string) => {
      const trimmed = query.trim();
      const reqId = ++jioSearchReqIdRef.current;
      latestM3uMatchesRef.current = [];
      latestJioMatchesRef.current = [];
      latestM3uTotalRef.current = 0;
      if (trimmed.length === 0) {
        setSearchResults([]);
        setTotalMatches(0);
        setIsSearching(false);
        return () => {};
      }

      setIsSearching(true);
      const lowered = trimmed.toLowerCase();
      const shouldQueryJio = jioEnabled && jioAuthState === "LOGGED_IN";
      let pendingM3u = true;
      let pendingJio = shouldQueryJio;
      let jioTimer: ReturnType<typeof setTimeout> | undefined;

      const settleIfDone = () => {
        if (reqId !== jioSearchReqIdRef.current) return;
        if (!pendingM3u && !pendingJio) {
          setIsSearching(false);
        }
      };

      const m3uTimer = setTimeout(() => {
        if (reqId !== jioSearchReqIdRef.current) return;
        let results: Channel[] = [];
        let matches = 0;

        if (allChannels.length > 0) {
          for (const channel of allChannels) {
            if (
              (channel.name ?? "").toLowerCase().includes(lowered) ||
              (channel.category ?? "").toLowerCase().includes(lowered)
            ) {
              matches += 1;
              if (results.length < MAX_SEARCH_RESULTS) {
                results.push(channel);
              }
            }
          }
        }

        if (results.length === 0 && allChannels.length === 0) {
          catalogDb
            .searchChannels(trimmed, MAX_SEARCH_RESULTS)
            .then((dbResults) => {
              if (reqId !== jioSearchReqIdRef.current) return;
              latestM3uMatchesRef.current = dbResults;
              latestM3uTotalRef.current = dbResults.length;
              pendingM3u = false;
              const merged = mergeSearchResults(
                dbResults,
                latestJioMatchesRef.current,
                MAX_SEARCH_RESULTS
              );
              setSearchResults(merged);
              setTotalMatches(dbResults.length + latestJioMatchesRef.current.length);
              settleIfDone();
            })
            .catch(() => {
              pendingM3u = false;
              settleIfDone();
            });
          return;
        }

        latestM3uMatchesRef.current = results;
        latestM3uTotalRef.current = matches;
        pendingM3u = false;
        const merged = mergeSearchResults(
          results,
          latestJioMatchesRef.current,
          MAX_SEARCH_RESULTS
        );
        setSearchResults(merged);
        setTotalMatches(matches + latestJioMatchesRef.current.length);
        settleIfDone();
      }, 250);

      if (shouldQueryJio) {
        jioTimer = setTimeout(() => {
          if (reqId !== jioSearchReqIdRef.current) return;
          getJioTVAdapter()
            .searchChannels(trimmed, 50, 0, reqId)
            .then((res) => {
              if (reqId !== jioSearchReqIdRef.current) return;
              if (!res || res.requestId !== jioSearchReqIdRef.current) {
                pendingJio = false;
                settleIfDone();
                return;
              }
              const mapped: Channel[] = res.channels.map(
                (item) =>
                  jioChannelById[item.id] ?? {
                    id: item.id,
                    name: item.name,
                    url: toJioTVSentinelUrl(item.channelId),
                    logo: item.logo || undefined,
                    category: item.category || "JioTV",
                    source: "jiotv",
                    isLive: true,
                  }
              );
              latestJioMatchesRef.current = mapped;
              pendingJio = false;
              const merged = mergeSearchResults(
                latestM3uMatchesRef.current,
                mapped,
                MAX_SEARCH_RESULTS
              );
              setSearchResults(merged);
              setTotalMatches(latestM3uTotalRef.current + mapped.length);
              settleIfDone();
            })
            .catch(() => {
              if (reqId !== jioSearchReqIdRef.current) return;
              pendingJio = false;
              settleIfDone();
            });
        }, 150);
      }

      return () => {
        if (jioSearchReqIdRef.current === reqId) {
          jioSearchReqIdRef.current += 1;
        }
        clearTimeout(m3uTimer);
        if (jioTimer) clearTimeout(jioTimer);
      };
    },
    [allChannels, jioEnabled, jioAuthState, jioChannelById]
  );

  useEffect(() => {
    const cleanup = performSearch(searchQuery);
    return () => {
      cleanup();
    };
  }, [searchQuery, performSearch]);

  // Independent bounded live program search (350ms debounce, minLen >= 3, LIMIT 30, zero FTS)
  useEffect(() => {
    if (epgSearchTimerRef.current) {
      clearTimeout(epgSearchTimerRef.current);
      epgSearchTimerRef.current = null;
    }
    const reqId = ++epgSearchReqIdRef.current;
    // Always clear stale program hits immediately on query change.
    setProgramResults([]);

    const trimmed = searchQuery.trim();
    if (
      !isIptvEpgBuildEnabled() ||
      trimmed.replace(/\s+/g, "").length < MIN_EPG_PROGRAM_SEARCH_LEN
    ) {
      return () => {
        if (epgSearchReqIdRef.current === reqId) {
          epgSearchReqIdRef.current += 1;
        }
      };
    }

    epgSearchTimerRef.current = setTimeout(() => {
      epgSearchTimerRef.current = null;
      const nowMs = Date.now();
      epgService
        .searchPrograms(trimmed, nowMs, MAX_EPG_PROGRAM_SEARCH_LIMIT)
        .then(async (rows) => {
          if (reqId !== epgSearchReqIdRef.current) return;
          if (!Array.isArray(rows) || rows.length === 0) {
            setProgramResults([]);
            return;
          }

          const channelMap = new Map<string, Channel>();
          const missingIdSet = new Set<string>();
          for (const row of rows) {
            if (channelMap.has(row.channelId) || missingIdSet.has(row.channelId)) continue;
            const local = playlistIndex.channelById.get(row.channelId);
            if (local) {
              channelMap.set(row.channelId, local);
            } else {
              missingIdSet.add(row.channelId);
            }
          }
          const missingIds = Array.from(missingIdSet);

          if (missingIds.length > 0) {
            try {
              const dbChannels = await catalogDb.getChannelsByIds(missingIds);
              if (reqId !== epgSearchReqIdRef.current) return;
              for (const ch of dbChannels) {
                channelMap.set(ch.id, ch);
              }
            } catch {
              // Fail closed: omit unresolvable orphan rows
            }
          }

          const resolved: ProgramSearchRow[] = [];
          for (const program of rows) {
            const channel = channelMap.get(program.channelId);
            if (!channel) continue;
            resolved.push({
              program,
              channel,
              isOnAir: program.startEpochMs <= nowMs && nowMs < program.endEpochMs,
            });
          }
          if (reqId === epgSearchReqIdRef.current) {
            setProgramResults(resolved);
          }
        })
        .catch(() => {
          if (reqId === epgSearchReqIdRef.current) {
            setProgramResults([]);
          }
        });
    }, PROGRAM_SEARCH_DEBOUNCE_MS);

    return () => {
      if (epgSearchReqIdRef.current === reqId) {
        epgSearchReqIdRef.current += 1;
      }
      if (epgSearchTimerRef.current) {
        clearTimeout(epgSearchTimerRef.current);
        epgSearchTimerRef.current = null;
      }
    };
  }, [searchQuery, playlistIndex, programRefreshNonce]);

  useEffect(() => {
    if (!isTV) return undefined;
    const sub = Keyboard.addListener("keyboardDidHide", () => {
      inputRef.current?.blur();
    });
    return () => {
      sub.remove();
    };
  }, [isTV]);

  const hasQuery = searchQuery.trim().length > 0;

  useEffect(() => {
    if (typeof focusSlot === "object" && focusSlot.kind === "program") {
      if (focusSlot.index >= programResults.length) {
        setFocusSlot(
          programResults.length > 0
            ? { kind: "program", index: programResults.length - 1 }
            : searchResults.length > 0
              ? 0
              : "input"
        );
      }
    } else if (typeof focusSlot === "number" && focusSlot >= searchResults.length) {
      setFocusSlot(
        searchResults.length > 0
          ? searchResults.length - 1
          : programResults.length > 0
            ? { kind: "program", index: programResults.length - 1 }
            : "input"
      );
    } else if ((focusSlot === "clear" || focusSlot === "empty-clear") && !hasQuery) {
      setFocusSlot("input");
    } else if (focusSlot === "empty-clear" && (searchResults.length > 0 || programResults.length > 0)) {
      setFocusSlot(programResults.length > 0 ? { kind: "program", index: 0 } : 0);
    }
  }, [searchResults.length, programResults.length, hasQuery, focusSlot]);

  const handleChannelPress = useCallback(
    (channelId: string) => {
      router.push(`/player?id=${channelId}`);
    },
    [router]
  );

  const clearSearch = useCallback(() => {
    epgSearchReqIdRef.current += 1;
    if (epgSearchTimerRef.current) {
      clearTimeout(epgSearchTimerRef.current);
      epgSearchTimerRef.current = null;
    }
    setSearchQuery("");
    setSearchResults([]);
    setProgramResults([]);
    setTotalMatches(0);
    setFocusSlot("input");
  }, []);

  const isNavActive =
    isTV &&
    isScreenFocused &&
    activeZone === "content" &&
    focusScopeStackLength === 0 &&
    !isAnyModalOpen;

  const scrollToResult = (idx: number) => {
    if (!flatListRef.current || searchResults.length === 0) return;
    try {
      flatListRef.current.scrollToIndex({
        index: Math.floor(idx / numColumns),
        animated: true,
        viewPosition: 0.5,
      });
    } catch {
      // Ignore
    }
  };

  const scrollToHeaderOffset = (offset: number) => {
    if (!flatListRef.current) return;
    try {
      flatListRef.current.scrollToOffset({ offset: Math.max(0, offset), animated: true });
    } catch {
      // Ignore
    }
  };

  useTVRemoteControl({
    active: isNavActive,
    onUp: () => {
      if (focusSlot === "empty-clear") {
        setFocusSlot("input");
      } else if (typeof focusSlot === "object" && focusSlot.kind === "program") {
        if (focusSlot.index > 0) {
          const prev = focusSlot.index - 1;
          setFocusSlot({ kind: "program", index: prev });
          scrollToHeaderOffset(prev * PROGRAM_ROW_HEIGHT);
        } else {
          setFocusSlot("input");
          scrollToHeaderOffset(0);
        }
      } else if (typeof focusSlot === "number") {
        const prev = focusSlot - numColumns;
        if (prev >= 0) {
          setFocusSlot(prev);
          scrollToResult(prev);
        } else if (programResults.length > 0) {
          const lastProg = programResults.length - 1;
          setFocusSlot({ kind: "program", index: lastProg });
          scrollToHeaderOffset(lastProg * PROGRAM_ROW_HEIGHT);
        } else {
          setFocusSlot("input");
        }
      }
    },
    onDown: () => {
      if (focusSlot === "input" || focusSlot === "clear") {
        if (focusSlot === "input") {
          inputRef.current?.blur();
          Keyboard.dismiss();
        }
        if (programResults.length > 0) {
          setFocusSlot({ kind: "program", index: 0 });
          scrollToHeaderOffset(0);
        } else if (searchResults.length > 0) {
          setFocusSlot(0);
          scrollToResult(0);
        } else if (hasQuery) {
          setFocusSlot("empty-clear");
        }
      } else if (typeof focusSlot === "object" && focusSlot.kind === "program") {
        if (focusSlot.index + 1 < programResults.length) {
          const next = focusSlot.index + 1;
          setFocusSlot({ kind: "program", index: next });
          scrollToHeaderOffset(next * PROGRAM_ROW_HEIGHT);
        } else if (searchResults.length > 0) {
          setFocusSlot(0);
          scrollToResult(0);
        }
      } else if (typeof focusSlot === "number") {
        const next = focusSlot + numColumns;
        if (next < searchResults.length) {
          setFocusSlot(next);
          scrollToResult(next);
        } else if (Math.floor(focusSlot / numColumns) < Math.floor((searchResults.length - 1) / numColumns)) {
          const last = searchResults.length - 1;
          setFocusSlot(last);
          scrollToResult(last);
        }
      }
    },
    onLeft: () => {
      if (focusSlot === "clear") {
        setFocusSlot("input");
      } else if (
        focusSlot === "input" ||
        focusSlot === "empty-clear" ||
        (typeof focusSlot === "object" && focusSlot.kind === "program")
      ) {
        setActiveZone("sidebar");
        setSidebarIndex(2); // Search tab index
      } else if (typeof focusSlot === "number") {
        if (focusSlot % numColumns === 0) {
          setActiveZone("sidebar");
          setSidebarIndex(2);
        } else {
          setFocusSlot(focusSlot - 1);
        }
      }
    },
    onRight: () => {
      if (focusSlot === "input" && hasQuery) {
        setFocusSlot("clear");
      } else if (
        typeof focusSlot === "number" &&
        focusSlot % numColumns < numColumns - 1 &&
        focusSlot + 1 < searchResults.length
      ) {
        setFocusSlot(focusSlot + 1);
      }
    },
    onSelect: () => {
      if (focusSlot === "input") {
        inputRef.current?.focus();
      } else if (focusSlot === "clear" || focusSlot === "empty-clear") {
        clearSearch();
      } else if (typeof focusSlot === "object" && focusSlot.kind === "program") {
        const hit = programResults[focusSlot.index];
        if (hit) handleChannelPress(hit.program.channelId);
      } else if (typeof focusSlot === "number" && searchResults[focusSlot]) {
        handleChannelPress(searchResults[focusSlot].id);
      }
    },
    onMenu: () => {
      if (typeof focusSlot === "object" && focusSlot.kind === "program") {
        const hit = programResults[focusSlot.index];
        if (hit) {
          setSelectedMenuChannel(hit.channel);
          setMenuModalVisible(true);
        }
      } else if (typeof focusSlot === "number" && searchResults[focusSlot]) {
        setSelectedMenuChannel(searchResults[focusSlot]);
        setMenuModalVisible(true);
      }
    },
  });

  const renderSearchItem = useCallback(
    ({ item, index }: { item: Channel; index: number }) => (
      <ChannelListItem
        channel={item}
        onPress={handleChannelPress}
        index={index}
        isSpatialFocused={isNavActive && focusSlot === index}
      />
    ),
    [handleChannelPress, isNavActive, focusSlot]
  );

  const programsHeader = useMemo(() => {
    if (programResults.length === 0) return null;
    const onAirBg = colors.accent || colors.primary || "#F2B94B";
    const onAirFg = pickContrastText(onAirBg, colors.textInverted || "#101116");
    const upcomingBg = colors.surfaceElevated || "#2C3040";
    const cardBg = colors.card || colors.surface || "#1A1C24";

    return (
      <View style={styles.programSection} testID="search-programs-section">
        <Text style={[styles.programSectionTitle, { color: colors.text }]}>
          On Air &amp; Upcoming Programs
        </Text>
        {programResults.map((row, index) => {
          const isFocused =
            isNavActive &&
            typeof focusSlot === "object" &&
            focusSlot.kind === "program" &&
            focusSlot.index === index;
          const startLabel = formatEpgTime(row.program.startEpochMs);
          const endLabel = formatEpgTime(row.program.endEpochMs);
          const timeSuffix = startLabel && endLabel ? ` • ${startLabel} – ${endLabel}` : "";

          return (
            <Pressable
              key={`${row.program.channelId}:${row.program.startEpochMs}`}
              accessibilityRole="button"
              testID={`search-program-row-${index}`}
              onPress={() => handleChannelPress(row.program.channelId)}
              style={[
                styles.programRow,
                {
                  backgroundColor: cardBg,
                  borderColor: isFocused ? colors.primary : colors.border,
                },
              ]}
            >
              <View style={styles.programRowTop}>
                <View
                  style={[
                    styles.programBadge,
                    { backgroundColor: row.isOnAir ? onAirBg : upcomingBg },
                  ]}
                >
                  <Text
                    style={[
                      styles.programBadgeText,
                      { color: row.isOnAir ? onAirFg : colors.text },
                    ]}
                  >
                    {row.isOnAir ? "ON AIR" : "UPCOMING"}
                  </Text>
                </View>
                <Text
                  style={[styles.programTitle, { color: colors.text }]}
                  numberOfLines={1}
                >
                  {row.program.title}
                </Text>
              </View>
              <Text
                style={[styles.programMeta, { color: colors.textSecondary }]}
                numberOfLines={1}
              >
                {row.channel.name}
                {timeSuffix}
              </Text>
            </Pressable>
          );
        })}
      </View>
    );
  }, [programResults, colors, isNavActive, focusSlot, handleChannelPress]);

  const renderClearButton = () => {
    if (!hasQuery) return null;

    if (isTV) {
      return (
        <TVFocusable
          isSpatialFocused={isNavActive && focusSlot === "clear"}
          accessibilityLabel="Clear search"
          style={styles.clearButton}
          onPress={clearSearch}
        >
          <X size={18} color={colors.text} />
        </TVFocusable>
      );
    }

    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Clear search"
        onPress={clearSearch}
        style={styles.clearButton}
      >
        <X size={isLarge ? 24 : 20} color={colors.text} />
      </Pressable>
    );
  };

  const showResultsList = !isSearching || programResults.length > 0;

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={["bottom"]}>
      <ResponsiveLayout>
        <View
          style={[
            styles.searchContainer,
            {
              backgroundColor: colors.card,
              height: isTV ? 44 : isLarge ? 56 : 48,
              margin: isTV ? 10 : isLarge ? getSpacing(14) : 16,
              borderWidth: 2.5,
              borderColor: isNavActive && focusSlot === "input" ? colors.primary : "transparent",
            },
          ]}
        >
          <Search
            size={isTV ? 18 : isLarge ? 22 : 20}
            color={isNavActive && focusSlot === "input" ? colors.primary : colors.text}
            style={styles.searchIcon}
          />
          <TextInput
            ref={inputRef}
            style={[
              styles.searchInput,
              {
                color: colors.text,
                fontSize: isTV ? getFontSize(15) : isLarge ? getFontSize(17) : 16,
                height: isTV ? 40 : isLarge ? 52 : 48,
              },
            ]}
            placeholder="Search channels..."
            placeholderTextColor={colors.textSecondary}
            value={searchQuery}
            onChangeText={setSearchQuery}
            autoCapitalize="none"
            keyboardType="default"
            returnKeyType="search"
            enterKeyHint="search"
            disableFullscreenUI={true}
            blurOnSubmit={true}
            submitBehavior="blurAndSubmit"
            onSubmitEditing={() => {
              inputRef.current?.blur();
              Keyboard.dismiss();
            }}
            onFocus={() => setFocusSlot("input")}
          />
          {renderClearButton()}
        </View>

        {isTV && (searchResults.length > 0 || programResults.length > 0) && (
          <Text style={[styles.remoteHint, { color: colors.textSecondary }]}>
            OK Play  •  Menu Options  •  ◀ Sidebar
          </Text>
        )}

        {!isSearching && totalMatches > searchResults.length && (
          <Text style={[styles.truncatedHint, { color: colors.textSecondary }]}>
            Showing first {MAX_SEARCH_RESULTS} of {totalMatches.toLocaleString()} matches — refine your search
          </Text>
        )}

        {!showResultsList ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        ) : (
          <FlatList
            ref={flatListRef}
            data={searchResults}
            keyExtractor={(item) => item.id}
            renderItem={renderSearchItem}
            ListHeaderComponent={programsHeader}
            contentContainerStyle={[
              styles.listContent,
              (isTV || isLarge) && {
                padding: isTV ? 10 : getSpacing(14),
                paddingTop: 0,
              },
            ]}
            numColumns={numColumns}
            key={isTV ? "tv-grid" : isLarge ? "grid" : "list"}
            initialNumToRender={12}
            maxToRenderPerBatch={10}
            windowSize={5}
            removeClippedSubviews={false}
            onScrollToIndexFailed={() => {}}
            ListEmptyComponent={
              isSearching && programResults.length > 0 ? (
                <View style={styles.inlineSpinner}>
                  <ActivityIndicator size="small" color={colors.primary} />
                </View>
              ) : programResults.length > 0 ? null : hasQuery ? (
                <CuteEmptyState
                  icon="🐶"
                  title="Ruff day! No channels found."
                  description="Try checking for typos or search for a broader channel name or category."
                  actionLabel="Clear Search"
                  onAction={clearSearch}
                  isActionFocused={isNavActive && focusSlot === "empty-clear"}
                />
              ) : (
                <CuteEmptyState
                  icon="🔍"
                  title="Find your favorite channels"
                  description="Search by channel name, genre, or country to start streaming."
                />
              )
            }
            ListFooterComponent={<Footer />}
          />
        )}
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
        onEpgMappingSaved={() => setProgramRefreshNonce((n) => n + 1)}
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
  searchContainer: {
    flexDirection: "row",
    alignItems: "center",
    margin: 16,
    paddingHorizontal: 14,
    borderRadius: 12,
    height: 48,
  },
  searchIcon: {
    marginRight: 10,
  },
  searchInput: {
    flex: 1,
    height: 48,
    fontSize: 16,
  },
  clearButton: {
    padding: 6,
  },
  listContent: {
    padding: 16,
    flexGrow: 1,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  inlineSpinner: {
    paddingVertical: 16,
    alignItems: "center",
  },
  remoteHint: {
    fontSize: 14,
    fontWeight: "600",
    paddingHorizontal: 16,
    marginBottom: 8,
  },
  truncatedHint: {
    fontSize: 14,
    fontWeight: "500",
    paddingHorizontal: 16,
    marginBottom: 8,
  },
  programSection: {
    marginBottom: 12,
    gap: 6,
  },
  programSectionTitle: {
    fontSize: 15,
    fontWeight: "700",
    marginBottom: 2,
  },
  programRow: {
    height: PROGRAM_ROW_HEIGHT - 6,
    borderRadius: 10,
    borderWidth: 2,
    paddingHorizontal: 12,
    paddingVertical: 8,
    justifyContent: "center",
    gap: 4,
  },
  programRowTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  programBadge: {
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  programBadgeText: {
    fontSize: 14,
    fontWeight: "800",
  },
  programTitle: {
    fontSize: 15,
    fontWeight: "700",
    flex: 1,
  },
  programMeta: {
    fontSize: 14,
  },
});
