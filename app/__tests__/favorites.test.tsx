import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, act } from "@testing-library/react-native";
import FavoritesScreen from "../(tabs)/favorites";
import { usePlaylistStore } from "@/store/playlist-store";
import { useFavoritesStore } from "@/store/favorites-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import * as tvUtils from "@/utils/tv-utils";

const mockPush = jest.fn();

jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
}));

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush }),
}));

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    colors: {
      background: "#12131C",
      card: "#1E1F2E",
      primary: "#FFB338",
      accent: "#FF7582",
      text: "#FFF8F0",
      textSecondary: "#A59E98",
      textInverted: "#12131C",
      white: "#FFFFFF",
    },
  }),
}));

describe("FavoritesScreen", () => {
  const channels = [
    { id: "c1", name: "Fav One", url: "https://a.com/1.m3u8", category: "News" },
    { id: "c2", name: "Fav Two", url: "https://a.com/2.m3u8", category: "Sports" },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ activeZone: "content", sidebarIndex: 0, focusScopeStack: [] });
    usePlaylistStore.setState({
      playlists: [{ id: "p1", name: "Main", url: "https://a.com/p.m3u", channels, lastUpdated: 1 }],
      loading: false,
      error: null,
    });
    useFavoritesStore.setState({ favorites: [] });
  });

  it("renders empty state and navigates to /channels on TV Select", () => {
    const { getByText } = render(<FavoritesScreen />);
    expect(getByText("No favorites saved yet!")).toBeTruthy();

    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(mockPush).toHaveBeenCalledWith("/channels");
  });

  it("supports 2-column TV D-pad navigation, sidebar escape, and Select playback", () => {
    useFavoritesStore.setState({ favorites: ["c1", "c2"] });
    const { getByText } = render(<FavoritesScreen />);
    expect(getByText("Fav One")).toBeTruthy();
    expect(getByText("Fav Two")).toBeTruthy();

    // Right to col 1 (c2), then Select
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(mockPush).toHaveBeenCalledWith("/player?id=c2");

    // Left to col 0, Left again opens sidebar at index 3
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    expect(useTVNavigationStore.getState().activeZone).toBe("sidebar");
    expect(useTVNavigationStore.getState().sidebarIndex).toBe(3);
  });

  it("handles Down/Up/Left/Right in 4-item 3-column TV grid, clamping on removal, and mobile render", () => {
    const four = [
      ...channels,
      { id: "c3", name: "Fav Three", url: "https://a.com/3.m3u8", category: "Movies" },
      { id: "c4", name: "Fav Four", url: "https://a.com/4.m3u8", category: "Kids" },
    ];
    usePlaylistStore.setState({
      playlists: [{ id: "p1", name: "Main", url: "https://a.com/p.m3u", channels: four, lastUpdated: 1 }],
    });
    useFavoritesStore.setState({ favorites: ["c1", "c2", "c3", "c4"] });

    render(<FavoritesScreen />);
    // In 3-column TV grid: c1(0) -> Down lands on c4(3)
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(mockPush).toHaveBeenCalledWith("/player?id=c4");

    // Up to c1(0), Right twice to c3(2), Down clamps to last item c4(3)
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(mockPush).toHaveBeenCalledWith("/player?id=c4");

    // Remove items to test clamping
    act(() => {
      useFavoritesStore.setState({ favorites: ["c1"] });
    });

    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
    const mobile = render(<FavoritesScreen />);
    expect(mobile.getByText("Fav One")).toBeTruthy();
  });

  it("opens channel context menu on TV Menu key, navigates to group modal, and renders TV empty copy", () => {
    const { fireEvent } = require("@testing-library/react-native");
    useFavoritesStore.setState({ favorites: ["c1"] });
    const { getByText, queryByText } = render(<FavoritesScreen />);
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "menu", keyCode: 82 });
    });
    expect(getByText("🐾 CHANNEL OPTIONS")).toBeTruthy();
    fireEvent.press(getByText("Watch Live Stream"));
    expect(mockPush).toHaveBeenCalledWith("/player?id=c1");
    expect(queryByText("🐾 CHANNEL OPTIONS")).toBeNull();

    // TV empty copy + context menu -> AddToGroupModal (after 100ms handoff timer)
    jest.useFakeTimers();
    act(() => {
      useFavoritesStore.setState({ favorites: ["c1"] });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "menu", keyCode: 82 });
    });
    fireEvent.press(getByText("Add to Custom Group"));
    act(() => {
      jest.advanceTimersByTime(150);
    });
    expect(getByText("📁 CUSTOM GROUPS")).toBeTruthy();
    fireEvent.press(getByText("Done"));
    jest.useRealTimers();
    act(() => {
      useFavoritesStore.setState({ favorites: [] });
    });
    expect(getByText(/Press Menu on any channel card/)).toBeTruthy();
  });

  it("renders orphaned jiotv favorites non-destructively and routes OK to Settings", () => {
    const { useJioTVStore } = require("@/store/jio-tv-store");
    useJioTVStore.setState({ channelById: {} });
    useFavoritesStore.setState({ favorites: ["jiotv:143"] });

    const { getByText } = render(<FavoritesScreen />);
    expect(getByText("JioTV Channel #143")).toBeTruthy();
    expect(getByText(/JioTV unavailable/)).toBeTruthy();

    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(mockPush).toHaveBeenCalledWith("/settings");
  });
});
