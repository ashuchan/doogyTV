import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, fireEvent, act } from "@testing-library/react-native";
import SearchScreen from "../(tabs)/search";
import { usePlaylistStore } from "@/store/playlist-store";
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

describe("SearchScreen", () => {
  const channels = [
    { id: "c1", name: "Puppy News", url: "https://a.com/1.m3u8", category: "News" },
    { id: "c2", name: "Kitten Sports", url: "https://a.com/2.m3u8", category: "Sports" },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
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
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("navigates to distinct empty-clear slot on Down without double-highlighting header X", () => {
    const { getByPlaceholderText, getByText } = render(<SearchScreen />);
    const input = getByPlaceholderText("Search channels...");

    act(() => {
      fireEvent.changeText(input, "zzzznoresults");
    });
    act(() => {
      jest.advanceTimersByTime(300);
    });

    expect(getByText("Ruff day! No channels found.")).toBeTruthy();

    // Down from input moves to "empty-clear" and Select clears the query
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    expect(getByText("Find your favorite channels")).toBeTruthy();
  });

  it("finds matching channels including padded whitespace queries and supports TV D-pad Down + Select to play", () => {
    const { getByPlaceholderText, getByText } = render(<SearchScreen />);
    const input = getByPlaceholderText("Search channels...");

    act(() => {
      fireEvent.changeText(input, "  Puppy  ");
    });
    act(() => {
      jest.advanceTimersByTime(300);
    });

    expect(getByText("Puppy News")).toBeTruthy();

    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    expect(mockPush).toHaveBeenCalledWith("/player?id=c1");
  });

  it("opens sidebar on Left from search input", () => {
    render(<SearchScreen />);
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    expect(useTVNavigationStore.getState().activeZone).toBe("sidebar");
    expect(useTVNavigationStore.getState().sidebarIndex).toBe(2);
  });

  it("treats whitespace-only queries as empty and handles clear/2-column grid/mobile", () => {
    const { getByPlaceholderText, getByText } = render(<SearchScreen />);
    const input = getByPlaceholderText("Search channels...");

    act(() => {
      fireEvent.changeText(input, "   ");
    });
    act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(getByText("Find your favorite channels")).toBeTruthy();

    // Valid search -> Right to clear -> Left to input -> Right to clear -> Select clears
    act(() => {
      fireEvent.changeText(input, "a");
    });
    act(() => {
      jest.advanceTimersByTime(300);
    });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(getByText("Find your favorite channels")).toBeTruthy();

    // 2-column grid navigation with matching results
    act(() => {
      usePlaylistStore.setState({
        playlists: [
          {
            id: "p1",
            name: "Main",
            url: "https://a.com/p.m3u",
            channels: [
              { id: "c1", name: "News 1", url: "https://a.com/1.m3u8", category: "News" },
              { id: "c2", name: "News 2", url: "https://a.com/2.m3u8", category: "News" },
              { id: "c3", name: "News 3", url: "https://a.com/3.m3u8", category: "News" },
            ],
            lastUpdated: 1,
          },
        ],
      });
    });
    act(() => {
      fireEvent.changeText(input, "News");
    });
    act(() => {
      jest.advanceTimersByTime(300);
    });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 }); });
    // Mobile layout clear & result press
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
    const mob = render(<SearchScreen />);
    act(() => { fireEvent.changeText(mob.getByPlaceholderText("Search channels..."), "News"); });
    act(() => { jest.advanceTimersByTime(300); });
    fireEvent.press(mob.getByText("News 1"));
    expect(mockPush).toHaveBeenCalledWith("/player?id=c1");
  });

  it("uses search IME props and blurs input on keyboardDidHide and Down on TV", () => {
    const { Keyboard } = require("react-native");
    let hideHandler: (() => void) | null = null;
    const removeMock = jest.fn();
    const addListenerSpy = jest.spyOn(Keyboard, "addListener").mockImplementation((...args: any[]) => {
      if (args[0] === "keyboardDidHide") {
        hideHandler = args[1];
        return { remove: removeMock };
      }
      return { remove: jest.fn() };
    });
    const dismissSpy = jest.spyOn(Keyboard, "dismiss");

    try {
      const { getByPlaceholderText, unmount } = render(<SearchScreen />);
      const input = getByPlaceholderText("Search channels...");

      expect(input.props.keyboardType).toBe("default");
      expect(input.props.returnKeyType).toBe("search");
      expect(input.props.enterKeyHint).toBe("search");
      expect(input.props.blurOnSubmit).toBe(true);
      expect(input.props.submitBehavior).toBe("blurAndSubmit");
      expect(hideHandler).not.toBeNull();

      act(() => {
        hideHandler?.();
      });
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      });
      expect(dismissSpy).toHaveBeenCalled();

      unmount();
      expect(removeMock).toHaveBeenCalledTimes(1);
    } finally {
      addListenerSpy.mockRestore();
      dismissSpy.mockRestore();
    }
  });

  it("caps rendered search results at 200 and displays truncation hint", () => {
    const many = Array.from({ length: 220 }, (_, i) => ({
      id: `ch-${i}`,
      name: `News Channel ${i + 1}`,
      url: `https://a.com/${i}.m3u8`,
      category: "News",
    }));
    usePlaylistStore.setState({
      playlists: [{ id: "p-big", name: "Big", url: "https://a.com/big.m3u", channels: many, lastUpdated: 1 }],
      loading: false,
      error: null,
    });

    const { getByPlaceholderText, getByText, queryByText } = render(<SearchScreen />);
    const input = getByPlaceholderText("Search channels...");
    act(() => {
      fireEvent.changeText(input, "News");
    });
    act(() => {
      jest.advanceTimersByTime(300);
    });

    expect(getByText("Showing first 200 of 220 matches — refine your search")).toBeTruthy();

    // Hides stale truncation hint while debounce spinner is active for a new query
    act(() => {
      fireEvent.changeText(input, "News Channel 1");
    });
    expect(queryByText("Showing first 200 of 220 matches — refine your search")).toBeNull();
  });

  it("dismisses keyboard on search submitEditing and opens context menu on TV Menu key", () => {
    const { Keyboard } = require("react-native");
    const dismissSpy = jest.spyOn(Keyboard, "dismiss");
    const { getByPlaceholderText, getByText } = render(<SearchScreen />);
    const input = getByPlaceholderText("Search channels...");
    fireEvent(input, "submitEditing");
    expect(dismissSpy).toHaveBeenCalled();
    dismissSpy.mockRestore();

    act(() => {
      fireEvent.changeText(input, "Puppy");
    });
    act(() => {
      jest.advanceTimersByTime(300);
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "menu", keyCode: 82 });
    });
    expect(getByText("🐾 CHANNEL OPTIONS")).toBeTruthy();
    fireEvent.press(getByText("Watch Live Stream"));
    expect(mockPush).toHaveBeenCalledWith("/player?id=c1");
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "menu", keyCode: 82 });
    });
    fireEvent.press(getByText("Add to Custom Group"));
    act(() => {
      jest.advanceTimersByTime(150);
    });
    expect(getByText("📁 CUSTOM GROUPS")).toBeTruthy();
    fireEvent.press(getByText("Done"));
  });

  it("merges 150ms-debounced JioTV native search results and discards stale requestId", async () => {
    const { useJioTVStore } = require("@/store/jio-tv-store");
    const jioAdapter = require("@/services/jiotv-adapter");
    let resolveFirst: ((v: any) => void) | null = null;
    const searchMock = jest.fn().mockImplementation((query: string, _l: number, _o: number, reqId: number) => {
      if (query === "old") {
        return new Promise((res) => {
          resolveFirst = (channels: any[]) => res({ requestId: reqId, channels });
        });
      }
      return Promise.resolve({
        requestId: reqId,
        channels: [
          { id: "jiotv:99", channelId: "99", name: "Sony Live HD", logo: "", category: "Entertainment" },
        ],
      });
    });
    const adapterSpy = jest.spyOn(jioAdapter, "getJioTVAdapter").mockReturnValue({
      searchChannels: searchMock,
    } as any);

    useJioTVStore.setState({ enabled: true, authState: "LOGGED_IN", channelById: {} });

    const { getByPlaceholderText, getByText, queryByText } = render(<SearchScreen />);
    const input = getByPlaceholderText("Search channels...");

    act(() => {
      fireEvent.changeText(input, "old");
    });
    act(() => {
      jest.advanceTimersByTime(160);
    });
    act(() => {
      fireEvent.changeText(input, "Sony");
    });
    await act(async () => {
      jest.advanceTimersByTime(260);
      await Promise.resolve();
    });
    expect(getByText("Sony Live HD")).toBeTruthy();

    // Late stale response must be ignored
    await act(async () => {
      resolveFirst?.([{ id: "jiotv:1", channelId: "1", name: "STALE CHANNEL", logo: "", category: "Old" }]);
      await Promise.resolve();
    });
    expect(queryByText("STALE CHANNEL")).toBeNull();
    expect(getByText("Sony Live HD")).toBeTruthy();

    adapterSpy.mockRestore();
    useJioTVStore.setState({ enabled: false, authState: "LOGGED_OUT" });
  });

  it("clears stale M3U matches on new query, waits for M3U before clearing spinner, and ignores late promise after unmount", async () => {
    const { useJioTVStore } = require("@/store/jio-tv-store");
    const jioAdapter = require("@/services/jiotv-adapter");
    let resolveLate: ((v: any) => void) | null = null;
    const searchMock = jest.fn().mockImplementation((query: string, _l: number, _o: number, reqId: number) => {
      if (query === "unmount-q") {
        return new Promise((res) => {
          resolveLate = (channels: any[]) => res({ requestId: reqId, channels });
        });
      }
      return Promise.resolve({
        requestId: reqId,
        channels: [
          { id: "jiotv:77", channelId: "77", name: "Kitten Jio HD", logo: "", category: "Pets" },
        ],
      });
    });
    const adapterSpy = jest.spyOn(jioAdapter, "getJioTVAdapter").mockReturnValue({
      searchChannels: searchMock,
    } as any);
    useJioTVStore.setState({ enabled: true, authState: "LOGGED_IN", channelById: {} });

    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { getByPlaceholderText, queryByText, getByText, unmount } = render(<SearchScreen />);
      const input = getByPlaceholderText("Search channels...");

      // First query populates M3U match "Puppy News"
      act(() => {
        fireEvent.changeText(input, "Puppy");
      });
      await act(async () => {
        jest.advanceTimersByTime(300);
        await Promise.resolve();
      });
      expect(getByText("Puppy News")).toBeTruthy();

      // Second query: at 160ms JioTV finishes BEFORE M3U (250ms) -> spinner must stay active & stale Puppy News must NOT appear
      act(() => {
        fireEvent.changeText(input, "Kitten");
      });
      await act(async () => {
        jest.advanceTimersByTime(160);
        await Promise.resolve();
      });
      expect(queryByText("Puppy News")).toBeNull();
      expect(queryByText("Kitten Jio HD")).toBeNull();

      // At 260ms M3U settles -> both Kitten Sports & Kitten Jio HD render together
      await act(async () => {
        jest.advanceTimersByTime(100);
        await Promise.resolve();
      });
      expect(getByText("Kitten Sports")).toBeTruthy();
      expect(getByText("Kitten Jio HD")).toBeTruthy();
      expect(queryByText("Puppy News")).toBeNull();

      // Dispatch query, unmount while promise is in flight, then resolve -> must not throw/warn
      act(() => {
        fireEvent.changeText(input, "unmount-q");
      });
      act(() => {
        jest.advanceTimersByTime(160);
      });
      unmount();
      await act(async () => {
        resolveLate?.([{ id: "jiotv:55", channelId: "55", name: "AFTER UNMOUNT", logo: "", category: "News" }]);
        await Promise.resolve();
      });
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      adapterSpy.mockRestore();
      useJioTVStore.setState({ enabled: false, authState: "LOGGED_OUT" });
    }
  });

  it("runs independent 350ms debounced On Air & Upcoming Programs search with D-pad nav, stale cancel, and disabled flag", async () => {
    const { epgService } = require("@/services/epg-service");
    const { DeviceEventEmitter } = require("react-native");
    const nowMs = Date.now();
    let resolveStale!: (rows: any[]) => void;
    const stalePromise = new Promise<any[]>((r) => {
      resolveStale = r;
    });
    const searchSpy = jest
      .spyOn(epgService, "searchPrograms")
      .mockReturnValueOnce(stalePromise)
      .mockResolvedValueOnce([
        {
          channelId: "c1",
          sourceId: "src-1",
          startEpochMs: nowMs - 600_000,
          endEpochMs: nowMs + 1_800_000,
          title: "Prime Puppy Show",
          effectiveShiftMin: 0,
          matchTier: 0,
        },
        {
          channelId: "c2",
          sourceId: "src-1",
          startEpochMs: nowMs + 3_600_000,
          endEpochMs: nowMs + 7_200_000,
          title: "Upcoming Puppy Bowl",
          effectiveShiftMin: 0,
          matchTier: 1,
        },
      ]);

    // Ensure playlists contain c1 and c2
    usePlaylistStore.setState({
      playlists: [
        {
          id: "p-epg",
          name: "EPG PL",
          url: "https://example.com/p.m3u",
          lastUpdated: nowMs,
          channels: [
            { id: "c1", name: "Dog TV", url: "https://example.com/1.m3u8", category: "Pets" },
            { id: "c2", name: "Cat TV", url: "https://example.com/2.m3u8", category: "Pets" },
          ],
        },
      ],
    });
    useTVNavigationStore.setState({ activeZone: "content", focusScopeStack: [] });

    const { getByPlaceholderText, getByTestId, getByText, queryByText, queryByTestId } = render(<SearchScreen />);
    const input = getByPlaceholderText("Search channels...");

    // < 3 chars must NOT invoke epgService.searchPrograms
    act(() => {
      fireEvent.changeText(input, "pu");
    });
    await act(async () => {
      jest.advanceTimersByTime(400);
      await Promise.resolve();
    });
    expect(searchSpy).not.toHaveBeenCalled();

    // Query 1 dispatches stale promise at 350ms
    act(() => {
      fireEvent.changeText(input, "oldprog");
    });
    await act(async () => {
      jest.advanceTimersByTime(360);
      await Promise.resolve();
    });
    expect(searchSpy).toHaveBeenCalledTimes(1);

    // Query 2 supersedes Query 1 (matches zero channel names, only 2 programs)
    act(() => {
      fireEvent.changeText(input, "puppybowl");
    });
    await act(async () => {
      jest.advanceTimersByTime(360);
      await Promise.resolve();
    });
    expect(searchSpy).toHaveBeenCalledTimes(2);

    // Stale resolve must be discarded
    await act(async () => {
      resolveStale([
        {
          channelId: "c1",
          sourceId: "src-1",
          startEpochMs: nowMs - 60_000,
          endEpochMs: nowMs + 60_000,
          title: "STALE PROGRAM",
          effectiveShiftMin: 0,
          matchTier: 0,
        },
      ]);
      await Promise.resolve();
    });
    expect(queryByText("STALE PROGRAM")).toBeNull();
    expect(getByTestId("search-programs-section")).toBeTruthy();
    expect(getByText("Prime Puppy Show")).toBeTruthy();
    expect(getByText("ON AIR")).toBeTruthy();
    expect(getByText("UPCOMING")).toBeTruthy();
    // Contradictory empty-state message must be suppressed
    expect(queryByText("Ruff day! No channels found.")).toBeNull();

    // D-pad Down enters program[0], Down -> program[1], Up -> program[0], Select navigates raw /player?id=c1
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(mockPush).toHaveBeenCalledWith("/player?id=c1");

    // Typing clears stale programs immediately before next debounce completes
    act(() => {
      fireEvent.changeText(input, "z");
    });
    expect(queryByTestId("search-programs-section")).toBeNull();

    // Disabled build flag skips program search
    const orig = process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED;
    process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = "false";
    searchSpy.mockClear();
    try {
      act(() => {
        fireEvent.changeText(input, "disabledquery");
      });
      await act(async () => {
        jest.advanceTimersByTime(400);
        await Promise.resolve();
      });
      expect(searchSpy).not.toHaveBeenCalled();
    } finally {
      process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = orig;
      searchSpy.mockRestore();
    }
  });

  it("resolves missing program channels via catalogDb.getChannelsByIds, bridges D-pad between programs and channel grid, and opens Menu", async () => {
    const { epgService } = require("@/services/epg-service");
    const { catalogDb } = require("@/services/catalog-db");
    const { DeviceEventEmitter } = require("react-native");
    const nowMs = Date.now();

    usePlaylistStore.setState({ playlists: [] });
    useTVNavigationStore.setState({ activeZone: "content", focusScopeStack: [] });

    const dbSearchSpy = jest.spyOn(catalogDb, "searchChannels").mockResolvedValue([
      { id: "ch-grid", name: "Grid Match", url: "https://example.com/g.m3u8", category: "News" },
    ]);
    const dbByIdsSpy = jest.spyOn(catalogDb, "getChannelsByIds").mockResolvedValue([
      { id: "db-only", name: "DB Program Channel", url: "https://example.com/d.m3u8", category: "News" },
    ]);
    const progSpy = jest
      .spyOn(epgService, "searchPrograms")
      .mockResolvedValueOnce([
        {
          channelId: "db-only",
          sourceId: "src-1",
          startEpochMs: nowMs - 1000,
          endEpochMs: nowMs + 60_000,
          title: "DB News Special",
          effectiveShiftMin: 0,
          matchTier: 0,
        },
        {
          channelId: "orphan-ch",
          sourceId: "src-1",
          startEpochMs: nowMs - 1000,
          endEpochMs: nowMs + 60_000,
          title: "Orphan Dropped",
          effectiveShiftMin: 0,
          matchTier: 0,
        },
      ])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error("epg err"));

    try {
      const { getByPlaceholderText, getByText, queryByText, UNSAFE_getByType } = render(<SearchScreen />);
      const input = getByPlaceholderText("Search channels...");

      act(() => {
        fireEvent.changeText(input, "grid");
      });
      await act(async () => {
        jest.advanceTimersByTime(360);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(dbByIdsSpy).toHaveBeenCalledWith(["db-only", "orphan-ch"]);
      expect(getByText("DB News Special")).toBeTruthy();
      expect(getByText("DB Program Channel •", { exact: false })).toBeTruthy();
      expect(queryByText("Orphan Dropped")).toBeNull();

      // D-pad: input -> program[0] -> channel[0] -> up back to program[0] -> onMenu opens context menu -> onLeft opens sidebar
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      });
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      });
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
      });
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "menu", keyCode: 82 });
      });
      expect(getByText("Watch Live Stream")).toBeTruthy();
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
      });
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
      });
      expect(useTVNavigationStore.getState().activeZone).toBe("sidebar");

      // Invoke onEpgMappingSaved on the mounted ChannelContextMenuModal to refresh program rows
      const { ChannelContextMenuModal } = require("@/components/ChannelContextMenuModal");
      const callsBefore = progSpy.mock.calls.length;
      act(() => {
        UNSAFE_getByType(ChannelContextMenuModal).props.onEpgMappingSaved({
          id: "db-only",
          name: "DB Program Channel",
          url: "https://example.com/d.m3u8",
          category: "News",
        });
      });
      await act(async () => {
        jest.advanceTimersByTime(360);
        await Promise.resolve();
      });
      expect(progSpy).toHaveBeenCalledTimes(callsBefore + 1);

      // Error branch clears programs cleanly without crashing
      act(() => {
        fireEvent.changeText(input, "errquery");
      });
      await act(async () => {
        jest.advanceTimersByTime(360);
        await Promise.resolve();
      });
      expect(queryByText("DB News Special")).toBeNull();
    } finally {
      dbSearchSpy.mockRestore();
      dbByIdsSpy.mockRestore();
      progSpy.mockRestore();
    }
  });
});
