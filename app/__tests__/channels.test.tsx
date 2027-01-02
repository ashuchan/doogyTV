import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, act } from "@testing-library/react-native";
import ChannelsScreen, { CATEGORY_COMMIT_DEBOUNCE_MS, IPTV_PREVIEW_DWELL_MS } from "../(tabs)/channels";
import { tvMemory } from "@/modules/tv-memory";
import { usePlaylistStore } from "@/store/playlist-store";
import { useCustomGroupStore } from "@/store/custom-group-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import * as tvUtils from "@/utils/tv-utils";

const mockPush = jest.fn();
const mockReplace = jest.fn();
let mockIsFocused = true;

jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => mockIsFocused,
}));

jest.mock("expo-router", () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
  }),
}));

jest.mock("expo-av", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    ResizeMode: { CONTAIN: "contain" },
    Video: React.forwardRef((props: any, ref: any) => {
      React.useImperativeHandle(ref, () => ({
        pauseAsync: jest.fn().mockResolvedValue(undefined),
        playAsync: jest.fn().mockResolvedValue(undefined),
        stopAsync: jest.fn().mockResolvedValue(undefined),
        unloadAsync: jest.fn().mockResolvedValue(undefined),
      }));
      return <View testID="preview-video" {...props} />;
    }),
  };
});

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    colors: {
      background: "#0F172A",
      text: "#FFFFFF",
      primary: "#06B6D4",
      card: "#1E293B",
      border: "#334155",
      error: "#EF4444",
      info: "#38BDF8",
      white: "#FFFFFF",
    },
  }),
}));

describe("ChannelsScreen integration tests", () => {
  const mockPlaylist = {
    id: "p1",
    name: "Main",
    url: "http://example.com/p.m3u",
    channels: [
      { id: "c1", name: "Alpha News", url: "http://example.com/1.m3u8", category: "News" },
      { id: "c2", name: "Beta Sports", url: "http://example.com/2.m3u8", category: "Sports" },
    ],
    lastUpdated: Date.now(),
  };

  beforeEach(() => {
    mockPush.mockClear();
    mockReplace.mockClear();
    mockIsFocused = true;
    usePlaylistStore.setState({
      playlists: [mockPlaylist],
      loading: false,
      error: null,
    });
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
  });

  it("should render mobile category tabs and channels list", () => {
    const { getAllByText, getByText } = render(<ChannelsScreen />);
    expect(getAllByText("News").length).toBeGreaterThanOrEqual(1);
    expect(getAllByText("Sports").length).toBeGreaterThanOrEqual(1);
    expect(getByText("Alpha News")).toBeTruthy();
  });

  it("should render Tivimate split layout when in TV mode", () => {
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);

    const { getByText } = render(<ChannelsScreen />);
    expect(getByText("Categories")).toBeTruthy();
    expect(getByText("Live Program Broadcast")).toBeTruthy();
  });

  it("should keep All Channels selected without forcing categories[0]", () => {
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);

    const { getAllByText, getByText } = render(<ChannelsScreen />);
    expect(getByText("All Channels")).toBeTruthy();
    // Both channels from different categories should remain visible under All Channels
    expect(getAllByText("Alpha News").length).toBeGreaterThanOrEqual(1);
    expect(getByText("Beta Sports")).toBeTruthy();
  });

  it("should debounce Column 0 category preview, switch columns, play channel, and open menu", () => {
    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ activeZone: "content", sidebarIndex: 0, focusScopeStack: [] });
    useCustomGroupStore.setState({ groups: [], selectedGroupId: null });

    const { getByText } = render(<ChannelsScreen />);

    // Down in Column 0 selects News (debounced preview)
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      jest.advanceTimersByTime(650);
    });

    // Right moves to Column 1 (channels), Select opens player
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(mockPush).toHaveBeenCalledWith(expect.stringContaining("/player?id="));

    // Menu opens ChannelContextMenuModal
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "menu", keyCode: 82 });
    });
    expect(getByText("Watch Live Stream")).toBeTruthy();

    jest.useRealTimers();
  });

  it("should update metadata at 0ms and wait 1000ms dwell before mounting preview Video", () => {
    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    const { useJioTVStore } = require("@/store/jio-tv-store");
    useJioTVStore.setState({ isLowRamDevice: false });
    useTVNavigationStore.setState({ activeZone: "content", sidebarIndex: 0, focusScopeStack: [] });
    useCustomGroupStore.setState({ groups: [], selectedGroupId: null });

    const { getByTestId, queryByTestId, getAllByText } = render(<ChannelsScreen />);

    // At 0ms, 500ms, and 950ms: no preview Video mounted yet; placeholder shown
    expect(queryByTestId("preview-video")).toBeNull();
    expect(getByTestId("preview-waiting-placeholder")).toBeTruthy();
    act(() => {
      jest.advanceTimersByTime(IPTV_PREVIEW_DWELL_MS - 50);
    });
    expect(queryByTestId("preview-video")).toBeNull();

    // At >=1000ms dwell: preview Video mounts for Alpha News (unmuted with explicit volume)
    act(() => {
      jest.advanceTimersByTime(100);
    });
    expect(getByTestId("preview-video").props.source).toEqual({
      uri: "http://example.com/1.m3u8",
    });
    expect(getByTestId("preview-video").props.isMuted).toBe(false);
    expect(getByTestId("preview-video").props.volume).toBe(1.0);

    // Move Right into Column 1, then Down to Beta Sports: metadata updates at 0ms, Video unmounts immediately
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    expect(getAllByText("Beta Sports").length).toBeGreaterThanOrEqual(1);
    expect(queryByTestId("preview-video")).toBeNull();

    // Wait 950ms: still waiting
    act(() => {
      jest.advanceTimersByTime(IPTV_PREVIEW_DWELL_MS - 50);
    });
    expect(queryByTestId("preview-video")).toBeNull();

    // Wait final 100ms -> Beta Sports preview buffers
    act(() => {
      jest.advanceTimersByTime(100);
    });
    expect(getByTestId("preview-video").props.source).toEqual({
      uri: "http://example.com/2.m3u8",
    });

    jest.useRealTimers();
  });

  it("should debounce Column 0 category commits, unmount active preview at 0ms, and flush on Right", () => {
    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ activeZone: "content", sidebarIndex: 0, focusScopeStack: [] });
    useCustomGroupStore.setState({ groups: [], selectedGroupId: null });

    const { getByTestId, queryByTestId, queryByText, getAllByText } = render(<ChannelsScreen />);

    // Dwell on All Channels (Alpha News) so preview mounts
    act(() => {
      jest.advanceTimersByTime(IPTV_PREVIEW_DWELL_MS + 50);
    });
    expect(getByTestId("preview-video").props.source).toEqual({
      uri: "http://example.com/1.m3u8",
    });

    // Rapid Down twice in Column 0 (All -> News -> Sports)
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    expect(queryByTestId("preview-video")).toBeNull();
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });

    // Before debounce expires, Alpha News is still rendered in Column 1 (category not committed yet)
    act(() => {
      jest.advanceTimersByTime(CATEGORY_COMMIT_DEBOUNCE_MS - 50);
    });
    expect(getAllByText("Alpha News").length).toBeGreaterThanOrEqual(1);

    // Pressing Right flushes pending Sports commit immediately and enters Column 1
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    expect(queryByText("Alpha News")).toBeNull();
    expect(getAllByText("Beta Sports").length).toBeGreaterThanOrEqual(1);

    // Select plays Beta Sports directly (we are now in Column 1)
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(mockPush).toHaveBeenCalledWith("/player?id=c2");

    jest.useRealTimers();
  });

  it("should enable 1s dwell IPTV preview on low-RAM devices and yield to critical trim, error, and Select", () => {
    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);

    let trimListener: ((level: number) => void) | null = null;
    const trimSpy = jest.spyOn(tvMemory, "addTrimListener").mockImplementation((cb) => {
      trimListener = cb;
      return { remove: jest.fn() };
    });

    const { useJioTVStore } = require("@/store/jio-tv-store");
    useJioTVStore.setState({ isLowRamDevice: true });
    useTVNavigationStore.setState({ activeZone: "content", sidebarIndex: 0, focusScopeStack: [] });
    useCustomGroupStore.setState({ groups: [], selectedGroupId: null });

    const { getByText, getByTestId, queryByTestId } = render(<ChannelsScreen />);
    expect(getByText("Preview starts in a moment...")).toBeTruthy();
    expect(queryByTestId("preview-video")).toBeNull();

    // Even on low-RAM device, IPTV preview mounts after 1000ms dwell
    act(() => {
      jest.advanceTimersByTime(IPTV_PREVIEW_DWELL_MS + 50);
    });
    expect(getByTestId("preview-video").props.source).toEqual({
      uri: "http://example.com/1.m3u8",
    });

    // UI_HIDDEN (20) / BACKGROUND (40) must NOT falsely suspend preview with low-memory copy
    act(() => {
      trimListener?.(20);
      trimListener?.(40);
    });
    expect(getByTestId("preview-video").props.source).toEqual({
      uri: "http://example.com/1.m3u8",
    });

    // Critical memory trim (level 15) immediately unmounts preview and shows paused message
    act(() => {
      trimListener?.(15);
    });
    expect(queryByTestId("preview-video")).toBeNull();
    expect(getByText("Preview paused (low memory) • Press OK")).toBeTruthy();

    // Moving focus to another channel re-enables 1s dwell preview
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      jest.advanceTimersByTime(IPTV_PREVIEW_DWELL_MS + 50);
    });
    expect(getByTestId("preview-video").props.source).toEqual({
      uri: "http://example.com/2.m3u8",
    });

    // TRIM_MEMORY_COMPLETE (80) also suspends preview immediately
    act(() => {
      trimListener?.(80);
    });
    expect(queryByTestId("preview-video")).toBeNull();
    expect(getByText("Preview paused (low memory) • Press OK")).toBeTruthy();

    // Return to channel 1 to verify Video onError fallback
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
    });
    act(() => {
      jest.advanceTimersByTime(IPTV_PREVIEW_DWELL_MS + 50);
    });
    expect(getByTestId("preview-video").props.source).toEqual({
      uri: "http://example.com/1.m3u8",
    });

    // Video onError falls back cleanly
    act(() => {
      getByTestId("preview-video").props.onError?.(new Error("decode error"));
    });
    expect(queryByTestId("preview-video")).toBeNull();
    expect(getByText("Preview unavailable • Press OK to watch")).toBeTruthy();

    // Move down to channel 2, dwell to mount preview, then press Select -> unmounts before push
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      jest.advanceTimersByTime(IPTV_PREVIEW_DWELL_MS + 50);
    });
    expect(getByTestId("preview-video")).toBeTruthy();
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(queryByTestId("preview-video")).toBeNull();
    expect(mockPush).toHaveBeenCalledWith("/player?id=c2");

    trimSpy.mockRestore();
    act(() => {
      useJioTVStore.setState({ isLowRamDevice: false });
    });
    jest.useRealTimers();
  });

  it("should render loading state and handle Column 1 Up/Down/Left/Back and custom groups", () => {
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ activeZone: "content", sidebarIndex: 0, focusScopeStack: [] });

    mockPush.mockClear();
    mockReplace.mockClear();
    mockIsFocused = true;
    usePlaylistStore.setState({ playlists: [], loading: true, error: null });
    const { getByText, unmount } = render(<ChannelsScreen />);
    expect(getByText("Loading Playlist Channels...")).toBeTruthy();
    unmount();

    mockPush.mockClear();
    mockReplace.mockClear();
    mockIsFocused = true;
    usePlaylistStore.setState({ playlists: [mockPlaylist], loading: false, error: null });
    useCustomGroupStore.setState({
      groups: [
        { id: "g1", name: "FavGroup", icon: "⭐", channelIds: ["c2"], createdAt: 1, updatedAt: 1 },
      ],
      selectedGroupId: "g1",
    });
    const res = render(<ChannelsScreen />);
    expect(res.getAllByText("Beta Sports").length).toBeGreaterThanOrEqual(1);

    // Column 1 Back -> Column 0; Column 0 Left -> sidebar; Column 0 Back -> replace("/(tabs)")
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 }); });
    expect(mockReplace).toHaveBeenCalledWith("/(tabs)");
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 }); });
    expect(useTVNavigationStore.getState().activeZone).toBe("sidebar");
  });

  it("should handle mobile category tab selection and channel options press", () => {
    const { fireEvent } = require("@testing-library/react-native");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
    useCustomGroupStore.setState({ groups: [], selectedGroupId: null });

    const { getAllByText, getByText } = render(<ChannelsScreen />);
    fireEvent.press(getAllByText("Sports")[0]);
    expect(getByText("Beta Sports")).toBeTruthy();
    fireEvent.press(getAllByText("All Channels")[0]);
    fireEvent.press(getByText("Alpha News"));
    expect(mockPush).toHaveBeenCalledWith("/player?id=c1");
    // Mobile longPress opens context menu
    fireEvent(getByText("Beta Sports"), "onLongPress");
    expect(getByText("Watch Live Stream")).toBeTruthy();
  });

  it("should render mobile layout with custom group filter and empty channels state", () => {
    const { fireEvent } = require("@testing-library/react-native");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
    useCustomGroupStore.setState({
      groups: [{ id: "g1", name: "Pick", icon: "🎯", channelIds: ["c1"], createdAt: 1, updatedAt: 1 }],
      selectedGroupId: "g1",
    });

    const { getAllByText, getByText, unmount } = render(<ChannelsScreen />);
    expect(getAllByText("Alpha News").length).toBeGreaterThanOrEqual(1);
    fireEvent.press(getByText("All Channels"));
    expect(getByText("Beta Sports")).toBeTruthy();
    unmount();

    // TV empty channels state
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    mockPush.mockClear();
    mockReplace.mockClear();
    mockIsFocused = true;
    usePlaylistStore.setState({ playlists: [], loading: false, error: null });
    const empty = render(<ChannelsScreen />);
    expect(empty.getByText("No channel focused")).toBeTruthy();
  });

  it("should handle web preview video mount after 1s dwell and pause when unfocused", () => {
    jest.useFakeTimers();
    const React = require("react");
    const jsxRuntime = require("react/jsx-runtime");
    const origWin = (global as any).window;
    (global as any).window = { addEventListener: jest.fn(), removeEventListener: jest.fn() };
    jest.replaceProperty(Platform, "OS", "web");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useCustomGroupStore.setState({ groups: [], selectedGroupId: null });

    const pauseMock = jest.fn();
    const playMock = jest.fn().mockResolvedValue(undefined);
    const stubVideo = {
      muted: false,
      src: "",
      pause: pauseMock,
      play: playMock,
      canPlayType: () => "probably",
    };
    const attachStubRef = (refObj: any) => {
      if (refObj && typeof refObj === "object" && !refObj.__stubbed) {
        Object.defineProperty(refObj, "__stubbed", { value: true });
        Object.defineProperty(refObj, "current", { get: () => stubVideo, set: () => {}, configurable: true });
      }
    };
    const origJsx = jsxRuntime.jsx;
    const jsxSpy = jest.spyOn(jsxRuntime, "jsx").mockImplementation((...args: any[]) => {
      if (args[0] === "video" && args[1]?.ref) attachStubRef(args[1].ref);
      return origJsx.apply(jsxRuntime, args as any);
    });
    const origCreateElement = React.createElement;
    const createElSpy = jest.spyOn(React, "createElement").mockImplementation((...args: any[]) => {
      if (args[0] === "video" && args[1]?.ref) attachStubRef(args[1].ref);
      return origCreateElement.apply(React, args as any);
    });

    try {
      const { unmount } = render(<ChannelsScreen />);
      expect(playMock).not.toHaveBeenCalled();
      act(() => {
        jest.advanceTimersByTime(1050);
      });
      expect(playMock).toHaveBeenCalled();
      unmount();
      expect(pauseMock).toHaveBeenCalled();
    } finally {
      jsxSpy.mockRestore();
      createElSpy.mockRestore();
      (global as any).window = origWin;
      jest.useRealTimers();
    }
  });

  it("should handle Column 1 Up/Down navigation and web HLS.js preview after 1s dwell", () => {
    jest.useFakeTimers();
    const React = require("react");
    const mockHls = {
      loadSource: jest.fn(),
      attachMedia: jest.fn(),
      on: jest.fn(),
      destroy: jest.fn(),
    };
    const MockHls: any = jest.fn(() => mockHls);
    MockHls.isSupported = () => true;
    MockHls.Events = { MANIFEST_PARSED: "MANIFEST_PARSED" };
    jest.doMock("hls.js", () => ({ __esModule: true, default: MockHls }));

    const origWin = (global as any).window;
    const keyHandlers: Record<string, any> = {};
    (global as any).window = {
      addEventListener: jest.fn((e: string, cb: any) => { keyHandlers[e] = cb; }),
      removeEventListener: jest.fn(),
    };
    jest.replaceProperty(Platform, "OS", "web");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ activeZone: "content", sidebarIndex: 0, focusScopeStack: [] });
    useCustomGroupStore.setState({ groups: [], selectedGroupId: null });

    const stubVideo = {
      muted: false,
      src: "",
      pause: jest.fn(),
      play: jest.fn().mockResolvedValue(undefined),
      canPlayType: () => "",
    };
    const attachStubRef = (refObj: any) => {
      if (refObj && typeof refObj === "object" && !refObj.__stubbed) {
        Object.defineProperty(refObj, "__stubbed", { value: true });
        Object.defineProperty(refObj, "current", { get: () => stubVideo, set: () => {}, configurable: true });
      }
    };
    const jsxRuntime = require("react/jsx-runtime");
    const origJsx = jsxRuntime.jsx;
    const jsxSpy = jest.spyOn(jsxRuntime, "jsx").mockImplementation((...args: any[]) => {
      if (args[0] === "video" && args[1]?.ref) attachStubRef(args[1].ref);
      return origJsx.apply(jsxRuntime, args as any);
    });
    const origCreateElement = React.createElement;
    const createElSpy = jest.spyOn(React, "createElement").mockImplementation((...args: any[]) => {
      if (args[0] === "video" && args[1]?.ref) attachStubRef(args[1].ref);
      return origCreateElement.apply(React, args as any);
    });

    try {
      const { unmount } = render(<ChannelsScreen />);
      expect(mockHls.loadSource).not.toHaveBeenCalled();
      act(() => {
        jest.advanceTimersByTime(1050);
      });
      expect(mockHls.loadSource).toHaveBeenCalled();

      // Right to Column 1 -> Down -> Up -> Left back to Column 0
      act(() => { keyHandlers.keydown?.({ key: "ArrowRight", preventDefault: jest.fn() }); });
      act(() => { keyHandlers.keydown?.({ key: "ArrowDown", preventDefault: jest.fn() }); });
      act(() => { keyHandlers.keydown?.({ key: "ArrowUp", preventDefault: jest.fn() }); });
      act(() => { keyHandlers.keydown?.({ key: "ArrowLeft", preventDefault: jest.fn() }); });

      unmount();
      expect(mockHls.destroy).toHaveBeenCalled();
    } finally {
      jsxSpy.mockRestore();
      createElSpy.mockRestore();
      (global as any).window = origWin;
      jest.dontMock("hls.js");
      jest.useRealTimers();
    }
  });

  it("renders low-RAM JioTV browser with EPG dwell, hardware digit jump OSD, and empty filter recovery", () => {
    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);

    const { useJioTVStore } = require("@/store/jio-tv-store");
    const jioAdapter = require("@/services/jiotv-adapter");
    const acquireSpy = jest.fn().mockReturnValue(true);
    const releaseSpy = jest.fn().mockReturnValue(true);
    const adapterSpy = jest.spyOn(jioAdapter, "getJioTVAdapter").mockReturnValue({
      isAvailable: true,
      acquireClaimDigits: acquireSpy,
      releaseClaimDigits: releaseSpy,
    } as any);
    const loadEpgMock = jest.fn().mockResolvedValue(null);

    useTVNavigationStore.setState({ activeZone: "content", activeSource: "jiotv", sidebarIndex: 1, focusScopeStack: [] });
    useCustomGroupStore.setState({ groups: [], selectedGroupId: null });
    useJioTVStore.setState({
      enabled: true,
      authState: "LOGGED_IN",
      isLowRamDevice: true,
      previewEnabled: false,
      selectedCategory: null,
      selectedLanguage: null,
      categories: ["News", "Sports"],
      languages: ["English", "Hindi"],
      catalog: [
        { id: "jiotv:101", name: "DD News", url: "jiotv://channel/101", category: "News", language: "Hindi", source: "jiotv", isLive: true, channelNumber: 1, isHD: true },
        { id: "jiotv:102", name: "Star Sports", url: "jiotv://channel/102", category: "Sports", language: "English", source: "jiotv", isLive: true, channelNumber: 2 },
      ],
      epgByChannel: {
        "101": {
          isStale: false,
          programs: [
            { title: "Morning Bulletin", description: "Headlines", category: "News", startEpochMs: Date.now() - 600000, endEpochMs: Date.now() + 600000 },
            { title: "Midday News", description: "Updates", category: "News", startEpochMs: Date.now() + 600000, endEpochMs: Date.now() + 1800000 },
          ],
        },
      },
      loadEpg: loadEpgMock,
    });

    const { getByText, getByTestId, unmount } = render(<ChannelsScreen />);
    expect(getByText("JioTV")).toBeTruthy();
    expect(getByText("NOW: Morning Bulletin")).toBeTruthy();
    expect(acquireSpy).toHaveBeenCalledWith("channels-jump");

    // 300ms dwell triggers EPG load
    act(() => {
      jest.advanceTimersByTime(350);
    });
    expect(loadEpgMock).toHaveBeenCalledWith("101");

    // Hardware digit jump OSD commits after 1500ms
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", digit: 2, keyCode: 9 });
    });
    expect(getByTestId("channel-jump-osd")).toBeTruthy();
    act(() => {
      jest.advanceTimersByTime(1550);
    });
    expect(mockPush).toHaveBeenCalledWith("/player?id=jiotv:102");

    // Empty category ∩ language shows Clear Language & Clear All Filters
    act(() => {
      useJioTVStore.setState({ selectedCategory: "Sports", selectedLanguage: "Hindi" });
    });
    expect(getByText("No channels match this category and language.")).toBeTruthy();
    expect(getByTestId("clear-language-btn")).toBeTruthy();
    expect(getByTestId("clear-all-filters-btn")).toBeTruthy();

    unmount();
    expect(releaseSpy).toHaveBeenCalledWith("channels-jump");
    adapterSpy.mockRestore();
    useTVNavigationStore.setState({ activeSource: "iptv" });
    useJioTVStore.setState({ enabled: false, authState: "LOGGED_OUT", catalog: [], selectedCategory: null, selectedLanguage: null });
    jest.useRealTimers();
  });

  it("uses muted tunePreview on non-low-RAM TV, skips stopPreview on handoff to /player, and stops preview on blur", () => {
    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);

    const React = require("react");
    const { View } = require("react-native");
    const { useJioTVStore } = require("@/store/jio-tv-store");
    const jioAdapter = require("@/services/jiotv-adapter");
    const setMutedMock = jest.fn().mockReturnValue(true);
    const tunePreviewMock = jest.fn().mockResolvedValue(true);
    const stopPreviewMock = jest.fn().mockResolvedValue(true);
    const adapterSpy = jest.spyOn(jioAdapter, "getJioTVAdapter").mockReturnValue({
      isAvailable: true,
      acquireClaimDigits: jest.fn().mockReturnValue(true),
      releaseClaimDigits: jest.fn().mockReturnValue(true),
      setMuted: setMutedMock,
      tunePreview: tunePreviewMock,
      stopPreview: stopPreviewMock,
    } as any);
    const viewSpy = jest.spyOn(jioAdapter, "getJioTVNativePlayerView").mockReturnValue(
      (props: any) => <View testID="jiotv-preview-native-view" {...props} />
    );

    useTVNavigationStore.setState({ activeZone: "content", activeSource: "jiotv", sidebarIndex: 1, focusScopeStack: [] });
    useJioTVStore.setState({
      enabled: true,
      authState: "LOGGED_IN",
      isLowRamDevice: false,
      previewEnabled: true,
      categories: ["News"],
      languages: ["Hindi"],
      catalog: [
        { id: "jiotv:101", name: "DD News", url: "jiotv://channel/101", category: "News", language: "Hindi", source: "jiotv", isLive: true, channelNumber: 1 },
      ],
      epgByChannel: {},
      loadEpg: jest.fn().mockResolvedValue(null),
    });

    const { rerender, unmount } = render(<ChannelsScreen />);
    act(() => {
      jest.advanceTimersByTime(1250);
    });
    expect(setMutedMock).toHaveBeenCalledWith(true);
    expect(tunePreviewMock).toHaveBeenCalledWith("101");

    // Navigating to /player?id=jiotv:101 skips stopPreview on blur so /player isn't canceled
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(mockPush).toHaveBeenCalledWith("/player?id=jiotv:101");
    mockIsFocused = false;
    rerender(<ChannelsScreen />);
    expect(stopPreviewMock).not.toHaveBeenCalled();

    // Returning and blurring without navigating to /player calls stopPreview("101")
    mockIsFocused = true;
    rerender(<ChannelsScreen />);
    act(() => {
      jest.advanceTimersByTime(1250);
    });
    mockIsFocused = false;
    rerender(<ChannelsScreen />);
    expect(stopPreviewMock).toHaveBeenCalledWith("101");

    unmount();
    adapterSpy.mockRestore();
    viewSpy.mockRestore();
    mockIsFocused = true;
    useTVNavigationStore.setState({ activeSource: "iptv" });
    useJioTVStore.setState({ enabled: false, authState: "LOGGED_OUT", isLowRamDevice: true, previewEnabled: false, catalog: [] });
    jest.useRealTimers();
  });

  it("cancels pending digit-jump OSD when leaving nav and stops preview on AppState background", () => {
    const { AppState } = require("react-native");
    let appStateHandler: ((s: string) => void) | null = null;
    const origState = AppState.currentState;
    AppState.currentState = "active";
    const appStateSpy = jest.spyOn(AppState, "addEventListener").mockImplementation((...args: any[]) => {
      if (args[0] === "change") appStateHandler = args[1];
      return { remove: jest.fn() };
    });

    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);

    const { useJioTVStore } = require("@/store/jio-tv-store");
    const jioAdapter = require("@/services/jiotv-adapter");
    const stopPreviewMock = jest.fn().mockResolvedValue(true);
    const tunePreviewMock = jest.fn().mockResolvedValue(true);
    const adapterSpy = jest.spyOn(jioAdapter, "getJioTVAdapter").mockReturnValue({
      isAvailable: true,
      acquireClaimDigits: jest.fn().mockReturnValue(true),
      releaseClaimDigits: jest.fn().mockReturnValue(true),
      setMuted: jest.fn().mockReturnValue(true),
      tunePreview: tunePreviewMock,
      stopPreview: stopPreviewMock,
    } as any);

    mockPush.mockClear();
    useTVNavigationStore.setState({ activeZone: "content", activeSource: "jiotv", sidebarIndex: 1, focusScopeStack: [] });
    useJioTVStore.setState({
      enabled: true,
      authState: "LOGGED_IN",
      isLowRamDevice: false,
      previewEnabled: true,
      categories: ["News"],
      languages: ["Hindi"],
      catalog: [
        { id: "jiotv:101", name: "DD News", url: "jiotv://channel/101", category: "News", language: "Hindi", source: "jiotv", isLive: true, channelNumber: 1 },
      ],
      epgByChannel: {},
      loadEpg: jest.fn().mockResolvedValue(null),
    });

    const { queryByTestId, unmount } = render(<ChannelsScreen />);

    // Start digit jump, then move to sidebar before 1500ms -> timer must cancel without pushing /player
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", digit: 1, keyCode: 8 });
    });
    expect(queryByTestId("channel-jump-osd")).toBeTruthy();
    act(() => {
      useTVNavigationStore.setState({ activeZone: "sidebar" });
    });
    expect(queryByTestId("channel-jump-osd")).toBeNull();
    act(() => {
      jest.advanceTimersByTime(1600);
    });
    expect(mockPush).not.toHaveBeenCalled();

    // Return to content, wait for preview, then move app to background -> stopPreview called
    act(() => {
      useTVNavigationStore.setState({ activeZone: "content" });
    });
    act(() => {
      jest.advanceTimersByTime(1250);
    });
    expect(tunePreviewMock).toHaveBeenCalledWith("101");
    act(() => {
      appStateHandler?.("background");
    });
    expect(stopPreviewMock).toHaveBeenCalledWith("101");

    unmount();
    appStateSpy.mockRestore();
    AppState.currentState = origState;
    adapterSpy.mockRestore();
    useTVNavigationStore.setState({ activeSource: "iptv" });
    useJioTVStore.setState({ enabled: false, authState: "LOGGED_OUT", isLowRamDevice: true, previewEnabled: false, catalog: [] });
    jest.useRealTimers();
  });

  it("splits semicolon-delimited categories into distinct sorted entries and filters under each tag", () => {
    const { fireEvent } = require("@testing-library/react-native");
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ activeZone: "content", activeSource: "iptv", sidebarIndex: 1, focusScopeStack: [] });
    useCustomGroupStore.setState({ groups: [], selectedGroupId: null });
    usePlaylistStore.setState({
      playlists: [
        {
          id: "p-multi",
          name: "Multi",
          url: "http://example.com/multi.m3u",
          channels: [
            {
              id: "m1",
              name: "Retro Toons",
              url: "http://example.com/m1.m3u8",
              category: "Animation;Classic",
            },
            {
              id: "m2",
              name: "Public Wire",
              url: "http://example.com/m2.m3u8",
              category: "News;Public",
            },
          ],
          lastUpdated: Date.now(),
        },
      ],
      loading: false,
      error: null,
    });

    const { getByText, getAllByText, queryByText } = render(<ChannelsScreen />);

    // Split atomic categories exist, unsplit strings do not
    expect(getByText("Animation")).toBeTruthy();
    expect(getByText("Classic")).toBeTruthy();
    expect(getByText("News")).toBeTruthy();
    expect(getByText("Public")).toBeTruthy();
    expect(queryByText("Animation;Classic")).toBeNull();
    expect(queryByText("News;Public")).toBeNull();

    // Selecting "Classic" shows Retro Toons (formatted) and excludes Public Wire
    fireEvent.press(getByText("Classic"));
    expect(getAllByText("Retro Toons").length).toBeGreaterThanOrEqual(1);
    expect(getAllByText("Animation • Classic").length).toBeGreaterThanOrEqual(1);
    expect(queryByText("Public Wire")).toBeNull();

    // Selecting "Public" shows Public Wire and excludes Retro Toons
    fireEvent.press(getByText("Public"));
    expect(getAllByText("Public Wire").length).toBeGreaterThanOrEqual(1);
    expect(getAllByText("News • Public").length).toBeGreaterThanOrEqual(1);
    expect(queryByText("Retro Toons")).toBeNull();
  });

  it("resets stale selectedCategory to All Channels when playlist categories change", () => {
    const { fireEvent } = require("@testing-library/react-native");
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ activeZone: "content", activeSource: "iptv", sidebarIndex: 1, focusScopeStack: [] });
    useCustomGroupStore.setState({ groups: [], selectedGroupId: null });

    const { getByText, getAllByText, queryByText } = render(<ChannelsScreen />);
    fireEvent.press(getAllByText("Sports")[0]);
    expect(getAllByText("Beta Sports").length).toBeGreaterThanOrEqual(1);
    expect(queryByText("Alpha News")).toBeNull();

    // Refresh replaces playlist with completely different categories
    act(() => {
      usePlaylistStore.setState({
        playlists: [
          {
            id: "p2",
            name: "Refreshed",
            url: "http://example.com/p2.m3u",
            channels: [
              {
                id: "n1",
                name: "Doc Channel",
                url: "http://example.com/n1.m3u8",
                category: "Documentary",
              },
            ],
            lastUpdated: Date.now(),
          },
        ],
      });
    });

    // Stale "Sports" resets to All Channels and Doc Channel is visible
    expect(getAllByText("Documentary").length).toBeGreaterThanOrEqual(1);
    expect(getAllByText("Doc Channel").length).toBeGreaterThanOrEqual(1);
    expect(queryByText("No channels available in this category.")).toBeNull();
  });

  it("resets deleted selectedGroupId to All Channels and exits Column 1 on empty custom group", () => {
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ activeZone: "content", activeSource: "iptv", sidebarIndex: 1, focusScopeStack: [] });
    usePlaylistStore.setState({ playlists: [mockPlaylist], loading: false, error: null });
    useCustomGroupStore.setState({
      groups: [
        { id: "g-empty", name: "EmptyGrp", icon: "📂", channelIds: ["missing-id"], createdAt: 1, updatedAt: 1 },
      ],
      selectedGroupId: "g-empty",
    });

    const { getByText, getAllByText } = render(<ChannelsScreen />);
    expect(getByText("No channels from your active playlists match this group.")).toBeTruthy();

    // Attempting to navigate Right into empty Column 1 stays in Column 0; deleting the group resets to All Channels
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    act(() => {
      useCustomGroupStore.setState({ groups: [] });
    });

    expect(useCustomGroupStore.getState().selectedGroupId).toBeNull();
    expect(getAllByText("Alpha News").length).toBeGreaterThanOrEqual(1);
    expect(getAllByText("Beta Sports").length).toBeGreaterThanOrEqual(1);
  });

  it("handles KEYCODE_GUIDE in IPTV mode without breaking Col 0/1 navigation and respects build rollback flag", () => {
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ activeZone: "content", activeSource: "iptv", sidebarIndex: 1, focusScopeStack: [] });
    usePlaylistStore.setState({ playlists: [mockPlaylist], loading: false, error: null });
    useCustomGroupStore.setState({ groups: [], selectedGroupId: null });
    mockIsFocused = true;
    mockPush.mockClear();

    const releaseSpy = jest.spyOn(tvMemory, "epgReleasePlaybackPreemption");
    render(<ChannelsScreen />);
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "guide", keyCode: 172 });
    });
    expect(releaseSpy).toHaveBeenCalledWith("channels-preview");
    expect(mockPush).toHaveBeenCalledWith("/guide");

    const orig = process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED;
    process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = "false";
    mockPush.mockClear();
    try {
      render(<ChannelsScreen />);
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "guide", keyCode: 172 });
      });
      expect(mockPush).not.toHaveBeenCalledWith("/guide");
    } finally {
      process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = orig;
      releaseSpy.mockRestore();
    }
  });

  it("handles KEYCODE_GUIDE in JioTV mode by clearing jump digits, stopping preview, and pushing /guide", () => {
    const React = require("react");
    const { View } = require("react-native");
    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);

    const { useJioTVStore } = require("@/store/jio-tv-store");
    const jioAdapter = require("@/services/jiotv-adapter");
    const stopPreviewMock = jest.fn().mockResolvedValue(true);
    const tunePreviewMock = jest.fn().mockResolvedValue(true);
    const adapterSpy = jest.spyOn(jioAdapter, "getJioTVAdapter").mockReturnValue({
      isAvailable: true,
      acquireClaimDigits: jest.fn(),
      releaseClaimDigits: jest.fn(),
      setMuted: jest.fn(),
      tunePreview: tunePreviewMock,
      stopPreview: stopPreviewMock,
      getEpg: jest.fn().mockResolvedValue({ isStale: false, programs: [] }),
    } as any);
    const viewSpy = jest.spyOn(jioAdapter, "getJioTVNativePlayerView").mockReturnValue(
      (props: any) => <View testID="jio-preview" {...props} />
    );

    const jioCh = {
      id: "jiotv:101",
      name: "Jio One",
      url: "jiotv://channel/101",
      category: "News",
      language: "Hindi",
      source: "jiotv",
    };
    useTVNavigationStore.setState({ activeZone: "content", activeSource: "jiotv", sidebarIndex: 1, focusScopeStack: [] });
    useJioTVStore.setState({
      enabled: true,
      authState: "LOGGED_IN",
      isLowRamDevice: false,
      previewEnabled: true,
      catalog: [jioCh],
      channelById: { "jiotv:101": jioCh },
      categories: ["News"],
      languages: ["Hindi"],
      selectedLanguage: null,
      selectedCategory: null,
    });
    mockIsFocused = true;
    mockPush.mockClear();

    try {
      const { queryByText, unmount } = render(<ChannelsScreen />);
      // Enter Col 1 and dwell to start preview
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
      });
      act(() => {
        jest.advanceTimersByTime(1250);
      });
      expect(tunePreviewMock).toHaveBeenCalledWith("101");

      // Press digit then GUIDE -> clears jump OSD, stops preview, pushes /guide
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 8, digit: 1 });
      });
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "guide", keyCode: 172 });
      });
      expect(stopPreviewMock).toHaveBeenCalledWith("101");
      expect(mockPush).toHaveBeenCalledWith("/guide");
      expect(queryByText("Channel 1")).toBeNull();
      unmount();
    } finally {
      adapterSpy.mockRestore();
      viewSpy.mockRestore();
      useTVNavigationStore.setState({ activeSource: "iptv" });
      useJioTVStore.setState({ enabled: false, authState: "LOGGED_OUT", isLowRamDevice: true, previewEnabled: false, catalog: [] });
      jest.useRealTimers();
    }
  });

  it("refreshes inline EPG title on onEpgMappingSaved and respects focusScopeStack guard", async () => {
    jest.useFakeTimers();
    const { ChannelContextMenuModal } = require("@/components/ChannelContextMenuModal");
    const { epgService } = require("@/services/epg-service");
    const getNowNextSpy = jest
      .spyOn(epgService, "getNowNext")
      .mockResolvedValue({
        channelId: "ch-epg-1",
        source: "iptv",
        now: {
          channelId: "ch-epg-1",
          title: "Updated Guide Show",
          startEpochMs: Date.now() - 1000,
          endEpochMs: Date.now() + 60_000,
        },
        next: null,
        matchTier: 0,
        effectiveShiftMin: 0,
        updatedAtMs: Date.now(),
      });

    useTVNavigationStore.setState({ activeZone: "content", activeSource: "iptv", focusScopeStack: ["epg-mapping"] });
    const { UNSAFE_getByType, unmount } = render(<ChannelsScreen />);
    const menu = UNSAFE_getByType(ChannelContextMenuModal);
    expect(typeof menu.props.onEpgMappingSaved).toBe("function");

    act(() => {
      menu.props.onEpgMappingSaved({
        id: "ch-epg-1",
        name: "News 1",
        url: "https://example.com/1.m3u8",
        category: "News",
      });
    });
    await act(async () => {
      jest.advanceTimersByTime(350);
      await Promise.resolve();
    });
    expect(getNowNextSpy).toHaveBeenCalledWith(expect.objectContaining({ id: "ch-epg-1" }));

    unmount();
    getNowNextSpy.mockRestore();
    useTVNavigationStore.setState({ focusScopeStack: [] });
    jest.useRealTimers();
  });
});
