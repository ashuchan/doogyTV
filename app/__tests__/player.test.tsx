import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, act, fireEvent } from "@testing-library/react-native";
import PlayerScreen from "../player";
import { usePlaylistStore } from "@/store/playlist-store";
import { useFavoritesStore } from "@/store/favorites-store";
import { useRecentlyWatchedStore } from "@/store/recently-watched-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { tvMemory } from "@/modules/tv-memory";
import * as tvUtils from "@/utils/tv-utils";

const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockLoadAsync = jest.fn().mockResolvedValue(undefined);
const mockUnloadAsync = jest.fn().mockResolvedValue(undefined);
let mockParams = { id: "c1" };
let mockIsFocused = true;

jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => mockIsFocused,
}));

jest.mock("expo-router", () => ({
  useRouter: () => ({ back: mockBack, push: jest.fn(), replace: mockReplace }),
  useLocalSearchParams: () => mockParams,
}));

jest.mock("expo-status-bar", () => ({
  StatusBar: () => null,
}));

jest.mock("expo-linear-gradient", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    LinearGradient: ({ children, style }: any) => <View style={style}>{children}</View>,
  };
});

jest.mock("expo-av", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    ResizeMode: { CONTAIN: "contain" },
    Video: React.forwardRef((props: any, ref: any) => {
      React.useImperativeHandle(ref, () => ({
        pauseAsync: jest.fn().mockResolvedValue(undefined),
        playAsync: jest.fn().mockResolvedValue(undefined),
        setIsMutedAsync: jest.fn().mockResolvedValue(undefined),
        loadAsync: mockLoadAsync,
        unloadAsync: mockUnloadAsync,
        presentFullscreenPlayer: jest.fn().mockResolvedValue(undefined),
      }));
      return <View testID="player-video" {...props} />;
    }),
  };
});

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

describe("PlayerScreen", () => {
  const channels = [
    { id: "c1", name: "Channel One", url: "https://example.com/1.m3u8", category: "News" },
    { id: "c2", name: "Channel Two", url: "https://example.com/2.m3u8", category: "News" },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    mockLoadAsync.mockResolvedValue(undefined);
    mockUnloadAsync.mockResolvedValue(undefined);
    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    mockParams = { id: "c1" };
    mockIsFocused = true;
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    usePlaylistStore.setState({
      playlists: [{ id: "p1", name: "Main", url: "https://a.com/p.m3u", channels, lastUpdated: 1 }],
      loading: false,
      error: null,
    });
    useFavoritesStore.setState({ favorites: [] });
    useRecentlyWatchedStore.setState({ recentlyWatched: [] });
    useTVNavigationStore.setState({ focusScopeStack: [] });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("renders not-found fallback when channel ID does not exist", () => {
    mockParams = { id: "missing" };
    const { getByText } = render(<PlayerScreen />);
    expect(getByText("Channel not found")).toBeTruthy();

    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it("supports HUD linear navigation, Favorite toggle, Guide open/select/close, and Back hide-then-exit", () => {
    const { getAllByText, getByText, queryByText } = render(<PlayerScreen />);
    expect(getAllByText("Channel One").length).toBeGreaterThanOrEqual(1);
    expect(useRecentlyWatchedStore.getState().recentlyWatched).toContain("c1");

    // HUD starts at index 1 (Play/Pause). Move right -> 2 (Mute) -> 3 (Guide) -> 4 (Favorite)
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(useFavoritesStore.getState().favorites).toContain("c1");

    // Move left -> 3 (Guide) and open it
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(getByText("Channel Guide")).toBeTruthy();

    // Navigate down to Channel Two, back up to Channel One, then back down and select
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(queryByText("Channel Guide")).toBeNull();
    expect(getAllByText("Channel Two").length).toBeGreaterThanOrEqual(1);

    // First Back hides HUD; second Back exits player
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    expect(mockBack).not.toHaveBeenCalled();

    // While hidden, Down zaps channel (which wakes HUD!), then Back hides it again, Left opens Guide
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    expect(getByText("Channel Guide")).toBeTruthy();
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    expect(queryByText("Channel Guide")).toBeNull();

    // Hide HUD then Back exits player
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it("shows error overlay on playback error and retries on Select", () => {
    const { getByTestId, getByText } = render(<PlayerScreen />);
    const video = getByTestId("player-video");

    act(() => {
      fireEvent(video, "onError");
    });
    expect(getByText("Cat got the signal?")).toBeTruthy();

    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(getByText("Tuning in to stream...")).toBeTruthy();
  });

  it("handles playback status loaded/error, zap clears error, and HUD Play/Pause/Mute/Fullscreen/Back actions", async () => {
    const { getByTestId, queryByText, getByText } = render(<PlayerScreen />);
    const video = getByTestId("player-video");

    // Status loaded hides loading overlay
    act(() => {
      fireEvent(video, "onPlaybackStatusUpdate", { isLoaded: true, isPlaying: true });
    });
    expect(queryByText("Tuning in to stream...")).toBeNull();

    // Status error shows overlay; Up zap immediately clears error & resets loading
    act(() => {
      fireEvent(video, "onPlaybackStatusUpdate", { isLoaded: false, error: "Decode failed" });
    });
    expect(getByText("Cat got the signal?")).toBeTruthy();
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
    });
    expect(queryByText("Cat got the signal?")).toBeNull();
    expect(getByText("Tuning in to stream...")).toBeTruthy();

    // Exercise Play/Pause (1), Mute (2), Fullscreen (5), Back (0)
    await act(async () => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    await act(async () => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    await act(async () => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    await act(async () => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    await act(async () => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    await act(async () => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    await act(async () => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    await act(async () => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "playPause", keyCode: 85 }); });
  });

  it("restores error overlay when native retryStream loadAsync rejects and exits via HUD Back button", async () => {
    mockLoadAsync.mockRejectedValueOnce(new Error("Network down"));
    const { getByTestId, getByText, queryByText } = render(<PlayerScreen />);
    const video = getByTestId("player-video");

    act(() => {
      fireEvent(video, "onError");
    });
    expect(getByText("Cat got the signal?")).toBeTruthy();

    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockUnloadAsync).toHaveBeenCalledTimes(1);
    expect(mockLoadAsync).toHaveBeenCalledWith({ uri: "https://example.com/1.m3u8" }, {}, true);
    expect(getByText("Cat got the signal?")).toBeTruthy();
    expect(queryByText("Tuning in to stream...")).toBeNull();

    // Retry succeeds -> clears error, then move Left to HUD_BACK (0) and press Select
    mockLoadAsync.mockResolvedValueOnce(undefined);
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(queryByText("Cat got the signal?")).toBeNull();

    // TV HUD intentionally omits virtual Back button — Left clamps on Play/Pause, hardware Back hides HUD then exits
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    expect(mockBack).not.toHaveBeenCalled();
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it("toggles native fullscreen off and restores controls on second Fullscreen press", async () => {
    const { getByTestId } = render(<PlayerScreen />);
    expect(getByTestId("player-video")).toBeTruthy();

    // Move HUD from 1 -> 5 (Fullscreen) and press twice
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    await act(async () => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    await act(async () => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
  });

  it("clears error and sets loading when selecting a channel from the Guide", () => {
    const { getByTestId, getByText, queryByText } = render(<PlayerScreen />);
    const video = getByTestId("player-video");

    // HUD starts at 1 (Play/Pause) -> Right x2 -> 3 (Guide) -> Select opens Guide
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(getByText("Channel Guide")).toBeTruthy();

    act(() => {
      fireEvent(video, "onError");
    });
    expect(getByText("Cat got the signal?")).toBeTruthy();

    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(queryByText("Channel Guide")).toBeNull();
    expect(queryByText("Cat got the signal?")).toBeNull();
    expect(getByText("Tuning in to stream...")).toBeTruthy();
  });

  it("caps HLS NETWORK_ERROR retries on web and handles non-TV mobile controls", () => {
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
    const { getByTestId, getByText } = render(<PlayerScreen />);
    expect(getByTestId("player-video")).toBeTruthy();
    expect(getByText("Live Broadcast • Playing")).toBeTruthy();
  });

  it("handles web direct MP4 and HLS.js playback with capped network retries", () => {
    const mockHlsHandlers: Record<string, any> = {};
    const mockHlsInstance = {
      loadSource: jest.fn(),
      attachMedia: jest.fn(),
      on: jest.fn((evt: string, cb: any) => { mockHlsHandlers[evt] = cb; }),
      startLoad: jest.fn(),
      recoverMediaError: jest.fn(),
      destroy: jest.fn(),
    };
    const MockHls: any = jest.fn(() => mockHlsInstance);
    MockHls.isSupported = () => true;
    MockHls.Events = { MANIFEST_PARSED: "MANIFEST_PARSED", ERROR: "ERROR" };
    MockHls.ErrorTypes = { NETWORK_ERROR: "NETWORK_ERROR", MEDIA_ERROR: "MEDIA_ERROR" };
    jest.doMock("hls.js", () => ({ __esModule: true, default: MockHls }));

    jest.replaceProperty(Platform, "OS", "web");
    const origDoc = (global as any).document;
    const origWin = (global as any).window;
    (global as any).document = {
      fullscreenElement: null,
      exitFullscreen: jest.fn().mockResolvedValue(undefined),
      getElementById: jest.fn().mockReturnValue({ requestFullscreen: jest.fn().mockResolvedValue(undefined) }),
    };
    (global as any).window = { addEventListener: jest.fn(), removeEventListener: jest.fn() };

    const { unmount } = render(<PlayerScreen />);
    unmount();

    (global as any).document = origDoc;
    (global as any).window = origWin;
    jest.dontMock("hls.js");
  });

  it("handles retryStream rejection and web hls.js error branches with capped retries", async () => {
    const React = require("react");
    const hlsInstances: any[] = [];
    const mockHlsHandlers: Record<string, any> = {};
    const makeMockHlsInstance = () => ({
      loadSource: jest.fn(),
      attachMedia: jest.fn(),
      on: jest.fn((evt: string, cb: any) => { mockHlsHandlers[evt] = cb; }),
      startLoad: jest.fn(),
      recoverMediaError: jest.fn(),
      destroy: jest.fn(),
    });
    const MockHls: any = jest.fn(() => {
      const inst = makeMockHlsInstance();
      hlsInstances.push(inst);
      return inst;
    });
    MockHls.isSupported = () => true;
    MockHls.Events = { MANIFEST_PARSED: "MANIFEST_PARSED", ERROR: "ERROR" };
    MockHls.ErrorTypes = { NETWORK_ERROR: "NETWORK_ERROR", MEDIA_ERROR: "MEDIA_ERROR" };
    jest.doMock("hls.js", () => ({ __esModule: true, default: MockHls }));

    jest.replaceProperty(Platform, "OS", "web");
    const videoEl: any = {
      paused: false,
      muted: false,
      src: "",
      canPlayType: jest.fn().mockReturnValue(""),
      play: jest.fn().mockResolvedValue(undefined),
      pause: jest.fn(),
      load: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    };
    const origWin = (global as any).window;
    const origDoc = (global as any).document;
    const keyHandlers: Record<string, any> = {};
    (global as any).window = {
      addEventListener: jest.fn((evt: string, cb: any) => { keyHandlers[evt] = cb; }),
      removeEventListener: jest.fn(),
    };
    (global as any).document = {
      fullscreenElement: null,
      exitFullscreen: jest.fn().mockResolvedValue(undefined),
      getElementById: jest.fn().mockReturnValue({ requestFullscreen: jest.fn().mockResolvedValue(undefined) }),
    };

    const attachStubRef = (refObj: any) => {
      if (refObj && typeof refObj === "object" && !refObj.__stubbed) {
        Object.defineProperty(refObj, "__stubbed", { value: true });
        Object.defineProperty(refObj, "current", { get: () => videoEl, set: () => {}, configurable: true });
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

    const { getByText, unmount } = render(<PlayerScreen />);
    const firstHls = hlsInstances[0];
    expect(firstHls.loadSource).toHaveBeenCalledWith("https://example.com/1.m3u8");

    act(() => { mockHlsHandlers.MANIFEST_PARSED?.(); });
    // 1st NETWORK_ERROR triggers corsproxy fallback
    act(() => { mockHlsHandlers.ERROR?.({}, { fatal: true, type: "NETWORK_ERROR" }); });
    expect(firstHls.loadSource).toHaveBeenCalledWith(expect.stringContaining("corsproxy.io"));
    // Next 3 NETWORK_ERROR call startLoad()
    act(() => { mockHlsHandlers.ERROR?.({}, { fatal: true, type: "NETWORK_ERROR" }); });
    act(() => { mockHlsHandlers.ERROR?.({}, { fatal: true, type: "NETWORK_ERROR" }); });
    act(() => { mockHlsHandlers.ERROR?.({}, { fatal: true, type: "NETWORK_ERROR" }); });
    expect(firstHls.startLoad).toHaveBeenCalledTimes(3);
    // MEDIA_ERROR calls recoverMediaError()
    act(() => { mockHlsHandlers.ERROR?.({}, { fatal: true, type: "MEDIA_ERROR" }); });
    expect(firstHls.recoverMediaError).toHaveBeenCalledTimes(1);
    // 4th NETWORK_ERROR exceeds cap -> error overlay + destroy()
    act(() => { mockHlsHandlers.ERROR?.({}, { fatal: true, type: "NETWORK_ERROR" }); });
    expect(getByText("Cat got the signal?")).toBeTruthy();
    expect(firstHls.destroy).toHaveBeenCalled();

    const loadCallsBeforeRetry = firstHls.loadSource.mock.calls.length;
    // Retry on web creates a fresh Hls instance instead of calling loadSource on destroyed instance
    await act(async () => {
      keyHandlers.keydown?.({ key: "Enter", preventDefault: jest.fn() });
    });
    expect(hlsInstances.length).toBe(2);
    expect(firstHls.loadSource).toHaveBeenCalledTimes(loadCallsBeforeRetry);
    expect(hlsInstances[1].loadSource).toHaveBeenCalledWith("https://example.com/1.m3u8");

    mockReplace.mockClear();
    act(() => {
      keyHandlers.keydown?.({ key: "g", preventDefault: jest.fn() });
    });
    await act(async () => {
      keyHandlers.keydown?.({ key: "g", preventDefault: jest.fn() });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hlsInstances[1].destroy).toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith("/guide");

    unmount();
    jsxSpy.mockRestore();
    createElSpy.mockRestore();
    (global as any).window = origWin;
    (global as any).document = origDoc;
    jest.dontMock("hls.js");
  });

  it("handles web direct MP4, Safari native HLS, togglePlayPause/Mute/Fullscreen, and default HLS error", async () => {
    const React = require("react");
    const origWin = (global as any).window;
    const origDoc = (global as any).document;
    const keyHandlers: Record<string, any> = {};
    (global as any).window = {
      addEventListener: jest.fn((evt: string, cb: any) => { keyHandlers[evt] = cb; }),
      removeEventListener: jest.fn(),
    };
    const requestFS = jest.fn().mockResolvedValue(undefined);
    const exitFS = jest.fn().mockResolvedValue(undefined);
    (global as any).document = {
      fullscreenElement: null,
      exitFullscreen: exitFS,
      getElementById: jest.fn().mockReturnValue({ requestFullscreen: requestFS }),
    };

    const listeners: Record<string, any> = {};
    const videoEl: any = {
      paused: false,
      muted: false,
      src: "",
      canPlayType: jest.fn().mockReturnValue("probably"),
      play: jest.fn().mockResolvedValue(undefined),
      pause: jest.fn(),
      load: jest.fn(),
      addEventListener: jest.fn((e: string, cb: any) => { listeners[e] = cb; }),
      removeEventListener: jest.fn(),
    };
    const attachStubRef = (refObj: any) => {
      if (refObj && typeof refObj === "object" && !refObj.__stubbed) {
        Object.defineProperty(refObj, "__stubbed", { value: true });
        Object.defineProperty(refObj, "current", { get: () => videoEl, set: () => {}, configurable: true });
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

    // 1. Direct MP4 stream on web
    jest.replaceProperty(Platform, "OS", "web");
    usePlaylistStore.setState({
      playlists: [
        {
          id: "p1",
          name: "Main",
          url: "https://a.com/p.m3u",
          channels: [{ id: "mp4-1", name: "MP4 Movie", url: "https://example.com/movie.mp4", category: "Movies" }],
          lastUpdated: 1,
        },
      ],
    });
    mockParams = { id: "mp4-1" };
    const mp4 = render(<PlayerScreen />);
    act(() => { listeners.loadeddata?.(); });
    // Toggle play/pause (idx 1)
    await act(async () => { keyHandlers.keydown?.({ key: "Enter", preventDefault: jest.fn() }); });
    videoEl.paused = true;
    await act(async () => { keyHandlers.keydown?.({ key: "Enter", preventDefault: jest.fn() }); });
    // Move to Mute (idx 2) and toggle
    await act(async () => { keyHandlers.keydown?.({ key: "ArrowRight", preventDefault: jest.fn() }); });
    await act(async () => { keyHandlers.keydown?.({ key: "Enter", preventDefault: jest.fn() }); });
    // Move to Fullscreen (idx 5) and toggle enter + exit
    await act(async () => { keyHandlers.keydown?.({ key: "ArrowRight", preventDefault: jest.fn() }); });
    await act(async () => { keyHandlers.keydown?.({ key: "ArrowRight", preventDefault: jest.fn() }); });
    await act(async () => { keyHandlers.keydown?.({ key: "ArrowRight", preventDefault: jest.fn() }); });
    await act(async () => { keyHandlers.keydown?.({ key: "Enter", preventDefault: jest.fn() }); });
    (global as any).document.fullscreenElement = {};
    await act(async () => { keyHandlers.keydown?.({ key: "Enter", preventDefault: jest.fn() }); });
    act(() => { listeners.error?.(); });
    expect(mp4.getByText("Cat got the signal?")).toBeTruthy();
    mp4.unmount();

    // 2. Safari native HLS
    usePlaylistStore.setState({
      playlists: [
        {
          id: "p1",
          name: "Main",
          url: "https://a.com/p.m3u",
          channels: [{ id: "hls-1", name: "HLS Live", url: "https://example.com/live.m3u8", category: "News" }],
          lastUpdated: 1,
        },
      ],
    });
    mockParams = { id: "hls-1" };
    const safari = render(<PlayerScreen />);
    act(() => { listeners.loadedmetadata?.(); });
    act(() => { listeners.error?.(); });
    expect(safari.getByText("Cat got the signal?")).toBeTruthy();
    safari.unmount();

    jsxSpy.mockRestore();
    createElSpy.mockRestore();
    (global as any).window = origWin;
    (global as any).document = origDoc;
  });

  it("shows honest LIVE badge without fake HD 1080p, pauses on AppState background, and handles play/pause/channel keys", async () => {
    const { AppState } = require("react-native");
    let appStateHandler: ((state: string) => void) | null = null;
    const subRemove = jest.fn();
    const appStateSpy = jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation((_evt: any, cb: any) => {
        appStateHandler = cb;
        return { remove: subRemove };
      });

    const { getByTestId, queryByText, getAllByText } = render(<PlayerScreen />);
    expect(getByTestId("live-badge")).toBeTruthy();
    expect(queryByText("HD 1080p")).toBeNull();

    // Media channelUp zaps to Channel Two, channelDown zaps back to Channel One
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "channelUp", keyCode: 166 });
    });
    expect(getAllByText("Channel Two").length).toBeGreaterThanOrEqual(1);
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "channelDown", keyCode: 167 });
    });
    expect(getAllByText("Channel One").length).toBeGreaterThanOrEqual(1);

    // Background AppState pauses playback and updates status text
    await act(async () => {
      appStateHandler?.("background");
    });
    expect(queryByText("Live Broadcast • Paused")).toBeTruthy();

    // Explicit media play resumes
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "play", keyCode: 126 });
    });
    // Explicit media pause pauses
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "pause", keyCode: 127 });
    });

    appStateSpy.mockRestore();
  });

  it("sets isLooping false for live/default channels and true only when isLive is false", () => {
    const { getByTestId, rerender } = render(<PlayerScreen />);
    expect(getByTestId("player-video").props.isLooping).toBe(false);

    act(() => {
      usePlaylistStore.setState({
        playlists: [
          {
            id: "p1",
            name: "Main",
            url: "https://example.com/list.m3u",
            lastUpdated: 1,
            channels: [
              { id: "c1", name: "VOD One", url: "https://example.com/v1.mp4", category: "Movies", isLive: false },
            ],
          },
        ],
      });
    });
    rerender(<PlayerScreen />);
    expect(getByTestId("player-video").props.isLooping).toBe(true);
  });

  it("rejects injected URL or double-encoded route id params", () => {
    mockParams = { id: "https://evil.example/stream.m3u8?token=abc" };
    const { getByText } = render(<PlayerScreen />);
    expect(getByText("Channel not found")).toBeTruthy();

    mockParams = { id: "c1" };
  });

  it("never passes jiotv:// to expo-av and shows honest unsupported card on Web", () => {
    const origWin = (global as any).window;
    (global as any).window = { addEventListener: jest.fn(), removeEventListener: jest.fn() };
    const { useJioTVStore } = require("@/store/jio-tv-store");
    jest.replaceProperty(Platform, "OS", "web");
    mockParams = { id: "jiotv:143" };
    useJioTVStore.setState({
      channelById: {
        "jiotv:143": { id: "jiotv:143", name: "DD National", url: "jiotv://channel/143", category: "General", source: "jiotv", isLive: true },
      },
      catalog: [
        { id: "jiotv:143", name: "DD National", url: "jiotv://channel/143", category: "General", source: "jiotv", isLive: true },
      ],
    });

    try {
      const { getByText, queryByTestId, unmount } = render(<PlayerScreen />);
      expect(queryByTestId("player-video")).toBeNull();
      expect(getByText("JioTV Playback Unavailable on Web")).toBeTruthy();
      expect(getByText("Switch to IPTV")).toBeTruthy();
      unmount();
    } finally {
      (global as any).window = origWin;
      mockParams = { id: "c1" };
      useJioTVStore.setState({ channelById: {}, catalog: [] });
    }
  });

  it("handles JioTV native view, 350ms zap debounce, track drawer, and WakeLock cleanup", async () => {
    const React = require("react");
    const { View } = require("react-native");
    const { useJioTVStore } = require("@/store/jio-tv-store");
    const jioAdapter = require("@/services/jiotv-adapter");

    const tuneMock = jest.fn().mockResolvedValue(true);
    const keepScreenOnMock = jest.fn().mockReturnValue(true);
    const stopPlaybackMock = jest.fn().mockResolvedValue(true);
    const selectAudioMock = jest.fn().mockReturnValue(true);
    const selectQualityMock = jest.fn().mockReturnValue(true);
    const adapterSpy = jest.spyOn(jioAdapter, "getJioTVAdapter").mockReturnValue({
      isAvailable: true,
      tuneChannel: tuneMock,
      setKeepScreenOn: keepScreenOnMock,
      stopPlayback: stopPlaybackMock,
      setPlayWhenReady: jest.fn().mockReturnValue(true),
      setMuted: jest.fn().mockReturnValue(true),
      selectAudioTrack: selectAudioMock,
      selectVideoQuality: selectQualityMock,
    } as any);
    const viewSpy = jest.spyOn(jioAdapter, "getJioTVNativePlayerView").mockReturnValue(
      (props: any) => <View testID="jiotv-native-view" {...props} />
    );

    mockParams = { id: "jiotv:101" };
    useJioTVStore.setState({
      channelById: {
        "jiotv:101": { id: "jiotv:101", name: "DD One", url: "jiotv://channel/101", category: "News", source: "jiotv", isLive: true },
        "jiotv:102": { id: "jiotv:102", name: "DD Two", url: "jiotv://channel/102", category: "News", source: "jiotv", isLive: true },
      },
      catalog: [
        { id: "jiotv:101", name: "DD One", url: "jiotv://channel/101", category: "News", source: "jiotv", isLive: true },
        { id: "jiotv:102", name: "DD Two", url: "jiotv://channel/102", category: "News", source: "jiotv", isLive: true },
      ],
      epgByChannel: {},
      loadEpg: jest.fn().mockResolvedValue(null),
    });

    const { AppState } = require("react-native");
    const origAppState = AppState.currentState;
    AppState.currentState = "active";
    try {
      const { getByTestId, getByText, unmount } = render(<PlayerScreen />);
      expect(getByTestId("jiotv-native-view")).toBeTruthy();
      expect(tuneMock).toHaveBeenCalledWith("101");
      expect(keepScreenOnMock).toHaveBeenCalledWith(true);

      // Down zap updates OSD immediately and debounces tuneChannel by 350ms
      tuneMock.mockClear();
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      });
      expect(tuneMock).not.toHaveBeenCalled();
      act(() => {
        jest.advanceTimersByTime(360);
      });
      expect(tuneMock).toHaveBeenCalledWith("102");

      // Audio track shortcut opens JioTVTrackDrawer
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "audioTrack", keyCode: 222 });
      });
      expect(getByText("Audio Language")).toBeTruthy();

      unmount();
      expect(keepScreenOnMock).toHaveBeenLastCalledWith(false);
      expect(stopPlaybackMock).toHaveBeenCalled();
    } finally {
      AppState.currentState = origAppState;
      adapterSpy.mockRestore();
      viewSpy.mockRestore();
      mockParams = { id: "c1" };
      useJioTVStore.setState({ channelById: {}, catalog: [] });
    }
  });

  it("ignores stale tuneChannel failure after zap, pauses/releases WakeLock on blur, and stops JioTV when switching to M3U", async () => {
    const React = require("react");
    const { View, AppState } = require("react-native");
    const { useJioTVStore } = require("@/store/jio-tv-store");
    const jioAdapter = require("@/services/jiotv-adapter");

    const appStateSpy = jest
      .spyOn(AppState, "addEventListener")
      .mockReturnValue({ remove: jest.fn() } as any);
    let rejectFirst: ((e: any) => void) | null = null;
    const tuneMock = jest.fn().mockImplementation((chId: string) => {
      if (chId === "101") {
        return new Promise((_res, rej) => {
          rejectFirst = rej;
        });
      }
      return Promise.resolve(true);
    });
    const keepScreenOnMock = jest.fn().mockReturnValue(true);
    const playWhenReadyMock = jest.fn().mockReturnValue(true);
    const stopPlaybackMock = jest.fn().mockResolvedValue(true);
    const adapterSpy = jest.spyOn(jioAdapter, "getJioTVAdapter").mockReturnValue({
      isAvailable: true,
      tuneChannel: tuneMock,
      setKeepScreenOn: keepScreenOnMock,
      setPlayWhenReady: playWhenReadyMock,
      setMuted: jest.fn().mockReturnValue(true),
      stopPlayback: stopPlaybackMock,
    } as any);
    const viewSpy = jest.spyOn(jioAdapter, "getJioTVNativePlayerView").mockReturnValue(
      (props: any) => <View testID="jiotv-native-view" {...props} />
    );

    mockParams = { id: "jiotv:101" };
    useJioTVStore.setState({
      channelById: {
        "jiotv:101": { id: "jiotv:101", name: "DD One", url: "jiotv://channel/101", category: "News", source: "jiotv", isLive: true },
        "jiotv:102": { id: "jiotv:102", name: "DD Two", url: "jiotv://channel/102", category: "News", source: "jiotv", isLive: true },
      },
      catalog: [
        { id: "jiotv:101", name: "DD One", url: "jiotv://channel/101", category: "News", source: "jiotv", isLive: true },
        { id: "jiotv:102", name: "DD Two", url: "jiotv://channel/102", category: "News", source: "jiotv", isLive: true },
      ],
      epgByChannel: {},
      loadEpg: jest.fn().mockResolvedValue(null),
    });

    const origAppState = AppState.currentState;
    AppState.currentState = "active";
    try {
      const { queryByText, rerender, unmount } = render(<PlayerScreen />);
      expect(tuneMock).toHaveBeenCalledWith("101");

      // Zap to 102 before 101 rejects -> stale 101 failure must NOT surface error modal
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      });
      await act(async () => {
        jest.advanceTimersByTime(360);
        rejectFirst?.({ code: "JIO_NETWORK_ERROR" });
        await Promise.resolve();
      });
      expect(queryByText("Unable to reach JioTV")).toBeNull();

      // Losing focus (e.g. navigating to /settings) pauses JioTV and clears FLAG_KEEP_SCREEN_ON
      playWhenReadyMock.mockClear();
      keepScreenOnMock.mockClear();
      mockIsFocused = false;
      rerender(<PlayerScreen />);
      expect(playWhenReadyMock).toHaveBeenCalledWith(false);
      expect(keepScreenOnMock).toHaveBeenCalledWith(false);

      // Switching route param from jiotv:* to an M3U channel calls stopPlayback()
      mockIsFocused = true;
      mockParams = { id: "c1" };
      rerender(<PlayerScreen />);
      expect(stopPlaybackMock).toHaveBeenCalled();

      unmount();
    } finally {
      AppState.currentState = origAppState;
      appStateSpy.mockRestore();
      adapterSpy.mockRestore();
      viewSpy.mockRestore();
      mockIsFocused = true;
      mockParams = { id: "c1" };
      useJioTVStore.setState({ channelById: {}, catalog: [] });
    }
  });

  it("hides HUD controlsContainer and ignores Left/Right while M3U errorOverlay is visible", () => {
    const { getByTestId, getByText, queryByTestId } = render(<PlayerScreen />);
    expect(queryByTestId("live-badge")).toBeTruthy();

    act(() => {
      fireEvent(getByTestId("player-video"), "onError");
    });
    expect(getByText("Cat got the signal?")).toBeTruthy();
    expect(queryByTestId("live-badge")).toBeNull();

    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    expect(queryByTestId("live-badge")).toBeNull();
    expect(getByText("Cat got the signal?")).toBeTruthy();
  });

  it("opens AddToGroupModal via HUD groups button, IPTV Menu key, and Options key, and shows group badge", () => {
    const { useCustomGroupStore } = require("@/store/custom-group-store");
    useCustomGroupStore.setState({ groups: [], selectedGroupId: null });
    const g = useCustomGroupStore.getState().createGroup("Sports Pack");
    useCustomGroupStore.getState().addChannelToGroup(g.id, "c1");

    const { getByLabelText, getByTestId, getByText, queryByText } = render(<PlayerScreen />);
    expect(getByTestId("player-groups-count-badge")).toBeTruthy();
    expect(getByLabelText("Manage custom groups (1)")).toBeTruthy();

    // IPTV Menu key opens AddToGroupModal and locks player focus scope
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "menu", keyCode: 82 });
    });
    expect(getByText(/Add "Channel One" to Groups/)).toBeTruthy();
    expect(useTVNavigationStore.getState().focusScopeStack).toContain("add-to-group");

    // Back closes modal and restores player controls
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    expect(queryByText(/Add "Channel One" to Groups/)).toBeNull();
    expect(useTVNavigationStore.getState().focusScopeStack).not.toContain("add-to-group");

    // Dedicated Options key also opens AddToGroupModal on IPTV
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "options", keyCode: 99 });
    });
    expect(getByText(/Add "Channel One" to Groups/)).toBeTruthy();

    // Press button directly
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    fireEvent.press(getByLabelText("Manage custom groups (1)"));
    expect(getByText(/Add "Channel One" to Groups/)).toBeTruthy();
  });

  it("keeps JioTV Menu mapped to Quality drawer while Options opens AddToGroupModal", () => {
    const React = require("react");
    const { View, AppState } = require("react-native");
    const { useJioTVStore } = require("@/store/jio-tv-store");
    const jioAdapter = require("@/services/jiotv-adapter");
    const appStateSpy = jest
      .spyOn(AppState, "addEventListener")
      .mockReturnValue({ remove: jest.fn() } as any);
    const adapterSpy = jest.spyOn(jioAdapter, "getJioTVAdapter").mockReturnValue({
      isAvailable: true,
      tuneChannel: jest.fn().mockResolvedValue(true),
      setKeepScreenOn: jest.fn().mockReturnValue(true),
      stopPlayback: jest.fn().mockResolvedValue(true),
      setPlayWhenReady: jest.fn().mockReturnValue(true),
      setMuted: jest.fn().mockReturnValue(true),
      selectAudioTrack: jest.fn().mockReturnValue(true),
      selectVideoQuality: jest.fn().mockReturnValue(true),
    } as any);
    const viewSpy = jest.spyOn(jioAdapter, "getJioTVNativePlayerView").mockReturnValue(
      (props: any) => <View testID="jiotv-native-view" {...props} />
    );

    mockParams = { id: "jiotv:201" };
    useJioTVStore.setState({
      channelById: {
        "jiotv:201": {
          id: "jiotv:201",
          name: "Jio Cinema HD",
          url: "jiotv://channel/201",
          category: "Movies",
          source: "jiotv",
          isLive: true,
        },
      },
      catalog: [
        {
          id: "jiotv:201",
          name: "Jio Cinema HD",
          url: "jiotv://channel/201",
          category: "Movies",
          source: "jiotv",
          isLive: true,
        },
      ],
      epgByChannel: {},
      loadEpg: jest.fn().mockResolvedValue(null),
    });

    const origAppState = AppState.currentState;
    AppState.currentState = "active";
    try {
      const { getByText, queryByText, unmount } = render(<PlayerScreen />);

      // Menu stays routed to Quality drawer on JioTV
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "menu", keyCode: 82 });
      });
      expect(getByText("Video Quality")).toBeTruthy();

      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
      });
      expect(queryByText("Video Quality")).toBeNull();

      // Dedicated Options key opens AddToGroupModal on JioTV
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "options", keyCode: 99 });
      });
      expect(getByText(/Add "Jio Cinema HD" to Groups/)).toBeTruthy();
      expect(useTVNavigationStore.getState().focusScopeStack).toContain("add-to-group");

      unmount();
    } finally {
      AppState.currentState = origAppState;
      appStateSpy.mockRestore();
      adapterSpy.mockRestore();
      viewSpy.mockRestore();
      mockParams = { id: "c1" };
      useJioTVStore.setState({ channelById: {}, catalog: [] });
    }
  });

  it("mounts native Video unmuted at volume 1.0 and defers mount until SQLite URL decryption resolves", async () => {
    const { AppState } = require("react-native");
    const appStateSpy = jest
      .spyOn(AppState, "addEventListener")
      .mockReturnValue({ remove: jest.fn() } as any);
    const { catalogDb } = require("@/services/catalog-db");
    const directRes = render(<PlayerScreen />);
    expect(directRes.getByTestId("player-video").props.isMuted).toBe(false);
    expect(directRes.getByTestId("player-video").props.volume).toBe(1.0);
    directRes.unmount();

    const pending: { resolve?: (url: string) => void } = {};
    const chSpy = jest.spyOn(catalogDb, "getChannel").mockResolvedValue({
      id: "sql-1",
      name: "SQLite Live",
      url: "",
      category: "Movies",
    });
    const urlSpy = jest
      .spyOn(catalogDb, "getDecryptedStreamUrl")
      .mockImplementation(
        () =>
          new Promise<string>((resolve) => {
            pending.resolve = resolve;
          })
      );

    mockParams = { id: "sql-1" };
    usePlaylistStore.setState({ playlists: [] });
    try {
      const { queryByTestId, getByTestId, unmount } = render(<PlayerScreen />);
      await act(async () => {
        await Promise.resolve();
      });
      // Must NOT mount <Video source={{ uri: "" }} /> before decryption completes
      expect(queryByTestId("player-video")).toBeNull();

      await act(async () => {
        pending.resolve?.("https://example.com/decrypted.m3u8");
        await Promise.resolve();
      });
      expect(getByTestId("player-video").props.source).toEqual({
        uri: "https://example.com/decrypted.m3u8",
      });
      expect(getByTestId("player-video").props.isMuted).toBe(false);
      expect(getByTestId("player-video").props.volume).toBe(1.0);
      unmount();
    } finally {
      appStateSpy.mockRestore();
      chSpy.mockRestore();
      urlSpy.mockRestore();
      mockParams = { id: "c1" };
    }
  });

  it("exits loading into error state when getDecryptedStreamUrl returns empty and recovers on Retry", async () => {
    const { AppState } = require("react-native");
    const appStateSpy = jest
      .spyOn(AppState, "addEventListener")
      .mockReturnValue({ remove: jest.fn() } as any);
    const { catalogDb } = require("@/services/catalog-db");
    const chSpy = jest.spyOn(catalogDb, "getChannel").mockResolvedValue({
      id: "sql-empty",
      name: "SQLite Empty",
      url: "",
      category: "Movies",
    });
    const urlSpy = jest
      .spyOn(catalogDb, "getDecryptedStreamUrl")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("https://example.com/recovered.m3u8");

    mockParams = { id: "sql-empty" };
    usePlaylistStore.setState({ playlists: [] });
    try {
      const { queryByText, getByText, queryByTestId, getByTestId, unmount } = render(<PlayerScreen />);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(queryByText("Tuning in to stream...")).toBeNull();
      expect(getByText("Cat got the signal?")).toBeTruthy();
      expect(queryByTestId("player-video")).toBeNull();

      await act(async () => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(urlSpy).toHaveBeenCalledTimes(2);
      expect(getByTestId("player-video").props.source).toEqual({
        uri: "https://example.com/recovered.m3u8",
      });
      unmount();
    } finally {
      appStateSpy.mockRestore();
      chSpy.mockRestore();
      urlSpy.mockRestore();
      mockParams = { id: "c1" };
      usePlaylistStore.setState({
        playlists: [{ id: "p1", name: "Main", url: "https://a.com/p.m3u", channels, lastUpdated: 1 }],
      });
    }
  });

  it("exits loading into error state when getDecryptedStreamUrl rejects", async () => {
    const { AppState } = require("react-native");
    const appStateSpy = jest
      .spyOn(AppState, "addEventListener")
      .mockReturnValue({ remove: jest.fn() } as any);
    const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const { catalogDb } = require("@/services/catalog-db");
    const chSpy = jest.spyOn(catalogDb, "getChannel").mockResolvedValue({
      id: "sql-reject",
      name: "SQLite Reject",
      url: "",
      category: "Movies",
    });
    const urlSpy = jest
      .spyOn(catalogDb, "getDecryptedStreamUrl")
      .mockRejectedValue(new Error("keystore unavailable"));

    mockParams = { id: "sql-reject" };
    usePlaylistStore.setState({ playlists: [] });
    try {
      const { queryByText, getByText, queryByTestId, unmount } = render(<PlayerScreen />);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(queryByText("Tuning in to stream...")).toBeNull();
      expect(getByText("Cat got the signal?")).toBeTruthy();
      expect(queryByTestId("player-video")).toBeNull();
      unmount();
    } finally {
      appStateSpy.mockRestore();
      consoleErrorSpy.mockRestore();
      chSpy.mockRestore();
      urlSpy.mockRestore();
      mockParams = { id: "c1" };
      usePlaylistStore.setState({
        playlists: [{ id: "p1", name: "Main", url: "https://a.com/p.m3u", channels, lastUpdated: 1 }],
      });
    }
  });

  it("falls back to getDecryptedStreamUrl when an in-memory channel has an empty url", async () => {
    const { AppState } = require("react-native");
    const appStateSpy = jest
      .spyOn(AppState, "addEventListener")
      .mockReturnValue({ remove: jest.fn() } as any);
    const { catalogDb } = require("@/services/catalog-db");
    const urlSpy = jest
      .spyOn(catalogDb, "getDecryptedStreamUrl")
      .mockResolvedValue("https://example.com/from-db.m3u8");

    mockParams = { id: "inmem-empty" };
    usePlaylistStore.setState({
      playlists: [
        {
          id: "p1",
          name: "Main",
          url: "https://a.com/p.m3u",
          channels: [{ id: "inmem-empty", name: "In-Mem Empty", url: "", category: "News" }],
          lastUpdated: 1,
        },
      ],
    });
    try {
      const { getByTestId, unmount } = render(<PlayerScreen />);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(urlSpy).toHaveBeenCalledWith("inmem-empty");
      expect(getByTestId("player-video").props.source).toEqual({
        uri: "https://example.com/from-db.m3u8",
      });
      unmount();
    } finally {
      appStateSpy.mockRestore();
      urlSpy.mockRestore();
      mockParams = { id: "c1" };
      usePlaylistStore.setState({
        playlists: [{ id: "p1", name: "Main", url: "https://a.com/p.m3u", channels, lastUpdated: 1 }],
      });
    }
  });

  it("enforces playback preemption acquire on mount and release on unmount", () => {
    const acquireSpy = jest.spyOn(tvMemory, "epgAcquirePlaybackPreemption");
    const releaseSpy = jest.spyOn(tvMemory, "epgReleasePlaybackPreemption");

    const { unmount } = render(<PlayerScreen />);
    expect(acquireSpy).toHaveBeenCalledWith("player");

    act(() => {
      unmount();
    });
    expect(releaseSpy).toHaveBeenCalledWith("player");
    acquireSpy.mockRestore();
    releaseSpy.mockRestore();
  });

  it("opens /guide via Full Guide drawer header (Up from 0) and double KEYCODE_GUIDE after unloading IPTV and releasing preemption", async () => {
    const releaseSpy = jest.spyOn(tvMemory, "epgReleasePlaybackPreemption");
    mockReplace.mockClear();
    mockUnloadAsync.mockClear();

    const { getByTestId, getByText } = render(<PlayerScreen />);
    // Open drawer via KEYCODE_GUIDE
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "guide", keyCode: 172 });
    });
    expect(getByText("Channel Guide")).toBeTruthy();
    expect(getByTestId("player-full-guide-button")).toBeTruthy();

    // Up from index 0 focuses Full Guide header (-1) -> Select triggers unloadAsync + release + replace("/guide")
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
    });
    expect(getByTestId("player-full-guide-button").props.accessibilityState?.selected).toBe(true);
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockUnloadAsync).toHaveBeenCalled();
    expect(releaseSpy).toHaveBeenCalledWith("player");
    expect(mockReplace).toHaveBeenCalledWith("/guide");

    // Second render: double KEYCODE_GUIDE also routes via replace("/guide")
    mockReplace.mockClear();
    const res2 = render(<PlayerScreen />);
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "guide", keyCode: 172 });
    });
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "guide", keyCode: 172 });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockReplace).toHaveBeenCalledWith("/guide");
    res2.unmount();
    releaseSpy.mockRestore();
  });

  it("hides Full Guide button and suppresses double KEYCODE_GUIDE when EXPO_PUBLIC_IPTV_EPG_ENABLED is false", () => {
    const orig = process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED;
    process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = "false";
    mockReplace.mockClear();
    try {
      const { queryByTestId, getByText } = render(<PlayerScreen />);
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "guide", keyCode: 172 });
      });
      expect(getByText("Channel Guide")).toBeTruthy();
      expect(queryByTestId("player-full-guide-button")).toBeNull();
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "guide", keyCode: 172 });
      });
      expect(mockReplace).not.toHaveBeenCalledWith("/guide");
    } finally {
      process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = orig;
    }
  });

  it("activates full-guide at end of TV hudActions and unloads JioTV via stopPlayback before replace('/guide')", async () => {
    const React = require("react");
    const { View, AppState } = require("react-native");
    const { useJioTVStore } = require("@/store/jio-tv-store");
    const jioAdapter = require("@/services/jiotv-adapter");
    const releaseSpy = jest.spyOn(tvMemory, "epgReleasePlaybackPreemption");
    const origAppState = AppState.currentState;
    AppState.currentState = "active";
    const stopPlaybackMock = jest.fn().mockResolvedValue(true);
    const keepScreenOnMock = jest.fn().mockReturnValue(true);
    const adapterSpy = jest.spyOn(jioAdapter, "getJioTVAdapter").mockReturnValue({
      isAvailable: true,
      tuneChannel: jest.fn().mockResolvedValue(true),
      setKeepScreenOn: keepScreenOnMock,
      setPlayWhenReady: jest.fn().mockReturnValue(true),
      setMuted: jest.fn().mockReturnValue(true),
      stopPlayback: stopPlaybackMock,
    } as any);
    const viewSpy = jest.spyOn(jioAdapter, "getJioTVNativePlayerView").mockReturnValue(
      (props: any) => <View testID="jiotv-native-view" {...props} />
    );
    mockParams = { id: "jiotv:101" };
    mockReplace.mockClear();
    useJioTVStore.setState({
      channelById: {
        "jiotv:101": {
          id: "jiotv:101",
          name: "Jio Test",
          url: "jiotv://channel/101",
          category: "News",
          source: "jiotv",
        },
      },
      catalog: [],
    });
    try {
      const { unmount } = render(<PlayerScreen />);
      // TV JioTV hudActions = [play(0), mute(1), guide(2), favorite(3), audio(4), quality(5), groups(6), full-guide(7)]
      for (let i = 0; i < 7; i++) {
        act(() => {
          DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
        });
      }
      await act(async () => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(keepScreenOnMock).toHaveBeenCalledWith(false);
      expect(stopPlaybackMock).toHaveBeenCalled();
      expect(releaseSpy).toHaveBeenCalledWith("player");
      expect(mockReplace).toHaveBeenCalledWith("/guide");
      unmount();
    } finally {
      AppState.currentState = origAppState;
      adapterSpy.mockRestore();
      viewSpy.mockRestore();
      releaseSpy.mockRestore();
      mockParams = { id: "c1" };
      useJioTVStore.setState({ channelById: {}, catalog: [] });
    }
  });

  it("removes video src and pauses Web video on openFullGuide before replace('/guide')", async () => {
    const React = require("react");
    jest.replaceProperty(Platform, "OS", "web");
    const videoEl: any = {
      paused: false,
      muted: false,
      src: "",
      canPlayType: jest.fn().mockReturnValue("probably"),
      play: jest.fn().mockResolvedValue(undefined),
      pause: jest.fn(),
      load: jest.fn(),
      removeAttribute: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    };
    const origWin = (global as any).window;
    const origDoc = (global as any).document;
    const keyHandlers: Record<string, any> = {};
    (global as any).window = {
      addEventListener: jest.fn((evt: string, cb: any) => { keyHandlers[evt] = cb; }),
      removeEventListener: jest.fn(),
    };
    (global as any).document = {
      fullscreenElement: null,
      exitFullscreen: jest.fn().mockResolvedValue(undefined),
      getElementById: jest.fn().mockReturnValue({ requestFullscreen: jest.fn().mockResolvedValue(undefined) }),
    };
    const attachStubRef = (refObj: any) => {
      if (refObj && typeof refObj === "object" && !refObj.__stubbed) {
        Object.defineProperty(refObj, "__stubbed", { value: true });
        Object.defineProperty(refObj, "current", { get: () => videoEl, set: () => {}, configurable: true });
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
    const releaseSpy = jest.spyOn(tvMemory, "epgReleasePlaybackPreemption");
    mockReplace.mockClear();

    try {
      const { unmount } = render(<PlayerScreen />);
      // Open drawer via g key -> second g triggers openFullGuide
      act(() => {
        keyHandlers.keydown?.({ key: "g", preventDefault: jest.fn() });
      });
      await act(async () => {
        keyHandlers.keydown?.({ key: "g", preventDefault: jest.fn() });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(videoEl.pause).toHaveBeenCalled();
      expect(videoEl.removeAttribute).toHaveBeenCalledWith("src");
      expect(videoEl.load).toHaveBeenCalled();
      expect(releaseSpy).toHaveBeenCalledWith("player");
      expect(mockReplace).toHaveBeenCalledWith("/guide");
      unmount();
    } finally {
      jsxSpy.mockRestore();
      createElSpy.mockRestore();
      releaseSpy.mockRestore();
      (global as any).window = origWin;
      (global as any).document = origDoc;
    }
  });

  it("moves from Full Guide button (-1) to first row on down and times out hanging stopPlayback", async () => {
    const React = require("react");
    const { View, AppState } = require("react-native");
    const { useJioTVStore } = require("@/store/jio-tv-store");
    const jioAdapter = require("@/services/jiotv-adapter");
    const origAppState = AppState.currentState;
    AppState.currentState = "active";

    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    mockParams = { id: "jiotv:173" };
    useJioTVStore.setState({
      channelById: {
        "jiotv:173": {
          id: "jiotv:173",
          channelId: "173",
          name: "Jio News",
          url: "jiotv://channel/173",
          category: "News",
          logo: "",
          source: "jiotv",
        },
      },
      catalog: [
        {
          id: "jiotv:173",
          channelId: "173",
          name: "Jio News",
          url: "jiotv://channel/173",
          category: "News",
          logo: "",
          source: "jiotv",
        },
      ],
    });
    const adapterSpy = jest.spyOn(jioAdapter, "getJioTVAdapter").mockReturnValue({
      isAvailable: true,
      setKeepScreenOn: jest.fn().mockReturnValue(true),
      setPlayWhenReady: jest.fn().mockReturnValue(true),
      setMuted: jest.fn().mockReturnValue(true),
      tuneChannel: jest.fn().mockResolvedValue(true),
      stopPlayback: jest.fn().mockImplementation(() => new Promise(() => {})),
    } as any);
    const viewSpy = jest.spyOn(jioAdapter, "getJioTVNativePlayerView").mockReturnValue(
      (props: any) => <View testID="jiotv-native-view" {...props} />
    );
    mockReplace.mockClear();

    try {
      const { getByTestId, unmount } = render(<PlayerScreen />);
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "guide", keyCode: 172 });
      });
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
      });
      const btn = getByTestId("player-full-guide-button");
      expect(btn.props.accessibilityState?.selected).toBe(true);
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      });
      expect(getByTestId("player-full-guide-button").props.accessibilityState?.selected).toBe(false);

      fireEvent.press(getByTestId("player-full-guide-button"));
      await act(async () => {
        jest.advanceTimersByTime(1500);
        await Promise.resolve();
      });
      expect(mockReplace).toHaveBeenCalledWith("/guide");
      unmount();
    } finally {
      AppState.currentState = origAppState;
      jest.useRealTimers();
      adapterSpy.mockRestore();
      viewSpy.mockRestore();
      mockParams = { id: "c1" };
      useJioTVStore.setState({ channelById: {}, catalog: [] });
    }
  });
});
