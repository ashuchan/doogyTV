import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { StyleSheet, View, Text, TextInput, FlatList, ActivityIndicator, Pressable, Keyboard } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { useTheme } from "@/context/theme-context";
import { usePlaylistStore } from "@/store/playlist-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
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

export const MAX_SEARCH_RESULTS = 200;

type SearchFocusSlot = "input" | "clear" | "empty-clear" | number;

export default function SearchScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const playlists = usePlaylistStore((s) => s.playlists);
  const activeZone = useTVNavigationStore((s) => s.activeZone);
  const setActiveZone = useTVNavigationStore((s) => s.setActiveZone);
  const setSidebarIndex = useTVNavigationStore((s) => s.setSidebarIndex);
  const focusScopeStackLength = useTVNavigationStore((s) => s.focusScopeStack.length);
  const isScreenFocused = useIsFocused();

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<Channel[]>([]);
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

  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const numColumns = isTV ? 3 : isLarge ? 2 : 1;

  const safePlaylists = useMemo(() => (Array.isArray(playlists) ? playlists : []), [playlists]);
  const allChannels = useMemo(
    () =>
      safePlaylists.flatMap((playlist) =>
        Array.isArray(playlist?.channels) ? playlist.channels : []
      ),
    [safePlaylists]
  );

  // Debounced search function (caps rendered results for low-RAM TV responsiveness)
  const performSearch = useCallback(
    (query: string) => {
      if (query.trim().length > 0) {
        setIsSearching(true);
        const lowered = query.trim().toLowerCase();
        const timer = setTimeout(() => {
          const results: Channel[] = [];
          let matches = 0;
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
          setSearchResults(results);
          setTotalMatches(matches);
          setIsSearching(false);
        }, 250);
        return timer;
      } else {
        setSearchResults([]);
        setTotalMatches(0);
        setIsSearching(false);
        return undefined;
      }
    },
    [allChannels]
  );

  useEffect(() => {
    const timer = performSearch(searchQuery);
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [searchQuery, performSearch]);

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
    if (typeof focusSlot === "number" && focusSlot >= searchResults.length) {
      setFocusSlot(searchResults.length > 0 ? searchResults.length - 1 : "input");
    } else if ((focusSlot === "clear" || focusSlot === "empty-clear") && !hasQuery) {
      setFocusSlot("input");
    } else if (focusSlot === "empty-clear" && searchResults.length > 0) {
      setFocusSlot(0);
    }
  }, [searchResults.length, hasQuery, focusSlot]);

  const handleChannelPress = useCallback(
    (channelId: string) => {
      router.push(`/player?id=${channelId}`);
    },
    [router]
  );

  const clearSearch = useCallback(() => {
    setSearchQuery("");
    setSearchResults([]);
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

  useTVRemoteControl({
    active: isNavActive,
    onUp: () => {
      if (focusSlot === "empty-clear") {
        setFocusSlot("input");
      } else if (typeof focusSlot === "number") {
        const prev = focusSlot - numColumns;
        if (prev >= 0) {
          setFocusSlot(prev);
          scrollToResult(prev);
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
        if (searchResults.length > 0) {
          setFocusSlot(0);
          scrollToResult(0);
        } else if (hasQuery) {
          setFocusSlot("empty-clear");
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
      } else if (focusSlot === "input" || focusSlot === "empty-clear") {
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
      } else if (typeof focusSlot === "number" && searchResults[focusSlot]) {
        handleChannelPress(searchResults[focusSlot].id);
      }
    },
    onMenu: () => {
      if (typeof focusSlot === "number" && searchResults[focusSlot]) {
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

  const renderClearButton = () => {
    if (!hasQuery) return null;

    if (isTV) {
      return (
        <TVFocusable
          isSpatialFocused={isNavActive && focusSlot === "clear"}
          style={styles.clearButton}
          onPress={clearSearch}
        >
          <X size={18} color={colors.text} />
        </TVFocusable>
      );
    }

    return (
      <Pressable onPress={clearSearch} style={styles.clearButton}>
        <X size={isLarge ? 24 : 20} color={colors.text} />
      </Pressable>
    );
  };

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

        {isTV && searchResults.length > 0 && (
          <Text style={[styles.remoteHint, { color: colors.textSecondary }]}>
            OK Play  •  Menu Options  •  ◀ Sidebar
          </Text>
        )}

        {!isSearching && totalMatches > searchResults.length && (
          <Text style={[styles.truncatedHint, { color: colors.textSecondary }]}>
            Showing first {MAX_SEARCH_RESULTS} of {totalMatches.toLocaleString()} matches — refine your search
          </Text>
        )}

        {isSearching ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        ) : (
          <FlatList
            ref={flatListRef}
            data={searchResults}
            keyExtractor={(item) => item.id}
            renderItem={renderSearchItem}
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
            maxToRenderPerBatch={12}
            windowSize={7}
            onScrollToIndexFailed={() => {}}
            ListEmptyComponent={
              hasQuery ? (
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
});
