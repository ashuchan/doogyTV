import { createTvMemoryAdapter } from "../index";
import type { TvMemoryNativeBinding } from "../index";

describe("modules/tv-memory native adapter", () => {
  it("provides fallback behavior when native module is unavailable", async () => {
    const adapter = createTvMemoryAdapter(null);
    expect(adapter.isAvailable).toBe(false);

    const caps = adapter.getCapabilities();
    expect(caps.isLowRamDevice).toBe(false);
    expect(caps.ramTier).toBe("standard");

    const status = adapter.getStatus();
    expect(status.lowMemory).toBe(false);
    expect(status.ramTier).toBe("standard");

    const budget = adapter.getBudget();
    expect(budget.glideRam.memoryCacheMb).toBe(32);
    expect(budget.flatList.windowSize).toBe(7);

    expect(await adapter.clearGlideCaches()).toEqual({ cleared: false, bytesFreed: 0 });
    expect(await adapter.trimMemory(15)).toBe(false);

    const sub = adapter.addTrimListener(() => {});
    expect(typeof sub.remove).toBe("function");
    sub.remove();

    // Fallback catalog methods
    const syncRes = await adapter.catalogSyncPlaylist("pl-1", "https://ex.com");
    expect(syncRes.status).toBe("error");

    const ingestRes = await adapter.catalogIngestM3uContent("pl-1", "Name", "https://ex.com", "");
    expect(ingestRes.status).toBe("error");

    expect(await adapter.catalogGetPlaylists()).toEqual([]);
    expect(await adapter.catalogGetPlaylist("pl-1")).toBeNull();
    expect(await adapter.catalogDeletePlaylist("pl-1")).toBe(false);

    const paged = await adapter.catalogGetChannelsPaged();
    expect(paged.channels).toEqual([]);
    expect(paged.hasMore).toBe(false);

    expect(await adapter.catalogSearchChannels("test")).toEqual([]);
    expect(await adapter.catalogGetDecryptedStreamUrl("ch-1")).toBeNull();

    expect(await adapter.catalogGetFavorites()).toEqual([]);
    expect(await adapter.catalogSetFavorite("ch-1", true)).toBe(false);

    expect(await adapter.catalogGetRecentlyWatched()).toEqual([]);
    expect(await adapter.catalogRecordRecentlyWatched("ch-1")).toBe(false);
    expect(await adapter.catalogClearRecentlyWatched()).toBe(false);

    expect(await adapter.catalogGetCustomGroups()).toEqual([]);
    const group = await adapter.catalogCreateCustomGroup("grp-1", "Name");
    expect(group.id).toBe("grp-1");
    expect(await adapter.catalogRenameCustomGroup("grp-1", "New")).toBe(false);
    expect(await adapter.catalogDeleteCustomGroup("grp-1")).toBe(false);
    expect(await adapter.catalogAddChannelToCustomGroup("grp-1", "ch-1")).toBe(false);
    expect(await adapter.catalogRemoveChannelFromCustomGroup("grp-1", "ch-1")).toBe(false);

    expect(await adapter.catalogPrune()).toBe(0);
    expect(await adapter.catalogGetDatabaseSize()).toBe(0);

    // Fallback Stage 2C Governor & Diagnostics methods
    expect(await adapter.getGovernorMode()).toBe("enforce");
    expect(await adapter.setGovernorMode("observe")).toBe(false);
    expect(await adapter.getPressureTier()).toBe("normal");
    expect(await adapter.getDiagnostics()).toEqual({
      events: [],
      governorMode: "enforce",
      activePressureTier: "normal",
      registeredTrimmers: [],
    });
    expect(await adapter.clearDiagnostics()).toBe(false);
    const fallbackStats = await adapter.getProcessMemoryStats();
    expect(fallbackStats.activePressureTier).toBe("normal");
    expect(fallbackStats.governorMode).toBe("enforce");
    expect(fallbackStats.epgDbBytes).toBe(2 * 1024 * 1024);
    expect(await adapter.purgeAllCaches()).toEqual({ cleared: true, bytesFreed: 0 });

    // Fallback Stage 1B EPG methods
    expect(adapter.epgAcquirePlaybackPreemption("test")).toBe(true);
    expect(adapter.epgReleasePlaybackPreemption("test")).toBe(true);
    expect(adapter.epgIsPlaybackPreempted()).toBe(false);
    expect(await adapter.epgSyncSource("src1")).toEqual({ sourceId: "", status: "disabled", matchedChannels: 0, programCount: 0 });
    expect(await adapter.epgSyncAll()).toEqual([]);
    expect(await adapter.epgGetNowNext("c1")).toBeNull();
    expect(await adapter.epgGetGuideWindow(["c1"], 0, 1000)).toEqual({});
    expect(await adapter.epgGetMode()).toBe("manual");
    expect(await adapter.epgSetMode("auto")).toBe(true);
    expect(await adapter.epgSetChannelOverride("c1", "s1", "x1", 0)).toBe(true);
    expect(await adapter.epgGetChannelOverride("c1")).toBeNull();
    expect(await adapter.epgClearChannelOverride("c1")).toBe(true);
    expect(await adapter.epgSearchSourceChannels("s1", "news")).toEqual([]);
    expect(await adapter.epgSearchPrograms("news")).toEqual([]);
    expect(await adapter.epgCancelAndPurge()).toBe(true);
    expect(await adapter.epgGetDatabaseSize()).toBe(0);
  });

  it("delegates to native binding when available", async () => {
    const mockBinding: TvMemoryNativeBinding = {
      getCapabilities: jest.fn().mockReturnValue({
        isLowRamDevice: true,
        isOnline: true,
        totalMemBytes: 1024 * 1024 * 1024,
        ramTier: "lowRam",
      }),
      getStatus: jest.fn().mockReturnValue({
        isLowRamDevice: true,
        totalMemBytes: 1024 * 1024 * 1024,
        availableMemBytes: 256 * 1024 * 1024,
        thresholdBytes: 128 * 1024 * 1024,
        lowMemory: true,
        ramTier: "lowRam",
      }),
      getBudget: jest.fn().mockReturnValue({
        processPss: { targetMb: 210, maxCeilingMb: 260, osCeilingMb: 280 },
        anonSwap: { targetMb: 120, maxCeilingMb: 160 },
        graphicsMemory: { targetMb: 35, maxCeilingMb: 40 },
        glideRam: { memoryCacheMb: 16, bitmapPoolMb: 8, totalMb: 24 },
        glideDiskCache: { maxMb: 40, directory: "image_manager_disk_cache" },
        iptvSqliteCatalog: { maxMb: 15, autoVacuum: "INCREMENTAL", walMode: true },
        jiotvSqliteCatalog: { maxMb: 25, epgRetentionHours: 24 },
        iptvEpgSqlite: {
          maxMb: 12,
          retentionPastHours: 2,
          retentionFutureHours: 24,
          maxCompressedMb: 12,
          maxDecompressedMb: 64,
          maxProgramsPerSync: 25000,
        },
        asyncStorage: { maxKb: 512, maxBytes: 524288 },
        tokenCoordinator: { maxEntries: 64 },
        jioTvMedia3Buffer: {
          minBufferMs: 4000,
          maxBufferMs: 12000,
          bufferForPlaybackMs: 1000,
          bufferForPlaybackAfterRebufferMs: 2000,
          backBufferMs: 0,
          targetBufferBytes: 12582912,
          enableLivePreviews: false,
        },
        flatList: {
          windowSize: 5,
          removeClippedSubviews: false,
          maxToRenderPerBatch: 5,
          initialNumToRender: 6,
          updateCellsBatchingPeriod: 50,
          cachePolicy: "memory-disk",
        },
        imagePolicy: { cachePolicy: "memory-disk", format: "ARGB_8888" },
        performanceTargets: {
          maxJankPercent: 15,
          p95FrameTimeMs: 24,
          coldBootSplashCeilingMs: 3500,
          bypassIntroVideo: true,
        },
      }),
      clearGlideCaches: jest.fn().mockResolvedValue({ cleared: true, bytesFreed: 1024 }),
      trimMemory: jest.fn().mockResolvedValue(true),
      addListener: jest.fn().mockReturnValue({ remove: jest.fn() }),

      catalogSyncPlaylist: jest.fn().mockResolvedValue({ status: "synced", channelCount: 10 }),
      catalogIngestM3uContent: jest.fn().mockResolvedValue({ status: "synced", channelCount: 5 }),
      catalogGetPlaylists: jest.fn().mockReturnValue([{ id: "p1", name: "P1" }]),
      catalogGetPlaylist: jest.fn().mockReturnValue({ id: "p1", name: "P1" }),
      catalogDeletePlaylist: jest.fn().mockReturnValue(true),
      catalogGetChannelsPaged: jest.fn().mockReturnValue({
        channels: [{ id: "c1", name: "C1" }],
        nextCursor: "1:c1",
        hasMore: true,
        totalCount: 100,
      }),
      catalogGetChannel: jest.fn().mockReturnValue({ id: "c1", name: "C1" }),
      catalogGetChannelsByIds: jest.fn().mockReturnValue([{ id: "c1", name: "C1" }]),
      catalogGetCategories: jest.fn().mockReturnValue(["News", "Sports"]),
      catalogSearchChannels: jest.fn().mockReturnValue([{ id: "c1", name: "C1" }]),
      catalogGetDecryptedStreamUrl: jest.fn().mockReturnValue("https://stream.com/live.m3u8"),
      catalogGetFavorites: jest.fn().mockReturnValue([{ channelId: "c1", source: "iptv" }]),
      catalogSetFavorite: jest.fn().mockReturnValue(true),
      catalogGetRecentlyWatched: jest.fn().mockReturnValue([{ channelId: "c1", name: "C1" }]),
      catalogRecordRecentlyWatched: jest.fn().mockReturnValue(true),
      catalogClearRecentlyWatched: jest.fn().mockReturnValue(true),
      catalogGetCustomGroups: jest.fn().mockReturnValue([{ id: "g1", name: "G1", channelIds: [] }]),
      catalogCreateCustomGroup: jest.fn().mockReturnValue({ id: "g1", name: "G1", sortOrder: 1, createdAtMs: 123, channelIds: [] }),
      catalogRenameCustomGroup: jest.fn().mockReturnValue(true),
      catalogDeleteCustomGroup: jest.fn().mockReturnValue(true),
      catalogAddChannelToCustomGroup: jest.fn().mockReturnValue(true),
      catalogRemoveChannelFromCustomGroup: jest.fn().mockReturnValue(true),
      catalogPrune: jest.fn().mockReturnValue(2),
      catalogGetDatabaseSize: jest.fn().mockReturnValue(1048576),

      getGovernorMode: jest.fn().mockReturnValue("enforce"),
      setGovernorMode: jest.fn().mockReturnValue(true),
      getPressureTier: jest.fn().mockReturnValue("normal"),
      getDiagnostics: jest.fn().mockReturnValue({ events: [], counters: {} }),
      clearDiagnostics: jest.fn().mockReturnValue(true),
      getProcessMemoryStats: jest.fn().mockReturnValue({
        processPssBytes: 200 * 1024 * 1024,
        anonSwapBytes: 100 * 1024 * 1024,
        graphicsBytes: 30 * 1024 * 1024,
        catalogDbBytes: 5 * 1024 * 1024,
        jioDbBytes: 10 * 1024 * 1024,
        epgDbBytes: 2 * 1024 * 1024,
        glideDiskBytes: 15 * 1024 * 1024,
        asyncStorageBytes: 100 * 1024,
        activePressureTier: "normal",
        governorMode: "enforce",
      }),
      purgeAllCaches: jest.fn().mockResolvedValue({ cleared: true, bytesFreed: 1048576 }),

      // Stage 1B EPG Mock methods
      epgAcquirePlaybackPreemption: jest.fn().mockReturnValue(true),
      epgReleasePlaybackPreemption: jest.fn().mockReturnValue(true),
      epgIsPlaybackPreempted: jest.fn().mockReturnValue(false),
      epgSyncSource: jest.fn().mockResolvedValue({ sourceId: "src1", status: "success", matchedChannels: 10, programCount: 100 }),
      epgSyncAll: jest.fn().mockResolvedValue([]),
      epgGetNowNext: jest.fn().mockResolvedValue(null),
      epgGetGuideWindow: jest.fn().mockResolvedValue({}),
      epgGetMode: jest.fn().mockResolvedValue("manual"),
      epgSetMode: jest.fn().mockResolvedValue(true),
      epgSetChannelOverride: jest.fn().mockResolvedValue(true),
      epgClearChannelOverride: jest.fn().mockResolvedValue(true),
      epgCancelAndPurge: jest.fn().mockResolvedValue(true),
      epgGetDatabaseSize: jest.fn().mockResolvedValue(2097152),
    };

    const adapter = createTvMemoryAdapter(mockBinding);
    expect(adapter.isAvailable).toBe(true);

    const caps = adapter.getCapabilities();
    expect(caps.isLowRamDevice).toBe(true);
    expect(caps.ramTier).toBe("lowRam");

    const status = adapter.getStatus();
    expect(status.lowMemory).toBe(true);

    const budget = adapter.getBudget();
    expect(budget.glideRam.memoryCacheMb).toBe(16);
    expect(budget.iptvEpgSqlite.maxMb).toBe(12);

    expect(await adapter.clearGlideCaches()).toEqual({ cleared: true, bytesFreed: 1024 });
    expect(await adapter.trimMemory(20)).toBe(true);

    // Verify Catalog delegation and limit clamping
    expect(await adapter.catalogSyncPlaylist("p1", "https://url.com")).toEqual({ status: "synced", channelCount: 10 });
    expect(await adapter.catalogIngestM3uContent("p1", "P1", "https://url.com", "#EXTM3U")).toEqual({ status: "synced", channelCount: 5 });
    expect(await adapter.catalogGetPlaylists()).toEqual([{ id: "p1", name: "P1" }]);
    expect(await adapter.catalogGetPlaylist("p1")).toEqual({ id: "p1", name: "P1" });
    expect(await adapter.catalogDeletePlaylist("p1")).toBe(true);

    // Verify limit clamping: requesting 500 must clamp to 120
    await adapter.catalogGetChannelsPaged({ playlistId: "p1", limit: 500, cursor: "10:ch-1" });
    expect(mockBinding.catalogGetChannelsPaged).toHaveBeenCalledWith(
      "p1",
      null,
      10,
      "ch-1",
      120
    );

    // Search clamp
    await adapter.catalogSearchChannels("query", 200);
    expect(mockBinding.catalogSearchChannels).toHaveBeenCalledWith("query", 120, 0);

    expect(await adapter.catalogGetChannel("c1")).toEqual({ id: "c1", name: "C1" });
    expect(await adapter.catalogGetChannelsByIds(["c1"])).toEqual([{ id: "c1", name: "C1" }]);
    expect(await adapter.catalogGetCategories("p1")).toEqual(["News", "Sports"]);

    expect(await adapter.catalogGetDecryptedStreamUrl("c1")).toBe("https://stream.com/live.m3u8");
    expect(await adapter.catalogGetFavorites()).toEqual([{ channelId: "c1", source: "iptv" }]);
    expect(await adapter.catalogSetFavorite("c1", true)).toBe(true);
    expect(await adapter.catalogGetRecentlyWatched()).toEqual([{ channelId: "c1", name: "C1" }]);
    expect(await adapter.catalogRecordRecentlyWatched("c1", "iptv", "C1")).toBe(true);
    expect(await adapter.catalogClearRecentlyWatched()).toBe(true);

    expect(await adapter.catalogGetCustomGroups()).toEqual([{ id: "g1", name: "G1", channelIds: [] }]);
    expect(await adapter.catalogCreateCustomGroup("g1", "G1")).toEqual({ id: "g1", name: "G1", sortOrder: 1, createdAtMs: 123, channelIds: [] });
    expect(await adapter.catalogRenameCustomGroup("g1", "G2")).toBe(true);
    expect(await adapter.catalogDeleteCustomGroup("g1")).toBe(true);
    expect(await adapter.catalogAddChannelToCustomGroup("g1", "c1")).toBe(true);
    expect(await adapter.catalogRemoveChannelFromCustomGroup("g1", "c1")).toBe(true);

    expect(await adapter.catalogPrune(500000)).toBe(2);
    expect(await adapter.catalogGetDatabaseSize()).toBe(1048576);

    // Stage 2C Governor & Diagnostics assertions
    expect(await adapter.getGovernorMode()).toBe("enforce");
    expect(await adapter.setGovernorMode("observe")).toBe(true);
    expect(mockBinding.setGovernorMode).toHaveBeenCalledWith("observe");
    expect(await adapter.getPressureTier()).toBe("normal");
    expect(await adapter.getDiagnostics()).toEqual({
      events: [],
      governorMode: "enforce",
      activePressureTier: "normal",
      registeredTrimmers: [],
    });
    expect(await adapter.clearDiagnostics()).toBe(true);
    expect(mockBinding.clearDiagnostics).toHaveBeenCalled();
    const stats = await adapter.getProcessMemoryStats();
    expect(stats.processPssBytes).toBe(200 * 1024 * 1024);
    expect(stats.activePressureTier).toBe("normal");
    expect(stats.epgDbBytes).toBe(2 * 1024 * 1024);
    expect(await adapter.purgeAllCaches()).toEqual({ cleared: true, bytesFreed: 1048576 });

    // Stage 1B EPG assertions
    expect(adapter.epgAcquirePlaybackPreemption("player")).toBe(true);
    expect(mockBinding.epgAcquirePlaybackPreemption).toHaveBeenCalledWith("player");
    expect(adapter.epgReleasePlaybackPreemption("player")).toBe(true);
    expect(mockBinding.epgReleasePlaybackPreemption).toHaveBeenCalledWith("player");
    expect(adapter.epgIsPlaybackPreempted()).toBe(false);
    expect(mockBinding.epgIsPlaybackPreempted).toHaveBeenCalled();
    expect(await adapter.epgSyncSource("src1")).toEqual({ sourceId: "src1", status: "success", matchedChannels: 10, programCount: 100 });
    expect(mockBinding.epgSyncSource).toHaveBeenCalledWith("src1", null);
    expect(await adapter.epgSyncAll()).toEqual([]);
    expect(mockBinding.epgSyncAll).toHaveBeenCalled();
    expect(await adapter.epgGetNowNext("c1")).toBeNull();
    expect(mockBinding.epgGetNowNext).toHaveBeenCalledWith("c1", null);
    expect(await adapter.epgGetGuideWindow(["c1"], 1000, 2000)).toEqual({});
    expect(mockBinding.epgGetGuideWindow).toHaveBeenCalledWith(["c1"], 1000, 2000);
    expect(await adapter.epgGetMode()).toBe("manual");
    expect(mockBinding.epgGetMode).toHaveBeenCalled();
    expect(await adapter.epgSetMode("auto")).toBe(true);
    expect(mockBinding.epgSetMode).toHaveBeenCalledWith("auto");
    expect(await adapter.epgSetChannelOverride("c1", "s1", "x1", 30)).toBe(true);
    expect(mockBinding.epgSetChannelOverride).toHaveBeenCalledWith("c1", "s1", "x1", 30);
    expect(await adapter.epgClearChannelOverride("c1")).toBe(true);
    expect(mockBinding.epgClearChannelOverride).toHaveBeenCalledWith("c1");
    expect(await adapter.epgCancelAndPurge()).toBe(true);
    expect(mockBinding.epgCancelAndPurge).toHaveBeenCalled();
    expect(await adapter.epgGetDatabaseSize()).toBe(2097152);
    expect(mockBinding.epgGetDatabaseSize).toHaveBeenCalled();

    // Stage 4 EPG override & search fallback assertions (binding doesn't declare them)
    expect(await adapter.epgGetChannelOverride("c1")).toBeNull();
    expect(await adapter.epgSearchSourceChannels("s1", "news", 30)).toEqual([]);
    expect(await adapter.epgSearchPrograms("news", 1000, 30)).toEqual([]);

    // Stage 4 binding delegation when declared
    mockBinding.epgGetChannelOverride = jest.fn().mockResolvedValue({
      channelId: "c1",
      sourceId: "s1",
      xmltvId: "x1",
      timeShiftMin: 30,
      updatedAtMs: 500,
    });
    mockBinding.epgSearchSourceChannels = jest.fn().mockResolvedValue([
      { epgChannelPk: 1, sourceId: "s1", xmltvId: "x1", displayName: "One" },
    ]);
    mockBinding.epgSearchPrograms = jest.fn().mockResolvedValue([
      {
        channelId: "c1",
        sourceId: "s1",
        startEpochMs: 100,
        endEpochMs: 200,
        title: "News",
        effectiveShiftMin: 0,
        matchTier: 0,
      },
    ]);
    expect((await adapter.epgGetChannelOverride("c1"))?.xmltvId).toBe("x1");
    expect((await adapter.epgSearchSourceChannels("s1", "one")).length).toBe(1);
    expect(mockBinding.epgSearchSourceChannels).toHaveBeenCalledWith("s1", "one", null);
    expect((await adapter.epgSearchPrograms("news")).length).toBe(1);
    expect(mockBinding.epgSearchPrograms).toHaveBeenCalledWith("news", null, null);
  });
});
