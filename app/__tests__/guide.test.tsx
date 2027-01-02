import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import GuideScreen, { GUIDE_MAX_ROWS, dedupeCategoriesCaseInsensitive } from "../guide";
import { GUIDE_SLOT_MS } from "@/components/GuideTimelineRow";
import { tvMemory } from "@/modules/tv-memory";
import { catalogDb } from "@/services/catalog-db";
import { epgService } from "@/services/epg-service";
import * as jioAdapterMod from "@/services/jiotv-adapter";
import { useFavoritesStore } from "@/store/favorites-store";
import { useJioTVStore } from "@/store/jio-tv-store";
import { usePlaylistStore } from "@/store/playlist-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import type { Channel } from "@/types/channel";

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockReplace = jest.fn();
let mockCanGoBack = true;
let mockIsFocused = true;

jest.mock("expo-router", () => ({
  useRouter: () => ({
    push: mockPush,
    back: mockBack,
    replace: mockReplace,
    canGoBack: () => mockCanGoBack,
  }),
}));

jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => mockIsFocused,
}));

jest.mock("expo-image", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    Image: (props: any) => <View testID="guide-logo-image" {...props} />,
  };
});

function makeIptvChannels(count: number, category = "News"): Channel[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `iptv-${i + 1}`,
    name: `IPTV ${i + 1}`,
    url: `https://example.com/${i + 1}.m3u8`,
    category: i % 2 === 0 ? category : "Sports;Live",
  }));
}

function makeJioChannels(count: number): Channel[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `jiotv:${i + 1}`,
    name: `Jio ${i + 1}`,
    url: `jiotv://channel/${i + 1}`,
    category: "News",
    source: "jiotv",
  }));
}

describe("GuideScreen (/guide)", () => {
  const origEnv = process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED;
  let trimCallback: ((level: number) => void) | null = null;

  beforeEach(() => {
    jest.clearAllMocks();
    mockCanGoBack = true;
    mockIsFocused = true;
    trimCallback = null;
    delete process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED;
    jest.replaceProperty(Platform, "OS", "android");

    jest.spyOn(tvMemory, "getCapabilities").mockReturnValue({
      isLowRamDevice: true,
      isOnline: true,
      totalMemBytes: 1024 * 1024 * 1024,
      ramTier: "lowRam",
    });
    jest.spyOn(tvMemory, "getPressureTier").mockResolvedValue("normal");
    jest.spyOn(tvMemory, "epgGetMode").mockResolvedValue("manual");
    jest.spyOn(tvMemory, "addTrimListener").mockImplementation((cb) => {
      trimCallback = cb;
      return { remove: jest.fn() };
    });

    jest.spyOn(catalogDb, "getCategories").mockResolvedValue(["news", "Sports"]);
    jest.spyOn(catalogDb, "getCachedChannelsPaged").mockResolvedValue({
      channels: [],
      nextCursor: null,
      hasMore: false,
      totalCount: 0,
    });
    jest.spyOn(catalogDb, "getChannelsByIds").mockResolvedValue([]);

    jest.spyOn(epgService, "getGuideWindow").mockResolvedValue({});
    jest.spyOn(epgService, "requestFocusedJioRefresh").mockReturnValue(jest.fn());
    jest.spyOn(epgService, "cancelAndDrainRefreshQueue").mockImplementation(() => {});
    jest.spyOn(epgService, "isPlaybackPreempted").mockReturnValue(false);

    jest.spyOn(jioAdapterMod, "getJioTVAdapter").mockReturnValue({
      getDeviceCapabilities: () => ({ isLowRamDevice: true, isOnline: true }),
    } as any);

    usePlaylistStore.setState({
      playlists: [
        {
          id: "p1",
          name: "Demo",
          url: "local://demo",
          channels: makeIptvChannels(4),
          lastUpdated: 1,
        },
      ],
    });
    useJioTVStore.setState({
      authState: "LOGGED_OUT",
      quarantined: false,
      syncing: false,
      catalog: [],
      channelById: {},
      categories: [],
    });
    useFavoritesStore.setState({ favorites: [] });
    useTVNavigationStore.setState({
      focusScopeStack: [],
      screenFocusMemory: {},
    });
  });

  afterEach(() => {
    process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = origEnv;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it("deduplicates categories case-insensitively preferring display casing", () => {
    expect(
      dedupeCategoriesCaseInsensitive([["news", "movies"], ["News", "Sports", "  "]])
    ).toEqual(["movies", "News", "Sports"]);
  });

  it("renders disabled fallback when EXPO_PUBLIC_IPTV_EPG_ENABLED is false and exits cleanly", () => {
    process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = "false";
    const { getByTestId, getByText } = render(<GuideScreen />);
    expect(getByTestId("guide-disabled-fallback")).toBeTruthy();
    fireEvent.press(getByText("Go Back"));
    expect(mockBack).toHaveBeenCalledTimes(1);

    mockCanGoBack = false;
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    expect(mockReplace).toHaveBeenCalledWith("/(tabs)/channels");
  });

  it("falls back to in-memory playlistIndex when SQLite catalog is empty (Web / local://)", async () => {
    const base = Math.floor(Date.now() / GUIDE_SLOT_MS) * GUIDE_SLOT_MS;
    jest.spyOn(epgService, "getGuideWindow").mockResolvedValue({
      "iptv-1": [
        {
          channelId: "iptv-1",
          title: "Live Bulletin",
          subTitle: null,
          description: "Top stories",
          category: "News",
          startEpochMs: base,
          endEpochMs: base + 3_600_000,
          iconUrl: null,
        },
        {
          channelId: "iptv-1",
          title: "After Show",
          subTitle: null,
          description: "",
          category: "News",
          startEpochMs: base + 3_600_000,
          endEpochMs: base + 7_200_000,
          iconUrl: null,
        },
      ],
    });

    const { getByText, getByTestId } = render(<GuideScreen />);
    await waitFor(() => {
      expect(getByText("IPTV 1")).toBeTruthy();
      expect(getByText("Live Bulletin")).toBeTruthy();
    });

    // Navigate Down into grid, Right across segments, and Select to tune
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    expect(getByTestId("guide-summary-bar")).toBeTruthy();
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(mockPush).toHaveBeenCalledWith("/player?id=iptv-1");
  });

  it("maintains stranding-free Row 0 focus stability across 0 -> +2 -> 0, -2 -> 0, and Now", async () => {
    const { getByTestId, queryByTestId } = render(<GuideScreen />);
    await waitFor(() => expect(getByTestId("guide-screen")).toBeTruthy());

    // Move Up to Row 0 (buttons: -2h [0], +2h [1])
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 }); });
    expect(queryByTestId("guide-shift-now")).toBeNull();

    // Move Right to +2h [1], press Select -> offset becomes +2, [Now] inserted at [1], focus shifts to [2] (+2h)
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(getByTestId("guide-shift-now")).toBeTruthy();
    expect(getByTestId("guide-shift-next2h").props.accessibilityState.selected).toBe(true);

    // Press Left to [Now] [1] and Select -> offset resets to 0, focus moves to [-2h] [0]
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(queryByTestId("guide-shift-now")).toBeNull();
    expect(getByTestId("guide-shift-prev2h").props.accessibilityState.selected).toBe(true);

    // Press [-2h] -> offset = -2; move to [+2h] [2] and press Select -> offset = 0, focus moves to [1] (+2h)
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(getByTestId("guide-shift-now")).toBeTruthy();
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(queryByTestId("guide-shift-now")).toBeNull();
    expect(getByTestId("guide-shift-next2h").props.accessibilityState.selected).toBe(true);
  });

  it("exposes D-pad-reachable EPG Settings chip when epgMode is off and clamps cleanly when re-enabled", async () => {
    const modeSpy = jest.spyOn(tvMemory, "epgGetMode").mockResolvedValue("off");
    const { getByTestId, queryByTestId, rerender } = render(<GuideScreen />);

    await waitFor(() => {
      expect(getByTestId("guide-filter-epg-settings")).toBeTruthy();
    });
    fireEvent.press(getByTestId("guide-filter-epg-settings"));
    expect(mockPush).toHaveBeenCalledWith("/settings/epg-sources");

    // Simulate blur -> re-enable EPG -> focus regain
    mockIsFocused = false;
    rerender(<GuideScreen />);
    expect(epgService.cancelAndDrainRefreshQueue).toHaveBeenCalledWith(false);

    modeSpy.mockResolvedValue("manual");
    mockIsFocused = true;
    rerender(<GuideScreen />);
    await waitFor(() => {
      expect(queryByTestId("guide-filter-epg-settings")).toBeNull();
    });
  });

  it("degrades to compact mode on trim pressure levels and ignores UI_HIDDEN (20) / BACKGROUND (40)", async () => {
    const tierSpy = jest.spyOn(tvMemory, "getPressureTier").mockResolvedValue("normal");
    const { getByTestId, queryByTestId } = render(<GuideScreen />);
    await waitFor(() => expect(getByTestId("guide-time-axis")).toBeTruthy());

    // Routine backgrounding must not degrade UI
    act(() => {
      trimCallback?.(20);
      trimCallback?.(40);
    });
    expect(queryByTestId("guide-compact-badge")).toBeNull();

    // Critical pressure level 15 degrades immediately and purges stale IDs
    tierSpy.mockResolvedValue("critical");
    act(() => {
      trimCallback?.(15);
    });
    await waitFor(() => {
      expect(getByTestId("guide-compact-badge")).toBeTruthy();
      expect(queryByTestId("guide-time-axis")).toBeNull();
    });
    expect(epgService.cancelAndDrainRefreshQueue).toHaveBeenCalledWith(true);
  });

  it("opens Category modal via TVModalContainer, supports semicolon-delimited memory filter, and handles Favorites with orphaned JioTV", async () => {
    useFavoritesStore.setState({ favorites: ["iptv-2", "jiotv:999"] });
    const { getByTestId, getByText, queryByTestId } = render(<GuideScreen />);
    await waitFor(() => expect(getByText("IPTV 1")).toBeTruthy());

    // Open category picker modal
    fireEvent.press(getByTestId("guide-filter-category"));
    await waitFor(() => expect(getByTestId("guide-category-modal")).toBeTruthy());
    expect(useTVNavigationStore.getState().focusScopeStack).toContain("guide-category-picker");

    // Select Sports (matches "Sports;Live" via parseChannelCategories)
    fireEvent.press(getByText("Sports"));
    await waitFor(() => {
      expect(queryByTestId("guide-category-modal")).toBeNull();
      expect(getByText("IPTV 2")).toBeTruthy();
    });

    // Switch to Favorites -> orphaned jiotv:999 routes to /settings on press
    fireEvent.press(getByTestId("guide-filter-favorites"));
    await waitFor(() => expect(getByText("JioTV Channel #999")).toBeTruthy());
    fireEvent.press(getByText("JioTV Channel #999"));
    expect(mockPush).toHaveBeenCalledWith("/settings");
  });

  it("supports reversible <=120 window paging with Previous / Load more / Next 60 channels", async () => {
    const { FlatList } = require("react-native");
    const bigIptv = makeIptvChannels(140, "News");
    usePlaylistStore.setState({
      playlists: [
        { id: "p1", name: "Big", url: "local://big", channels: bigIptv, lastUpdated: 1 },
      ],
    });
    const { UNSAFE_getByType } = render(<GuideScreen />);
    const getList = () => UNSAFE_getByType(FlatList);
    const getPager = (dir: "prev" | "next") =>
      getList().props.data.find((it: any) => it.kind === "pager" && it.direction === dir);

    await waitFor(() => expect(getPager("next")?.label).toBe("Load more channels"));
    expect(getPager("prev")).toBeUndefined();
    expect(getList().props.data).toHaveLength(61);

    const pressPager = async (dir: "prev" | "next") => {
      const list = getList();
      const idx = list.props.data.findIndex((it: any) => it.kind === "pager" && it.direction === dir);
      const item = list.props.data[idx];
      const el = list.props.renderItem({ item, index: idx });
      await act(async () => {
        el.props.onPress();
        await Promise.resolve();
      });
    };

    // Load 2nd 60-row chunk (up to 120)
    await pressPager("next");
    await waitFor(() => expect(getPager("next")?.label).toBe("Next 60 channels"));
    expect(getList().props.data).toHaveLength(121);

    // Rotate forward past GUIDE_MAX_ROWS (120) -> Previous button appears
    await pressPager("next");
    await waitFor(() => expect(getPager("prev")?.label).toBe("Previous channels"));
    expect(GUIDE_MAX_ROWS).toBe(120);
    expect(getList().props.data.filter((it: any) => it.kind === "channel")).toHaveLength(20);

    // Rotate back via Previous -> restores exact 120-row window
    await pressPager("prev");
    await waitFor(() => expect(getPager("prev")).toBeUndefined());
    expect(getList().props.data.filter((it: any) => it.kind === "channel")).toHaveLength(120);
  });

  it("lazy-loads JioTV catalog on mount when logged in and supports JioTV filter + dwell refresh", async () => {
    const loadCatalogSpy = jest.fn().mockResolvedValue(2);
    useJioTVStore.setState({
      authState: "LOGGED_IN",
      catalog: [],
      loadCatalogFromCache: loadCatalogSpy,
    });
    const { rerender, getByTestId, getByText } = render(<GuideScreen />);
    expect(loadCatalogSpy).toHaveBeenCalledTimes(1);

    const jioRows = makeJioChannels(2);
    useJioTVStore.setState({
      catalog: jioRows,
      channelById: { "jiotv:1": jioRows[0], "jiotv:2": jioRows[1] },
      categories: ["News"],
    });
    rerender(<GuideScreen />);
    fireEvent.press(getByTestId("guide-filter-jiotv"));
    await waitFor(() => expect(getByText("Jio 1")).toBeTruthy());

    // Enter grid on Jio 1 -> triggers requestFocusedJioRefresh
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    await waitFor(() => {
      expect(epgService.requestFocusedJioRefresh).toHaveBeenCalled();
    });

    // Simulate onUpdated callback while winStart < now (exercises -2h re-query path)
    const call = (epgService.requestFocusedJioRefresh as jest.Mock).mock.calls[0];
    const onUpdated = call[3];
    const isEligible = call[4];
    expect(isEligible()).toBe(true);
    jest.spyOn(epgService, "getGuideWindow").mockResolvedValueOnce({
      "jiotv:1": [
        {
          channelId: "jiotv:1",
          title: "Updated Past Show",
          subTitle: null,
          description: "",
          category: "News",
          startEpochMs: Date.now() - 3_600_000,
          endEpochMs: Date.now() + 1_800_000,
          iconUrl: null,
        },
      ],
    });
    await act(async () => {
      onUpdated([]);
      await Promise.resolve();
    });
  });

  it("handles SQLite IPTV paging, SQLite-only Favorites, toolbar navigation, Rew/FF, grid edge shifts, and category modal D-pad", async () => {
    const dbRows = makeIptvChannels(2, "Movies");
    jest.spyOn(catalogDb, "getCachedChannelsPaged").mockResolvedValue({
      channels: dbRows,
      nextCursor: "2:iptv-2",
      hasMore: false,
      totalCount: 2,
    });
    jest.spyOn(catalogDb, "getChannelsByIds").mockResolvedValue([
      { id: "db-only-fav", name: "DB Fav", url: "https://example.com/dbfav.m3u8", category: "Drama" },
    ]);
    useFavoritesStore.setState({ favorites: ["db-only-fav"] });
    const base = Math.floor(Date.now() / GUIDE_SLOT_MS) * GUIDE_SLOT_MS;
    jest.spyOn(epgService, "getGuideWindow").mockResolvedValue({
      "iptv-1": [
        {
          channelId: "iptv-1",
          title: "First Block",
          subTitle: null,
          description: "Desc",
          category: "Movies",
          startEpochMs: base,
          endEpochMs: base + 9_000_000,
          iconUrl: null,
        },
      ],
    });

    const { getByTestId, getByText } = render(<GuideScreen />);
    await waitFor(() => expect(getByText("IPTV 1")).toBeTruthy());

    // Shift via Rew/FF remote keys
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "fastForward", keyCode: 90 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "fastForward", keyCode: 90 }); }); // throttled
    await waitFor(() => expect(getByTestId("guide-shift-now")).toBeTruthy());
    fireEvent.press(getByTestId("guide-shift-now")); // +2 -> 0
    fireEvent.press(getByTestId("guide-shift-prev2h")); // 0 -> -2
    fireEvent.press(getByTestId("guide-shift-next2h")); // -2 -> 0

    // Navigate Row 1 -> Row 0 -> Row 1 -> Grid -> edge shifts -> Up back to toolbar
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 }); });

    // Switch via toolbar IPTV button
    fireEvent.press(getByTestId("guide-filter-iptv"));
    await waitFor(() => expect(getByText("IPTV 1")).toBeTruthy());

    // Switch to Favorites -> loads missing db-only-fav via catalogDb.getChannelsByIds
    fireEvent.press(getByTestId("guide-filter-favorites"));
    await waitFor(() => expect(getByText("DB Fav")).toBeTruthy());
    fireEvent.press(getByText("DB Fav"));
    expect(mockPush).toHaveBeenCalledWith("/player?id=db-only-fav");

    // Category modal D-pad Up/Down/Select ("All Categories") and Back
    fireEvent.press(getByTestId("guide-filter-category"));
    await waitFor(() => expect(getByTestId("guide-category-modal")).toBeTruthy());
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    await waitFor(() => expect(getByText("IPTV 1")).toBeTruthy());

    fireEvent.press(getByTestId("guide-filter-category"));
    await waitFor(() => expect(getByTestId("guide-category-modal")).toBeTruthy());
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 }); });

    // Press segment directly
    fireEvent.press(getByText("First Block"));
    expect(mockPush).toHaveBeenCalledWith("/player?id=iptv-1");

    // Back exits screen
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 }); });
    expect(mockBack).toHaveBeenCalled();
  });

  it("renders compact mode summary and ignores Left/Right in compact mode", async () => {
    jest.spyOn(tvMemory, "getPressureTier").mockResolvedValue("tight");
    const { getByTestId, getByText } = render(<GuideScreen />);
    await waitFor(() => expect(getByTestId("guide-compact-badge")).toBeTruthy());
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 }); });
    expect(getByText(/Compact mode active/)).toBeTruthy();

    // Non-severe trim level 5 also triggers tight mode cleanly
    act(() => {
      trimCallback?.(5);
    });
    expect(getByTestId("guide-compact-badge")).toBeTruthy();
  });

  it("M1: keeps new filter rows and fetches shifted window when shifting while fetchChunk is pending", async () => {
    const baseStart = Math.floor(Date.now() / GUIDE_SLOT_MS) * GUIDE_SLOT_MS;
    const shiftedStart = baseStart + 2 * 3_600_000;
    const initialRows = makeIptvChannels(1);
    const filteredRows = [
      { id: "iptv-db-1", name: "DB News 1", url: "https://example.com/db1.m3u8", category: "News" },
    ];
    let resolveDeferred!: (val: any) => void;
    const deferredPage = new Promise<any>((res) => {
      resolveDeferred = res;
    });
    let callCount = 0;
    jest.spyOn(catalogDb, "getCachedChannelsPaged").mockImplementation(async () => {
      callCount += 1;
      if (callCount === 1) {
        return { channels: initialRows, nextCursor: null, hasMore: false, totalCount: 1 };
      }
      return deferredPage;
    });
    const getWindowSpy = jest.spyOn(epgService, "getGuideWindow").mockResolvedValue({});

    const { getByTestId, getByText } = render(<GuideScreen />);
    await waitFor(() => expect(getByText("IPTV 1")).toBeTruthy());

    // Start filter change whose fetchChunk stays pending
    fireEvent.press(getByTestId("guide-filter-iptv"));
    await waitFor(() => expect(callCount).toBeGreaterThanOrEqual(2));

    // Shift +2h while fetchChunk is still pending
    getWindowSpy.mockClear();
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "fastForward", keyCode: 90 });
    });

    // Resolve deferred filter chunk -> must commit new filter rows & query shifted window
    await act(async () => {
      resolveDeferred({ channels: filteredRows, nextCursor: null, hasMore: false, totalCount: 1 });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(getByText("DB News 1")).toBeTruthy());
    expect(getWindowSpy).toHaveBeenCalledWith(
      [expect.objectContaining({ id: "iptv-db-1" })],
      shiftedStart,
      shiftedStart + 5 * GUIDE_SLOT_MS
    );
  });

  it("M2a: clamps focusedSegIdx when shifting from a 3-segment window to a 1-segment movie window", async () => {
    const baseStart = Math.floor(Date.now() / GUIDE_SLOT_MS) * GUIDE_SLOT_MS;
    const shiftedStart = baseStart + 2 * 3_600_000;
    const ch = makeIptvChannels(1)[0];
    jest.spyOn(catalogDb, "getCachedChannelsPaged").mockResolvedValue({
      channels: [ch],
      nextCursor: null,
      hasMore: false,
      totalCount: 1,
    });
    jest.spyOn(epgService, "getGuideWindow").mockImplementation(async (_rows, winStart) => {
      if (winStart === shiftedStart) {
        return {
          [ch.id]: [
            {
              channelId: ch.id,
              title: "Long Movie",
              description: "2.5h feature",
              category: "Movies",
              startEpochMs: shiftedStart,
              endEpochMs: shiftedStart + 5 * GUIDE_SLOT_MS,
            },
          ],
        };
      }
      return {
        [ch.id]: [
          { channelId: ch.id, title: "Seg A", description: "", category: "", startEpochMs: baseStart, endEpochMs: baseStart + GUIDE_SLOT_MS },
          { channelId: ch.id, title: "Seg B", description: "", category: "", startEpochMs: baseStart + GUIDE_SLOT_MS, endEpochMs: baseStart + 2 * GUIDE_SLOT_MS },
          { channelId: ch.id, title: "Seg C", description: "", category: "", startEpochMs: baseStart + 2 * GUIDE_SLOT_MS, endEpochMs: baseStart + 5 * GUIDE_SLOT_MS },
        ],
      };
    });

    const { getByText } = render(<GuideScreen />);
    await waitFor(() => expect(getByText("Seg C")).toBeTruthy());

    // Enter grid and move Right twice to segment index 2 ("Seg C")
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    await waitFor(() => expect(getByText(/IPTV 1.*Seg C/)).toBeTruthy());

    // Shift +2h into 1-segment window -> must clamp focusedSegIdx 2 -> 0 showing "Long Movie"
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "fastForward", keyCode: 90 }); });
    await waitFor(() => expect(getByText(/IPTV 1.*Long Movie/)).toBeTruthy());
  });

  it("M2b: keeps pending edge-last hint until async -2h window commits instead of transient No schedule", async () => {
    const baseStart = Math.floor(Date.now() / GUIDE_SLOT_MS) * GUIDE_SLOT_MS;
    const pastStart = baseStart - 2 * 3_600_000;
    const ch = makeIptvChannels(1)[0];
    let resolvePast!: (val: any) => void;
    const pastPromise = new Promise<any>((res) => {
      resolvePast = res;
    });
    jest.spyOn(catalogDb, "getCachedChannelsPaged").mockResolvedValue({
      channels: [ch],
      nextCursor: null,
      hasMore: false,
      totalCount: 1,
    });
    jest.spyOn(epgService, "getGuideWindow").mockImplementation(async (_rows, winStart) => {
      if (winStart === pastStart) {
        return pastPromise;
      }
      return {
        [ch.id]: [
          {
            channelId: ch.id,
            title: "Current Show",
            description: "",
            category: "",
            startEpochMs: baseStart,
            endEpochMs: baseStart + 5 * GUIDE_SLOT_MS,
          },
        ],
      };
    });

    const { getByText } = render(<GuideScreen />);
    await waitFor(() => expect(getByText("Current Show")).toBeTruthy());

    // Move to grid segment 0 and press Left to shift -2h with edge="last"
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 }); });

    // Transient state while -2h promise is pending renders "No schedule"
    await waitFor(() => expect(getByText("No schedule")).toBeTruthy());

    // Resolve -2h window with 3 segments -> must land on LAST segment ("Past C")
    await act(async () => {
      resolvePast({
        [ch.id]: [
          { channelId: ch.id, title: "Past A", description: "", category: "", startEpochMs: pastStart, endEpochMs: pastStart + GUIDE_SLOT_MS },
          { channelId: ch.id, title: "Past B", description: "", category: "", startEpochMs: pastStart + GUIDE_SLOT_MS, endEpochMs: pastStart + 2 * GUIDE_SLOT_MS },
          { channelId: ch.id, title: "Past C", description: "", category: "", startEpochMs: pastStart + 2 * GUIDE_SLOT_MS, endEpochMs: pastStart + 5 * GUIDE_SLOT_MS },
        ],
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(getByText(/IPTV 1.*Past C/)).toBeTruthy());
  });

  it("m1: reloads EPG programs on refocus when recovering from severe trim to normal tier", async () => {
    const baseStart = Math.floor(Date.now() / GUIDE_SLOT_MS) * GUIDE_SLOT_MS;
    const ch = makeIptvChannels(1)[0];
    jest.spyOn(catalogDb, "getCachedChannelsPaged").mockResolvedValue({
      channels: [ch],
      nextCursor: null,
      hasMore: false,
      totalCount: 1,
    });
    const tierSpy = jest.spyOn(tvMemory, "getPressureTier").mockResolvedValue("normal");
    const getWindowSpy = jest.spyOn(epgService, "getGuideWindow").mockResolvedValue({
      [ch.id]: [
        { channelId: ch.id, title: "Restored Show", description: "", category: "", startEpochMs: baseStart, endEpochMs: baseStart + 2 * GUIDE_SLOT_MS },
      ],
    });

    const { getByTestId, getByText, rerender } = render(<GuideScreen />);
    await waitFor(() => expect(getByText("Restored Show")).toBeTruthy());
    const initialCalls = getWindowSpy.mock.calls.length;

    // Simulate severe trim (level 15) clearing windowByChannel and setting needsProgramReloadRef
    tierSpy.mockResolvedValue("critical");
    act(() => {
      trimCallback?.(15);
    });
    await waitFor(() => {
      expect(getByTestId("guide-compact-badge")).toBeTruthy();
      expect(getByText("NOW: Live Program Broadcast")).toBeTruthy();
    });

    // Blur then refocus with pressure tier back to normal -> triggers reload
    mockIsFocused = false;
    rerender(<GuideScreen />);
    tierSpy.mockResolvedValue("normal");
    mockIsFocused = true;
    rerender(<GuideScreen />);

    await waitFor(() => expect(getWindowSpy.mock.calls.length).toBeGreaterThan(initialCalls));
    await waitFor(() => expect(getByText("Restored Show")).toBeTruthy());
  });
});
