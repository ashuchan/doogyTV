import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, act } from "@testing-library/react-native";
import ChannelsScreen from "../(tabs)/channels";
import { usePlaylistStore } from "@/store/playlist-store";
import { useCustomGroupStore } from "@/store/custom-group-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import * as tvUtils from "@/utils/tv-utils";

const mockPush = jest.fn();
const mockReplace = jest.fn();

jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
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

  it("should NOT switch preview Video before 600ms debounce during Column 0 Up/Down navigation", () => {
    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ activeZone: "content", sidebarIndex: 0, focusScopeStack: [] });
    useCustomGroupStore.setState({ groups: [], selectedGroupId: null });

    const { getByTestId } = render(<ChannelsScreen />);
    // Initial preview is Alpha News (All Channels[0])
    expect(getByTestId("preview-video").props.source).toEqual({
      uri: "http://example.com/1.m3u8",
    });

    // Move Down twice in Column 0: All Channels -> News -> Sports (Beta Sports)
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });

    // At 300ms (before 600ms debounce), preview <Video source> must NOT have changed yet
    act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(getByTestId("preview-video").props.source).toEqual({
      uri: "http://example.com/1.m3u8",
    });

    // After full 600ms debounce elapses, preview updates to Beta Sports
    act(() => {
      jest.advanceTimersByTime(350);
    });
    expect(getByTestId("preview-video").props.source).toEqual({
      uri: "http://example.com/2.m3u8",
    });

    // Up goes back to News — verify preview does NOT switch at 300ms, only after 600ms
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
    });
    act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(getByTestId("preview-video").props.source).toEqual({
      uri: "http://example.com/2.m3u8",
    });
    act(() => {
      jest.advanceTimersByTime(350);
    });
    expect(getByTestId("preview-video").props.source).toEqual({
      uri: "http://example.com/1.m3u8",
    });

    jest.useRealTimers();
  });

  it("should render loading state and handle Column 1 Up/Down/Left/Back and custom groups", () => {
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ activeZone: "content", sidebarIndex: 0, focusScopeStack: [] });

    usePlaylistStore.setState({ playlists: [], loading: true, error: null });
    const { getByText, unmount } = render(<ChannelsScreen />);
    expect(getByText("Loading Playlist Channels...")).toBeTruthy();
    unmount();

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
    usePlaylistStore.setState({ playlists: [], loading: false, error: null });
    const empty = render(<ChannelsScreen />);
    expect(empty.getByText("No channel focused")).toBeTruthy();
  });

  it("should handle web preview video mount and pause when unfocused", () => {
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

    const { unmount } = render(<ChannelsScreen />);
    expect(playMock).toHaveBeenCalled();
    unmount();
    expect(pauseMock).toHaveBeenCalled();
    jsxSpy.mockRestore();
    createElSpy.mockRestore();
    (global as any).window = origWin;
  });

  it("should handle Column 1 Up/Down navigation and web HLS.js preview", () => {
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

    const { unmount } = render(<ChannelsScreen />);
    expect(mockHls.loadSource).toHaveBeenCalled();

    // Right to Column 1 -> Down -> Up -> Left back to Column 0
    act(() => { keyHandlers.keydown?.({ key: "ArrowRight", preventDefault: jest.fn() }); });
    act(() => { keyHandlers.keydown?.({ key: "ArrowDown", preventDefault: jest.fn() }); });
    act(() => { keyHandlers.keydown?.({ key: "ArrowUp", preventDefault: jest.fn() }); });
    act(() => { keyHandlers.keydown?.({ key: "ArrowLeft", preventDefault: jest.fn() }); });

    unmount();
    expect(mockHls.destroy).toHaveBeenCalled();
    jsxSpy.mockRestore();
    createElSpy.mockRestore();
    (global as any).window = origWin;
    jest.dontMock("hls.js");
  });

  it("splits semicolon-delimited categories into distinct sorted entries and filters under each tag", () => {
    const { fireEvent } = require("@testing-library/react-native");
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ activeZone: "content", sidebarIndex: 1, focusScopeStack: [] });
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
    useTVNavigationStore.setState({ activeZone: "content", sidebarIndex: 1, focusScopeStack: [] });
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
    useTVNavigationStore.setState({ activeZone: "content", sidebarIndex: 1, focusScopeStack: [] });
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
});
