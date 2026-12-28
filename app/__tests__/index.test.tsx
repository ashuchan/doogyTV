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

jest.mock("expo-router", () => ({
  useRouter: () => ({
    push: jest.fn(),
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

    const { getByText } = render(<HomeScreen />);
    expect(getByText("Continue Watching")).toBeTruthy();
    expect(getByText("JioTV Channel #555")).toBeTruthy();
  });
});
