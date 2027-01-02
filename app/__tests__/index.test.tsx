import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, act } from "@testing-library/react-native";
import HomeScreen from "../(tabs)/index";
import { usePlaylistStore } from "@/store/playlist-store";
import { useRecentlyWatchedStore } from "@/store/recently-watched-store";
import { useCustomGroupStore } from "@/store/custom-group-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import * as tvUtils from "@/utils/tv-utils";

jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
}));

const mockPush = jest.fn();

jest.mock("expo-router", () => ({
  useRouter: () => ({
    push: mockPush,
    replace: jest.fn(),
  }),
}));

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    colors: {
      background: "#0F172A",
      text: "#FFFFFF",
      primary: "#06B6D4",
      card: "#1E293B",
      border: "#334155",
      error: "#EF4444",
      white: "#FFFFFF",
    },
  }),
}));

describe("HomeScreen integration tests", () => {
  beforeEach(() => {
    usePlaylistStore.setState({
      playlists: [],
      loading: false,
      error: null,
      fetchPlaylists: jest.fn(),
    });
    useRecentlyWatchedStore.setState({
      recentlyWatched: [],
    });
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
  });

  it("should render loading state when playlists are loading and empty", () => {
    usePlaylistStore.setState({
      loading: true,
      playlists: [],
    });

    const { getByText } = render(<HomeScreen />);
    expect(getByText("Loading channels...")).toBeTruthy();
  });

  it("auto-fetches a custom metadata-only remote playlist without overwriting it with default", () => {
    const fetchMock = jest.fn();
    usePlaylistStore.setState({
      loading: false,
      error: null,
      fetchPlaylists: fetchMock,
      playlists: [
        {
          id: "custom-1",
          name: "My 10k List",
          url: "https://example.com/10k.m3u",
          channels: [],
          lastUpdated: 1,
        },
      ],
    });

    render(<HomeScreen />);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(usePlaylistStore.getState().playlists[0].id).toBe("custom-1");
  });

  it("waits for persist hydration before auto-fetching playlists", () => {
    const fetchMock = jest.fn();
    let finishCb: (() => void) | null = null;
    const origPersist = usePlaylistStore.persist;
    const hasHydratedSpy = jest.spyOn(origPersist, "hasHydrated").mockReturnValue(false);
    const onFinishSpy = jest.spyOn(origPersist, "onFinishHydration").mockImplementation((cb: any) => {
      finishCb = cb;
      return () => {};
    });

    try {
      usePlaylistStore.setState({
        loading: false,
        error: null,
        fetchPlaylists: fetchMock,
        playlists: [
          { id: "custom-1", name: "My 10k List", url: "https://example.com/10k.m3u", channels: [], lastUpdated: 1 },
        ],
      });
      render(<HomeScreen />);
      expect(fetchMock).not.toHaveBeenCalled();

      act(() => {
        hasHydratedSpy.mockReturnValue(true);
        finishCb?.();
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      hasHydratedSpy.mockRestore();
      onFinishSpy.mockRestore();
    }
  });

  it("should render error message and retry button on fetch failure", () => {
    usePlaylistStore.setState({
      loading: false,
      error: "Unable to reach IPTV server",
      playlists: [],
    });

    const { getByText } = render(<HomeScreen />);
    expect(getByText("Unable to reach IPTV server")).toBeTruthy();
    expect(getByText("Retry")).toBeTruthy();
  });

  it("should render featured channels and categories when data is available", () => {
    usePlaylistStore.setState({
      loading: false,
      error: null,
      playlists: [
        {
          id: "p1",
          name: "Main",
          url: "http://example.com/p.m3u",
          channels: [
            { id: "c1", name: "Channel Alpha", url: "http://example.com/1.m3u8", category: "News" },
            { id: "c2", name: "Channel Beta", url: "http://example.com/2.m3u8", category: "Sports" },
          ],
          lastUpdated: Date.now(),
        },
      ],
    });

    const { getAllByText, getByText } = render(<HomeScreen />);
    expect(getByText("Featured Channels")).toBeTruthy();
    expect(getAllByText("Channel Alpha").length).toBeGreaterThanOrEqual(1);
    expect(getAllByText("Channel Beta").length).toBeGreaterThanOrEqual(1);
  });

  it("should render Continue Watching and Custom Groups on TV and support Menu modal", () => {
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ activeZone: "content", sidebarIndex: 0, focusScopeStack: [] });
    useRecentlyWatchedStore.setState({ recentlyWatched: ["c1"] });
    useCustomGroupStore.setState({
      groups: [
        {
          id: "g1",
          name: "Morning Picks",
          icon: "☀️",
          channelIds: ["c1"],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      selectedGroupId: null,
    });
    usePlaylistStore.setState({
      loading: false,
      error: null,
      playlists: [
        {
          id: "p1",
          name: "Main",
          url: "http://example.com/p.m3u",
          channels: [
            { id: "c1", name: "Channel Alpha", url: "http://example.com/1.m3u8", category: "News" },
            { id: "c2", name: "Channel Beta", url: "http://example.com/2.m3u8", category: "Sports" },
          ],
          lastUpdated: Date.now(),
        },
      ],
    });

    const { getByText } = render(<HomeScreen />);
    expect(getByText("Continue Watching")).toBeTruthy();
    expect(getByText("My Custom Groups")).toBeTruthy();
    expect(getByText("Morning Picks")).toBeTruthy();

    // Menu key opens context menu for focused Continue Watching card
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "menu", keyCode: 82 });
    });
    expect(getByText("Watch Live Stream")).toBeTruthy();
  });

  it("should handle TV D-pad Up/Down/Left to sidebar, empty state, and Add Playlist modal", () => {
    const { fireEvent } = require("@testing-library/react-native");
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ activeZone: "content", sidebarIndex: 0, focusScopeStack: [] });
    useRecentlyWatchedStore.setState({ recentlyWatched: ["c1"] });
    useCustomGroupStore.setState({
      groups: [
        { id: "g1", name: "Morning Picks", icon: "☀️", channelIds: ["c1"], createdAt: 1, updatedAt: 1 },
      ],
      selectedGroupId: null,
    });
    usePlaylistStore.setState({
      loading: false,
      error: null,
      playlists: [
        {
          id: "p1",
          name: "Main",
          url: "http://example.com/p.m3u",
          channels: [
            { id: "c1", name: "Channel Alpha", url: "http://example.com/1.m3u8", category: "News" },
            { id: "c2", name: "Channel Beta", url: "http://example.com/2.m3u8", category: "Sports" },
          ],
          lastUpdated: Date.now(),
        },
      ],
    });

    const { getByText } = render(<HomeScreen />);
    // Move down to groups row, then up to header, then left to sidebar
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 }); });
    expect(useTVNavigationStore.getState().activeZone).toBe("sidebar");

    // Press Add Playlist button directly
    fireEvent.press(getByText("Add Playlist"));
    expect(getByText("Add M3U Playlist")).toBeTruthy();

    // Press group card
    fireEvent.press(getByText("Morning Picks"));
    expect(useCustomGroupStore.getState().selectedGroupId).toBe("g1");
    // Focus memory recorded after D-pad movement
    expect(useTVNavigationStore.getState().screenFocusMemory.home).toBeDefined();
  });

  it("should render mobile HomeScreen with custom groups, continue watching, and Add Playlist", () => {
    const { fireEvent } = require("@testing-library/react-native");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
    useRecentlyWatchedStore.setState({ recentlyWatched: ["c1"] });
    useCustomGroupStore.setState({
      groups: [
        { id: "g1", name: "Cozy Kids", icon: "🧸", channelIds: ["c1"], createdAt: 1, updatedAt: 1 },
      ],
      selectedGroupId: null,
    });
    usePlaylistStore.setState({
      loading: false,
      error: null,
      playlists: [
        {
          id: "p1",
          name: "Main",
          url: "http://example.com/p.m3u",
          channels: [
            { id: "c1", name: "Channel Alpha", url: "http://example.com/1.m3u8", category: "News" },
            { id: "c2", name: "Channel Beta", url: "http://example.com/2.m3u8", category: "Sports" },
          ],
          lastUpdated: Date.now(),
        },
      ],
    });

    const { getByText } = render(<HomeScreen />);
    expect(getByText("Cozy Kids")).toBeTruthy();
    fireEvent.press(getByText("Cozy Kids"));
    fireEvent.press(getByText("Add Playlist"));
    expect(getByText("Add M3U Playlist")).toBeTruthy();
  });

  it("should render empty state when no playlists and handle error retry press", () => {
    const { fireEvent } = require("@testing-library/react-native");
    const fetchMock = jest.fn();
    usePlaylistStore.setState({
      loading: false,
      error: "Network down",
      playlists: [],
      fetchPlaylists: fetchMock,
    });
    const errView = render(<HomeScreen />);
    fireEvent.press(errView.getByText("Retry"));
    expect(fetchMock).toHaveBeenCalled();
    errView.unmount();

    usePlaylistStore.setState({ loading: false, error: null, playlists: [], fetchPlaylists: fetchMock });
    const emptyView = render(<HomeScreen />);
    expect(emptyView.getByText("Featured Channels")).toBeTruthy();
  });

  it("resolves orphaned jiotv entries in Continue Watching without dropping them", () => {
    const { useJioTVStore } = require("@/store/jio-tv-store");
    useJioTVStore.setState({ channelById: {} });
    useRecentlyWatchedStore.setState({ recentlyWatched: ["jiotv:555"] });
    usePlaylistStore.setState({
      loading: false,
      error: null,
      playlists: [
        {
          id: "p1",
          name: "Main",
          url: "http://example.com/p.m3u",
          channels: [{ id: "c1", name: "Channel Alpha", url: "http://example.com/1.m3u8", category: "News" }],
          lastUpdated: 1,
        },
      ],
    });

    const { getByText, getAllByText } = render(<HomeScreen />);
    expect(getByText("Continue Watching")).toBeTruthy();
    expect(getAllByText("JioTV Channel #555").length).toBeGreaterThanOrEqual(1);
  });

  it("renders HomeHeroBanner actions, toggles favorite, opens groups, and filters by genre pill", () => {
    const { fireEvent } = require("@testing-library/react-native");
    const { useFavoritesStore } = require("@/store/favorites-store");
    useFavoritesStore.setState({ favorites: [] });
    usePlaylistStore.setState({
      loading: false,
      error: null,
      playlists: [
        {
          id: "p1",
          name: "Main",
          url: "http://example.com/p.m3u",
          channels: [
            { id: "c1", name: "World News", url: "http://example.com/1.m3u8", category: "News;World" },
            { id: "c2", name: "Super Sports", url: "http://example.com/2.m3u8", category: "Sports" },
          ],
          lastUpdated: Date.now(),
        },
      ],
    });

    const { getByTestId, getByText } = render(<HomeScreen />);
    expect(getByTestId("home-hero-title")).toBeTruthy();
    expect(getByTestId("genre-pill-All")).toBeTruthy();
    expect(getByTestId("genre-pill-News")).toBeTruthy();
    expect(getByTestId("genre-pill-Sports")).toBeTruthy();

    fireEvent.press(getByTestId("hero-favorite-btn"));
    expect(useFavoritesStore.getState().favorites).toContain("c1");

    fireEvent.press(getByTestId("hero-groups-btn"));
    expect(getByText(/Add "World News" to Groups/)).toBeTruthy();

    fireEvent.press(getByTestId("genre-pill-Sports"));
    expect(getByTestId("genre-pill-Sports")).toBeTruthy();
  });

  it("keeps Continue Watching shelf visible when M3U playlists are empty and JioTV history exists", () => {
    const { useJioTVStore } = require("@/store/jio-tv-store");
    useJioTVStore.setState({
      channelById: {
        "jiotv:777": {
          id: "jiotv:777",
          name: "JioTV Live 777",
          url: "jiotv://channel/777",
          category: "News",
          source: "jiotv",
          isLive: true,
        },
      },
    });
    useRecentlyWatchedStore.setState({ recentlyWatched: ["jiotv:777"] });
    usePlaylistStore.setState({ loading: false, error: null, playlists: [] });

    const { getByText, getAllByText } = render(<HomeScreen />);
    expect(getByText("Continue Watching")).toBeTruthy();
    expect(getAllByText("JioTV Live 777").length).toBeGreaterThanOrEqual(2);
  });

  it("curateFeaturedChannels prioritizes logos and genre diversity across both passes", () => {
    const { curateFeaturedChannels } = require("../(tabs)/index");
    const many = Array.from({ length: 22 }, (_, i) => ({
      id: `ch-${i}`,
      name: `Channel ${i}`,
      url: `https://example.com/${i}.m3u8`,
      category: i < 6 ? `Genre${i};Extra` : "Genre0",
      logo: i < 18 ? `https://example.com/${i}.png` : undefined,
    }));
    const curated = curateFeaturedChannels(many, 10);
    expect(curated).toHaveLength(10);
    const firstSixGenres = new Set(curated.slice(0, 6).map((c: any) => c.category.split(";")[0]));
    expect(firstSixGenres.size).toBe(6);
    expect(curated.every((c: any) => Boolean(c.logo))).toBe(true);

    // Fallback when fewer than limit have logos
    const sparseLogos = many.slice(0, 12).map((c, idx) => ({ ...c, logo: idx < 2 ? c.logo : undefined }));
    expect(curateFeaturedChannels(sparseLogos, 8)).toHaveLength(8);
  });

  it("filters category shelves by exact semicolon-delimited genre token (no substring false positives)", () => {
    const { fireEvent } = require("@testing-library/react-native");
    useCustomGroupStore.setState({ groups: [], selectedGroupId: null });
    useRecentlyWatchedStore.setState({ recentlyWatched: [] });
    usePlaylistStore.setState({
      loading: false,
      error: null,
      playlists: [
        {
          id: "p1",
          name: "Main",
          url: "http://example.com/p.m3u",
          channels: [
            { id: "c1", name: "Gallery TV", url: "http://example.com/1.m3u8", category: "Art" },
            { id: "c2", name: "Toon TV", url: "http://example.com/2.m3u8", category: "Cartoons" },
          ],
          lastUpdated: Date.now(),
        },
      ],
    });

    const { FlatList } = require("react-native");
    const { getByTestId, UNSAFE_getAllByType } = render(<HomeScreen />);
    const getCategoryShelves = () =>
      UNSAFE_getAllByType(FlatList)[0]
        .props.data.filter((s: any) => s.type === "category")
        .map((s: any) => s.category);

    expect(getCategoryShelves()).toEqual(["Art", "Cartoons"]);
    fireEvent.press(getByTestId("genre-pill-Art"));
    expect(getCategoryShelves()).toEqual(["Art"]);
  });

  it("opens /guide on KEYCODE_GUIDE and respects EXPO_PUBLIC_IPTV_EPG_ENABLED=false", () => {
    const { DeviceEventEmitter } = require("react-native");
    jest.replaceProperty(Platform, "OS", "android");
    useTVNavigationStore.setState({ activeZone: "content", focusScopeStack: [] });
    mockPush.mockClear();
    render(<HomeScreen />);
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "guide", keyCode: 172 });
    });
    expect(mockPush).toHaveBeenCalledWith("/guide");

    const orig = process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED;
    process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = "false";
    mockPush.mockClear();
    try {
      render(<HomeScreen />);
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "guide", keyCode: 172 });
      });
      expect(mockPush).not.toHaveBeenCalledWith("/guide");
    } finally {
      process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = orig;
    }
  });

  it("displays cached Hero NOW subtitle with zero cold-boot EPG fetch and clears on boundary expiry", () => {
    jest.useFakeTimers();
    const { useEpgStore } = require("@/store/epg-store");
    const { epgService } = require("@/services/epg-service");
    const getNowNextSpy = jest.spyOn(epgService, "getNowNext");
    const nowMs = Date.now();

    usePlaylistStore.setState({
      loading: false,
      error: null,
      playlists: [
        {
          id: "p-hero",
          name: "Hero PL",
          url: "http://example.com/h.m3u",
          lastUpdated: nowMs,
          channels: [{ id: "hero-ch", name: "Hero TV", url: "http://example.com/h.m3u8", category: "News" }],
        },
      ],
    });
    useRecentlyWatchedStore.setState({ recentlyWatched: [] });

    useEpgStore.setState({
      nowNextByChannel: {
        "hero-ch": {
          channelId: "hero-ch",
          source: "iptv",
          now: {
            channelId: "hero-ch",
            title: "Morning Headlines",
            startEpochMs: nowMs - 60_000,
            endEpochMs: nowMs + 5_000,
          },
          next: null,
          matchTier: 0,
          effectiveShiftMin: 0,
          updatedAtMs: nowMs,
        },
      },
    });

    try {
      const { getByTestId, queryByTestId } = render(<HomeScreen />);
      expect(getByTestId("home-hero-epg-now").props.children).toContain("NOW: Morning Headlines");
      expect(getNowNextSpy).not.toHaveBeenCalled();

      // Advance past endEpochMs + 1000ms boundary timer -> NOW subtitle disappears automatically
      act(() => {
        jest.advanceTimersByTime(6_500);
      });
      expect(queryByTestId("home-hero-epg-now")).toBeNull();
    } finally {
      useEpgStore.getState().clearCache();
      getNowNextSpy.mockRestore();
      jest.useRealTimers();
    }
  });
});
